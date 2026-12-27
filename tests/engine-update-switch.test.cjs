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
const clear = (nowMs = T0, more = {}) => ({ nowMs, utcOffsetMinutes: -360, engineGames: [], courierGames: [], onOutput: false, loading: false,
  copying: false, courierPass: false, now: true, ...more });
const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const scratch = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-switch-')); made.push(dir); return dir; };

const APPS = {
  good: `const fs=require('fs'),path=require('path'),http=require('http');
const root=path.resolve(__dirname,'..','..'),counter=path.join(root,'app','data','courier','report-counter.json');
fs.writeFileSync(counter,JSON.stringify({counter:JSON.parse(fs.readFileSync(counter,'utf8')).counter+1}));
fs.writeFileSync(path.join(root,'app','data','seen.json'),JSON.stringify({home:process.env.PIRAIDERS_ENGINE_HOME||null,args:process.argv.slice(2)}));
const server=http.createServer((q,s)=>{s.setHeader('content-type','application/json');s.end(JSON.stringify({ok:q.url==='/game-day/internal/alive'}));});
server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({component:'piraiders-app',event:'controller-available',url:'http://127.0.0.1:'+server.address().port+'/game-day'})));
process.stdin.on('data',()=>{});process.stdin.on('end',()=>{server.close();process.exit(0);});process.stdin.resume();`,
  restarting: `const fs=require('fs'),path=require('path'),http=require('http');
const root=path.resolve(__dirname,'..','..'),counter=path.join(root,'app','data','courier','report-counter.json');
fs.writeFileSync(counter,JSON.stringify({counter:JSON.parse(fs.readFileSync(counter,'utf8')).counter+1}));
const server=http.createServer((q,s)=>{s.setHeader('content-type','application/json');s.end(JSON.stringify({ok:q.url==='/game-day/internal/alive'}));});
server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({component:'piraiders-app',event:'controller-available',url:'http://127.0.0.1:'+server.address().port+'/game-day'})));
setInterval(()=>{if(fs.existsSync(path.join(root,'..','restart-now'))){server.close();process.exit(75);}},20);
process.stdin.on('data',()=>{});process.stdin.resume();`,
  silent: `const fs=require('fs'),path=require('path');
const counter=path.resolve(__dirname,'..','data','courier','report-counter.json');
fs.writeFileSync(counter,JSON.stringify({counter:JSON.parse(fs.readFileSync(counter,'utf8')).counter+1}));
console.log('starting');setInterval(()=>{},1000);`,
  deaf: `const http=require('http');
const server=http.createServer((q,s)=>{s.setHeader('content-type','application/json');s.end(JSON.stringify({ok:true}));});
server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({component:'piraiders-app',event:'controller-available',url:'http://127.0.0.1:'+server.address().port+'/game-day'})));
process.stdin.on('data',()=>{});process.stdin.resume();`,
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
const children = new Set();
test.afterEach(() => { for (const child of children) child.kill('SIGKILL'); children.clear(); });
const tracked = spawnImpl => (...args) => { const child = spawnImpl(...args); children.add(child); return child; };
function run(home, plan, options = {}) {
  const p = options.proc || proc();
  return { p, done: sw.runVersion({ home, plan, argv: p.argv.slice(2), proc: p, nodeFor: () => process.execPath, probeEveryMs: 50, stopWaitMs: 500, ...options,
    spawnImpl: tracked(options.spawnImpl || require('node:child_process').spawn) }) };
}
async function until(check, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return true; await new Promise(r => setTimeout(r, 25)); }
  return false;
}

test('a good version: carried in, started, answers, settled; the version before kept', async () => {
  const { home, fresh } = setup();
  assert.deepEqual(await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() }), { code: 'SWITCH_REQUESTED', version: '1.4.3' });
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
    previous: null, target: null, since: null, quietUntil: null, discard: [], wentBack: null });
  const again = await sw.prepareStart({ home, now: T0 + 24 * 3600e3 });
  assert.equal(again.code, 'SWITCH_SETTLED');
  assert.equal(again.root, fresh);
  assert.ok(fs.existsSync(home));
});

test('a version that never answers: stopped at the end of its trial, the version before back with the counter carried', async () => {
  const { home, fresh } = setup({ next: 'silent' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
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

test('a version that ends by itself during its trial: gone back at once, the counter carried', async () => {
  const { home } = setup({ next: 'crash' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  const first = await sw.prepareStart({ home, now: T0 });
  const logged = [];
  assert.equal(await run(home, first, { now: () => T0 + 10, log: code => logged.push(code) }).done, 7);
  assert.deepEqual(logged, ['UPDATE_DID_NOT_START']);
  const after = record(home);
  assert.equal(after.state, 'settled');
  assert.equal(after.current, null);
  assert.deepEqual({ ...after.wentBack, at: null }, { from: '1.4.3', to: '1.4.2', code: 'UPDATE_DID_NOT_START', at: null });
  assert.equal(counter(home), 18);
  const next = await sw.prepareStart({ home, now: T0 + 2000 });
  assert.equal(next.code, 'SWITCH_SETTLED');
  assert.equal(next.root, home);
});

test('a trial kept after its quiet time whose version cannot start, or ends, or is gone, goes back: nothing is running to disturb', async () => {
  for (const broken of ['no node', 'ends', 'gone']) {
    const { home, fresh } = setup({ next: broken === 'ends' ? 'crash' : 'good' });
    await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
    await sw.prepareStart({ home, now: T0 });
    const late = T0 + sw.QUIET_MS + 60000;
    if (broken === 'gone') fs.rmSync(fresh, { recursive: true });
    const plan = await sw.prepareStart({ home, now: late });
    if (broken === 'gone') {
      assert.equal(plan.code, 'UPDATE_DID_NOT_START', broken);
      assert.equal(plan.root, home, broken);
      assert.equal(fs.existsSync(fresh), false, broken);
    } else {
      assert.equal(plan.code, 'SWITCH_TRIAL_KEPT', broken);
      const logged = [];
      const options = { now: () => late, log: code => logged.push(code) };
      if (broken === 'no node') options.nodeFor = root => path.join(root, 'runtime', 'missing-node');
      assert.notEqual(await run(home, plan, options).done, 0, broken);
      assert.equal(logged.at(-1), 'UPDATE_DID_NOT_START', broken);
    }
    assert.equal(record(home).current, null, broken);
    assert.equal(record(home).wentBack.code, 'UPDATE_DID_NOT_START', broken);
    const next = await sw.prepareStart({ home, now: late + 1000 });
    assert.deepEqual([next.code, next.root], ['SWITCH_SETTLED', home], broken);
  }
});

test('going back keeps the bundled CasparCG of the version it goes back to', async () => {
  const { home } = setup();
  writeTree(home, { 'runtime-software/caspar/casparcg.exe': 'caspar' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  const back = await sw.prepareStart({ home, now: T0 + 6 * 60000 });
  assert.equal(back.code, 'UPDATE_DID_NOT_START');
  assert.equal(back.carried, true);
  assert.equal(read(home, 'runtime-software/caspar/casparcg.exe'), 'caspar');
});

test('a carry that cannot finish leaves the folder it carries into as it was', async () => {
  const { home, fresh } = setup();
  writeTree(fresh, { 'app/data/courier/report-counter.json': '{"counter":40}', 'app/data/old-only.json': 'old', 'app/logs/x.log': 'log' });
  writeTree(home, { 'app/data/new-only.json': 'new' });
  const before = fs.readdirSync(path.join(fresh, 'app', 'data'), { recursive: true }).sort();
  const rename = fs.promises.rename;
  let moves = 0;
  fs.promises.rename = async (from, to) => { if (String(to).includes(path.sep + 'out' + path.sep) && ++moves === 2) throw Object.assign(Error('EBUSY'), { code: 'EBUSY' }); return rename(from, to); };
  try { await assert.rejects(unpack.carryState(home, fresh), { code: 'EBUSY' }); } finally { fs.promises.rename = rename; }
  assert.deepEqual(fs.readdirSync(path.join(fresh, 'app', 'data'), { recursive: true }).sort(), before);
  assert.equal(counter(fresh), 40);
  assert.equal(read(fresh, 'app/logs/x.log'), 'log');
  assert.equal(fs.existsSync(path.join(fresh, ...unpack.SWITCH_DIR.split('/'))), false);
  assert.equal(await unpack.carryState(home, fresh), Object.keys(STATE).length + 1);
  assert.equal(counter(fresh), 17);
  assert.equal(fs.existsSync(path.join(fresh, 'app', 'data', 'old-only.json')), false);
  assert.equal(read(fresh, 'app/data/new-only.json'), 'new');
});

const switchDir = root => path.join(root, ...unpack.SWITCH_DIR.split('/'));
const carries = root => (fs.existsSync(switchDir(root)) ? fs.readdirSync(switchDir(root)).filter(name => name.startsWith('carry-')) : []);
const moveIn = (from, to) => String(from).includes(path.sep + 'in' + path.sep) && !String(to).includes(path.sep + 'engine-switch' + path.sep);
const putBack = (from, to) => String(from).includes(path.sep + 'out' + path.sep) && !String(to).includes(path.sep + 'engine-switch' + path.sep);
function failRenames(when) {
  const rename = fs.promises.rename;
  let seen = 0;
  fs.promises.rename = async (from, to) => { if (when(from, to, () => ++seen)) throw Object.assign(Error('EPERM'), { code: 'EPERM' }); return rename(from, to); };
  return () => { fs.promises.rename = rename; };
}

test('a carry that fails while moving the new state in puts back the old state and removes the new', async () => {
  const { home, fresh } = setup();
  writeTree(fresh, { 'app/data/courier/report-counter.json': '{"counter":40}', 'app/data/old-only.json': 'old', 'app/logs/x.log': 'log' });
  const before = fs.readdirSync(path.join(fresh, 'app'), { recursive: true }).sort();
  const restore = failRenames((from, to, count) => moveIn(from, to) && count() === 2);
  try { await assert.rejects(unpack.carryState(home, fresh), { code: 'EPERM' }); } finally { restore(); }
  assert.deepEqual(fs.readdirSync(path.join(fresh, 'app'), { recursive: true }).sort(), before);
  assert.equal(counter(fresh), 40);
  assert.equal(fs.existsSync(path.join(fresh, 'app', 'config')), false);
  assert.equal(fs.existsSync(switchDir(fresh)), false);
});

test('a carry back whose old state cannot be put back keeps it, keeps the version it came from, and the next carry keeps it too', async () => {
  const { home, fresh } = setup({ next: 'silent' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  const restore = failRenames((from, to) => moveIn(from, to) || putBack(from, to));
  let back;
  try { back = await sw.prepareStart({ home, now: T0 + sw.TRIAL_MS }); } finally { restore(); }
  assert.deepEqual([back.code, back.root, back.carried], ['UPDATE_DID_NOT_START', home, false]);
  assert.equal(record(home).current, null);
  assert.deepEqual(record(home).discard, []);
  const [kept] = carries(home);
  assert.equal(read(path.join(switchDir(home), kept, 'out'), 'app/data/courier/report-counter.json'), '{"counter":17}');
  assert.deepEqual(await sw.removeOld({ home }), { code: 'SWITCH_CLEANED', removed: 0 });
  assert.ok(fs.existsSync(fresh));
  await unpack.carryState(fresh, home);
  assert.ok(carries(home).includes(kept));
  assert.equal(read(path.join(switchDir(home), kept, 'out'), 'app/data/courier/report-counter.json'), '{"counter":17}');
});

test('a work folder left by a crash is removed at the next carry unless it holds old state', async () => {
  const { home, fresh } = setup();
  writeTree(switchDir(fresh), { 'carry-copied/in/app/data/a.json': 'copy', 'carry-aside/out/app/data/b.json': 'old' });
  fs.mkdirSync(path.join(switchDir(fresh), 'carry-empty', 'out', 'app'), { recursive: true });
  writeTree(switchDir(fresh), { 'other/keep.json': 'x' });
  await unpack.carryState(home, fresh);
  assert.deepEqual(carries(fresh), ['carry-aside']);
  assert.equal(read(switchDir(fresh), 'other/keep.json'), 'x');
  assert.equal(counter(fresh), 17);
});

test('a left work folder whose old state cannot be looked at is kept at the next carry', async () => {
  const { home, fresh } = setup();
  writeTree(switchDir(fresh), { 'carry-held/out/app/data/b.json': 'old' });
  const readdir = fs.promises.readdir;
  fs.promises.readdir = async (dir, ...rest) => {
    if (String(dir).endsWith(path.join('carry-held', 'out'))) throw Object.assign(Error('EPERM'), { code: 'EPERM' });
    return readdir(dir, ...rest);
  };
  try { await unpack.carryState(home, fresh); } finally { fs.promises.readdir = readdir; }
  assert.deepEqual(carries(fresh), ['carry-held']);
  assert.equal(read(switchDir(fresh), 'carry-held/out/app/data/b.json'), 'old');
});

function withNewFolders(parent) {
  return version(path.join(parent, 'PiRaiders-1.4.4'), { commit: '4'.repeat(40), release: '1.4.4', extra: { 'tools/a.txt': 'a' },
    state: { 'tools/deep/s.json': 's', 'tools/wide/t.json': 't' } });
}
const intoTools = (from, to) => moveIn(from, to) && String(to).includes(path.sep + 'tools' + path.sep);

test('a carry that fails moving in removes the folders it made for it', async () => {
  const { parent, fresh } = setup();
  const source = withNewFolders(parent);
  const restore = failRenames(intoTools);
  try { await assert.rejects(unpack.carryState(source, fresh), { code: 'EPERM' }); } finally { restore(); }
  assert.equal(fs.existsSync(path.join(fresh, 'tools')), false);
  assert.equal(fs.existsSync(switchDir(fresh)), false);
});

test('a carry that fails moving in keeps a folder it made that still holds state it could not put back', async () => {
  const { parent, fresh } = setup();
  const source = withNewFolders(parent);
  const sendBack = (from, to) => !String(from).includes(path.sep + 'engine-switch' + path.sep) && String(to).includes(path.sep + 'engine-switch' + path.sep);
  const restore = failRenames((from, to, count) => (intoTools(from, to) && count() === 2) || sendBack(from, to));
  try { await assert.rejects(unpack.carryState(source, fresh), { code: 'EPERM' }); } finally { restore(); }
  const left = fs.readdirSync(path.join(fresh, 'tools'));
  assert.equal(left.length, 1);
  assert.ok(['deep', 'wide'].includes(left[0]));
  assert.equal(carries(fresh).length, 1);
});

test('the switch folder and the CasparCG copy are never carried, whatever their case', async () => {
  const { home, fresh } = setup();
  writeTree(home, { 'Runtime-Software/caspar.exe': 'theirs', 'App/Engine-Switch/note.json': 'theirs' });
  writeTree(fresh, { 'Runtime-Software/caspar.exe': 'mine', 'App/Engine-Switch/note.json': 'mine' });
  await unpack.carryState(home, fresh);
  assert.equal(read(fresh, 'Runtime-Software/caspar.exe'), 'mine');
  assert.equal(read(fresh, 'App/Engine-Switch/note.json'), 'mine');
  assert.equal(counter(fresh), 17);
});

test('a start during the 5 minutes of a trial runs the trial again; from the 5 minutes on it goes back', async () => {
  const { home, fresh } = setup({ next: 'crash' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  const again = await sw.prepareStart({ home, now: T0 + sw.TRIAL_MS - 1 });
  assert.deepEqual([again.code, again.root, again.trial, again.since], ['SWITCH_TRIAL', fresh, true, T0]);
  assert.equal(record(home).state, 'trial');
  const back = await sw.prepareStart({ home, now: T0 + sw.TRIAL_MS });
  assert.deepEqual([back.code, back.root], ['UPDATE_DID_NOT_START', home]);
});

test('going back at a start whose record cannot be written still runs the version before', async () => {
  const { home } = setup({ next: 'silent' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  const restore = failRecordWrites(1);
  let plan;
  try { plan = await sw.prepareStart({ home, now: T0 + sw.TRIAL_MS }); } finally { restore(); }
  assert.deepEqual(plan, { root: home, trial: false, code: 'SWITCH_WRITE_FAILED', carried: true });
  assert.equal(record(home).state, 'trial');
});

test('a going back whose record was not written never carries again over the version that ran since', async () => {
  const { home, fresh } = setup({ next: 'silent' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  writeTree(fresh, { 'app/data/courier/report-counter.json': '{"counter":20}' });
  const restore = failRecordWrites(1);
  let plan;
  try { plan = await sw.prepareStart({ home, now: T0 + sw.TRIAL_MS }); } finally { restore(); }
  assert.deepEqual([plan.code, plan.root, plan.carried], ['SWITCH_WRITE_FAILED', home, true]);
  assert.equal(counter(home), 20);
  writeTree(home, { 'app/data/courier/report-counter.json': '{"counter":99}' });
  const next = await sw.prepareStart({ home, now: T0 + sw.TRIAL_MS + 60000 });
  assert.deepEqual([next.code, next.root, next.trial, next.carried], ['UPDATE_DID_NOT_START', home, false, true]);
  assert.equal(counter(home), 99);
  assert.deepEqual([record(home).state, record(home).current, record(home).discard], ['settled', null, ['PiRaiders-1.4.3']]);
});

test('a trial stopped whose going back was not written goes back at the next start, even inside its 5 minutes', async () => {
  const { home, fresh } = setup({ next: 'silent' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  writeTree(fresh, { 'app/data/courier/report-counter.json': '{"counter":20}' });
  const restore = failRecordWrites(1);
  let back;
  try { back = await sw.expire({ home, current: 'PiRaiders-1.4.3', now: T0 + 60000 }); } finally { restore(); }
  assert.deepEqual([back.code, back.carried], ['SWITCH_WRITE_FAILED', true]);
  writeTree(home, { 'app/data/courier/report-counter.json': '{"counter":99}' });
  const next = await sw.prepareStart({ home, now: T0 + 120000 });
  assert.deepEqual([next.code, next.root, next.trial], ['UPDATE_DID_NOT_START', home, false]);
  assert.equal(counter(home), 99);
  assert.equal(record(home).state, 'settled');
});

test('a mark left by an earlier trial of the same folder does not send a new trial back', async () => {
  const { home, fresh } = setup();
  writeTree(switchDir(fresh), { 'went-back.json': JSON.stringify({ format: 'piraiders-engine-went-back', formatVersion: 1, current: 'PiRaiders-1.4.3',
    since: new Date(T0 - 86400000).toISOString(), step: 'carried' }) });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  const again = await sw.prepareStart({ home, now: T0 + 60000 });
  assert.deepEqual([again.code, again.root, again.trial], ['SWITCH_TRIAL', fresh, true]);
});

const leaveMark = (fresh, more = {}) => writeTree(switchDir(fresh), { 'went-back.json': JSON.stringify({ format: 'piraiders-engine-went-back',
  formatVersion: 1, current: 'PiRaiders-1.4.3', since: new Date(T0).toISOString(), step: 'carrying', ...more }) });
async function trialWithMark(more) {
  const { home, fresh } = setup({ next: 'silent' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  writeTree(fresh, { 'app/data/courier/report-counter.json': '{"counter":20}' });
  leaveMark(fresh, more);
  return { home, fresh };
}

test('a going back that stopped while carrying never carries again and keeps the version it came from', async () => {
  const { home, fresh } = await trialWithMark();
  const back = await sw.expire({ home, current: 'PiRaiders-1.4.3', now: T0 + 60000 });
  assert.deepEqual([back.code, back.root, back.carried], ['UPDATE_DID_NOT_START', home, false]);
  assert.equal(counter(home), 17);
  assert.equal(counter(fresh), 20);
  assert.deepEqual([record(home).state, record(home).current, record(home).discard], ['settled', null, []]);
});

test('a start inside the 5 minutes of a trial that was going back, carrying, goes back without carrying', async () => {
  const { home, fresh } = await trialWithMark();
  const next = await sw.prepareStart({ home, now: T0 + 60000 });
  assert.deepEqual([next.code, next.root, next.trial, next.carried], ['UPDATE_DID_NOT_START', home, false, false]);
  assert.equal(counter(home), 17);
  assert.equal(counter(fresh), 20);
  assert.deepEqual(record(home).discard, []);
});

test('a mark for another version, or with an unknown step, is no mark: the trial runs again', async () => {
  for (const more of [{ current: 'PiRaiders-1.4.4', step: 'carried' }, { step: 'done' }]) {
    const { home, fresh } = await trialWithMark(more);
    const again = await sw.prepareStart({ home, now: T0 + 60000 });
    assert.deepEqual([again.code, again.root, again.trial], ['SWITCH_TRIAL', fresh, true], JSON.stringify(more));
    assert.equal(record(home).state, 'trial');
  }
});

test('a going back that cannot leave its mark carries nothing and keeps the version it came from', async () => {
  const { home, fresh } = setup({ next: 'silent' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  writeTree(fresh, { 'app/data/courier/report-counter.json': '{"counter":20}' });
  const open = fs.promises.open;
  fs.promises.open = async (file, ...rest) => {
    if (String(file).includes('went-back.json')) throw Object.assign(Error('EIO'), { code: 'EIO' });
    return open(file, ...rest);
  };
  let back;
  try { back = await sw.prepareStart({ home, now: T0 + sw.TRIAL_MS }); } finally { fs.promises.open = open; }
  assert.deepEqual([back.code, back.root, back.carried], ['UPDATE_DID_NOT_START', home, false]);
  assert.equal(counter(home), 17);
  assert.equal(counter(fresh), 20);
  assert.deepEqual(record(home).discard, []);
});

test('a going back whose record cannot be written at the end of a run is logged', async () => {
  const { home } = setup({ next: 'crash' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  const plan = await sw.prepareStart({ home, now: T0 });
  const restore = failRecordWrites(1);
  const logged = [];
  try { assert.equal(await run(home, plan, { now: () => T0 + 1000, log: code => logged.push(code) }).done, 7); } finally { restore(); }
  assert.deepEqual(logged, ['SWITCH_WRITE_FAILED']);
  assert.equal(record(home).state, 'trial');
});

test('the quiet time is at most 30 minutes, also in a record', () => {
  assert.equal(sw.QUIET_MS, 30 * 60 * 1000);
});

test('a trial plan without a usable quiet time, or a clock before its start, is never stopped at its deadline', async () => {
  for (const [change, at] of [[{ quietUntil: undefined }, 0], [{ quietUntil: NaN }, 0], [{ since: NaN }, 0], [{}, -sw.TRIAL_MS - 1000],
    [{ quietUntil: T0 + sw.TRIAL_MS + 500 }, 0]]) {
    const { home } = setup({ next: 'silent' });
    await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
    const plan = await sw.prepareStart({ home, now: T0 });
    let child;
    const logged = [];
    const { done } = run(home, { ...plan, ...change }, { now: () => T0 + sw.TRIAL_MS + at, trialMs: 50, log: code => logged.push(code),
      spawnImpl: (...args) => (child = require('node:child_process').spawn(...args)) });
    assert.ok(await until(() => logged.includes('SWITCH_TRIAL_KEPT')), JSON.stringify(change));
    await new Promise(r => setTimeout(r, 700));
    assert.equal(child.exitCode, null, JSON.stringify(change));
    assert.equal(child.signalCode, null, JSON.stringify(change));
    child.kill();
    await done;
  }
});

test('a version stopped at the end of its trial ends with 1, even when it exits cleanly on the stop', async () => {
  const { home } = setup();
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  const plan = await sw.prepareStart({ home, now: T0 });
  const logged = [];
  const { done } = run(home, plan, { now: () => T0 + sw.TRIAL_MS - 300, probe: async () => false, log: code => logged.push(code) });
  assert.equal(await done, 1);
  assert.deepEqual(logged, ['UPDATE_DID_NOT_START']);
  assert.equal(record(home).current, null);
});

test('an answer that arrives after the trial was stopped does not settle it', async () => {
  const { home } = setup({ next: 'deaf' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  const plan = await sw.prepareStart({ home, now: T0 });
  const logged = [];
  const { done } = run(home, plan, { now: () => T0 + sw.TRIAL_MS - 300, stopWaitMs: 1500, log: code => logged.push(code),
    probe: () => new Promise(r => setTimeout(() => r(true), 600)) });
  assert.equal(await done, 1);
  assert.deepEqual(logged, ['UPDATE_DID_NOT_START']);
  assert.equal(record(home).current, null);
  assert.equal(record(home).wentBack.code, 'UPDATE_DID_NOT_START');
});

test('a clock that went back during a trial: game state not known, so the version that was running stays', async () => {
  const { home, fresh } = setup();
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  const kept = await sw.prepareStart({ home, now: T0 - 1 });
  assert.equal(kept.code, 'SWITCH_TRIAL_KEPT');
  assert.equal(kept.root, fresh);
  assert.equal(record(home).state, 'trial');
});

test('a switch whose state cannot be carried does not happen', async () => {
  const { home } = setup({ extra: { 'app/scripts/lib/new.cjs': 'new' } });
  writeTree(home, { 'app/scripts/lib/NEW.cjs': 'state' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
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
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  await unpack.carryState(fresh, home);
  assert.equal(record(home).state, 'trial');
  assert.equal(fs.existsSync(path.join(fresh, ...unpack.SWITCH_DIR.split('/'))), false);
});

test('a request for the current version or the version before is refused and writes nothing', async () => {
  const { parent, home } = setup();
  version(path.join(parent, 'PiRaiders-1.4.4'), { commit: '4'.repeat(40), release: '1.4.4' });
  for (const [to, at] of [['PiRaiders-1.4.3', T0], ['PiRaiders-1.4.4', T0 + 3600e3]]) {
    await sw.requestSwitch({ home, to, timing: clear(at) });
    await sw.prepareStart({ home, now: at });
    await sw.settle({ home, current: to });
  }
  const before = read(home, sw.RECORD_FILE);
  assert.equal(record(home).previous, 'PiRaiders-1.4.3');
  for (const to of ['PiRaiders-1.4.4', 'piraiders-1.4.3'])
    assert.deepEqual(await sw.requestSwitch({ home, to, timing: clear(T0 + 7200e3) }), { code: 'SWITCH_TARGET_INVALID' }, to);
  assert.equal(read(home, sw.RECORD_FILE), before);
});

test('requests refused: during a trial or a pending switch, a target that is not an installed version, home, a bad name', async () => {
  const { parent, home } = setup();
  version(path.join(parent, 'By-hand'), { commit: '3'.repeat(40) });
  for (const to of ['..', 'a/b', '', '.hidden', 'trailing.', 'PiRaiders-Development', 'piraiders-development', 'Missing', 'By-hand'])
    assert.equal((await sw.requestSwitch({ home, to })).code, 'SWITCH_TARGET_INVALID', to);
  assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() })).code, 'SWITCH_REQUESTED');
  assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() })).code, 'SWITCH_BUSY');
  await sw.prepareStart({ home, now: T0 });
  assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() })).code, 'SWITCH_BUSY');
  assert.equal((await sw.removeOld({ home })).code, 'SWITCH_BUSY');
});

test('a record that cannot be read starts this folder and changes nothing', async () => {
  const { home } = setup();
  for (const bad of ['{', '{"format":"piraiders-engine-switch"}', JSON.stringify({ format: sw.FORMAT, formatVersion: 1, state: 'settled',
    current: '..', previous: null, target: null, since: null, quietUntil: null, discard: [], wentBack: null }), JSON.stringify({ format: sw.FORMAT, formatVersion: 1,
    state: 'settled', current: 'PiRaiders-Development', previous: null, target: null, since: null, quietUntil: null, discard: [], wentBack: null })]) {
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
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  await sw.settle({ home, current: 'PiRaiders-1.4.3' });
  assert.deepEqual(await sw.removeOld({ home }), { code: 'SWITCH_CLEANED', removed: 0 });
  assert.ok(fs.existsSync(home));
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.4', timing: clear() });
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
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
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

const iso = ms => new Date(ms).toISOString();
const game = (start, minutes = 180) => ({ start: iso(start), end: iso(start + minutes * 60000) });
function failRecordWrites(times) {
  const rename = fs.promises.rename;
  let left = times;
  failRecordWrites.stop = () => { left = 0; };
  fs.promises.rename = async (from, to) => {
    if (String(to).endsWith('record.json') && left > 0) { left--; throw Object.assign(Error('EIO'), { code: 'EIO' }); }
    return rename(from, to);
  };
  return () => { fs.promises.rename = rename; };
}

test('a switch is asked for only when Q-146 says install; its quiet time ends at the next game or after 30 minutes', async () => {
  const { home } = setup();
  const file = path.join(home, ...sw.RECORD_FILE.split('/'));
  const asks = [[undefined, 'UPDATE_WAIT_CLOCK'], [clear(T0, { engineGames: [game(T0 - 60000)] }), 'UPDATE_WAIT_GAME_ON'],
    [clear(T0, { courierGames: null }), 'UPDATE_WAIT_GAMES_UNKNOWN'], [clear(T0, { onOutput: null }), 'UPDATE_WAIT_ON_OUTPUT'],
    [clear(T0, { courierGames: [game(T0 + 600000)] }), 'UPDATE_ASK_GAME_SOON'], [clear(T0, { now: false, mode: 'fast', engineGames: [game(T0 + 3600e3)] }), 'UPDATE_WAIT_GAME_SOON']];
  for (const [timing, code] of asks) {
    assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing })).code, code);
    assert.equal(fs.existsSync(file), false, code);
  }
  assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear(T0, { confirmed: true, courierGames: [game(T0 + 600000)] }) })).code, 'SWITCH_REQUESTED');
  assert.deepEqual([record(home).since, record(home).quietUntil], [iso(T0), iso(T0 + 600000)]);
  const other = setup().home;
  await sw.requestSwitch({ home: other, to: 'PiRaiders-1.4.3', timing: clear(T0, { engineGames: [game(T0 - 86400e3)], courierGames: [game(T0 + 86400e3)] }) });
  assert.equal(record(other).quietUntil, iso(T0 + sw.QUIET_MS));
});

test('a restart after the quiet time (a crash during a game) never switches: the request is dropped, nothing carried', async () => {
  for (const [at, timing] of [[T0 + sw.QUIET_MS, clear()], [T0 - 1, clear()], [T0 + 600000, clear(T0, { confirmed: true, engineGames: [game(T0 + 600000)] })]]) {
    const { home, fresh } = setup();
    assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing })).code, 'SWITCH_REQUESTED');
    const plan = await sw.prepareStart({ home, now: at });
    assert.deepEqual(plan, { root: home, trial: false, code: 'SWITCH_REQUEST_EXPIRED' });
    assert.equal(fs.existsSync(path.join(fresh, 'app', 'data', 'courier', 'report-counter.json')), false);
    assert.deepEqual(record(home), { format: sw.FORMAT, formatVersion: 1, state: 'settled', current: null, previous: null, target: null,
      since: null, quietUntil: null, discard: ['PiRaiders-1.4.3'], wentBack: null });
  }
});

test('a trial found after its quiet time stays on the version that was running; no going back during a game', async () => {
  const { home, fresh } = setup();
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  const kept = await sw.prepareStart({ home, now: T0 + sw.QUIET_MS });
  assert.equal(kept.code, 'SWITCH_TRIAL_KEPT');
  assert.equal(kept.root, fresh);
  assert.equal(kept.trial, true);
  assert.equal(record(home).state, 'trial');
  assert.equal(counter(home), 17);
});

test('a trial whose 5 minutes end after its quiet time is not stopped; it settles once it answers', async () => {
  const { home } = setup({ next: 'silent' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  const plan = await sw.prepareStart({ home, now: T0 });
  let child;
  const logged = [];
  const { p, done } = run(home, { ...plan, quietUntil: T0 + sw.TRIAL_MS }, { now: () => T0 + sw.TRIAL_MS - 300, log: code => logged.push(code),
    spawnImpl: (...args) => (child = require('node:child_process').spawn(...args)) });
  assert.ok(await until(() => logged.includes('SWITCH_TRIAL_KEPT')));
  await new Promise(r => setTimeout(r, 1000));
  assert.equal(child.exitCode, null);
  assert.equal(child.signalCode, null);
  assert.equal(record(home).state, 'trial');
  p.stdin.end();
  child.kill();
  await done;
  assert.equal(record(home).state, 'trial');
  assert.equal(record(home).current, 'PiRaiders-1.4.3');
});

test('a version that announces itself but does not answer ok is never settled', async () => {
  const { home } = setup();
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  const plan = await sw.prepareStart({ home, now: T0 });
  let asked = 0;
  const { p, done } = run(home, plan, { now: () => T0, probe: async url => { asked++; assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/game-day$/); return false; } });
  assert.ok(await until(() => asked >= 3));
  assert.equal(record(home).state, 'trial');
  p.stdin.end();
  assert.equal(await done, 0);
  assert.equal(record(home).state, 'trial');
});

test('the probe asks the alive route and takes only 200 with ok true', async () => {
  const http = require('node:http');
  const answers = [[200, '{"ok":true}', true], [500, '{"ok":true}', false], [200, '{"ok":false}', false], [200, 'garbage', false],
    [200, '{"ok":"true"}', false], [200, JSON.stringify({ ok: true, pad: 'x'.repeat(5000) }), false], ['slow', '', false]];
  for (const [status, body, expected] of answers) {
    const seen = [];
    const server = http.createServer((q, s) => { seen.push(q.url); if (status === 'slow') return; s.statusCode = status; s.end(body); });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const url = 'http://127.0.0.1:' + server.address().port + '/game-day';
    try {
      assert.equal(await sw.probeAlive(url, { timeoutMs: 200 }), expected, String(status) + body.slice(0, 20));
      assert.deepEqual(seen, ['/game-day/internal/alive']);
    } finally {
      server.closeAllConnections();
      await new Promise(r => server.close(r));
    }
  }
  assert.equal(await sw.probeAlive('not a url'), false);
});

test('a settle that cannot be written is tried again until the healthy version is settled', async () => {
  const { home } = setup();
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  const plan = await sw.prepareStart({ home, now: T0 });
  const restore = failRecordWrites(3);
  try {
    const logged = [];
    const { p, done } = run(home, plan, { now: () => T0 + 1000, log: code => logged.push(code) });
    assert.ok(await until(() => record(home).state === 'settled'));
    p.stdin.end();
    assert.equal(await done, 0);
    assert.deepEqual(logged, ['SWITCH_WRITE_FAILED', 'UPDATE_SWITCHED']);
  } finally { restore(); }
});

test('a settle still failing when the healthy version ends is tried once more then', async () => {
  const { home } = setup();
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  const plan = await sw.prepareStart({ home, now: T0 });
  const restore = failRecordWrites(Infinity);
  try {
    const logged = [];
    const { p, done } = run(home, plan, { now: () => T0 + 1000, probeEveryMs: 60000, log: code => logged.push(code) });
    assert.ok(await until(() => logged.includes('SWITCH_WRITE_FAILED')));
    assert.equal(record(home).state, 'trial');
    failRecordWrites.stop();
    p.stdin.end();
    assert.equal(await done, 0);
    assert.equal(record(home).state, 'settled');
  } finally { restore(); }
});

test('a trial that cannot be recorded does not run the new version', async () => {
  const { home } = setup();
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  const restore = failRecordWrites(1);
  let plan;
  try { plan = await sw.prepareStart({ home, now: T0 }); } finally { restore(); }
  assert.deepEqual(plan, { root: home, trial: false, code: 'SWITCH_WRITE_FAILED' });
  assert.equal(record(home).state, 'pending');
});

test('going back when the version before is gone runs this folder, the state carried back', async () => {
  const { parent, home, fresh } = setup();
  const later = version(path.join(parent, 'PiRaiders-1.4.4'), { app: 'silent', commit: '4'.repeat(40), release: '1.4.4' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  await sw.settle({ home, current: 'PiRaiders-1.4.3' });
  const t1 = T0 + 3600e3;
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.4', timing: clear(t1) });
  await sw.prepareStart({ home, now: t1 });
  assert.equal(record(home).previous, 'PiRaiders-1.4.3');
  fs.rmSync(fresh, { recursive: true });
  const back = await sw.prepareStart({ home, now: t1 + sw.TRIAL_MS });
  assert.equal(back.code, 'UPDATE_DID_NOT_START');
  assert.equal(back.root, home);
  assert.equal(back.carried, true);
  assert.equal(counter(later), 17);
  const after = record(home);
  assert.equal(after.current, null);
  assert.deepEqual({ ...after.wentBack, at: null }, { from: '1.4.4', to: '1.4.2', code: 'UPDATE_DID_NOT_START', at: null });
  assert.equal((await sw.prepareStart({ home, now: t1 + sw.TRIAL_MS + 1 })).root, home);
});

test('a missing current or target folder runs this folder', async () => {
  const a = setup();
  await sw.requestSwitch({ home: a.home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home: a.home, now: T0 });
  await sw.settle({ home: a.home, current: 'PiRaiders-1.4.3' });
  fs.rmSync(a.fresh, { recursive: true });
  assert.deepEqual(await sw.prepareStart({ home: a.home, now: T0 + 1 }), { root: a.home, trial: false, code: 'SWITCH_CURRENT_MISSING' });
  const b = setup();
  await sw.requestSwitch({ home: b.home, to: 'PiRaiders-1.4.3', timing: clear() });
  fs.rmSync(b.fresh, { recursive: true });
  const plan = await sw.prepareStart({ home: b.home, now: T0 });
  assert.equal(plan.code, 'UPDATE_SWITCH_FAILED');
  assert.equal(plan.root, b.home);
  assert.equal(record(b.home).state, 'settled');
  assert.equal(record(b.home).wentBack.from, null);
  const c = setup();
  const elsewhere = version(path.join(c.parent, 'Elsewhere'), { commit: '5'.repeat(40), release: '1.4.3' });
  await sw.requestSwitch({ home: c.home, to: 'PiRaiders-1.4.3', timing: clear() });
  fs.rmSync(c.fresh, { recursive: true });
  fs.symlinkSync(elsewhere, c.fresh, 'junction');
  assert.equal((await sw.prepareStart({ home: c.home, now: T0 })).code, 'UPDATE_SWITCH_FAILED');
  assert.equal(fs.existsSync(path.join(elsewhere, 'app', 'data', 'courier', 'report-counter.json')), false);
  const d = setup();
  const later = version(path.join(d.parent, 'PiRaiders-1.4.4'), { commit: '4'.repeat(40), release: '1.4.4' });
  await sw.requestSwitch({ home: d.home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home: d.home, now: T0 });
  await sw.settle({ home: d.home, current: 'PiRaiders-1.4.3' });
  fs.rmSync(d.fresh, { recursive: true });
  await sw.requestSwitch({ home: d.home, to: 'PiRaiders-1.4.4', timing: clear(T0 + 3600e3) });
  const switched = await sw.prepareStart({ home: d.home, now: T0 + 3600e3 });
  assert.equal(switched.code, 'SWITCH_TRIAL');
  assert.equal(switched.root, later);
  assert.equal(counter(later), 17);
  assert.equal(record(d.home).previous, null);
});

test('settle and going back ignore a child that is not the version on trial', async () => {
  const { home } = setup();
  assert.equal((await sw.settle({ home, current: 'PiRaiders-1.4.3' })).code, 'SWITCH_BUSY');
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  assert.equal((await sw.settle({ home, current: 'PiRaiders-1.4.3' })).code, 'SWITCH_BUSY');
  await sw.prepareStart({ home, now: T0 });
  const before = read(home, sw.RECORD_FILE);
  assert.equal((await sw.settle({ home, current: 'PiRaiders-1.4.4' })).code, 'SWITCH_BUSY');
  assert.equal((await sw.expire({ home, current: 'PiRaiders-1.4.4', now: T0 + 1 })).code, 'SWITCH_BUSY');
  assert.equal(read(home, sw.RECORD_FILE), before);
  assert.equal((await sw.settle({ home, current: 'PiRaiders-1.4.3' })).code, 'UPDATE_SWITCHED');
  const settled = read(home, sw.RECORD_FILE);
  assert.equal((await sw.settle({ home, current: 'PiRaiders-1.4.3' })).code, 'SWITCH_BUSY');
  assert.equal((await sw.expire({ home, current: 'PiRaiders-1.4.3', now: T0 + 1 })).code, 'SWITCH_BUSY');
  assert.equal(read(home, sw.RECORD_FILE), settled);
});

test('an old version Windows lets go of only in part is still removed the next time', async t => {
  const { home, parent } = setup();
  const old = version(path.join(parent, 'PiRaiders-1.4.4'), { commit: '4'.repeat(40), release: '1.4.4' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  await sw.settle({ home, current: 'PiRaiders-1.4.3' });
  writeTree(home, { [sw.RECORD_FILE]: JSON.stringify({ ...record(home), discard: ['PiRaiders-1.4.4'] }) });
  const rm = fs.promises.rm;
  let removed = 0;
  t.mock.method(fs.promises, 'rm', async (target, options) => {
    if (removed++) throw Object.assign(Error('in use'), { code: 'EBUSY' });
    // As Windows does for one call on a whole folder: some files go, then one is in use.
    if (target === old) { fs.unlinkSync(path.join(old, packs.BUILD_MANIFEST)); throw Object.assign(Error('in use'), { code: 'EBUSY' }); }
    return rm(target, options);
  });
  assert.deepEqual(await sw.removeOld({ home }), { code: 'SWITCH_CLEANED', removed: 0 });
  assert.ok(fs.existsSync(path.join(old, packs.BUILD_MANIFEST)));
  assert.deepEqual(record(home).discard, ['PiRaiders-1.4.4']);
  t.mock.restoreAll();
  // Everything goes but the folder itself, which a window still has open.
  t.mock.method(fs.promises, 'rm', async (target, options) => {
    if (target !== old) return rm(target, options);
    fs.unlinkSync(path.join(old, packs.BUILD_MANIFEST)); throw Object.assign(Error('in use'), { code: 'EBUSY' });
  });
  assert.deepEqual(await sw.removeOld({ home }), { code: 'SWITCH_CLEANED', removed: 0 });
  assert.deepEqual(fs.readdirSync(old), []);
  t.mock.restoreAll();
  assert.deepEqual(await sw.removeOld({ home }), { code: 'SWITCH_CLEANED', removed: 1 });
  assert.equal(fs.existsSync(old), false);
});

test('once settled, the first folder and the version before hold the running version\u2019s videos as the same files, and none it cleared', async () => {
  const { parent, home, fresh } = setup(), before = path.join(parent, 'PiRaiders-1.4.1'), kept = n => 'app/cache/videos/' + n.repeat(64) + '.mp4';
  const id = (root, n) => fs.statSync(path.join(root, kept(n)), { bigint: true }).ino, there = (root, n) => fs.existsSync(path.join(root, kept(n)));
  for (const root of [home, before]) writeTree(root, { [kept('a')]: 'video a', [kept('b')]: 'cleared', [kept('c')]: 'cut', 'app/cache/videos/other.mp4': 'other' });
  writeTree(fresh, { [kept('a')]: 'video a', [kept('c')]: 'whole c' });
  const at = more => writeTree(home, { [sw.RECORD_FILE]: JSON.stringify({ format: sw.FORMAT, formatVersion: 1, state: 'settled', current: path.basename(fresh), previous: path.basename(before), target: null, since: null, quietUntil: null, discard: [], wentBack: null, ...more }) });
  at({ state: 'trial', since: new Date(T0).toISOString(), quietUntil: new Date(T0 + 1).toISOString() });
  assert.equal(await sw.shareVideos({ home, root: fresh }), 0, 'not on trial: that may still go back');
  at({}); assert.equal(await sw.shareVideos({ home, root: home }), 0, 'the first folder runs after all: its own videos are in use'); assert.ok(there(home, 'b'));
  const link = fs.promises.link; fs.promises.link = async () => { throw Object.assign(Error('EPERM'), { code: 'EPERM' }); };
  try { await sw.shareVideos({ home, root: fresh }); } finally { fs.promises.link = link; }
  assert.equal(read(home, kept('a')), 'video a', 'a drive without second names keeps its copy');
  await sw.shareVideos({ home, root: fresh });
  for (const root of [home, before]) {
    assert.equal(id(root, 'a'), id(fresh, 'a')); assert.equal(there(root, 'b'), false); assert.equal(read(root, kept('c')), 'cut', 'another length is left'); assert.equal(read(root, 'app/cache/videos/other.mp4'), 'other');
  }
  assert.equal(await sw.shareVideos({ home, root: fresh }), 0, 'nothing left to do');
  fs.rmSync(path.join(fresh, 'app/cache'), { recursive: true }); assert.equal(await sw.shareVideos({ home, root: fresh }), 0); assert.ok(there(home, 'a'), 'no store to go by, nothing taken');
});
test('removeOld never removes the current version or a link, even when the record lists them', async () => {
  const { parent, home, fresh } = setup();
  const other = version(path.join(parent, 'PiRaiders-1.4.4'), { commit: '4'.repeat(40), release: '1.4.4' });
  fs.symlinkSync(other, path.join(parent, 'Linked'), 'junction');
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  await sw.settle({ home, current: 'PiRaiders-1.4.3' });
  writeTree(home, { [sw.RECORD_FILE]: JSON.stringify({ ...record(home), discard: ['PiRaiders-1.4.3', 'piraiders-1.4.3', 'Linked'] }) });
  assert.deepEqual(await sw.removeOld({ home }), { code: 'SWITCH_CLEANED', removed: 0 });
  assert.ok(fs.existsSync(path.join(fresh, packs.BUILD_MANIFEST)));
  assert.ok(fs.lstatSync(path.join(parent, 'Linked')).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(other, packs.BUILD_MANIFEST)));
});

test('child arguments: a relative path that leaves this folder is kept; a name that starts with two dots inside it is mapped', () => {
  const home = path.join(os.tmpdir(), 'switch-args', 'Home');
  const root = path.join(os.tmpdir(), 'switch-args', 'V2');
  const entry = path.join(root, 'app', 'scripts', 'piraiders-app.cjs');
  const outside = path.relative(process.cwd(), path.join(home, '..', 'elsewhere', 'machine.json'));
  assert.deepEqual(sw.childArguments(home, root, [outside]), [entry, path.resolve(outside)]);
  assert.deepEqual(sw.childArguments(home, root, [path.relative(process.cwd(), path.dirname(home))]), [entry, path.dirname(home)]);
  assert.deepEqual(sw.childArguments(home, root, [path.join(home, '..machine.json')]), [entry, path.join(root, '..machine.json')]);
  assert.deepEqual(sw.childArguments(home, root, [home]), [entry, home]);
});

test('record checks: anything outside the format runs this folder and changes nothing', async () => {
  const base = { format: sw.FORMAT, formatVersion: 1, state: 'pending', current: null, previous: null, target: 'PiRaiders-1.4.3',
    since: iso(T0), quietUntil: iso(T0 + sw.QUIET_MS), discard: [], wentBack: null };
  const settled = { ...base, state: 'settled', target: null, since: null, quietUntil: null };
  const trial = { ...base, state: 'trial', current: 'PiRaiders-1.4.3', target: null };
  const bad = [{ ...base, formatVersion: 2 }, { ...base, format: 'other' }, { ...base, state: 'done' }, { ...base, extra: 1 },
    (({ wentBack, ...rest }) => rest)(base), { ...base, discard: ['..'] }, { ...base, discard: Array.from({ length: 9 }, (_, i) => 'Old-' + i) },
    { ...base, discard: 'Old' }, { ...settled, current: 'V-A', previous: 'v-a' }, { ...base, current: 'PiRaiders-1.4.3' },
    { ...base, previous: 'piraiders-1.4.3' }, { ...base, target: null }, { ...settled, target: 'PiRaiders-1.4.3' },
    { ...trial, target: 'PiRaiders-1.4.4' }, { ...settled, since: iso(T0) }, { ...settled, quietUntil: iso(T0) }, { ...base, since: null },
    { ...trial, quietUntil: null }, { ...trial, current: null }, { ...base, quietUntil: iso(T0) }, { ...base, since: '2026-12-17T08:00:00Z' }, { ...base, quietUntil: iso(T0 + sw.QUIET_MS + 1) },
    { ...settled, wentBack: { from: null, to: null, code: 'OTHER', at: iso(T0) } }];
  const { home } = setup();
  for (const value of bad) {
    const text = JSON.stringify(value);
    writeTree(home, { [sw.RECORD_FILE]: text });
    assert.deepEqual(await sw.prepareStart({ home, now: T0 }), { root: home, trial: false, code: 'SWITCH_RECORD_INVALID' }, text);
    assert.equal(read(home, sw.RECORD_FILE), text);
  }
  const big = JSON.stringify(settled) + ' '.repeat(4100);
  writeTree(home, { [sw.RECORD_FILE]: big });
  assert.equal((await sw.prepareStart({ home, now: T0 })).code, 'SWITCH_RECORD_INVALID');
  for (const value of [settled, { ...settled, wentBack: { from: '1.4.3', to: null, code: 'UPDATE_SWITCH_FAILED', at: iso(T0) } }, base]) {
    writeTree(home, { [sw.RECORD_FILE]: JSON.stringify(value) });
    assert.notEqual((await sw.prepareStart({ home, now: T0 })).code, 'SWITCH_RECORD_INVALID', value.state);
  }
});

test('a pending switch can be dropped before the restart: only that one, and the went-back note given back', async () => {
  const { home } = setup();
  assert.deepEqual(await sw.cancelSwitch({ home, to: 'PiRaiders-1.4.3' }), { code: 'SWITCH_BUSY' });
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  assert.deepEqual(await sw.cancelSwitch({ home, to: 'PiRaiders-Other' }), { code: 'SWITCH_BUSY' });
  assert.equal(record(home).state, 'pending');
  await assert.rejects(sw.cancelSwitch({ home, to: 'PiRaiders-1.4.3', wentBack: { from: 'x' } }), { code: 'SWITCH_RECORD_INVALID' });
  const wentBack = { from: '1.4.1', to: '1.4.2', code: 'UPDATE_DID_NOT_START', at: '2026-12-17T07:00:00.000Z' };
  assert.deepEqual(await sw.cancelSwitch({ home, to: 'PiRaiders-1.4.3', wentBack }), { code: 'SWITCH_CANCELLED' });
  const after = record(home);
  assert.equal(after.state, 'settled');
  assert.equal(after.target, null);
  assert.equal(after.since, null);
  assert.deepEqual(after.wentBack, wentBack);
});

test('a pending switch is dropped only from a record that reads and only while pending; a write that fails leaves it pending', async () => {
  const { home } = setup();
  writeTree(home, { [sw.RECORD_FILE]: '{' });
  await assert.rejects(sw.cancelSwitch({ home, to: 'PiRaiders-1.4.3' }), { code: 'SWITCH_RECORD_INVALID' });
  assert.equal(read(home, sw.RECORD_FILE), '{');
  fs.rmSync(path.join(home, ...sw.RECORD_FILE.split('/')));
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  const restore = failRecordWrites(1);
  try { await assert.rejects(sw.cancelSwitch({ home, to: 'PiRaiders-1.4.3' }), { code: 'SWITCH_WRITE_FAILED' }); } finally { restore(); }
  assert.equal(record(home).state, 'pending');
  assert.deepEqual(await sw.cancelSwitch({ home, to: 'PiRaiders-1.4.3' }), { code: 'SWITCH_CANCELLED' });
  assert.deepEqual(await sw.cancelSwitch({ home, to: 'PiRaiders-1.4.3' }), { code: 'SWITCH_BUSY' });
  assert.equal(record(home).state, 'settled');
  await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() });
  await sw.prepareStart({ home, now: T0 });
  assert.equal(record(home).state, 'trial');
  assert.deepEqual(await sw.cancelSwitch({ home, to: 'PiRaiders-1.4.3' }), { code: 'SWITCH_BUSY' });
  assert.equal(record(home).state, 'trial');
  assert.equal(record(home).current, 'PiRaiders-1.4.3');
});

test('the restart the look asks for (exit 75) ends the entry with 75, and the next start reaches the switched version, the counter going on (Q-156)', async () => {
  const parent = scratch();
  const home = version(path.join(parent, 'PiRaiders-Development'), { commit: '1'.repeat(40), release: '1.4.2', state: STATE });
  version(path.join(parent, 'PiRaiders-Engine-1.4.3'), { app: 'restarting', commit: '2'.repeat(40), release: '1.4.3' });
  const next = version(path.join(parent, 'PiRaiders-Engine-1.4.4'), { commit: '3'.repeat(40), release: '1.4.4' });
  const switching = { ...sw, runVersion: options => sw.runVersion({ ...options, nodeFor: () => process.execPath, probeEveryMs: 50, stopWaitMs: 500,
    spawnImpl: tracked(require('node:child_process').spawn) }) };
  const now = () => Date.now();
  assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-Engine-1.4.3', timing: clear(Date.now()) })).code, 'SWITCH_REQUESTED');
  const first = proc();
  const running = startSelected({ home, now, proc: first, switching, run: async () => { throw Error('home itself must not run'); } });
  assert.ok(await until(() => record(home).state === 'settled'), 'the version that asks for the restart settled first');
  assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-Engine-1.4.4', timing: clear(Date.now()) })).code, 'SWITCH_REQUESTED');
  fs.writeFileSync(path.join(parent, 'restart-now'), '');
  assert.equal(await running, null);
  assert.equal(first.exitCode, 75, 'the entry ends with the restart code, so the tray or Launch starts it again');
  fs.rmSync(path.join(parent, 'restart-now'));
  const second = proc();
  const again = startSelected({ home, now, proc: second, switching, run: async () => { throw Error('home itself must not run'); } });
  assert.ok(await until(() => record(home).state === 'settled' && record(home).current === 'PiRaiders-Engine-1.4.4'), 'the next start runs the switched version');
  second.stdin.end();
  assert.equal(await again, null);
  assert.equal(second.exitCode, 0);
  assert.equal(counter(next), 19, 'the report counter goes on: 17 at home, 18 in 1.4.3, 19 in 1.4.4');
});

test('a record Windows holds for a moment is written on the next try, with nothing left behind; one it keeps holding still fails', async () => {
  const { home } = setup();
  const rename = fs.promises.rename;
  let refusals = 2, tries = 0;
  fs.promises.rename = async (from, to) => {
    if (path.basename(String(to)) === 'record.json') { tries++; if (refusals-- > 0) throw Object.assign(Error('EPERM'), { code: 'EPERM' }); }
    return rename(from, to);
  };
  try {
    assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-1.4.3', timing: clear() })).code, 'SWITCH_REQUESTED');
    assert.equal(tries, 3);
    refusals = Infinity;
    await assert.rejects(sw.cancelSwitch({ home, to: 'PiRaiders-1.4.3' }), { code: 'SWITCH_WRITE_FAILED' });
  } finally { fs.promises.rename = rename; }
  assert.equal((await sw.readRecord(home)).state, 'pending');
  assert.deepEqual(fs.readdirSync(path.dirname(path.join(home, ...sw.RECORD_FILE.split('/')))), ['record.json']);
});
