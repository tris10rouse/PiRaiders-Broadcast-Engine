// PiRaiders Broadcast Engine - MIT licensed; see repository LICENSE.
// Q-134 (part 3a of Q-123, the owner's Q-086): the icon by the clock.
// A Windows program, not a console program: nothing it starts shows a
// window. Shipped in the ZIP as app\build\windows\PiRaiders.Tray.exe; it
// finds the extracted folder from its own place and runs, per user, with no
// administrator rights:
//
//   runtime\node.exe app\scripts\piraiders-app.cjs app\config\piraiders-app.json --no-browser --with-tray
//
// with no console window (CreateNoWindow), its stdin a pipe this program
// holds: closing the pipe closes the app (Quit, Restart; Windows closes it
// when this program ends). The app runs in a kill-on-close job of its own,
// so whatever is left 20 s after the pipe closed, or when this program
// itself ends, is ended too. The browser is opened here, never by the app,
// so it is never in that job.
//
// The icon's colour is the app's tray state (Q-122,
// GET /game-day/internal/tray-state, this PC over 127.0.0.1 only): green
// ready, amber working, red needs you. While that route cannot answer the
// icon says the app's own state: starting or restarting is working; a route
// that failed three reads in a row, or an app that keeps ending, needs you.
//
// Q-124: Quit from the menu while a game is on (the last tray state said
// gameOn) asks "A game is on. Quit PiRaiders anyway?", No the default; No
// changes nothing. A second start's --quit and Windows signing out never ask.
//
// A watcher: an app that ends without Quit or Restart is started again
// after the courier's growing waits (1, 2, 5, 10, 30, 60 s), short again
// once it ran a minute; it never gives up.
//
// One per signed-in user. A second start asks the first and ends (exit 3):
// no argument opens Game Day; --at-sign-in and --no-browser only end;
// --restart and --quit restart or quit the first (exit 4 when none runs).
// Exit codes: 0 quit, 2 usage, 3 asked the running one, 4 none running,
// 5 not inside an extracted PiRaiders folder. It prints nothing.
// ADR: docs/adr/engine-update-now.md
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

internal static class TrayProgram
{
    internal const int Usage = 2, Asked = 3, NotRunning = 4, NotInFolder = 5;
    internal const string Name = "Local\\PiRaiders.Tray";

    [STAThread]
    private static int Main(string[] args)
    {
        string mode = args.Length == 0 ? "" : args[0];
        if (args.Length > 1 || (mode != "" && mode != "--at-sign-in" && mode != "--no-browser" && mode != "--quit" && mode != "--restart")) return Usage;
        bool created;
        Mutex mutex = new Mutex(true, Name, out created);
        bool owned = created;
        if (!owned)
        {
            // A tray that ended without releasing it left it abandoned: ours now.
            try { owned = mutex.WaitOne(0); }
            catch (AbandonedMutexException) { owned = true; }
        }
        if (!owned)
        {
            mutex.Dispose();
            if (mode == "--quit") return Signal("Quit") ? Asked : NotRunning;
            if (mode == "--restart") return Signal("Restart") ? Asked : NotRunning;
            if (mode == "") Signal("Open");
            return Asked;
        }
        try
        {
            if (mode == "--quit" || mode == "--restart") return NotRunning;
            TrayPaths paths = TrayPaths.FromExecutable(Application.ExecutablePath);
            if (paths == null) return NotInFolder;
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += delegate { };
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (TrayContext context = new TrayContext(paths, mode != "--no-browser"))
                Application.Run(context);
            return 0;
        }
        finally
        {
            mutex.ReleaseMutex();
            mutex.Dispose();
        }
    }

    // Sets the running tray's named event; it may still be making them.
    private static bool Signal(string name)
    {
        for (int attempt = 0; attempt < 50; attempt++)
        {
            try
            {
                using (EventWaitHandle handle = EventWaitHandle.OpenExisting(Name + "." + name))
                    return handle.Set();
            }
            catch (WaitHandleCannotBeOpenedException) { Thread.Sleep(100); }
            catch (UnauthorizedAccessException) { return false; }
        }
        return false;
    }
}

internal sealed class TrayPaths
{
    public string Root, App, Node, Entry, Config;

    // This program is <root>\app\build\windows\PiRaiders.Tray.exe.
    public static TrayPaths FromExecutable(string executable)
    {
        try
        {
            DirectoryInfo windows = new DirectoryInfo(Path.GetDirectoryName(Path.GetFullPath(executable)));
            DirectoryInfo build = windows.Parent, app = build == null ? null : build.Parent, root = app == null ? null : app.Parent;
            if (root == null || !Same(windows.Name, "windows") || !Same(build.Name, "build") || !Same(app.Name, "app")) return null;
            TrayPaths paths = new TrayPaths();
            paths.Root = root.FullName;
            paths.App = app.FullName;
            paths.Node = Path.Combine(paths.Root, "runtime", "node.exe");
            paths.Entry = Path.Combine(paths.App, "scripts", "piraiders-app.cjs");
            paths.Config = Path.Combine(paths.App, "config", "piraiders-app.json");
            if (!File.Exists(paths.Node) || !File.Exists(paths.Entry) || !File.Exists(paths.Config)) return null;
            return paths;
        }
        catch (Exception) { return null; }
    }

    private static bool Same(string a, string b) { return string.Equals(a, b, StringComparison.OrdinalIgnoreCase); }
}

// One start of the app.
internal sealed class Generation
{
    public Process Process;
    public IntPtr Job = IntPtr.Zero;
    public Stopwatch Ran = Stopwatch.StartNew();
    public string Url;
    public bool Stopping;
}

internal sealed class TrayContext : ApplicationContext
{
    // The courier's restart waits (src/core/watch.js there).
    private static readonly int[] Delays = new int[] { 1000, 2000, 5000, 10000, 30000, 60000 };
    private const int RanLongEnoughMs = 60000;
    private const int NeedsYouAfterQuickExits = 3;
    private const int StopWaitMs = 20000;
    private const int PollMs = 3000;
    private const string Ready = "ready", Working = "working", NeedsYou = "needs-you";
    private static readonly Regex Available = new Regex("\"event\":\"controller-available\"");
    private static readonly Regex UrlField = new Regex("\"url\":\"(http://127\\.0\\.0\\.1:[0-9]{1,5}/game-day)\"");
    private static readonly Regex StateField = new Regex("\"state\":\"(ready|working|needs-you)\"");
    private static readonly Regex GameOnField = new Regex("\"gameOn\":(true|false)[,}]");
    internal const string QuitQuestion = "A game is on. Quit PiRaiders anyway?";
    internal const string UpdateQuestion = "A game starts within 2 hours. Update PiRaiders now anyway?";
    private const int UpdateWaitMs = 30000;
    private static readonly Regex CodeField = new Regex("\"code\":\"([A-Z][A-Z0-9_]{2,63})\"");
    private static readonly Regex UpdateField = new Regex("\"update\":\\{\"line\":\"([^\"\\\\]{1,240})\",\"mode\":(?:\"([^\"\\\\]{1,60})\"|null)");
    private static readonly Regex OfferedField = new Regex("\"offered\":\"([0-9]{1,9}\\.[0-9]{1,9}\\.[0-9]{1,9})\"");

    private readonly TrayPaths paths;
    private readonly NotifyIcon notify = new NotifyIcon();
    private readonly ContextMenuStrip menu = new ContextMenuStrip();
    private readonly ToolStripMenuItem versionItem = new ToolStripMenuItem(), modeItem = new ToolStripMenuItem();
    private readonly ToolStripSeparator versionLine = new ToolStripSeparator();
    private readonly Control invoker = new Control();
    private readonly Icon readyIcon, workingIcon, needsYouIcon;
    private readonly System.Windows.Forms.Timer restartTimer = new System.Windows.Forms.Timer();
    private readonly System.Windows.Forms.Timer iconTimer = new System.Windows.Forms.Timer();
    private readonly ManualResetEvent closing = new ManualResetEvent(false);
    private readonly EventWaitHandle openEvent, restartEvent, quitEvent;
    private Generation current;
    private bool stopping, quitting, openWhenReady;
    private string openFragment = "";
    private int quickExits;
    private string shown;
    private volatile string pollUrl;
    private volatile string polled;
    private volatile int pollFailures;
    // The last answered tray state's gameOn; kept while the app cannot answer.
    private volatile bool gameOn;
    private volatile string updateLine, updateMode;
    private bool asking, updating;

    public TrayContext(TrayPaths paths, bool openBrowser)
    {
        this.paths = paths;
        invoker.CreateControl();
        readyIcon = MakeIcon(Color.FromArgb(46, 125, 50), Color.White);
        workingIcon = MakeIcon(Color.FromArgb(249, 168, 37), Color.Black);
        needsYouIcon = MakeIcon(Color.FromArgb(198, 40, 40), Color.White);
        versionItem.Enabled = false;
        modeItem.Enabled = false;
        menu.Items.Add(versionItem);
        menu.Items.Add(modeItem);
        menu.Items.Add(versionLine);
        ShowUpdate();
        menu.Items.Add("Open Game Day", null, delegate { Open(""); });
        menu.Items.Add("Diagnose", null, delegate { Open("#diagnostics-section"); });
        menu.Items.Add("Update now", null, delegate { UpdateNow(false); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("Restart", null, delegate { Restart(); });
        menu.Items.Add("Quit", null, delegate { AskQuit(); });
        notify.ContextMenuStrip = menu;
        notify.DoubleClick += delegate { Open(""); };
        Show(Working);
        notify.Visible = true;
        openEvent = new EventWaitHandle(false, EventResetMode.AutoReset, TrayProgram.Name + ".Open");
        restartEvent = new EventWaitHandle(false, EventResetMode.AutoReset, TrayProgram.Name + ".Restart");
        quitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, TrayProgram.Name + ".Quit");
        Background(Listen);
        Background(PollLoop);
        restartTimer.Tick += delegate { restartTimer.Stop(); Start(); };
        iconTimer.Interval = 1000;
        iconTimer.Tick += delegate { Show(State()); ShowUpdate(); };
        iconTimer.Start();
        Microsoft.Win32.SystemEvents.SessionEnding += delegate { Post(delegate { Quit(); }); };
        openWhenReady = openBrowser;
        Start();
    }

    private static void Background(ThreadStart work)
    {
        Thread thread = new Thread(work);
        thread.IsBackground = true;
        thread.Start();
    }

    private void Post(MethodInvoker work)
    {
        try { invoker.BeginInvoke(work); }
        catch (InvalidOperationException) { }
    }

    // A second start's asks, from the named events.
    private void Listen()
    {
        WaitHandle[] handles = new WaitHandle[] { closing, openEvent, restartEvent, quitEvent };
        while (true)
        {
            int which = WaitHandle.WaitAny(handles);
            if (which == 0) return;
            if (which == 1) Post(delegate { Open(""); });
            if (which == 2) Post(delegate { Restart(); });
            if (which == 3) Post(delegate { Quit(); });
        }
    }

    private void Start()
    {
        if (quitting || stopping || current != null) return;
        Generation g = new Generation();
        ProcessStartInfo info = new ProcessStartInfo(paths.Node,
            Quote(paths.Entry) + " " + Quote(paths.Config) + " " + "--no-browser" + " " + "--with-tray");
        info.WorkingDirectory = paths.App;
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardInput = true;
        info.RedirectStandardOutput = true;
        info.RedirectStandardError = true;
        info.StandardOutputEncoding = Encoding.UTF8;
        info.StandardErrorEncoding = Encoding.UTF8;
        Process process = new Process();
        process.StartInfo = info;
        process.EnableRaisingEvents = true;
        process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data != null) Line(g, e.Data); };
        process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { };
        process.Exited += delegate { Post(delegate { Ended(g); }); };
        g.Process = process;
        g.Job = Job.Create();
        current = g;
        try { process.Start(); }
        catch (Exception)
        {
            g.Process = null;
            process.Dispose();
            Ended(g);
            return;
        }
        // The app loads its modules and reads its files before it starts any
        // process of its own, so its children are made inside this job.
        Job.Assign(g.Job, process);
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
    }

    private static string Quote(string value) { return "\"" + value + "\""; }

    // The app's controller-available line names the Game Day address.
    private void Line(Generation g, string text)
    {
        if (!Available.IsMatch(text)) return;
        Match url = UrlField.Match(text);
        if (!url.Success) return;
        string value = url.Groups[1].Value;
        Post(delegate { Answered(g, value); });
    }

    private void Answered(Generation g, string url)
    {
        if (g != current || g.Stopping) return;
        g.Url = url;
        pollFailures = 0;
        polled = null;
        pollUrl = url;
        if (openWhenReady) { openWhenReady = false; Launch(url + openFragment); openFragment = ""; }
    }

    // The app ended without Quit or Restart: start it again after a wait.
    private void Ended(Generation g)
    {
        if (g.Stopping || g != current) return;
        current = null;
        pollUrl = null;
        Job.End(g.Job);
        g.Job = IntPtr.Zero;
        // One that never answered is a failed start, however long it took.
        bool quick = g.Url == null || g.Ran.ElapsedMilliseconds < RanLongEnoughMs;
        int n = quick ? Math.Min(quickExits, Delays.Length - 1) + 1 : 1;
        quickExits = quick ? n : 0;
        if (quitting) return;
        restartTimer.Interval = Delays[n - 1];
        restartTimer.Start();
    }

    // Closes the app's pipe, waits for it (bounded), ends whatever is left.
    private void Stop(MethodInvoker then)
    {
        restartTimer.Stop();
        Generation g = current;
        current = null;
        pollUrl = null;
        if (g == null || g.Process == null) { then(); return; }
        stopping = true;
        g.Stopping = true;
        Background(delegate
        {
            try { g.Process.StandardInput.Close(); } catch (Exception) { }
            try { g.Process.WaitForExit(StopWaitMs); } catch (Exception) { }
            Job.End(g.Job);
            try { g.Process.WaitForExit(5000); } catch (Exception) { }
            Post(delegate { stopping = false; if (quitting) Finish(); else then(); });
        });
    }

    private void Restart()
    {
        if (quitting || stopping) return;
        quickExits = 0;
        Stop(delegate { Start(); });
    }

    private void Quit()
    {
        if (quitting) return;
        quitting = true;
        openWhenReady = false;
        // A Restart under way finishes here instead of starting again.
        if (stopping) return;
        Stop(Finish);
    }

    // Q-124: the menu's Quit. While a game is on it asks first; anything but
    // Yes returns here, before anything stops: the app keeps running.
    private void AskQuit()
    {
        if (quitting || asking) return;
        if (gameOn)
        {
            asking = true;
            DialogResult answer;
            try { answer = Ask(QuitQuestion); }
            finally { asking = false; }
            if (answer != DialogResult.Yes) return;
        }
        Quit();
    }

    private void UpdateNow(bool confirmed)
    {
        if (quitting || stopping || asking || updating) return;
        Generation g = current;
        if (g == null || g.Url == null) { Tell(UpdateWords("APP_STARTING", null)); return; }
        string url = g.Url;
        updating = true;
        Background(delegate
        {
            string offered;
            string code = PressUpdate(url, confirmed, out offered);
            Post(delegate { updating = false; Updated(code, offered, confirmed); });
        });
    }

    private void Updated(string code, string offered, bool confirmed)
    {
        if (quitting) return;
        if (code == "UPDATE_ASK_GAME_SOON" && !confirmed)
        {
            if (asking) return;
            asking = true;
            DialogResult answer;
            try { answer = Ask(UpdateQuestion); }
            finally { asking = false; }
            if (answer == DialogResult.Yes) UpdateNow(true);
            return;
        }
        Tell(UpdateWords(code, offered));
    }

    internal static string UpdateWords(string code, string offered)
    {
        switch (code)
        {
            case null: return "PiRaiders did not answer. Try again in a minute.";
            case "UPDATE_INSTALLING": return "Updating to " + (offered ?? "the new version") + ". PiRaiders restarts by itself when it is ready.";
            case "APP_STARTING": return "PiRaiders is still starting. Try Update now again in a minute.";
            case "UPDATE_WAIT_GAME_ON": return "A game is on. PiRaiders updates after it ends.";
            case "UPDATE_NONE": return "No new version is waiting. PiRaiders is up to date.";
            case "UPDATE_NOW_WAITING": return "Still checking the update. Press Update now again in a minute to see where it is.";
            case "UPDATE_WAIT_ON_OUTPUT": return "Something is on the output. Press Update now again once it ends.";
            case "UPDATE_WAIT_LOADING": return "Media is loading. Press Update now again once it finishes.";
            case "UPDATE_WAIT_COPYING": return "A media file is being copied. Press Update now again once it finishes.";
            case "UPDATE_WAIT_COURIER_PASS": return "The courier is copying files. Press Update now again once it finishes.";
            case "UPDATE_RESTARTING": return "PiRaiders is already restarting into the new version.";
            case "UPDATE_GOING_BACK": return "PiRaiders is going back to the version it ran before. It restarts by itself.";
            case "UPDATE_NOT_RUNNING": return "Updates are not running on this PC.";
            default: return "No update now (" + code + ").";
        }
    }

    private void Tell(string words)
    {
        try { notify.ShowBalloonTip(8000, "PiRaiders", words, ToolTipIcon.Info); }
        catch (Exception) { }
    }

    private static string PressUpdate(string url, bool confirmed, out string offered)
    {
        offered = null;
        try
        {
            Uri address = new Uri(url);
            string origin = "http://127.0.0.1:" + address.Port;
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(origin + "/game-day/internal/update-now");
            request.Proxy = null;
            request.Method = "POST";
            request.ContentType = "application/json";
            request.Accept = "application/json";
            request.Headers["Origin"] = origin;
            request.AllowAutoRedirect = false;
            request.KeepAlive = false;
            request.Timeout = UpdateWaitMs;
            request.ReadWriteTimeout = UpdateWaitMs;
            byte[] body = Encoding.UTF8.GetBytes(confirmed ? "{\"confirmed\":true}" : "{\"confirmed\":false}");
            request.ContentLength = body.Length;
            using (Stream stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse()) return ReadCode(response, out offered);
        }
        catch (WebException error)
        {
            HttpWebResponse response = error.Response as HttpWebResponse;
            if (response == null) return null;
            using (response) return ReadCode(response, out offered);
        }
        catch (Exception) { return null; }
    }

    private static string ReadCode(HttpWebResponse response, out string offered)
    {
        offered = null;
        using (Stream stream = response.GetResponseStream())
        {
            byte[] buffer = new byte[4096];
            int size = 0, read;
            while (size < buffer.Length && (read = stream.Read(buffer, size, buffer.Length - size)) > 0) size += read;
            if (size >= buffer.Length) return null;
            string body = Encoding.UTF8.GetString(buffer, 0, size);
            Match code = CodeField.Match(body);
            if (!code.Success) return null;
            Match version = OfferedField.Match(body);
            if (version.Success) offered = version.Groups[1].Value;
            return code.Groups[1].Value;
        }
    }

    // A question in front of other windows (the tray has none of its own):
    // an owner off screen, shown only while the question is.
    private static DialogResult Ask(string question)
    {
        using (Form owner = new Form())
        {
            owner.FormBorderStyle = FormBorderStyle.None;
            owner.ShowInTaskbar = false;
            owner.StartPosition = FormStartPosition.Manual;
            owner.Location = new Point(-32000, -32000);
            owner.Size = new Size(1, 1);
            owner.TopMost = true;
            owner.Show();
            owner.Activate();
            return MessageBox.Show(owner, question, "PiRaiders", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
        }
    }

    private void Finish()
    {
        notify.Visible = false;
        ExitThread();
    }

    private void Open(string fragment)
    {
        if (quitting) return;
        if (current != null && current.Url != null && !stopping) { Launch(current.Url + fragment); return; }
        openWhenReady = true;
        openFragment = fragment;
    }

    private static void Launch(string url)
    {
        try
        {
            ProcessStartInfo info = new ProcessStartInfo(url);
            info.UseShellExecute = true;
            Process.Start(info);
        }
        catch (Exception) { }
    }

    private string State()
    {
        if (stopping || current == null) return quickExits >= NeedsYouAfterQuickExits && !stopping ? NeedsYou : Working;
        if (current.Url == null) return quickExits >= NeedsYouAfterQuickExits ? NeedsYou : Working;
        if (pollFailures >= 3) return NeedsYou;
        string value = polled;
        return value == null ? Working : value;
    }

    private void Show(string state)
    {
        if (state == shown) return;
        shown = state;
        notify.Icon = state == Ready ? readyIcon : state == NeedsYou ? needsYouIcon : workingIcon;
        notify.Text = state == Ready ? "PiRaiders: ready" : state == NeedsYou ? "PiRaiders: needs you" : "PiRaiders: working";
    }

    private void ShowUpdate()
    {
        string line = pollFailures >= 3 ? null : updateLine;
        string mode = line == null ? null : updateMode;
        versionItem.Text = line ?? "";
        versionItem.Visible = line != null;
        modeItem.Text = mode ?? "";
        modeItem.Visible = mode != null;
        versionLine.Visible = line != null;
    }

    private void PollLoop()
    {
        while (!closing.WaitOne(PollMs))
        {
            string url = pollUrl;
            if (url == null) continue;
            bool on;
            string line, mode;
            string state = Poll(url, out on, out line, out mode);
            if (url != pollUrl) continue;
            if (state == null) pollFailures = pollFailures + 1;
            else { polled = state; gameOn = on; updateLine = line; updateMode = mode; pollFailures = 0; }
        }
    }

    // GET the tray state from this PC's app; null when it cannot answer.
    // gameOn: whether that answer said a game is on.
    private static string Poll(string url, out bool gameOn, out string line, out string mode)
    {
        gameOn = false;
        line = null;
        mode = null;
        try
        {
            Uri address = new Uri(url);
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + address.Port + "/game-day/internal/tray-state");
            request.Proxy = null;
            request.Method = "GET";
            request.Accept = "application/json";
            request.AllowAutoRedirect = false;
            request.KeepAlive = false;
            request.Timeout = 2500;
            request.ReadWriteTimeout = 2500;
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            {
                if (response.StatusCode != HttpStatusCode.OK) return null;
                using (Stream stream = response.GetResponseStream())
                {
                    byte[] buffer = new byte[4096];
                    int size = 0, read;
                    while (size < buffer.Length && (read = stream.Read(buffer, size, buffer.Length - size)) > 0) size += read;
                    if (size >= buffer.Length) return null;
                    string body = Encoding.UTF8.GetString(buffer, 0, size);
                    if (body.IndexOf("\"ok\":true", StringComparison.Ordinal) < 0) return null;
                    Match state = StateField.Match(body);
                    Match on = GameOnField.Match(body);
                    if (!state.Success || !on.Success) return null;
                    gameOn = on.Groups[1].Value == "true";
                    Match update = UpdateField.Match(body);
                    if (update.Success)
                    {
                        line = update.Groups[1].Value;
                        mode = update.Groups[2].Success ? update.Groups[2].Value : null;
                    }
                    return state.Groups[1].Value;
                }
            }
        }
        catch (Exception) { return null; }
    }

    // A round PiRaiders mark: the state's colour with a P on it.
    private static Icon MakeIcon(Color fill, Color letter)
    {
        using (Bitmap bitmap = new Bitmap(32, 32))
        {
            using (Graphics graphics = Graphics.FromImage(bitmap))
            using (SolidBrush brush = new SolidBrush(fill))
            using (SolidBrush text = new SolidBrush(letter))
            using (Font font = new Font(FontFamily.GenericSansSerif, 20f, FontStyle.Bold, GraphicsUnit.Pixel))
            using (StringFormat format = new StringFormat())
            {
                graphics.SmoothingMode = SmoothingMode.AntiAlias;
                graphics.Clear(Color.Transparent);
                graphics.FillEllipse(brush, 1, 1, 30, 30);
                format.Alignment = StringAlignment.Center;
                format.LineAlignment = StringAlignment.Center;
                graphics.DrawString("P", font, text, new RectangleF(0, 1, 32, 32), format);
            }
            IntPtr handle = bitmap.GetHicon();
            try
            {
                using (Icon icon = Icon.FromHandle(handle)) return (Icon)icon.Clone();
            }
            finally { DestroyIcon(handle); }
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            closing.Set();
            iconTimer.Dispose();
            restartTimer.Dispose();
            notify.Dispose();
            menu.Dispose();
            readyIcon.Dispose();
            workingIcon.Dispose();
            needsYouIcon.Dispose();
            invoker.Dispose();
        }
        base.Dispose(disposing);
    }

    [DllImport("user32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool DestroyIcon(IntPtr icon);
}

// The app's kill-on-close job: ending it (or this program) ends every
// process the app started that is still running.
internal static class Job
{
    private const uint KillOnJobClose = 0x00002000;
    private const int ExtendedLimitInformation = 9;

    public static IntPtr Create()
    {
        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        if (job == IntPtr.Zero) return IntPtr.Zero;
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        limits.BasicLimitInformation.LimitFlags = KillOnJobClose;
        int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr block = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(limits, block, false);
            if (!SetInformationJobObject(job, ExtendedLimitInformation, block, (uint)size)) { CloseHandle(job); return IntPtr.Zero; }
        }
        finally { Marshal.FreeHGlobal(block); }
        return job;
    }

    public static void Assign(IntPtr job, Process process)
    {
        if (job == IntPtr.Zero) return;
        try { AssignProcessToJobObject(job, process.Handle); } catch (Exception) { }
    }

    public static void End(IntPtr job)
    {
        if (job == IntPtr.Zero) return;
        TerminateJobObject(job, 1);
        CloseHandle(job);
    }

    [StructLayout(LayoutKind.Sequential)] private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit;
        public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)] private struct IO_COUNTERS
    { public ulong ReadOperationCount; public ulong WriteOperationCount; public ulong OtherOperationCount; public ulong ReadTransferCount; public ulong WriteTransferCount; public ulong OtherTransferCount; }
    [StructLayout(LayoutKind.Sequential)] private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)] private static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool SetInformationJobObject(IntPtr job, int informationClass, IntPtr data, uint length);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool CloseHandle(IntPtr handle);
}
