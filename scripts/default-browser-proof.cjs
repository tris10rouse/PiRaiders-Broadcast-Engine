'use strict';
// 5d-3: the application opens Game Day in the system's default browser, for the
// Windows exchange activation proof. The application started without
// --no-browser hands its /game-day URL to the default handler
// (rundll32 url.dll,FileProtocolHandler, scripts/piraiders-app.cjs); the proof
// then finds the new browser process whose command line holds that exact
// loopback URL, closes the browser itself, and only then closes the
// application, which must still leave nothing it owns.
//
// Command lines are matched inside the PowerShell query and never printed or
// kept: the query answers only a yes/no per process. Only the browser's image
// name (for example msedge.exe) is kept. Disposable hosted Windows CI tooling;
// never shipped in the application ZIP. No stadium PC or hardware claim.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { processTable, descendants, observeTree } = require('./windows-process-evidence.cjs');

// The URL arrives in an environment variable, never in the command text. A
// match is the URL as a whole word: start or a space or quote before it, the
// end or a space or quote after it (so /game-day/api/... is not a match). The
// query holds no double quote (\x22 in the pattern): its text passes through
// Windows command-line quoting unchanged.
const BROWSER_QUERY = "$ErrorActionPreference='Stop'; $url = $env:PIRAIDERS_PROOF_BROWSER_URL; if ([string]::IsNullOrEmpty($url)) { exit 3 }; " +
  "$pattern = '(^|[\\s\\x22])' + [regex]::Escape($url) + '($|[\\s\\x22])'; " +
  "$rows = @(Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object { [pscustomobject]@{ ProcessId = $_.ProcessId; ParentProcessId = $_.ParentProcessId; ExecutablePath = $_.ExecutablePath; " +
  "CreationUtcTicks = $(if ($null -eq $_.CreationDate) { $null } else { $_.CreationDate.ToUniversalTime().Ticks.ToString([System.Globalization.CultureInfo]::InvariantCulture) }); " +
  "HasUrl = ($null -ne $_.CommandLine -and [regex]::IsMatch($_.CommandLine, $pattern)) } }); " +
  "$json = ConvertTo-Json -Compress -InputObject $rows; $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($json); $stream = [Console]::OpenStandardOutput(); $stream.Write($bytes,0,$bytes.Length); $stream.Flush()";

const TICKS = /^[1-9][0-9]{0,18}$/;
const LOOPBACK_GAME_DAY = /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/game-day$/;
function checkURL(url) { if (typeof url !== 'string' || !LOOPBACK_GAME_DAY.test(url)) throw Error('BROWSER_URL_INVALID'); return url; }
// The query's pattern, in JavaScript's spelling (for the Linux tests).
function urlPattern(url) { return '(^|[\\s\\x22])' + checkURL(url).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + '($|[\\s\\x22])'; }

function processKeys(rows) {
  if (!Array.isArray(rows)) throw Error('BROWSER_TABLE_INVALID');
  return new Set(rows.map(row => row.ProcessId + ':' + row.CreationUtcTicks));
}
// The browser: processes the snapshot did not hold whose command line holds the URL.
function browserRoots(rows, before) {
  if (!Array.isArray(rows) || !(before instanceof Set)) throw Error('BROWSER_TABLE_INVALID');
  // A root must carry its image and creation time: the close is checked against them.
  return rows.filter(row => row && row.HasUrl === true && typeof row.ExecutablePath === 'string' && row.ExecutablePath !== '' &&
    typeof row.CreationUtcTicks === 'string' && /^[1-9][0-9]{0,18}$/.test(row.CreationUtcTicks) && !before.has(row.ProcessId + ':' + row.CreationUtcTicks));
}
function browserTable(url, { run = execFileSync } = {}) {
  const raw = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', BROWSER_QUERY], { encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, PIRAIDERS_PROOF_BROWSER_URL: checkURL(url) } });
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows)) throw Error('BROWSER_TABLE_INVALID');
  return rows;
}
// Every process of the browser: the matched roots, what they started, and any
// other process of the same image started after the snapshot.
function browserTree(rows, roots, before) {
  const found = new Map();
  const add = row => { const key = row.ProcessId + ':' + row.CreationUtcTicks; if (!found.has(key)) found.set(key, row); };
  // A tree that cannot be read whole still keeps its root, so the root is always closed.
  const under = row => { try { return descendants(rows, row.ProcessId); } catch { return [row]; } };
  for (const root of roots) for (const row of under(root)) add(row);
  const images = new Set(roots.map(row => String(row.ExecutablePath).toLowerCase()));
  for (const row of browserRoots(rows.map(row => row && ({ ...row, HasUrl: true })), before)) if (images.has(row.ExecutablePath.toLowerCase())) {
    for (const child of under(row)) add(child);
  }
  return [...found.values()];
}
// The proof closes the browser it found (whole tree, forced), then waits until
// none of it runs. A taskkill that fails because the process already went is fine.
// Over the bound (Q-034) the error carries the time waited and the tree's last
// counts (fixed numbers only), so the failure line says what stayed.
// Q-034 (recurred 2026-12-12): the tree is read once, before the kill, so a browser
// process started after that read (or left without its parent by the kill) was never
// closed and kept the console host's job waiting. Given the snapshot and the browser's
// image, every read also closes any process of that image started after the snapshot
// that is not tracked yet, and the close ends only when none is left. `lateFound`
// counts them (a number only); `unreadableLate` (failure detail only) counts the last
// read's rows that may be such a process but whose path or start time could not be read.
async function closeBrowser(tree, { until, kill = pid => execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 15000, windowsHide: true }), table = processTable, boundMs = 15000, now = () => performance.now(), before = null, image = null } = {}) {
  // Without both (a cleanup before the image was known) the close still takes what it tracks.
  const wanted = before instanceof Set && typeof image === 'string' && image !== '' ? image.toLowerCase() : null;
  const tracked = [...tree], keys = new Set(tracked.map(row => row.ProcessId + ':' + row.CreationUtcTicks));
  for (const row of tracked) { try { kill(row.ProcessId); } catch { /* checked below */ } }
  let counts = null, lateFound = 0, unreadableLate = 0;
  const started = now();
  try {
    await until(() => {
      const rows = table();
      let late = 0;
      unreadableLate = 0;
      if (wanted) for (const row of rows) {
        if (!row) continue;
        const exe = typeof row.ExecutablePath === 'string' ? row.ExecutablePath.toLowerCase() : null;
        const ticks = typeof row.CreationUtcTicks === 'string' && TICKS.test(row.CreationUtcTicks) ? row.CreationUtcTicks : null;
        // A row that may be a late browser process but cannot be read is not killed
        // (the kill is never widened), only counted for the failure line.
        if (exe === wanted && ticks === null) { unreadableLate++; continue; }
        if (exe === null && ticks !== null && !before.has(row.ProcessId + ':' + ticks) && !keys.has(row.ProcessId + ':' + ticks)) { unreadableLate++; continue; }
        if (exe !== wanted || ticks === null) continue;
        const key = row.ProcessId + ':' + row.CreationUtcTicks;
        if (before.has(key) || keys.has(key)) continue;
        keys.add(key); tracked.push(row); late++; lateFound++;
        try { kill(row.ProcessId); } catch { /* checked on the next read */ }
      }
      counts = observeTree(rows, tracked);
      return late === 0 && counts.surviving === 0 && counts.unknown === 0;
    }, 'BROWSER_SURVIVED_CLOSE', boundMs);
  } catch (error) {
    // Unreadable or contradictory evidence still fails at once, with its own code.
    const failure = error instanceof Error ? error : Error('BROWSER_SURVIVED_CLOSE');
    failure.closeWait = Object.freeze({ step: 'browser', waitedMs: Math.max(0, Math.round(now() - started)), boundMs, lateFound, unreadableLate,
      tree: counts && Object.freeze({ tracked: counts.tracked, surviving: counts.surviving, gone: counts.gone, unknown: counts.unknown }) });
    throw failure;
  }
  return Object.freeze({ ...counts, lateFound });
}
// Q-034: after a close, how many processes of the browser's image that started
// after the snapshot still run (and how many rows could not be read). Counts only.
function browserLeftovers(rows, image, before) {
  if (!Array.isArray(rows) || typeof image !== 'string' || image === '' || !(before instanceof Set)) throw Error('BROWSER_TABLE_INVALID');
  const wanted = image.toLowerCase();
  let running = 0, unreadable = 0;
  for (const row of rows) {
    if (!row || typeof row.ExecutablePath !== 'string' || row.ExecutablePath.toLowerCase() !== wanted) continue;
    if (typeof row.CreationUtcTicks !== 'string' || !/^[1-9][0-9]{0,18}$/.test(row.CreationUtcTicks)) { unreadable++; continue; }
    if (!before.has(row.ProcessId + ':' + row.CreationUtcTicks)) running++;
  }
  return { running, unreadable };
}
const IMAGE_NAME = /^[a-z0-9_.-]{1,64}\.exe$/;
// Q-034 (recurred 2026-11-30): the host still waited for its job while the app,
// its tracked tree and every new browser-image process were gone. Name what else
// started after the snapshot and still runs: image names only (never a path, a
// command line or an ID), grouped, each with counts of how many sit under the
// console host, have lost their parent, and live in the browser's own folder.
// The proof's own helpers (its queries, the receiver, its test browser) are left
// out: they descend from the proof but not from the console host.
const LEFT_IMAGES_SHOWN = 12;
function chainReaches(byPid, row, pid) {
  for (let current = row, steps = 0; current && steps < 64; steps++) {
    if (current.ProcessId === pid) return true;
    const parent = byPid.get(current.ParentProcessId);
    if (!parent || parent === current) return false;
    // A parent younger than its child is a reused ID, not this process's parent.
    if (TICKS.test(String(parent.CreationUtcTicks)) && TICKS.test(String(current.CreationUtcTicks)) && BigInt(parent.CreationUtcTicks) > BigInt(current.CreationUtcTicks)) return false;
    current = parent;
  }
  return false;
}
function newProcessesLeft(rows, { before, known = [], image, ownPid, hostPid } = {}) {
  if (!Array.isArray(rows) || !(before instanceof Set) || !Array.isArray(known) || typeof image !== 'string' || image === '' ||
    !Number.isSafeInteger(ownPid) || ownPid <= 0 || !Number.isSafeInteger(hostPid) || hostPid <= 0) throw Error('BROWSER_TABLE_INVALID');
  const byPid = new Map();
  for (const row of rows) if (row && Number.isSafeInteger(row.ProcessId) && !byPid.has(row.ProcessId)) byPid.set(row.ProcessId, row);
  const knownKeys = new Set(known.filter(Boolean).map(row => row.ProcessId + ':' + row.CreationUtcTicks));
  const wanted = image.toLowerCase(), folder = path.win32.dirname(wanted) + '\\';
  const groups = new Map();
  let unreadable = 0;
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.ProcessId)) { unreadable++; continue; }
    if (!TICKS.test(String(row.CreationUtcTicks)) || typeof row.CreationUtcTicks !== 'string') { unreadable++; continue; }
    const key = row.ProcessId + ':' + row.CreationUtcTicks;
    // The console host itself is not in its job.
    if (before.has(key) || knownKeys.has(key) || row.ProcessId === hostPid) continue;
    const file = typeof row.ExecutablePath === 'string' ? row.ExecutablePath.toLowerCase() : '';
    if (file === wanted) continue; // counted by browserLeftovers
    const underHost = chainReaches(byPid, row, hostPid);
    if (!underHost && chainReaches(byPid, row, ownPid)) continue;
    const base = file ? path.win32.basename(file) : '';
    const name = IMAGE_NAME.test(base) ? base : 'unnamed';
    const parent = byPid.get(row.ParentProcessId);
    const parentGone = !parent || (TICKS.test(String(parent.CreationUtcTicks)) && BigInt(parent.CreationUtcTicks) > BigInt(row.CreationUtcTicks));
    const group = groups.get(name) || { image: name, running: 0, underHost: 0, parentGone: 0, browserFolder: 0 };
    group.running++; if (underHost) group.underHost++; if (parentGone) group.parentGone++; if (file && file.startsWith(folder)) group.browserFolder++;
    groups.set(name, group);
  }
  const sorted = [...groups.values()].sort((a, b) => b.underHost - a.underHost || b.browserFolder - a.browserFolder || b.running - a.running || (a.image < b.image ? -1 : a.image > b.image ? 1 : 0));
  return Object.freeze({ images: Object.freeze(sorted.slice(0, LEFT_IMAGES_SHOWN).map(group => Object.freeze(group))), moreImages: Math.max(0, sorted.length - LEFT_IMAGES_SHOWN), unreadable });
}
function browserRecord({ appReportedOpened, image, roots, tracked, closeMs, lateFound = 0 }) {
  if (appReportedOpened !== true) throw Error('APP_DID_NOT_REPORT_BROWSER_OPENED');
  if (!Number.isInteger(roots) || roots < 1 || !Number.isInteger(tracked) || tracked < roots) throw Error('BROWSER_PROCESS_NOT_SEEN');
  const name = typeof image === 'string' ? path.win32.basename(image).toLowerCase() : '';
  if (!IMAGE_NAME.test(name)) throw Error('BROWSER_IMAGE_INVALID');
  if (!Number.isFinite(closeMs) || closeMs < 0) throw Error('BROWSER_CLOSE_TIME_INVALID');
  if (!Number.isInteger(lateFound) || lateFound < 0) throw Error('BROWSER_LATE_COUNT_INVALID');
  return { opener: 'rundll32 url.dll,FileProtocolHandler', appReportedOpened: true, browserImage: name, urlInCommandLine: true, browserRoots: roots,
    browserProcessesTracked: tracked, closedByProofMs: Math.round(closeMs), browserProcessesClosedLate: lateFound, everyBrowserProcessGone: true };
}

module.exports = { BROWSER_QUERY, urlPattern, processKeys, browserRoots, browserTable, browserTree, closeBrowser, browserLeftovers, newProcessesLeft, browserRecord };
