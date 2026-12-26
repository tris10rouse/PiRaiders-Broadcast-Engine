// What each output is really sending, as small JPEG pictures for Game Day.
// A receiver of NDI's own preview stream, in a process of its own: whatever
// happens here, the output's sender goes on. Design: docs/adr/live-pictures.md
// The declarations of the NDI library come from its makers' headers; their notice travels in the program itself.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

[assembly: AssemblyMetadata("Notice for the declarations of the NDI library",
    "Copyright (C) 2023-2024 Vizrt NDI AB. All rights reserved. Permission is hereby granted, free of charge, to any person " +
    "obtaining a copy of this software and associated documentation files (the \"Software\"), to deal in the Software without " +
    "restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, " +
    "and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the " +
    "following conditions: The above copyright notice and this permission notice shall be included in all copies or " +
    "substantial portions of the Software. THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR " +
    "IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND " +
    "NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, " +
    "WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE " +
    "OR OTHER DEALINGS IN THE SOFTWARE.")]

// PiRaiders.LivePictures.exe <Processing.NDI.Lib.x64.dll> <name of output 1> <2> <3>
// Writes packets to its output: "PRLP", the output's number (1 byte), the size
// (4 bytes, little endian), a JPEG. It ends when its input does.
internal static class LivePictures
{
    private const int Video = 1, Failed = 4;
    private const uint Bgra = 0x41524742, Bgrx = 0x58524742;
    // A picture at most this often from each output; the sender's other frames are let go.
    private const int EveryMs = 90, SilentMs = 3000, LookMs = 250, WaitMs = 500;
    private const int MaxBytes = 1048576;
    private const long Quality = 70;
    private static readonly Stopwatch Clock = Stopwatch.StartNew();
    private static readonly object Sources = new object(), Out = new object();
    private static IntPtr Library, Finder;
    private static readonly string HostName = Dns.GetHostName();
    private static Stream Output;
    private static ImageCodecInfo Jpeg;

    [StructLayout(LayoutKind.Sequential)]
    private struct Source { internal IntPtr Name, Url; }
    [StructLayout(LayoutKind.Sequential)]
    private struct FindCreate
    {
        [MarshalAs(UnmanagedType.I1)] internal bool ShowLocal;
        internal IntPtr Groups, ExtraIps;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct RecvCreate
    {
        internal Source Source;
        internal int ColorFormat, Bandwidth;
        [MarshalAs(UnmanagedType.I1)] internal bool AllowFields;
        internal IntPtr ReceiverName;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct VideoFrame
    {
        internal int Width, Height;
        internal uint FourCC;
        internal int FrameN, FrameD;
        internal float Aspect;
        internal int FrameFormat;
        internal long Timecode;
        internal IntPtr Data;
        internal int Stride;
        internal IntPtr Metadata;
        internal long Timestamp;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadLibraryEx(string filename, IntPtr file, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Ansi, ExactSpelling = true, SetLastError = true)]
    private static extern IntPtr GetProcAddress(IntPtr module, string name);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    [return: MarshalAs(UnmanagedType.I1)] private delegate bool BoolVoid();
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate IntPtr FindNew(ref FindCreate settings);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate IntPtr FindSources(IntPtr instance, out uint count);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate IntPtr RecvNew(ref RecvCreate settings);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void Destroy(IntPtr instance);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate int Capture(IntPtr instance, ref VideoFrame video, IntPtr audio, IntPtr metadata, uint milliseconds);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void FreeVideo(IntPtr instance, ref VideoFrame video);

    private static FindSources GetSources;
    private static RecvNew CreateReceiver;
    private static Destroy DestroyReceiver;
    private static Capture CaptureVideo;
    private static FreeVideo ReleaseVideo;

    // At once, also while a call into the NDI library does not come back.
    private static void End() { Process.GetCurrentProcess().Kill(); }
    private static void Require(bool value) { if (!value) throw new InvalidOperationException(); }
    private static T Symbol<T>(string name) where T : class
    {
        IntPtr address = GetProcAddress(Library, name);
        Require(address != IntPtr.Zero);
        return Marshal.GetDelegateForFunctionPointer(address, typeof(T)) as T;
    }
    private static IntPtr AllocateUtf8(string value)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(value + "\0");
        IntPtr result = Marshal.AllocHGlobal(bytes.Length); Marshal.Copy(bytes, 0, result, bytes.Length); return result;
    }
    private static string ReadUtf8(IntPtr value)
    {
        int length = 0;
        while (value != IntPtr.Zero && length < 4096 && Marshal.ReadByte(value, length) != 0) length++;
        byte[] bytes = new byte[length]; if (length > 0) Marshal.Copy(value, bytes, 0, length);
        return Encoding.UTF8.GetString(bytes);
    }
    private static bool IsHere(string full, string machine, string name)
    {
        string prefix = machine + " (";
        return full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) &&
            String.Equals(full.Substring(prefix.Length), name + ")", StringComparison.Ordinal);
    }
    // Only this PC's own sender of that exact name: "<this PC> (<name>)". Windows also has a name for the PC that is cut
    // off at 15 letters, so both are tried.
    private static string Find(string name)
    {
        string found = null;
        lock (Sources)
        {
            uint count; IntPtr list = GetSources(Finder, out count);
            for (uint i = 0; list != IntPtr.Zero && i < count && i < 10000; i++)
            {
                Source source = (Source)Marshal.PtrToStructure(IntPtr.Add(list, checked((int)i * 16)), typeof(Source));
                string full = ReadUtf8(source.Name);
                if (IsHere(full, Environment.MachineName, name) || IsHere(full, HostName, name)) { if (found != null) return null; found = full; }
            }
        }
        return found;
    }
    private static void Write(int number, VideoFrame frame)
    {
        Require((frame.FourCC == Bgra || frame.FourCC == Bgrx) && frame.Data != IntPtr.Zero && frame.Width >= 16 && frame.Width <= 1920 &&
            frame.Height >= 16 && frame.Height <= 1920 && frame.Stride >= frame.Width * 4);
        byte[] packet;
        using (MemoryStream stream = new MemoryStream(65536))
        using (EncoderParameters settings = new EncoderParameters(1))
        // Its pixels are read where they are. The see-through part is left out, as a display does: over black.
        using (Bitmap bitmap = new Bitmap(frame.Width, frame.Height, frame.Stride, PixelFormat.Format32bppRgb, frame.Data))
        {
            stream.Write(new byte[] { 80, 82, 76, 80, (byte)number, 0, 0, 0, 0 }, 0, 9);
            settings.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, Quality);
            bitmap.Save(stream, Jpeg, settings);
            packet = stream.ToArray();
        }
        int size = packet.Length - 9; Require(size > 0 && size <= MaxBytes);
        for (int i = 0; i < 4; i++) packet[5 + i] = (byte)(size >> (8 * i));
        // A reader that does not read holds up this program only: NDI drops what a slow receiver does not take.
        lock (Out) { Output.Write(packet, 0, packet.Length); Output.Flush(); }
    }
    private static void Watch(int number, string name)
    {
        IntPtr receiverName = AllocateUtf8("PiRaiders Game Day " + number);
        while (true)
        {
            string found = Find(name);
            if (found == null) { Thread.Sleep(LookMs); continue; }
            IntPtr sourceName = AllocateUtf8(found);
            // Bandwidth 0 is NDI's preview stream: the sender makes it only while someone asks for it.
            RecvCreate settings = new RecvCreate { Source = new Source { Name = sourceName, Url = IntPtr.Zero }, ColorFormat = 0, Bandwidth = 0, AllowFields = false, ReceiverName = receiverName };
            IntPtr receiver = CreateReceiver(ref settings); Require(receiver != IntPtr.Zero);
            long heard = Clock.ElapsedMilliseconds, next = 0;
            while (Clock.ElapsedMilliseconds - heard < SilentMs)
            {
                VideoFrame frame = new VideoFrame();
                int type = CaptureVideo(receiver, ref frame, IntPtr.Zero, IntPtr.Zero, WaitMs);
                if (type == Failed) break;
                if (type != Video) continue;
                try
                {
                    heard = Clock.ElapsedMilliseconds;
                    if (heard < next) continue;
                    next = heard + EveryMs; Write(number, frame);
                }
                finally { ReleaseVideo(receiver, ref frame); }
            }
            DestroyReceiver(receiver); Marshal.FreeHGlobal(sourceName); Thread.Sleep(LookMs);
        }
    }
    private static void Start(ThreadStart work)
    {
        Thread thread = new Thread(delegate () { try { work(); } catch { } End(); });
        thread.IsBackground = true; thread.Start();
    }
    private static int Main(string[] args)
    {
        try
        {
            Require(IntPtr.Size == 8 && args.Length == 4 && Path.IsPathRooted(args[0]) &&
                String.Equals(Path.GetFileName(args[0]), "Processing.NDI.Lib.x64.dll", StringComparison.OrdinalIgnoreCase));
            Require(Marshal.SizeOf(typeof(Source)) == 16 && Marshal.SizeOf(typeof(FindCreate)) == 24 && Marshal.SizeOf(typeof(RecvCreate)) == 40 && Marshal.SizeOf(typeof(VideoFrame)) == 72);
            // The outputs come first for the processor too.
            Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.BelowNormal;
            Stream input = Console.OpenStandardInput(); Output = Console.OpenStandardOutput();
            Start(delegate () { byte[] unused = new byte[64]; while (input.Read(unused, 0, 64) > 0) { } });
            foreach (ImageCodecInfo codec in ImageCodecInfo.GetImageEncoders()) if (codec.FormatID == ImageFormat.Jpeg.Guid) Jpeg = codec;
            Require(Jpeg != null);
            Library = LoadLibraryEx(args[0], IntPtr.Zero, 0x1100); Require(Library != IntPtr.Zero);
            Require(Symbol<BoolVoid>("NDIlib_is_supported_CPU")()); Require(Symbol<BoolVoid>("NDIlib_initialize")());
            GetSources = Symbol<FindSources>("NDIlib_find_get_current_sources");
            CreateReceiver = Symbol<RecvNew>("NDIlib_recv_create_v3");
            DestroyReceiver = Symbol<Destroy>("NDIlib_recv_destroy");
            CaptureVideo = Symbol<Capture>("NDIlib_recv_capture_v3");
            ReleaseVideo = Symbol<FreeVideo>("NDIlib_recv_free_video_v2");
            FindCreate local = new FindCreate { ShowLocal = true };
            Finder = Symbol<FindNew>("NDIlib_find_create_v2")(ref local); Require(Finder != IntPtr.Zero);
            for (int n = 1; n <= 3; n++) { int number = n; string name = args[n]; Start(delegate () { Watch(number, name); }); }
            Thread.Sleep(Timeout.Infinite);
        }
        catch { }
        End(); return 1;
    }
}
