'use strict';
// Issue #376: one approval lets PiRaiders through Windows Firewall, for the folders later updates use too.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const wall = require('../scripts/lib/windows-firewall.cjs');
const look = require('../scripts/lib/engine-update-look.cjs');

function install(t, { machine = {}, spx = { general: { port: 5656 } } } = {}) {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "PiRaiders wall's 鷹 "))), root = path.join(parent, 'PiRaiders-Development'), appRoot = path.join(root, 'app');
  t.after(() => fs.rmSync(parent, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  fs.mkdirSync(path.join(appRoot, 'config'), { recursive: true });
  const save = (value, port = spx) => { fs.writeFileSync(path.join(appRoot, 'config', 'piraiders-app.json'), JSON.stringify(value)); fs.writeFileSync(path.join(appRoot, 'config.json'), JSON.stringify(port)); };
  save({ spxConfigFile: 'config.json', rossTalk: { host: '0.0.0.0', port: 7788, allowedSenders: ['127.0.0.1', '192.0.2.20'] }, remoteGameDay: { allowedAddresses: ['192.0.2.10'] }, ...machine });
  return { parent, root, appRoot, save };
}
const seenFor = (plan, extra = {}) => ({ on: true, shut: false, local: 0, profiles: 4, rules: plan.rules.map(rule => ({ program: rule.program.toUpperCase(), allow: true, group: wall.GROUP, mark: rule.mark, protocol: rule.protocol === 'TCP' ? 6 : 17, profiles: 0x7fffffff })), ...extra });

test('the rules name a program each, only the ports it needs, and only this network and the listed computers', t => {
  const { appRoot, parent } = install(t), { rules } = wall.planFor({ appRoot }), at = path.win32.join(parent, 'PiRaiders-Engine-B');
  const own = rules.filter(rule => rule.program.startsWith(at)).map(rule => [rule.program.slice(at.length + 1), rule.protocol, rule.ports.join(), rule.remote.join()]);
  const near = 'LocalSubnet,192.0.2.10,192.0.2.20', ndi = '5960-6959,7960-8959';
  assert.deepEqual(own, [[wall.NODE, 'TCP', '5656,7788', near], [wall.CASPAR[0], 'TCP', ndi, near], [wall.CASPAR[0], 'UDP', '5353,' + ndi, near],
    [wall.CASPAR[1], 'TCP', ndi, near], [wall.CASPAR[1], 'UDP', '5353,' + ndi, near], [wall.LIVE, 'TCP', '', '127.0.0.1']]);
});
test('the switcher’s port is left out when only this PC can press its buttons; unreadable settings give the usual port', t => {
  const made = install(t, { machine: { rossTalk: { host: '127.0.0.1', port: 7788, allowedSenders: ['127.0.0.1'] }, remoteGameDay: undefined } });
  assert.deepEqual(wall.networkOf(made), { ports: [5656], addresses: [] });
  fs.writeFileSync(path.join(made.appRoot, 'config', 'piraiders-app.json'), '{'); assert.deepEqual(wall.networkOf(made), { ports: [5656], addresses: [] });
});
test('one approval covers this folder, the first folder and every folder an update may use', t => {
  const { parent, root } = install(t), first = path.join(parent, 'My Engine'), other = path.join(parent, 'Something else');
  fs.mkdirSync(path.join(first, 'app', 'engine-switch'), { recursive: true }); fs.writeFileSync(path.join(first, 'app', 'engine-switch', 'record.json'), '{}'); fs.mkdirSync(other);
  assert.deepEqual(wall.foldersOf(root).map(folder => path.win32.basename(folder)), ['PiRaiders-Development', 'My Engine', ...wall.SLOTS]);
  assert.equal(look.PREFIX, wall.PREFIX);
});
test('Health’s word: ready, missing, changed, blocked, managed, off or unknown', t => {
  const { appRoot, save } = install(t), plan = wall.planFor({ appRoot }), ready = seenFor(plan), word = value => wall.judge(plan, value);
  assert.equal(word(ready), 'ready');
  assert.equal(word({ ...ready, rules: [] }), 'missing');
  assert.equal(word({ ...ready, rules: ready.rules.map(rule => ({ ...rule, group: '' })) }), 'missing', 'the rules Windows makes when somebody presses Allow end with the next update');
  assert.equal(word({ ...ready, rules: ready.rules.slice(1) }), 'changed');
  assert.equal(word({ ...ready, rules: [...ready.rules, { ...ready.rules[1], group: '', allow: false, profiles: 4 }] }), 'blocked', 'Windows makes a block rule while it asks, and it wins');
  assert.equal(word({ ...ready, rules: [...ready.rules, { ...ready.rules[1], group: '', allow: false, profiles: 1 }] }), 'ready', 'a block on another kind of network');
  assert.equal(word({ ...ready, shut: true }), 'shut'); assert.equal(word({ ...ready, local: 2 }), 'shut');
  assert.equal(word({ ...ready, local: 1 }), 'managed'); assert.equal(word({ ...ready, on: false }), 'off');
  for (const bad of [null, {}, 'x']) assert.equal(word(bad), 'unknown');
  save({ spxConfigFile: 'config.json', rossTalk: { host: '0.0.0.0', port: 7799, allowedSenders: ['192.0.2.20'] } });
  assert.equal(wall.judge(wall.planFor({ appRoot }), ready), 'changed', 'another port needs new rules');
});
test('Setup asks once, says what happened, and leaves a PC its district manages alone', async () => {
  const run = async (state, { yes = true, after = { state: 'ready', change: 'added' }, ...more } = {}) => {
    const lines = [], calls = []; let asked = 0;
    const answer = await wall.firewallSetup({ appRoot: '/x', report: async () => ({ state }), change: async value => { calls.push(value.action); return after; }, ask: async () => { asked++; return yes; }, notice: line => lines.push(line), ...more });
    return { ...answer, asked, calls, lines };
  };
  assert.deepEqual(await run('ready'), { state: 'ready', change: 'unchanged', asked: 0, calls: [], lines: [] });
  for (const state of ['missing', 'changed', 'blocked']) assert.deepEqual(await run(state), { state: 'ready', change: 'added', asked: 1, calls: ['on'], lines: [wall.LINES.added] });
  assert.deepEqual(await run('missing', { yes: false }), { state: 'missing', change: 'declined', asked: 1, calls: [], lines: [] });
  assert.deepEqual(await run('missing', { interactive: false }), { state: 'missing', change: 'not-asked', asked: 0, calls: [], lines: [] });
  assert.deepEqual(await run('managed'), { state: 'managed', change: 'not-asked', asked: 0, calls: [], lines: [wall.LINES.managed] });
  assert.deepEqual(await run('shut'), { state: 'shut', change: 'not-asked', asked: 0, calls: [], lines: [wall.LINES.shut] });
  for (const state of ['off', 'unknown']) assert.equal((await run(state)).asked, 0);
  assert.deepEqual((await run('missing', { after: { state: 'missing', change: 'declined' } })).lines, [wall.LINES.declined]);
  assert.deepEqual(await run('ready', { request: 'off', after: { state: 'missing', change: 'removed' } }), { state: 'missing', change: 'removed', asked: 0, calls: ['off'], lines: [wall.LINES.removed] });
});
test('a refused administrator question is declined; the paths never enter a script', async t => {
  const { appRoot } = install(t), plan = wall.planFor({ appRoot }), seen = { ...seenFor(plan), rules: [] }; let elevated;
  const shell = exit => async (script, options) => { if (options.env) { elevated = { script, env: options.env }; if (exit) throw Object.assign(Error(), { exit }); return ''; } return Buffer.from(JSON.stringify(seen)).toString('base64'); };
  const change = exit => wall.firewallChange({ action: 'on', appRoot, platform: 'win32', shell: shell(exit), nodeExecutable: '/n/node.exe' });
  assert.deepEqual({ ...await change(3) }, { state: 'missing', change: 'declined' });
  assert.deepEqual({ ...await change(1) }, { state: 'missing', change: 'failed' });
  assert.deepEqual({ ...await change(0) }, { state: 'missing', change: 'failed' }, 'it is done only when Windows says so');
  for (const other of [{ on: false }, { local: 1 }, { shut: true }]) { Object.assign(seen, { on: true, local: 0, shut: false }, other); assert.equal((await change(1)).change, 'failed', 'a failed step is never called done'); assert.equal((await change(0)).change, 'added'); }
  assert.ok(!elevated.script.includes('鷹') && elevated.env.PIRAIDERS_FW_ARGS.includes('鷹'));
  assert.deepEqual({ ...await wall.firewallReport({ appRoot, platform: 'linux' }) }, { state: 'unknown' });
});

// The real thing, only on GitHub's own disposable Windows machine: it changes that machine's firewall.
const hosted = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true';
test('on Windows: it asks about a new program, and after one approval not again, updates included', { skip: hosted ? false : 'only on a hosted Windows runner', timeout: 300000 }, async t => {
  const ps = command => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop';" + command], { encoding: 'utf8' }).trim();
  const before = ps("(Get-NetFirewallProfile|%{\"$($_.Name),$($_.Enabled),$($_.DefaultInboundAction),$($_.NotifyOnListen)\"}) -join ';'");
  ps('Set-NetFirewallProfile -All -Enabled True -DefaultInboundAction Block -NotifyOnListen True');
  const { parent, root, appRoot } = install(t);
  t.after(() => {
    for (const row of before.split(';')) { const [name, on, inbound, notify] = row.split(','); ps(`Set-NetFirewallProfile -Name ${name} -Enabled ${on} -DefaultInboundAction ${inbound} -NotifyOnListen ${notify}`); }
    ps(`Get-NetFirewallRule -Group '${wall.GROUP}' -EA 0|Remove-NetFirewallRule;exit 0`);
  });
  const options = { appRoot, nodeExecutable: process.execPath };
  // The elevated step runs from the install, as in a real one. File by file: Node 22's cpSync loses the 鷹 in a folder's name on Windows.
  const from = path.join(__dirname, '..', 'scripts', 'lib'), to = path.join(appRoot, 'scripts', 'lib'); fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) if (entry.isFile()) fs.copyFileSync(path.join(from, entry.name), path.join(to, entry.name));
  const place = (folder, relative) => { const file = path.join(parent, folder, ...relative.split('\\')); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.copyFileSync(process.execPath, file); return file; };
  // Windows makes its own block rules for a program the moment it asks about it.
  const askedAbout = file => Number(ps(`$f=${"'" + file.replaceAll("'", "''") + "'"};@(Get-NetFirewallApplicationFilter -All|?{$_.Program -eq $f -and $_.InstanceID -like '*Query User*'}).Count`));
  const listens = async (file, protocol = 'tcp') => {
    const source = protocol === 'tcp' ? "require('net').createServer().listen(0,()=>console.log('up'))" : "require('dgram').createSocket('udp4').bind(0,()=>console.log('up'))";
    const child = spawn(file, ['-e', source], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] }), ended = new Promise(resolve => child.once('exit', resolve));
    await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('error', reject); });
    await new Promise(resolve => setTimeout(resolve, 4000)); child.kill(); await ended;
  };
  const home = path.basename(root), node = place(home, wall.NODE), other = place('Another program', 'node.exe');
  await listens(node); assert.equal(askedAbout(node), 2, 'without rules Windows asks'); await listens(other);
  assert.deepEqual({ ...await wall.firewallReport(options) }, { state: 'blocked' });
  assert.deepEqual({ ...await wall.firewallChange({ ...options, action: 'on' }) }, { state: 'ready', change: 'added' });
  assert.equal(askedAbout(node), 0, 'the old block rules are gone'); assert.equal(askedAbout(other), 2, 'another program with the same name keeps its own');
  // The first start, then an update in each folder it can use.
  const files = [node, place(home, wall.CASPAR[0]), ...wall.SLOTS.flatMap(slot => [place(slot, wall.NODE), place(slot, wall.CASPAR[0])]), place(wall.SLOTS[0], wall.CASPAR[1]), place(wall.SLOTS[0], wall.LIVE)];
  await Promise.all(files.flatMap(file => [listens(file), listens(file, 'udp')]));
  for (const file of files) assert.equal(askedAbout(file), 0, 'asked again about ' + path.relative(parent, file));
  assert.deepEqual({ ...await wall.firewallReport(options) }, { state: 'ready' });
  // A step that fails says so, although Windows' own question was answered with Yes.
  fs.renameSync(path.join(appRoot, 'scripts', 'lib', 'windows-firewall.cjs'), path.join(appRoot, 'scripts', 'lib', 'kept.cjs'));
  assert.deepEqual({ ...await wall.firewallChange({ ...options, action: 'on' }) }, { state: 'ready', change: 'failed' });
  fs.renameSync(path.join(appRoot, 'scripts', 'lib', 'kept.cjs'), path.join(appRoot, 'scripts', 'lib', 'windows-firewall.cjs'));
  // Again changes nothing but the rules themselves, and off leaves none.
  assert.equal(await wall.changeRules({ ...options, action: 'on' }), true); assert.equal(Number(ps(`@(Get-NetFirewallRule -Group '${wall.GROUP}').Count`)), wall.planFor(options).rules.length);
  assert.deepEqual({ ...await wall.firewallChange({ ...options, action: 'off' }) }, { state: 'missing', change: 'removed' });
  assert.equal(Number(ps(`@(Get-NetFirewallRule -Group '${wall.GROUP}' -EA 0).Count`)), 0);
});
