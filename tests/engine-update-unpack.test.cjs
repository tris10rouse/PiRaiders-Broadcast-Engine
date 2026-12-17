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

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const ME = '0f1e2d3c-4b5a-4697-8a8b-000000000001';
const KEY = Object.freeze({ keyId: 'k2', secret: Buffer.alloc(32, 0x11) });
const OLD_COMMIT = '1'.repeat(40), NEW_COMMIT = '2'.repeat(40);
const TOP = 'PiRaiders-Development';
const PLENTY = async () => 1e15;
const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const scratch = prefix => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(dir); return dir; };

const RUNTIME = { 'runtime/node.exe': 'node', 'runtime/caspar/casparcg.exe': 'caspar', 'app/node_modules/x/index.js': 'dep', 'licenses/SPX-LICENSE.txt': 'mit' };
const OLD_CODE = { 'app/server.js': 'old server', 'app/scripts/lib/a.cjs': 'old a', 'app/scripts/lib/gone.cjs': 'gone',
  'app/config/piraiders-app.example.json': '{}', 'Launch-PiRaiders.cmd': 'old launch' };
const NEW_CODE = { 'app/server.js': 'new server', 'app/scripts/lib/a.cjs': 'old a', 'app/scripts/lib/b.cjs': 'new b',
  'app/config/piraiders-app.example.json': '{}', 'Launch-PiRaiders.cmd': 'new launch' };
const STATE = {
  'app/config/piraiders-app.json': '{"schemaVersion":1}',
  'app/config.json': '{"general":{"port":5656}}',
  'app/data/exchange-reports/report-state.json': '{"sequence":41}',
  'app/data/exchange-approvals/r-1.json': '{"revision":1}',
  'app/data/courier/lists/board-a.json': '{"list":1}',
  'app/data/courier/report-counter.json': '{"counter":17}',
  'app/data/courier/Previous/job-1/hype.mp4': crypto.randomBytes(3000),
  'app/event-runtime/prepared/slide-1.png': crypto.randomBytes(1200),
  'app/cache/thumb.bin': crypto.randomBytes(500),
  'app/logs/piraiders-app.log': 'APP_STARTED\n',
};

function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}
function buildFolder(root, files, commit) {
  writeTree(root, { ...RUNTIME, ...files });
  const manifest = createManifest(root, { commitSHA: commit, spxVersion: '1.3.0', node: { version: 'v22.0.0', platform: 'win32', arch: 'x64' } });
  fs.writeFileSync(path.join(root, packs.BUILD_MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}
function tree(root, prefix = '', out = {}) {
  for (const entry of fs.readdirSync(prefix ? path.join(root, prefix) : root, { withFileTypes: true })) {
    const relative = prefix ? prefix + '/' + entry.name : entry.name;
    const full = path.join(root, relative);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) out[relative] = 'link';
    else if (stat.isDirectory()) { out[relative] = 'folder'; tree(root, relative, out); }
    else out[relative] = sha(fs.readFileSync(full));
  }
  return out;
}
function zipOf(root, extra = []) {
  const files = Object.entries(tree(root)).filter(([, kind]) => kind !== 'folder').map(([relative]) => relative).sort();
  return packs.writeZip([...files.map(relative => ({ name: TOP + '/' + relative, data: fs.readFileSync(path.join(root, relative)) })), ...extra]);
}
function signedNote(manifest, manifestBytes, o = {}) {
  const note = { format: 'piraiders-engine-update', formatVersion: 1, installationId: ME, version: manifest.version, commit: manifest.commit,
    kind: o.kind || 'full', buildSha256: manifest.build.sha256, manifestSha256: sha(manifestBytes), appliesTo: o.appliesTo || null,
    mode: 'fast', now: false, completedAt: '2026-12-17T15:00:00Z' };
  note.auth = { alg: 'HMAC-SHA256', keyId: KEY.keyId, mac: crypto.createHmac('sha256', KEY.secret).update(canonicalExchangeJSON(note), 'utf8').digest('hex') };
  return note;
}
function publish(ex, version, zipBytes, commit, o = {}) {
  const work = scratch('q147-zip-');
  const zipFile = path.join(work, 'PiRaiders-Development-win-x64.zip');
  fs.writeFileSync(zipFile, zipBytes);
  const dir = path.join(ex, check.UPDATES_FOLDER, version);
  parts.splitBuild(zipFile, dir, { version, commit, partBytes: 400 });
  if (o.pack) o.pack(dir);
  const manifestBytes = fs.readFileSync(path.join(dir, parts.MANIFEST_NAME));
  const manifest = JSON.parse(manifestBytes);
  fs.writeFileSync(path.join(dir, check.NOTE_PREFIX + ME + '.json'),
    JSON.stringify(signedNote(manifest, manifestBytes, o.pack ? { kind: 'pack', appliesTo: manifest.pack.appliesTo } : {})));
  return { dir, manifest };
}

async function world(o = {}) {
  const base = scratch('q147-');
  const ex = path.join(base, 'exchange');
  fs.mkdirSync(path.join(ex, check.UPDATES_FOLDER), { recursive: true });
  const machine = path.join(base, 'Engine');
  const installedRoot = path.join(machine, TOP);
  const oldBuild = buildFolder(installedRoot, OLD_CODE, OLD_COMMIT);
  const oldBuildBytes = fs.readFileSync(path.join(installedRoot, packs.BUILD_MANIFEST));
  const old = publish(ex, '1.4.1', zipOf(installedRoot), OLD_COMMIT);
  writeTree(installedRoot, { ...STATE, ...(o.state || {}) });
  fs.mkdirSync(path.join(installedRoot, 'app', 'events'));
  writeTree(installedRoot, { 'runtime-software/caspar/casparcg.exe': 'mirror', [unpack.INSTALLED_FILE]: '{"old":true}' });
  const newRoot = path.join(scratch('q147-new-'), TOP);
  buildFolder(newRoot, { ...NEW_CODE, ...(o.newFiles || {}) }, NEW_COMMIT);
  const pack = o.kind === 'pack' ? dir => {
    const oldBuildFile = path.join(scratch('q147-oldbm-'), packs.BUILD_MANIFEST);
    fs.writeFileSync(oldBuildFile, oldBuildBytes);
    assert.ok(packs.makePack(path.join(old.dir, parts.MANIFEST_NAME), oldBuildFile, newRoot, dir).pack);
  } : null;
  const fresh = publish(ex, '1.4.2', o.zip ? o.zip(newRoot) : zipOf(newRoot), NEW_COMMIT, { pack });
  const installed = { version: '1.4.1', buildSha256: old.manifest.build.sha256 };
  const offered = await check.checkEngineUpdates({ exchangeFolder: ex, installationId: ME, key: KEY, installed });
  assert.equal(offered.code, 'UPDATE_READY');
  assert.equal(offered.update.kind, o.kind || 'full');
  return { base, ex, machine, installedRoot, oldBuild, newRoot, fresh, installed, update: offered.update,
    outDir: path.join(machine, 'PiRaiders-1.4.2'), before: tree(installedRoot) };
}
const run = (w, extra = {}) => unpack.unpackBeside({ exchangeFolder: w.ex, update: w.update, installedRoot: w.installedRoot, outDir: w.outDir,
  installed: w.installed, freeBytes: PLENTY, ...extra });
function nothingMade(w) {
  assert.deepEqual(fs.readdirSync(w.machine), [TOP]);
  assert.deepEqual(tree(w.installedRoot), w.before);
}
const stateOf = root => Object.fromEntries(Object.entries(STATE).map(([relative]) => [relative, sha(fs.readFileSync(path.join(root, relative)))]));

for (const kind of ['full', 'pack']) {
  test(`a ${kind} update makes exactly the new build beside the running one, this PC's state carried byte for byte`, async () => {
    const w = await world({ kind });
    const answer = await run(w);
    assert.deepEqual({ ...answer }, { code: 'UPDATE_UNPACKED', version: '1.4.2', kind, files: Object.keys({ ...RUNTIME, ...NEW_CODE }).length,
      stateFiles: Object.keys(STATE).length });
    assert.deepEqual(fs.readdirSync(w.machine).sort(), ['PiRaiders-1.4.2', TOP]);
    assert.deepEqual(tree(w.installedRoot), w.before, 'the running build is only read');
    const made = tree(w.outDir);
    const expected = tree(w.newRoot);
    for (const [relative, value] of Object.entries(expected)) assert.equal(made[relative], value, relative);
    assert.deepEqual(stateOf(w.outDir), stateOf(w.installedRoot));
    assert.equal(made['app/events'], 'folder', 'an empty state folder is carried');
    assert.equal(made['app/scripts/lib/gone.cjs'], undefined, 'a file the new build removed is gone');
    assert.equal(made['runtime-software'], undefined, 'the software copy of Caspar is rebuilt, not carried');
    const extra = Object.keys(made).filter(relative => !(relative in expected) && !(relative in STATE) && made[relative] !== 'folder');
    assert.deepEqual(extra, [unpack.INSTALLED_FILE]);
    assert.deepEqual({ ...await unpack.readInstalled(w.outDir) }, { version: '1.4.2', buildSha256: w.fresh.manifest.build.sha256 });
    const next = await check.checkEngineUpdates({ exchangeFolder: w.ex, installationId: ME, key: KEY, installed: await unpack.readInstalled(w.outDir) });
    assert.equal(next.code, 'UPDATE_NONE');
  });
}

test('a part changed after part 1 checked it installs nothing', async () => {
  const w = await world();
  const part = path.join(w.fresh.dir, w.fresh.manifest.parts[1].name);
  const bytes = fs.readFileSync(part);
  bytes[10] ^= 0xff;
  fs.writeFileSync(part, bytes);
  assert.equal((await run(w)).code, 'UPDATE_PART_MISMATCH');
  nothingMade(w);
});

test('a part swapped for a link, or gone, after the check installs nothing', async () => {
  const w = await world();
  const part = path.join(w.fresh.dir, w.fresh.manifest.parts[0].name);
  const copy = path.join(scratch('q147-link-'), 'part');
  fs.copyFileSync(part, copy);
  fs.rmSync(part);
  fs.symlinkSync(copy, part);
  assert.equal((await run(w)).code, 'UPDATE_PART_MISSING');
  nothingMade(w);
  fs.rmSync(part);
  assert.equal((await run(w)).code, 'UPDATE_PART_MISSING');
  nothingMade(w);
});

test('the manifest changed after the check installs nothing', async () => {
  const w = await world();
  const file = path.join(w.fresh.dir, parts.MANIFEST_NAME);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + ' ');
  assert.equal((await run(w)).code, 'UPDATE_MANIFEST_CHANGED');
  nothingMade(w);
});

test('a pack changed after the check installs nothing', async () => {
  const w = await world({ kind: 'pack' });
  const file = path.join(w.fresh.dir, w.fresh.manifest.pack.name);
  const bytes = fs.readFileSync(file);
  bytes[bytes.length - 30] ^= 0xff;
  fs.writeFileSync(file, bytes);
  assert.equal((await run(w)).code, 'UPDATE_PACK_MISMATCH');
  nothingMade(w);
});

test('a pack needs the exact build it was made from', async () => {
  const w = await world({ kind: 'pack' });
  assert.equal((await run(w, { installed: null })).code, 'UPDATE_PACK_NOT_FOR_THIS');
  nothingMade(w);
  assert.equal((await run(w, { installed: { version: '1.4.1', buildSha256: 'e'.repeat(64) } })).code, 'UPDATE_PACK_NOT_FOR_THIS');
  nothingMade(w);
  fs.writeFileSync(path.join(w.installedRoot, 'app', 'scripts', 'lib', 'a.cjs'), 'changed by hand');
  w.before = tree(w.installedRoot);
  assert.equal((await run(w)).code, 'UPDATE_INSTALLED_CHANGED');
  nothingMade(w);
});

test('a failure midway (a file wrong when read back) leaves no new folder', async () => {
  for (const kind of ['full', 'pack']) {
    const w = await world({ kind });
    const answer = await run(w, { afterUnpack: dir => fs.writeFileSync(path.join(dir, 'app', 'server.js'), 'tampered') });
    assert.equal(answer.code, 'UPDATE_RESULT_MISMATCH', kind);
    nothingMade(w);
  }
});

test('not enough free space installs nothing, before and after the build size is known', async () => {
  const w = await world();
  assert.equal((await run(w, { freeBytes: async () => unpack.SPACE_MARGIN })).code, 'UPDATE_NO_SPACE');
  nothingMade(w);
  const zipBytes = w.fresh.manifest.build.bytes;
  let calls = 0;
  const later = async () => (++calls === 1 ? unpack.SPACE_MARGIN + zipBytes + 1e6 : unpack.SPACE_MARGIN + 10);
  assert.equal((await run(w, { freeBytes: later })).code, 'UPDATE_NO_SPACE');
  assert.equal(calls, 2);
  nothingMade(w);
  assert.equal((await run(w, { freeBytes: async () => { throw Error('statfs'); } })).code, 'UPDATE_NO_SPACE');
  nothingMade(w);
});

test('a new folder that already exists is never written over', async () => {
  const w = await world();
  fs.mkdirSync(w.outDir);
  fs.writeFileSync(path.join(w.outDir, 'keep'), 'x');
  assert.equal((await run(w)).code, 'UPDATE_OUTPUT_EXISTS');
  assert.deepEqual(fs.readdirSync(w.outDir), ['keep']);
});

test('the new folder must be beside the running one, never it or inside it', async () => {
  const w = await world();
  for (const outDir of [w.installedRoot, path.join(w.installedRoot, 'new'), path.join(w.base, 'elsewhere'), 'relative']) {
    await assert.rejects(run(w, { outDir }), { code: 'UPDATE_OPTIONS_INVALID' });
  }
  nothingMade(w);
});

test('state where the new build has a file, or a link in the state, installs nothing', async () => {
  const w = await world({ newFiles: { 'app/config.json': '{"shipped":true}' } });
  assert.equal((await run(w)).code, 'UPDATE_STATE_CONFLICT');
  nothingMade(w);
  const v = await world();
  fs.symlinkSync(path.join(v.base, 'exchange'), path.join(v.installedRoot, 'app', 'linked'));
  v.before = tree(v.installedRoot);
  assert.equal((await run(v)).code, 'UPDATE_STATE_UNSUPPORTED');
  nothingMade(v);
});

test('a ZIP with an entry its BUILD-MANIFEST.json does not list, or a path out of the folder, installs nothing', async () => {
  for (const name of [TOP + '/app/unlisted.js', TOP + '/../escape.js', 'Other/app/x.js']) {
    const w = await world({ zip: root => zipOf(root, [{ name, data: Buffer.from('x') }]) });
    assert.equal((await run(w)).code, 'UPDATE_BUILD_INVALID', name);
    nothingMade(w);
  }
});

test('carried again after the running version stopped, and back again, the state is exactly the source\'s', async () => {
  const w = await world();
  assert.equal((await run(w)).code, 'UPDATE_UNPACKED');
  const build = Object.fromEntries(Object.entries(tree(w.outDir)).filter(([relative]) => relative === packs.BUILD_MANIFEST ||
    relative === unpack.INSTALLED_FILE || relative in RUNTIME || relative in NEW_CODE));
  writeTree(w.installedRoot, { 'app/data/courier/report-counter.json': '{"counter":18}', 'app/data/exchange-reports/report-state.json': '{"sequence":42}',
    'app/data/courier/Previous/job-2/logo.png': 'logo' });
  fs.rmSync(path.join(w.installedRoot, 'app', 'logs', 'piraiders-app.log'));
  assert.equal(await unpack.carryState(w.installedRoot, w.outDir), Object.keys(STATE).length);
  const carried = root => Object.fromEntries(Object.entries(tree(root)).filter(([relative]) => relative.startsWith('app/data/') ||
    relative.startsWith('app/logs') || relative.startsWith('app/config') || relative.startsWith('app/cache') || relative.startsWith('app/event')));
  const sameExceptBuild = (a, b) => {
    const strip = t => Object.fromEntries(Object.entries(t).filter(([relative]) => !(relative in RUNTIME) && !(relative in OLD_CODE) && !(relative in NEW_CODE)));
    assert.deepEqual(strip(a), strip(b));
  };
  sameExceptBuild(carried(w.outDir), carried(w.installedRoot));
  for (const [relative, value] of Object.entries(build)) assert.equal(tree(w.outDir)[relative], value, relative);
  writeTree(w.outDir, { 'app/data/courier/report-counter.json': '{"counter":19}' });
  await unpack.carryState(w.outDir, w.installedRoot);
  assert.equal(fs.readFileSync(path.join(w.installedRoot, 'app/data/courier/report-counter.json'), 'utf8'), '{"counter":19}');
  assert.equal(fs.readFileSync(path.join(w.installedRoot, 'app/server.js'), 'utf8'), 'old server', 'the build itself is never carried');
});

test('the installed-version record is read only when it is well formed and of that folder\'s own build', async () => {
  const w = await world();
  assert.equal(await unpack.readInstalled(w.installedRoot), null, 'a record of another shape is none');
  assert.equal((await run(w)).code, 'UPDATE_UNPACKED');
  const file = path.join(w.outDir, ...unpack.INSTALLED_FILE.split('/'));
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...record, commit: OLD_COMMIT }));
  assert.equal(await unpack.readInstalled(w.outDir), null);
  fs.rmSync(file);
  assert.equal(await unpack.readInstalled(w.outDir), null, 'a build installed by hand has none');
});
