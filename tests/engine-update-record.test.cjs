'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { canonicalExchangeJSON } = require('../scripts/lib/exchange-fingerprints.cjs');
const parts = require('../scripts/lib/release-parts.cjs');
const packs = require('../scripts/lib/release-pack.cjs');
const { createManifest } = require('../scripts/lib/windows-bundle.cjs');
const check = require('../scripts/lib/engine-update-check.cjs');
const unpack = require('../scripts/lib/engine-update-unpack.cjs');
const { recordInstalled } = require('../scripts/lib/engine-update-record.cjs');
const { ownVersion } = require('../scripts/lib/engine-own-version.cjs');
const { createUpdateLook, SOON_MS, SOON_MAX, LOOK_MS } = require('../scripts/lib/engine-update-look.cjs');

const ME = '0f1e2d3c-4b5a-4697-8a8b-000000000001';
const KEY = Object.freeze({ keyId: 'k2', secret: Buffer.alloc(32, 0x11) });
const TOP = 'PiRaiders-Development';
const NOW = Date.parse('2026-12-17T20:00:00.000Z');
const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const scratch = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-record-')); made.push(dir); return dir; };
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const commitOf = n => String(n).repeat(40);
const place = (root, relative) => path.join(root, ...relative.split('/'));

function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(place(root, relative)), { recursive: true });
    fs.writeFileSync(place(root, relative), content);
  }
}
function build(root, n) {
  const files = { 'runtime/node.exe': 'node', 'app/node_modules/x/index.js': 'dep', 'licenses/SPX-LICENSE.txt': 'mit',
    'app/server.js': 'server ' + n, 'Launch-PiRaiders.cmd': 'launch' };
  writeTree(root, files);
  const manifest = createManifest(root, { commitSHA: commitOf(n), spxVersion: '1.3.0', node: { version: 'v22.0.0', platform: 'win32', arch: 'x64' } });
  fs.writeFileSync(path.join(root, packs.BUILD_MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  return [...Object.keys(files), packs.BUILD_MANIFEST];
}
function sign(dir, kind, key = KEY) {
  const bytes = fs.readFileSync(path.join(dir, parts.MANIFEST_NAME)), manifest = JSON.parse(bytes);
  const note = { format: 'piraiders-engine-update', formatVersion: 1, installationId: ME, version: manifest.version, commit: manifest.commit, kind,
    buildSha256: manifest.build.sha256, manifestSha256: sha(bytes), appliesTo: kind === 'pack' ? manifest.pack.appliesTo : null, mode: 'fast', now: false,
    completedAt: '2026-12-17T15:00:00Z' };
  note.auth = { alg: 'HMAC-SHA256', keyId: key.keyId, mac: crypto.createHmac('sha256', key.secret).update(canonicalExchangeJSON(note), 'utf8').digest('hex') };
  fs.writeFileSync(path.join(dir, check.NOTE_PREFIX + ME + '.json'), JSON.stringify(note));
  return manifest;
}

/** Versions 1.4.1 to 1.4.3 in Drive as the Scheduler keeps them, and 1.4.2 extracted by hand. `full`: 1.4.2 is there as a full build. */
function world({ full = false, backslash = false } = {}) {
  const base = scratch(), exchange = path.join(base, 'exchange'), releases = path.join(base, 'releases');
  const dirs = {}, manifests = {};
  for (const n of [1, 2, 3]) {
    const version = '1.4.' + n, root = path.join(releases, 'build' + n, TOP), names = build(root, n);
    const zip = path.join(releases, version + '.zip');
    fs.writeFileSync(zip, packs.writeZip(names.map(name => ({ name: backslash ? (TOP + '/' + name).replaceAll('/', '\\') : TOP + '/' + name, data: fs.readFileSync(place(root, name)) }))));
    const dir = path.join(exchange, check.UPDATES_FOLDER, version);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    parts.splitBuild(zip, dir, { version, commit: commitOf(n), partBytes: 400 });
    const pack = n > 1 && !(full && n === 2);
    if (pack) {
      assert.ok(packs.makePack(path.join(dirs[n - 1], parts.MANIFEST_NAME), path.join(releases, 'build' + (n - 1), TOP, packs.BUILD_MANIFEST), root, dir).pack);
      for (const part of JSON.parse(fs.readFileSync(path.join(dir, parts.MANIFEST_NAME))).parts) fs.rmSync(path.join(dir, part.name));
    }
    dirs[n] = dir;
    manifests[n] = sign(dir, pack ? 'pack' : 'full');
  }
  fs.rmSync(dirs[1], { recursive: true });
  const home = path.join(base, 'Engine', TOP);
  build(home, 2);
  writeTree(home, { 'app/data/pairing.json': '{}', 'app/config.json': '{"general":{}}' });
  return { base, exchange, dirs, manifests, home };
}
const recordFile = w => place(w.home, unpack.INSTALLED_FILE);
const run = (w, more = {}) => recordInstalled({ exchangeFolder: w.exchange, installationId: ME, key: KEY, root: w.home, version: '1.4.2', ...more });
async function refuses(w, code, more) {
  assert.deepEqual({ ...await run(w, more) }, { code });
  assert.equal(fs.existsSync(recordFile(w)), false);
  assert.deepEqual(fs.readdirSync(path.join(w.home, 'app')).filter(name => name.endsWith('.tmp')), []);
}

for (const [name, options] of [['a small update', {}], ['a full build', { full: true }], ['a full build zipped by Windows PowerShell', { full: true, backslash: true }]]) {
  test(`a build installed by hand gets its true record from its own release, there as ${name}`, async () => {
    const w = world(options);
    assert.deepEqual({ ...await run(w) }, { code: 'UPDATE_INSTALLED_RECORDED' });
    assert.deepEqual(JSON.parse(fs.readFileSync(recordFile(w))), { format: unpack.INSTALLED_FORMAT, formatVersion: 1, version: '1.4.2',
      commit: commitOf(2), buildSha256: w.manifests[2].build.sha256 });
    assert.deepEqual({ ...await unpack.readInstalled(w.home) }, { version: '1.4.2', buildSha256: w.manifests[2].build.sha256 });
  });
}

test('one changed or missing file here, or a list of files that is not the release\'s, writes no record', async () => {
  const changed = world();
  fs.writeFileSync(place(changed.home, 'app/server.js'), 'server x');
  await refuses(changed, 'UPDATE_INSTALLED_CHANGED');
  const missing = world();
  fs.rmSync(place(missing.home, 'runtime/node.exe'));
  await refuses(missing, 'UPDATE_INSTALLED_CHANGED');
  for (const full of [false, true]) {
    // The same commit built here with another file: its own list matches it, the release's does not.
    const other = world({ full });
    fs.rmSync(other.home, { recursive: true });
    writeTree(other.home, { 'app/extra.js': 'mine' });
    build(other.home, 2);
    await refuses(other, 'UPDATE_INSTALLED_CHANGED');
  }
});

test('a release that is not proven writes no record: signature, commit, manifest, pack and parts', async () => {
  const key = world();
  await refuses(key, 'UPDATE_NOTE_MAC', { key: { keyId: 'k2', secret: Buffer.alloc(32, 9) } });
  await refuses(key, 'UPDATE_NOTE_MISMATCH', { version: '1.4.3' });
  await refuses(key, 'UPDATE_NOTE_MISSING', { version: '1.4.1' });
  const manifest = world();
  fs.appendFileSync(path.join(manifest.dirs[2], parts.MANIFEST_NAME), ' ');
  await refuses(manifest, 'UPDATE_MANIFEST_CHANGED');
  const pack = world(), packFile = path.join(pack.dirs[2], pack.manifests[2].pack.name), bytes = fs.readFileSync(packFile);
  bytes[40] ^= 1;
  fs.writeFileSync(packFile, bytes);
  await refuses(pack, 'UPDATE_PACK_MISMATCH');
  fs.rmSync(packFile);
  await refuses(pack, 'UPDATE_PACK_MISSING');
  const full = world({ full: true }), partFile = path.join(full.dirs[2], full.manifests[2].parts[1].name), part = fs.readFileSync(partFile);
  part[3] ^= 1;
  fs.writeFileSync(partFile, part);
  await refuses(full, 'UPDATE_PART_MISMATCH');
  fs.rmSync(partFile);
  await refuses(full, 'UPDATE_PART_MISSING');
});

test('a record already there is never written over, and a close stops the check', async () => {
  const w = world();
  fs.writeFileSync(recordFile(w), 'mine');
  assert.equal((await run(w)).code, 'UPDATE_RECORD_FAILED');
  assert.equal(fs.readFileSync(recordFile(w), 'utf8'), 'mine');
  await refuses(world(), 'UPDATE_LOOK_CLOSED', { halted: () => true });
});

const clear = (more = {}) => ({ utcOffsetMinutes: -360, engineGames: [], courierGames: [], onOutput: false, loading: false, copying: false, courierPass: false, ...more });
function lookOf(w, { inputs = [clear()], ...more } = {}) {
  const calls = { restart: 0, timers: [], log: [], input: 0 }, clock = { now: NOW };
  const look = createUpdateLook({ home: w.home, root: w.home, now: () => clock.now,
    context: async () => ({ exchangeFolder: w.exchange, installationId: ME, key: KEY }),
    timingInput: async () => inputs[Math.min(calls.input++, inputs.length - 1)], restart: async () => { calls.restart++; },
    log: code => calls.log.push(code), setTimer: (fn, ms) => { calls.timers.push(ms); return {}; }, clearTimer: () => {}, ...more });
  return { look, calls, clock };
}

test('an Engine installed by hand takes a small update by itself at its first look', async () => {
  const w = world();
  const { look, calls } = lookOf(w);
  const answer = await look.start();
  assert.equal(answer.code, 'UPDATE_RESTARTING');
  assert.equal(answer.installed, '1.4.2');
  assert.equal(answer.offered, '1.4.3');
  assert.equal(calls.restart, 1);
  assert.deepEqual(calls.log, ['UPDATE_INSTALLED_RECORDED', 'UPDATE_RESTARTING']);
  assert.equal((await unpack.readInstalled(path.join(path.dirname(w.home), 'PiRaiders-Engine-1.4.3'))).version, '1.4.3');
});

test('Safe: writing the record in the night does not count as tonight\'s install', async () => {
  const w = world();
  for (const n of [2, 3]) {
    const file = path.join(w.dirs[n], check.NOTE_PREFIX + ME + '.json');
    const { auth: _auth, ...note } = JSON.parse(fs.readFileSync(file));
    note.mode = 'safe';
    note.auth = { alg: 'HMAC-SHA256', keyId: KEY.keyId, mac: crypto.createHmac('sha256', KEY.secret).update(canonicalExchangeJSON(note), 'utf8').digest('hex') };
    fs.writeFileSync(file, JSON.stringify(note));
  }
  const { look, clock } = lookOf(w);
  clock.now = Date.parse('2026-12-18T08:00:00.000Z');
  assert.equal((await look.look()).code, 'UPDATE_RESTARTING');
});

test('a changed file: the update stays refused, Diagnose\'s code says why, and the files are not read again every minute', async () => {
  const w = world();
  fs.writeFileSync(place(w.home, 'app/server.js'), 'server x');
  let tries = 0;
  const { look, calls, clock } = lookOf(w, { record: options => { tries++; return recordInstalled(options); } });
  for (let i = 0; i < 3; i++) {
    const answer = await look.look();
    assert.equal(answer.code, 'UPDATE_NONE');
    assert.deepEqual(answer.refused.map(item => ({ ...item })), [{ version: '1.4.3', code: 'UPDATE_INSTALLED_CHANGED' }]);
    clock.now += LOOK_MS;
  }
  assert.equal(tries, 1);
  assert.equal(calls.restart, 0);
  clock.now += 5 * LOOK_MS;
  await look.look();
  assert.equal(tries, 2);
});

test('a newer build extracted by hand over a recorded folder is proven again and its record replaced; a damaged record still stops the look', async () => {
  const w = world();
  await run(w);
  fs.cpSync(path.join(w.base, 'releases', 'build3', TOP), w.home, { recursive: true });
  const { look } = lookOf(w);
  const answer = await look.look();
  assert.equal(answer.code, 'UPDATE_NONE');
  assert.equal(answer.installed, '1.4.3');
  assert.equal((await unpack.readInstalled(w.home)).version, '1.4.3');
  fs.writeFileSync(recordFile(w), '{');
  assert.equal((await look.look()).code, 'UPDATE_INSTALLED_UNREADABLE');
  assert.equal(fs.readFileSync(recordFile(w), 'utf8'), '{');
});

test('a newer unknown build extracted over home while the app runs is never taken back to an older one', async () => {
  const w = world({ full: true });
  fs.rmSync(w.dirs[3], { recursive: true });
  const { look, calls } = lookOf(w);
  assert.equal((await look.look()).installed, '1.4.2');
  const other = path.join(w.base, 'other');
  build(other, 4);
  fs.cpSync(other, w.home, { recursive: true });
  parts.splitBuild(path.join(w.base, 'releases', '1.4.3.zip'), w.dirs[3], { version: '1.4.3', commit: commitOf(3), partBytes: 400 });
  sign(w.dirs[3], 'full');
  assert.equal((await look.look()).code, 'UPDATE_OWN_VERSION_UNKNOWN');
  assert.equal(calls.restart, 0);
});

test('Update now with a game within 2 hours proves the build, asks, and a yes installs', async () => {
  const w = world();
  const { look, calls } = lookOf(w, { inputs: [clear({ engineGames: [{ start: '2026-12-17T21:30:00Z', end: '2026-12-18T00:30:00Z' }] })] });
  assert.equal((await look.look()).code, 'UPDATE_NONE');
  assert.equal(fs.existsSync(recordFile(w)), false);
  assert.equal((await look.updateNow()).code, 'UPDATE_ASK_GAME_SOON');
  assert.equal(calls.restart, 0);
  assert.equal((await look.updateNow({ confirmed: true })).code, 'UPDATE_INSTALLING');
  await look.close();
});

test('the wait after a failed proof doubles; a changed folder or Update now tries at once; other refusals keep their own code', async () => {
  const w = world();
  let tries = 0;
  const { look, clock } = lookOf(w, { record: async ({ halted }) => { tries++; assert.equal(halted(), false); return { code: 'UPDATE_INSTALLED_CHANGED' }; } });
  const at = async (minutes, expected, ask = false) => { clock.now += minutes * 60000; await (ask ? look.updateNow() : look.look()); assert.equal(tries, expected); };
  await at(0, 1);
  await at(5, 2);
  await at(5, 2);
  await at(5, 3);
  await at(0, 4, true);
  fs.writeFileSync(path.join(w.dirs[2], 'other.txt'), 'x');
  await at(0, 5);
  fs.writeFileSync(path.join(w.dirs[3], check.NOTE_PREFIX + ME + '.json'), '{}');
  assert.deepEqual((await look.look()).refused.map(item => item.code), ['UPDATE_NOTE_UNSIGNED']);
});

test('a close stops the proof of a full build midway', async () => {
  const w = world({ full: true });
  let look, seen = 0;
  const made = lookOf(w, { record: options => recordInstalled({ ...options, halted: () => { if (++seen === 2) void look.close(); return options.halted(); } }) });
  look = made.look;
  assert.equal((await look.look()).code !== 'UPDATE_RESTARTING', true);
  assert.deepEqual(made.calls.log.slice(0, 1), ['UPDATE_LOOK_CLOSED']);
  assert.equal(seen, 2);
  assert.equal(fs.existsSync(recordFile(w)), false);
});

test('a record that cannot be put in place leaves nothing behind', async () => {
  const w = world();
  const rename = fs.promises.rename;
  fs.promises.rename = async () => { throw Object.assign(Error('EPERM'), { code: 'EPERM' }); };
  try { await refuses(w, 'UPDATE_RECORD_FAILED'); } finally { fs.promises.rename = rename; }
});

test('nothing is read while a game is on or something is on the output', async () => {
  const on = { start: '2026-12-17T19:30:00Z', end: '2026-12-17T22:30:00Z' };
  for (const input of [clear({ engineGames: [on] }), clear({ onOutput: true })]) {
    const w = world();
    const { look } = lookOf(w, { inputs: [input], record: async () => { throw Error('not now'); } });
    assert.deepEqual((await look.look()).refused.map(item => ({ ...item })), [{ version: '1.4.3', code: 'UPDATE_PACK_NOT_FOR_THIS' }]);
    assert.equal(fs.existsSync(recordFile(w)), false);
  }
});

test('games not read yet after a start: the next looks come within seconds, then every minute again', async () => {
  const w = world();
  await run(w);
  const unknown = clear({ engineGames: null });
  const { look, calls } = lookOf(w, { inputs: [unknown, unknown, clear()] });
  assert.equal((await look.start()).code, 'UPDATE_WAIT_GAMES_UNKNOWN');
  await look.look();
  assert.deepEqual(calls.timers, [SOON_MS]);
  assert.equal((await look.look()).code, 'UPDATE_RESTARTING');

  const loaded = world(), third = lookOf(loaded, { inputs: [unknown, clear({ onOutput: true })] });
  await third.look.look();
  await third.look.look();
  assert.deepEqual(third.calls.timers, [SOON_MS], 'a build with no record yet also looks again soon');
  const settled = [];
  let fire = null;
  const after = lookOf(loaded, { inputs: [unknown, clear({ onOutput: true })], setTimer: (fn, ms) => { settled.push(ms); fire = fn; return {}; } });
  await after.look.start();
  fire();
  await after.look.look();
  assert.deepEqual(settled.slice(0, 2), [SOON_MS, LOOK_MS]);

  const never = world();
  await run(never);
  const waits = [];
  let next = null;
  const slow = createUpdateLook({ home: never.home, root: never.home, now: () => NOW, restart: async () => {},
    context: async () => ({ exchangeFolder: never.exchange, installationId: ME, key: KEY }), timingInput: async () => unknown,
    setTimer: (fn, ms) => { waits.push(ms); next = fn; return {}; }, clearTimer: () => {} });
  await slow.start();
  for (let i = 0; i < SOON_MAX + 1; i++) { next(); await slow.look(); }
  assert.deepEqual(waits.slice(0, SOON_MAX), Array(SOON_MAX).fill(SOON_MS));
  assert.equal(waits.at(-1), LOOK_MS);
});

test('reports carry the build number once the record is proven, and only for the build in this folder', async () => {
  const w = world(), app = path.join(w.home, 'app');
  assert.equal(ownVersion(app, '1.4.1'), '1.4.1');
  await run(w);
  assert.equal(ownVersion(app, '1.4.1'), '1.4.2');
  const record = JSON.parse(fs.readFileSync(recordFile(w)));
  fs.writeFileSync(recordFile(w), JSON.stringify({ ...record, version: '1.4.1-build.536' }));
  assert.equal(ownVersion(app, '1.4.1'), '1.4.1-build.536');
  fs.writeFileSync(recordFile(w), JSON.stringify({ ...record, version: '1.4.1-' + 'a'.repeat(40) }));
  assert.equal(ownVersion(app, '1.4.1'), '1.4.1', 'longer than a report may carry');
  fs.writeFileSync(recordFile(w), JSON.stringify({ ...record, commit: commitOf(3) }));
  assert.equal(ownVersion(app, '1.4.1'), '1.4.1');
});
