'use strict';
// ADR: docs/adr/windows-firewall.md
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { canonicalAddress } = require('./rosstalk-protocol.cjs');
const { defaultAsk } = require('./vc-runtime.cjs');

const GROUP = 'PiRaiders Broadcast Engine';
const PREFIX = 'PiRaiders-Engine-';
// The folders an update may be unpacked into (engine-update-look.cjs). Fixed, so that one approval covers every later update.
const SLOTS = Object.freeze([PREFIX + 'A', PREFIX + 'B', PREFIX + 'C']);
const HOMES_MAX = 4;
const NODE = 'runtime\\node.exe';
const CASPAR = Object.freeze(['runtime\\caspar\\casparcg.exe', 'runtime-software\\caspar\\casparcg.exe']);
const LIVE = 'app\\build\\windows\\PiRaiders.LivePictures.exe';
const NDI_PORTS = Object.freeze(['5960-6959', '7960-8959']);
const NDI_FIND_PORT = '5353';
const STATES = Object.freeze(['ready', 'missing', 'changed', 'blocked', 'shut', 'managed', 'off', 'unknown']);
const CHANGES = Object.freeze(['not-asked', 'unchanged', 'added', 'removed', 'declined', 'failed']);
const PROMPT = 'Let PiRaiders through Windows Firewall? Windows asks once for an administrator, and not again after updates. (Y/N) ';
const LINES = Object.freeze({
  added: 'Windows Firewall: PiRaiders is allowed, and stays allowed after updates.',
  removed: 'Windows Firewall: the rules for PiRaiders were removed.',
  declined: 'FIREWALL_DECLINED: Windows Firewall was not changed, because the administrator question was not answered with Yes. Windows may ask about Node.js and CasparCG. To try again: Setup-PiRaiders.cmd --firewall on. On a school PC, ask the district\'s IT to run that line once as administrator.',
  failed: 'FIREWALL_FAILED: Windows Firewall could not be changed. Run Setup-PiRaiders.cmd --firewall on (or off) again; if it repeats, keep this line and report it.',
  shut: 'FIREWALL_SHUT: Windows is set to block every incoming connection, so no rule counts. In Windows Security, open Firewall & network protection, choose the network marked active and turn that setting off.',
  managed: 'FIREWALL_MANAGED: the district\'s IT controls Windows Firewall on this PC, so rules added here do not count. Ask them to allow PiRaiders: README-WINDOWS.md, Windows Firewall.'
});
const READ_MS = 30000, CHANGE_MS = 180000, ELEVATE_MS = 10 * 60 * 1000;
const DECLINED_EXIT = 3;
const W = path.win32;

function readJson(file, max = 1024 * 1024) {
  try { const stat = fs.statSync(file); return stat.isFile() && stat.size <= max ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : null; } catch { return null; }
}
const portOf = value => { const n = typeof value === 'string' && /^[0-9]{1,5}$/.test(value) ? Number(value) : value; return Number.isSafeInteger(n) && n >= 1 && n <= 65535 ? n : null; };
const loopback = address => address === '::1' || /^127\./.test(address);
function addressesOf(list) {
  const found = new Set();
  for (const value of Array.isArray(list) ? list : []) { try { const address = canonicalAddress(value); if (!loopback(address) && address !== '0.0.0.0' && address !== '::') found.add(address); } catch {} }
  return [...found];
}

/** The ports and the other computers this PC's settings name. Settings that cannot be read give Setup's own defaults. */
function networkOf({ appRoot, machineFile = path.join(appRoot, 'config', 'piraiders-app.json') }) {
  const machine = readJson(machineFile) || {};
  const spx = typeof machine.spxConfigFile === 'string' ? readJson(path.join(appRoot, machine.spxConfigFile)) : null;
  const ross = machine.rossTalk && typeof machine.rossTalk === 'object' ? machine.rossTalk : {};
  let host = '127.0.0.1';
  try { host = canonicalAddress(ross.host); } catch {}
  const ports = [portOf(spx?.general?.port) || 5656];
  const switcher = loopback(host) ? null : portOf(ross.port);
  if (switcher && !ports.includes(switcher)) ports.push(switcher);
  return { ports, addresses: [...new Set([...addressesOf(machine.remoteGameDay?.allowedAddresses), ...addressesOf(ross.allowedSenders)])].sort() };
}

/** Every folder this Engine runs from, now or after an update: this one, the one it was first extracted to, and the update folders. */
function foldersOf(root) {
  const parent = path.dirname(root), names = [path.basename(root)];
  let siblings = [];
  try { siblings = fs.readdirSync(parent, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name); } catch {}
  names.push(...siblings.filter(name => { try { return fs.statSync(path.join(parent, name, 'app', 'engine-switch', 'record.json')).isFile(); } catch { return false; } }).slice(0, HOMES_MAX), ...SLOTS);
  const seen = new Set();
  return names.filter(name => { const key = name.toLowerCase(); return !seen.has(key) && seen.add(key); }).map(name => W.join(parent, name));
}

/** The rules: by program, and only the ports and senders each one needs. A program Windows has any rule for is never asked about. */
function rulesFor({ folders, ports, addresses }) {
  const near = ['LocalSubnet', ...addresses], rules = [];
  const add = (folder, program, name, protocol, localPorts, remote) => {
    const spec = { protocol, ports: localPorts, remote };
    rules.push({ name: 'PiRaiders ' + name, program: W.join(folder, program), ...spec,
      mark: 'PiRaiders ' + crypto.createHash('sha256').update(JSON.stringify(spec)).digest('hex').slice(0, 16) });
  };
  for (const folder of folders) {
    add(folder, NODE, 'Game Day and switcher', 'TCP', ports.map(String), near);
    for (const program of CASPAR) {
      add(folder, program, 'video over NDI (TCP)', 'TCP', [...NDI_PORTS], near);
      add(folder, program, 'video over NDI (UDP)', 'UDP', [NDI_FIND_PORT, ...NDI_PORTS], near);
    }
    add(folder, LIVE, 'live pictures (this PC only)', 'TCP', [], ['127.0.0.1']);
  }
  return rules;
}

function planFor({ appRoot, machineFile }) {
  let root = path.dirname(path.resolve(appRoot));
  try { root = fs.realpathSync.native(root); } catch {}
  const folders = foldersOf(root);
  return { parent: path.dirname(root), rules: rulesFor({ folders, ...networkOf({ appRoot, machineFile }) }) };
}

const HEAD = "$ErrorActionPreference='Stop'\n$in=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))|ConvertFrom-Json\n";
const say = "[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($out|ConvertTo-Json -Compress -Depth 4))))\n";
// Reads only, and needs no administrator. Windows' own firewall object answers in under a second; its rule cmdlets take many.
const READ = HEAD + `$want=@{};foreach($p in $in.programs){$want[$p.ToLowerInvariant()]=1}
$fw=New-Object -ComObject HNetCfg.FwPolicy2
$types=[int]$fw.CurrentProfileTypes;$on=$false;$shut=$false
foreach($t in 1,2,4){if($types -band $t){if($fw.FirewallEnabled($t)){$on=$true};if($fw.BlockAllInboundTraffic($t)){$shut=$true}}}
$rules=@(foreach($r in $fw.Rules){$a=$r.ApplicationName;if($a -and $r.Direction -eq 1 -and $r.Enabled){$a=[Environment]::ExpandEnvironmentVariables($a);if($want.ContainsKey($a.ToLowerInvariant())){
 @{program=$a;allow=($r.Action -eq 1);group=[string]$r.Grouping;mark=[string]$r.Description;protocol=[int]$r.Protocol;profiles=[int]$r.Profiles}}}})
$out=@{on=$on;shut=$shut;local=[int]$fw.LocalPolicyModifyState;profiles=$types;rules=$rules}
` + say;
// The new rules go in before the old ones go out, so a failure part-way never leaves PiRaiders with fewer.
const CHANGE = HEAD + `$want=@{};foreach($r in $in.rules){$want[$r.program.ToLowerInvariant()]=1}
$parent=$in.parent.TrimEnd('\\').ToLowerInvariant()+'\\'
$ours=@{};foreach($r in @(Get-NetFirewallRule -Group $in.group -ErrorAction SilentlyContinue)){$ours[$r.Name]=1}
$old=@{};foreach($f in Get-NetFirewallApplicationFilter -All){$p=[Environment]::ExpandEnvironmentVariables([string]$f.Program);$l=$p.ToLowerInvariant()
 if($want.ContainsKey($l)){$old[$f.InstanceID]=1}elseif($ours.ContainsKey($f.InstanceID) -and $l.StartsWith($parent) -and ($in.action -eq 'off' -or -not (Test-Path -LiteralPath $p))){$old[$f.InstanceID]=1}}
$made=@()
try{if($in.action -eq 'on'){foreach($r in $in.rules){
 $n='PiRaiders-'+[guid]::NewGuid();$a=@{Name=$n;DisplayName=$r.name;Group=$in.group;Description=$r.mark;Direction='Inbound';Action='Allow';Profile='Any';Program=$r.program;Protocol=$r.protocol;RemoteAddress=@($r.remote)}
 if(@($r.ports).Count){$a.LocalPort=@($r.ports)}
 New-NetFirewallRule @a|Out-Null;$made+=$n}}}
catch{foreach($n in $made){Remove-NetFirewallRule -Name $n -ErrorAction SilentlyContinue};throw}
if($old.Count){Get-NetFirewallRule -All|Where-Object{$_.Direction -eq 'Inbound' -and $old.ContainsKey($_.Name)}|Remove-NetFirewallRule}
$out=@{ok=$true}
` + say;
// Windows' own administrator question, for this version's node.exe and this file. Paths enter as environment values, never as script text.
const ELEVATE = `$ErrorActionPreference='Stop'
try{$p=Start-Process -FilePath $env:PIRAIDERS_FW_NODE -ArgumentList $env:PIRAIDERS_FW_ARGS -Verb RunAs -WindowStyle Hidden -Wait -PassThru}
catch{exit ${DECLINED_EXIT}}
if($p.ExitCode){exit 1}
exit 0`;

function powershell(script, { input = '', env = {}, timeoutMs = READ_MS, systemRoot = process.env.SystemRoot, run = execFile } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof systemRoot !== 'string' || !/^[A-Za-z]:\\/.test(systemRoot)) { reject(Error('FIREWALL_SHELL_UNAVAILABLE')); return; }
    const child = run(W.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { env: { ...process.env, ...env }, windowsHide: true, shell: false, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => { if (error) reject(Object.assign(Error('FIREWALL_SHELL_FAILED'), { exit: error.code, detail: String(stderr || '').slice(0, 2000) })); else resolve(String(stdout)); });
    child?.stdin?.on('error', () => {});
    child?.stdin?.end(input);
  });
}
const pack = value => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
const unpack = text => JSON.parse(Buffer.from(text.trim(), 'base64').toString('utf8'));

/** What Windows says, as one fixed word. */
function judge(plan, seen) {
  if (!seen || typeof seen !== 'object' || !Number.isInteger(seen.local) || !Number.isInteger(seen.profiles)) return 'unknown';
  if (seen.on !== true) return 'off';
  if (seen.local === 1) return 'managed';
  if (seen.shut === true || seen.local === 2) return 'shut';
  const rules = Array.isArray(seen.rules) ? seen.rules : seen.rules ? [seen.rules] : [];
  const here = rules.filter(rule => (rule.profiles & seen.profiles) === seen.profiles || !rule.allow && (rule.profiles & seen.profiles));
  if (here.some(rule => !rule.allow)) return 'blocked';
  const ours = here.filter(rule => rule.group === GROUP);
  const there = wanted => ours.some(rule => rule.program.toLowerCase() === wanted.program.toLowerCase() && rule.mark === wanted.mark && rule.protocol === (wanted.protocol === 'TCP' ? 6 : 17));
  if (plan.rules.every(there)) return 'ready';
  return ours.length ? 'changed' : 'missing';
}

async function firewallReport({ appRoot, machineFile, platform = process.platform, shell = powershell } = {}) {
  if (platform !== 'win32') return Object.freeze({ state: 'unknown' });
  try {
    const plan = planFor({ appRoot, machineFile });
    const seen = unpack(await shell(READ, { input: pack({ programs: [...new Set(plan.rules.map(rule => rule.program))] }) }));
    return Object.freeze({ state: judge(plan, seen) });
  } catch { return Object.freeze({ state: 'unknown' }); }
}

/** Run as administrator only: puts the rules in or takes them out, together with those Windows made for the same programs. */
async function changeRules({ action, appRoot, machineFile, shell = powershell }) {
  if (action !== 'on' && action !== 'off') throw Error('FIREWALL_OPTIONS_INVALID');
  const { parent, rules } = planFor({ appRoot, machineFile });
  return unpack(await shell(CHANGE, { input: pack({ action, group: GROUP, parent, rules }), timeoutMs: CHANGE_MS })).ok === true;
}

/** Asks Windows for an administrator and makes the change. The answer is what Windows says afterwards. */
async function firewallChange({ action, appRoot, machineFile, nodeExecutable = process.execPath, platform = process.platform, shell = powershell } = {}) {
  if (platform !== 'win32') return Object.freeze({ state: 'unknown', change: 'failed' });
  const file = machineFile || path.join(appRoot, 'config', 'piraiders-app.json');
  const words = [path.join(appRoot, 'scripts', 'lib', 'windows-firewall.cjs'), action, file];
  let declined = false;
  if (!['on', 'off'].includes(action) || words.some(word => /["\x00-\x1f]/.test(word))) return Object.freeze({ state: 'unknown', change: 'failed' });
  try {
    await shell(ELEVATE, { env: { PIRAIDERS_FW_NODE: nodeExecutable, PIRAIDERS_FW_ARGS: words.map(word => '"' + word + '"').join(' ') }, timeoutMs: ELEVATE_MS });
  } catch (error) { declined = error?.exit === DECLINED_EXIT; if (!declined) return Object.freeze({ ...await firewallReport({ appRoot, machineFile, platform, shell }), change: 'failed' }); }
  const { state } = await firewallReport({ appRoot, machineFile, platform, shell });
  if (declined) return Object.freeze({ state, change: 'declined' });
  const worked = action === 'on' ? ['ready', 'shut', 'managed', 'off'].includes(state) : ['missing', 'shut', 'managed', 'off'].includes(state);
  return Object.freeze({ state, change: !worked ? 'failed' : action === 'on' ? 'added' : 'removed' });
}

/** Setup's step: asks once on a console when the rules are not in place; request 'on' or 'off' does it without asking. */
async function firewallSetup({ request = null, interactive = true, ask = () => defaultAsk({ prompt: PROMPT }), notice = line => process.stderr.write(line + '\n'), change = firewallChange, report = firewallReport, ...options } = {}) {
  const { state } = await report(options);
  const done = (value, now = state) => Object.freeze({ state: now, change: value });
  if (request === null) {
    if (state === 'ready') return done('unchanged');
    if (!interactive || state === 'unknown' || state === 'off') return done('not-asked');
    if (LINES[state]) { notice(LINES[state]); return done('not-asked'); }
    let yes;
    try { yes = await ask(); } catch { yes = null; }
    if (yes !== true) return done(yes === false ? 'declined' : 'not-asked');
  } else if (request === 'on' && state === 'ready') { notice(LINES.added); return done('unchanged'); }
  const after = await change({ ...options, action: request || 'on' });
  notice(after.change === 'added' && LINES[after.state] || LINES[after.change]);
  return done(after.change, after.state);
}

if (require.main === module) {
  const [action, machineFile] = process.argv.slice(2);
  changeRules({ action, machineFile, appRoot: path.resolve(__dirname, '..', '..') }).then(ok => { process.exitCode = ok ? 0 : 1; }, () => { process.exitCode = 1; });
}
module.exports = { GROUP, PREFIX, SLOTS, STATES, CHANGES, PROMPT, LINES, NODE, CASPAR, LIVE, networkOf, foldersOf, rulesFor, planFor, judge, powershell, firewallReport, firewallChange, changeRules, firewallSetup };
