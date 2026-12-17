'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const packs = require('../scripts/lib/release-pack.cjs');
const { createManifest } = require('../scripts/lib/windows-bundle.cjs');
const unpack = require('../scripts/lib/engine-update-unpack.cjs');
const sw = require('../scripts/lib/engine-update-switch.cjs');
const { startSelected } = require('../scripts/piraiders-app.cjs');

const T0 = Date.parse('2026-12-17T08:00:00.000Z');
const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const scratch = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-switch-')); made.push(dir); return dir; };

const APPS = {
  good: `const fs=require('fs'),path=require('path'),http=require('http');
const root=path.resolve(__dirname,'..','..'),counter=path.join(root,'app','data','courier','report-counter.json');
fs.writeFileSync(counter,JSON.stringify({counter:JSON.parse(fs.readFileSync(counter,'utf8')).counter+1}));
fs.writeFileSync(path.join(root,'app','data','seen.json'),JSON.stringify({home:process.env.PIRAIDERS_ENGINE_HOME||null,args:process.argv.slice(2)}));
const server=http.createServer((q,s)=>{s.setHeader('content-type','application/json');s.end(JSON.stringify({ok:q.url==='/game-day/internal/tray-state'}));});
server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({component:'piraiders-app',event:'controller-available',url:'http://127.0.0.1:'+server.address().port+'/game-day'})));
process.stdin.on('data',()=>{});process.stdin.on('end',()=>{server.close();process.exit(0);});process.stdin.resume();`,
  silent: `const fs=require('fs'),path=require('path');
const counter=path.resolve(__dirname,'..','data','courier','report-counter.json');
fs.writeFileSync(counter,JSON.stringify({counter:JSON.parse(fs.readFileSync(counter,'utf8')).counter+1}));
console.log('starting');setInterval(()=>{},1000);`,
  crash: `const fs=require('fs'),path=require('path');
const counter=path.resolve(__dirname,'..','data','courier','report-counter.json');
fs.writeFileSync(counter,JSON.stringify({counter:JSON.parse(fs.readFileSync(counter,'utf8')).counter+1}));
process.exit(7);`,
};
const STATE = {
  'app/config/piraiders-app.json': '{"schemaVersion":1}',
  'app/data/pairing/pairing.json': '{"keyId":"k2"}',
  'app/data/courier/report-counter.json': '{"counter":17}',
  'app/data/courier/Previous/job-1/hype.mp4': 'old hype',
};

function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}
function version(root, { app = 'good', commit, release = null, state = null, extra = {} }) {
  writeTree(root, { ...extra, 'runtime/node.exe': 'node', 'app/server.js': 'server ' + commit, 'app/scripts/piraiders-app.cjs': APPS[app], 'Launch-PiRaiders.cmd': 'launch' });
  const manifest = createManifest(root, { commitSHA: commit, spxVersion: '1.3.0', node: { version: 'v22.0.0', platform: 'win32', arch: 'x64' } });
  fs.writeFileSync(path.join(root, packs.BUILD_MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  if (release) writeTree(root, { [unpack.INSTALLED_FILE]: JSON.stringify({ format: unpack.INSTALLED_FORMAT, formatVersion: 1, version: release, commit, buildSha256: 'a'.repeat(64) }) });
  if (state) writeTree(root, state);
  return root;
}
function setup({ next = 'good', extra = {} } = {}) {
  const parent = scratch();
  const home = version(path.join(parent, 'PiRaiders-Development'), { commit: '1'.repeat(40), release: '1.4.2', state: STATE });
  const fresh = version(path.join(parent, 'PiRaiders-1.4.3'), { app: next, commit: '2'.repeat(40), release: '1.4.3', extra });
  return { parent, home, fresh };
}
const read = (root, relative) => fs.readFileSync(path.join(root, ...relative.split('/')), 'utf8');
const counter = root => JSON.parse(read(root, 'app/data/courier/report-counter.json')).counter;
const record = home => JSON.parse(read(home, sw.RECORD_FILE));

function proc(argv = ['--no-browser', '--with-tray']) {
  const out = [];
  const stdin = new PassThrough();
  return { argv: ['node', 'entry', ...argv], env: { ...process.env }, stdin, out,
    stdout: { write: text => { out.push(String(text)); return true; } }, stderr: { write: text => { if (process.env.DBG) console.error(String(text)); return true; } } };
}
function run(home, plan, options = {}) {
  const p = options.proc || proc();
  return { p, done: sw.runVersion({ home, plan, argv: p.argv.slice(2), proc: p, nodeFor: () => process.execPath, probeEveryMs: 50, stopWaitMs: 500, ...options }) };
}
async function until(check, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return true; await new Promise(r => setTimeout(r, 25)); }
  return false;
}

test('a good version: carried in, started, answers, settled; the version before kept', async () => {
  const { home, fresh } = setup();
  assert.deepEqual(await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3' }), { code: 'SWITCH_REQUESTED', version: '1.4.3' });
  const plan = await sw.prepareStart({ home, now: T0 });
  assert.equal(plan.code, 'SWITCH_TRIAL');
  assert.equal(plan.root, fresh);
  for (const [relative, content] of Object.entries(STATE)) assert.equal(read(fresh, relative), content);
  assert.equal(fs.existsSync(path.join(fresh, ...sw.RECORD_FILE.split('/'))), false);
  const logged = [];
  const { p, done } = run(home, plan, { now: () => T0 + 1000, log: code => logged.push(code) });
  assert.ok(await until(() => record(home).state === 'settled'));
  p.stdin.end();
  assert.equal(await done, 0);
  assert.deepEqual(logged, ['UPDATE_SWITCHED']);
  assert.ok(p.out.some(line => line.includes('"controller-available"')));
  assert.equal(counter(fresh), 18);
  assert.equal(counter(home), 17);
  const seen = JSON.parse(read(fresh, 'app/data/seen.json'));
  assert.equal(seen.home, home);
  assert.deepEqual(seen.args, ['--no-browser', '--with-tray']);
  assert.deepEqual(record(home), { format: sw.FORMAT, formatVersion: 1, state: 'settled', current: 'PiRaiders-1.4.3',
    previous: null, target: null, since: null, discard: [], wentBack: null });
  const again = await sw.prepareStart({ home, now: T0 + 24 * 3600e3 });
  assert.equal(again.code, 'SWITCH_SETTLED');
  assert.equal(again.root, fresh);
  assert.ok(fs.existsSync(home));
});

test('a version that never answers: stopped at the end of its trial, the version before back with the counter carried', async () => {
  const { home, fresh } = setup({ next: 'silent' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3' });
  const plan = await sw.prepareStart({ home, now: T0 });
  const logged = [];
  const { done } = run(home, plan, { now: () => T0 + sw.TRIAL_MS - 300, log: code => logged.push(code) });
  assert.equal(await done, 1);
  assert.deepEqual(logged, ['UPDATE_DID_NOT_START']);
  const after = record(home);
  assert.equal(after.state, 'settled');
  assert.equal(after.current, null);
  assert.deepEqual(after.discard, ['PiRaiders-1.4.3']);
  assert.deepEqual({ ...after.wentBack, at: null }, { from: '1.4.3', to: '1.4.2', code: 'UPDATE_DID_NOT_START', at: null });
  assert.equal(counter(home), 18);
  assert.equal(read(home, 'app/data/pairing/pairing.json'), STATE['app/data/pairing/pairing.json']);
  const next = await sw.prepareStart({ home, now: T0 + sw.TRIAL_MS + 1000 });
  assert.equal(next.root, home);
  assert.equal(next.code, 'SWITCH_SETTLED');
  assert.ok(fs.existsSync(fresh));
});

test('a version that keeps ending: started again within its trial, gone back at the first start after it', async () => {
  const { home, fresh } = setup({ next: 'crash' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3' });
  const first = await sw.prepareStart({ home, now: T0 });
  assert.equal(await run(home, first, { now: () => T0 + 10 }).done, 7);
  const second = await sw.prepareStart({ home, now: T0 + sw.TRIAL_MS - 1 });
  assert.equal(second.code, 'SWITCH_TRIAL');
  assert.equal(second.root, fresh);
  assert.equal(await run(home, second, { now: () => T0 + 2000 }).done, 7);
  const back = await sw.prepareStart({ home, now: T0 + sw.TRIAL_MS });
  assert.equal(back.code, 'UPDATE_DID_NOT_START');
  assert.equal(back.root, home);
  assert.equal(back.carried, true);
  assert.equal(counter(home), 19);
  assert.equal(record(home).wentBack.code, 'UPDATE_DID_NOT_START');
});

test('a clock that went back during a trial goes back', async () => {
  const { home } = setup();
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3' });
  await sw.prepareStart({ home, now: T0 });
  const back = await sw.prepareStart({ home, now: T0 - 1 });
  assert.equal(back.code, 'UPDATE_DID_NOT_START');
  assert.equal(back.root, home);
});

test('a switch whose state cannot be carried does not happen', async () => {
  const { home } = setup({ extra: { 'app/scripts/lib/new.cjs': 'new' } });
  writeTree(home, { 'app/scripts/lib/NEW.cjs': 'state' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3' });
  const plan = await sw.prepareStart({ home, now: T0 });
  assert.equal(plan.code, 'UPDATE_SWITCH_FAILED');
  assert.equal(plan.root, home);
  const after = record(home);
  assert.equal(after.state, 'settled');
  assert.equal(after.current, null);
  assert.deepEqual(after.discard, ['PiRaiders-1.4.3']);
  assert.deepEqual({ ...after.wentBack, at: null }, { from: '1.4.3', to: '1.4.2', code: 'UPDATE_SWITCH_FAILED', at: null });
});

test('the record stays with the folder that holds it, through a carry each way', async () => {
  const { home, fresh } = setup();
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3' });
  await sw.prepareStart({ home, now: T0 });
  await unpack.carryState(fresh, home);
  assert.equal(record(home).state, 'trial');
  assert.equal(fs.existsSync(path.join(fresh, ...unpack.SWITCH_DIR.split('/'))), false);
});

test('requests refused: during a trial or a pending switch, a target that is not an installed version, home, a bad name', async () => {
  const { parent, home } = setup();
  version(path.join(parent, 'By-hand'), { commit: '3'.repeat(40) });
  for (const to of ['..', 'a/b', '', '.hidden', 'trailing.', 'PiRaiders-Development', 'piraiders-development', 'Missing', 'By-hand'])
    assert.equal((await sw.requestSwitch({ home, to })).code, 'SWITCH_TARGET_INVALID', to);
  assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3' })).code, 'SWITCH_REQUESTED');
  assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3' })).code, 'SWITCH_BUSY');
  await sw.prepareStart({ home, now: T0 });
  assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3' })).code, 'SWITCH_BUSY');
  assert.equal((await sw.removeOld({ home })).code, 'SWITCH_BUSY');
});

test('a record that cannot be read starts this folder and changes nothing', async () => {
  const { home } = setup();
  for (const bad of ['{', '{"format":"piraiders-engine-switch"}', JSON.stringify({ format: sw.FORMAT, formatVersion: 1, state: 'settled',
    current: '..', previous: null, target: null, since: null, discard: [], wentBack: null }), JSON.stringify({ format: sw.FORMAT, formatVersion: 1,
    state: 'settled', current: 'PiRaiders-Development', previous: null, target: null, since: null, discard: [], wentBack: null })]) {
    writeTree(home, { [sw.RECORD_FILE]: bad });
    const plan = await sw.prepareStart({ home, now: T0 });
    assert.deepEqual(plan, { root: home, trial: false, code: 'SWITCH_RECORD_INVALID' });
    assert.equal(read(home, sw.RECORD_FILE), bad);
  }
});

test('the next update removes the version before and a failed one, never home, the current one, a link or a folder that is not a build', async () => {
  const { parent, home } = setup();
  version(path.join(parent, 'PiRaiders-1.4.4'), { commit: '4'.repeat(40), release: '1.4.4' });
  fs.mkdirSync(path.join(parent, 'Not-a-build'));
  writeTree(parent, { 'Not-a-build/keep.txt': 'keep' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3' });
  await sw.prepareStart({ home, now: T0 });
  await sw.settle({ home, current: 'PiRaiders-1.4.3' });
  assert.deepEqual(await sw.removeOld({ home }), { code: 'SWITCH_CLEANED', removed: 0 });
  assert.ok(fs.existsSync(home));
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.4' });
  await sw.prepareStart({ home, now: T0 + 1 });
  await sw.settle({ home, current: 'PiRaiders-1.4.4' });
  const r = record(home);
  writeTree(home, { [sw.RECORD_FILE]: JSON.stringify({ ...r, discard: ['Not-a-build', 'Gone'] }) });
  assert.deepEqual(await sw.removeOld({ home }), { code: 'SWITCH_CLEANED', removed: 1 });
  assert.equal(fs.existsSync(path.join(parent, 'PiRaiders-1.4.3')), false);
  assert.ok(fs.existsSync(path.join(parent, 'PiRaiders-1.4.4')));
  assert.ok(fs.existsSync(path.join(parent, 'Not-a-build', 'keep.txt')));
  assert.ok(fs.existsSync(home));
  assert.deepEqual(record(home), { ...r, previous: null, discard: [] });
});

test('the entry: no record runs this folder; a switch runs the new version; outside an extracted folder nothing is read', async () => {
  const { home, fresh } = setup();
  let ran = 0;
  assert.equal(await startSelected({ home, now: () => T0, run: () => ++ran }), 1);
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3' });
  const p = proc();
  const calls = [];
  const switching = { ...sw, runVersion: async options => { calls.push(options.plan.root); return 0; } };
  assert.equal(await startSelected({ home, now: () => T0, proc: p, run: () => ++ran, switching }), null);
  assert.deepEqual(calls, [fresh]);
  assert.equal(ran, 1);
  assert.equal(p.exitCode, 0);
  const plain = scratch();
  assert.equal(await startSelected({ home: plain, now: () => T0, run: () => ++ran, switching: { prepareStart: () => assert.fail('read') } }), 2);
  assert.match(read(home, 'app/logs/piraiders-app.log'), /SWITCH_TRIAL/);
});

test('child arguments: the machine file inside this folder maps to the same place in the version; one outside is kept', () => {
  const home = path.resolve(path.sep, 'x', 'Home');
  const root = path.resolve(path.sep, 'x', 'V2');
  const outside = path.resolve(path.sep, 'y', 'machine.json');
  assert.deepEqual(sw.childArguments(home, root, [path.join(home, 'app', 'config', 'piraiders-app.json'), '--no-browser', '--with-tray']),
    [path.join(root, 'app', 'scripts', 'piraiders-app.cjs'), path.join(root, 'app', 'config', 'piraiders-app.json'), '--no-browser', '--with-tray']);
  assert.deepEqual(sw.childArguments(home, root, [outside]), [path.join(root, 'app', 'scripts', 'piraiders-app.cjs'), outside]);
  assert.equal(sw.availableUrl('{"event":"controller-available","url":"http://127.0.0.1:5656/game-day"}'), 'http://127.0.0.1:5656/game-day');
  assert.equal(sw.availableUrl('{"event":"controller-available","url":"http://10.0.0.1:5656/game-day"}'), null);
});
