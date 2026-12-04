'use strict';
// Q-104 (part 2 of Q-089): the small update pack. Small stand-in builds made
// with the real BUILD-MANIFEST.json writer; the real build is packed on hosted
// Windows (Q-105). Every folder a test makes is removed when the file ends.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const parts = require('../scripts/lib/release-parts.cjs');
const packs = require('../scripts/lib/release-pack.cjs');
const { createManifest } = require('../scripts/lib/windows-bundle.cjs');

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const OLD_COMMIT = 'a'.repeat(40), NEW_COMMIT = 'b'.repeat(40);
const NODE = { version: 'v22.23.4', platform: 'win32', arch: 'x64' };
const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
function work() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q104-'));
  made.push(dir);
  return dir;
}
function codeOf(fn) { try { fn(); } catch (error) { return error.message; } return 'NO_ERROR'; }
// Everything under a folder, with each file's SHA-256 (links and folders named as such).
function tree(root) {
  const out = {};
  const walk = prefix => {
    for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
      const relative = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isSymbolicLink()) out[relative] = 'link';
      else if (entry.isDirectory()) walk(relative);
      else out[relative] = sha(fs.readFileSync(path.join(root, relative)));
    }
  };
  walk('');
  return out;
}

const BASE = {
  'Launch-PiRaiders.cmd': '@echo launch\r\n',
  'app/server.js': 'console.log("old server");\n',
  'app/static/js/game-day.js': 'old game day\n',
  'app/scripts/lib/gone.cjs': 'removed in the new build\n',
  'app/node_modules/dep/index.js': 'module.exports = 1;\n',
  'app/build/windows/PiRaiders.JobHost.exe': 'MZ job host',
  'runtime/node.exe': 'MZ node',
  'runtime/caspar/casparcg.exe': 'MZ caspar',
  'runtime/mesa/opengl32.dll': 'MZ mesa',
  'runtime/ndi/Processing.NDI.Lib.x64.dll': 'MZ ndi',
  'runtime/vcredist/VC_redist.x64.exe': 'MZ vc',
  'licenses/Node-LICENSE.txt': 'node licence\n',
  'THIRD-PARTY-NOTICES.md': '# notices\n'
};
// A code-only change: one file changed, one new, one removed.
const CODE_CHANGE = { 'app/server.js': 'console.log("new server");\n', 'app/static/js/new-panel.js': 'a new file\n',
  'app/scripts/lib/gone.cjs': null };

function makeBuild(dir, name, files, commit, node = NODE) {
  const root = path.join(dir, name);
  for (const [relative, text] of Object.entries(files)) {
    if (text === null) continue;
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), text);
  }
  fs.writeFileSync(path.join(root, 'BUILD-MANIFEST.json'),
    JSON.stringify(createManifest(root, { commitSHA: commit, spxVersion: '1.3.3', node }), null, 2) + '\n');
  return root;
}
function release(dir, name, version, commit) {
  const build = path.join(dir, name + '.zip');
  fs.writeFileSync(build, Buffer.from((name + ' build ').repeat(30)));
  const out = path.join(dir, name);
  parts.splitBuild(build, out, { version, commit, partBytes: 128 });
  return out;
}
// The previous release (1.4.0) and its build, and this release (1.4.1) and this build.
function setup(change = CODE_CHANGE, { node } = {}) {
  const dir = work();
  const oldRoot = makeBuild(dir, 'old-build', BASE, OLD_COMMIT);
  const newRoot = makeBuild(dir, 'new-build', { ...BASE, ...change }, NEW_COMMIT, node);
  const oldRelease = release(dir, 'old-release', '1.4.0', OLD_COMMIT);
  const newRelease = release(dir, 'new-release', '1.4.1', NEW_COMMIT);
  const args = [path.join(oldRelease, parts.MANIFEST_NAME), path.join(oldRoot, 'BUILD-MANIFEST.json'), newRoot, newRelease];
  return { dir, oldRoot, newRoot, oldRelease, newRelease, args };
}
function packed(change, options) {
  const s = setup(change, options);
  const result = packs.makePack(...s.args);
  assert.ok(result.pack, 'a pack is made');
  return { ...s, result, packFile: path.join(s.newRelease, result.pack.name) };
}

test('the pack limit is the 40 MB part limit', () => {
  assert.equal(packs.PACK_BYTES_MAX, 40000000);
});

test('a code-only change yields a pack, and applying it to the old build gives exactly the new build', () => {
  const { dir, oldRoot, newRoot, newRelease, oldRelease, result, packFile } = packed();
  assert.equal(result.files, 2);
  assert.equal(result.removed, 1);
  const manifest = JSON.parse(fs.readFileSync(path.join(newRelease, parts.MANIFEST_NAME), 'utf8'));
  const oldManifest = JSON.parse(fs.readFileSync(path.join(oldRelease, parts.MANIFEST_NAME), 'utf8'));
  assert.deepEqual(manifest.pack, { name: 'PiRaiders-1.4.1-update-from-1.4.0.zip', bytes: fs.statSync(packFile).size,
    sha256: sha(fs.readFileSync(packFile)), appliesTo: '1.4.0', appliesToBuildSha256: oldManifest.build.sha256 });
  assert.ok(fs.statSync(packFile).size <= 40000000);
  assert.doesNotThrow(() => parts.validManifest(manifest));
  // The pack's own list: changed and new files, the removed one, the exact old and new manifests.
  const { pack } = packs.readPack(packFile);
  assert.deepEqual(pack.files.map(item => item.path), ['app/server.js', 'app/static/js/new-panel.js']);
  assert.deepEqual(pack.removed, ['app/scripts/lib/gone.cjs']);
  assert.equal(pack.fromManifestSha256, sha(fs.readFileSync(path.join(oldRoot, 'BUILD-MANIFEST.json'))));
  assert.equal(pack.toManifestSha256, sha(fs.readFileSync(path.join(newRoot, 'BUILD-MANIFEST.json'))));
  const before = tree(oldRoot);
  const out = path.join(dir, 'applied');
  const applied = packs.applyPack(packFile, oldRoot, out);
  assert.deepEqual(applied, { files: 13, changed: 2, removed: 1, manifestSha256: pack.toManifestSha256 });
  // Every file's SHA-256, BUILD-MANIFEST.json included, is the new build's; the old folder is untouched.
  assert.deepEqual(tree(out), tree(newRoot));
  assert.deepEqual(tree(oldRoot), before);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['applied', 'new-build', 'new-release', 'new-release.zip', 'old-build',
    'old-release', 'old-release.zip']);
});

test('the same builds make the same pack, byte for byte', () => {
  const a = packed(), b = packed();
  assert.equal(sha(fs.readFileSync(a.packFile)), sha(fs.readFileSync(b.packFile)));
});

test('a pack applies across a case-only rename and a change of file type', () => {
  const { dir, oldRoot, newRoot, packFile } = packed({ 'app/server.js': null, 'app/Server.js': 'renamed\n' });
  const out = path.join(dir, 'applied');
  packs.applyPack(packFile, oldRoot, out);
  assert.deepEqual(tree(out), tree(newRoot));
});

for (const [label, change, reason, options] of [
  ['a changed Caspar file', { 'runtime/caspar/casparcg.exe': 'MZ caspar 2' }, 'RELEASE_PACK_RUNTIME_CHANGED'],
  ['a new Caspar file', { 'runtime/caspar/extra.dll': 'MZ' }, 'RELEASE_PACK_RUNTIME_CHANGED'],
  ['a removed Mesa file', { 'runtime/mesa/opengl32.dll': null }, 'RELEASE_PACK_RUNTIME_CHANGED'],
  ['a changed NDI runtime', { 'runtime/ndi/Processing.NDI.Lib.x64.dll': 'MZ ndi 2' }, 'RELEASE_PACK_RUNTIME_CHANGED'],
  ['a changed VC++ installer', { 'runtime/vcredist/VC_redist.x64.exe': 'MZ vc 2' }, 'RELEASE_PACK_RUNTIME_CHANGED'],
  ['a build without the VC++ installer after one with it (Q-114)', { 'runtime/vcredist/VC_redist.x64.exe': null }, 'RELEASE_PACK_RUNTIME_CHANGED'],
  ['a new file in another letter case of runtime/', { 'Runtime/extra.dll': 'MZ' }, 'RELEASE_PACK_RUNTIME_CHANGED'],
  ['changed third-party notices', { 'THIRD-PARTY-NOTICES.md': '# notices 2\n' }, 'RELEASE_PACK_RUNTIME_CHANGED'],
  ['a changed Node', { 'runtime/node.exe': 'MZ node 2' }, 'RELEASE_PACK_NODE_CHANGED'],
  ['a different Node version in the manifest', {}, 'RELEASE_PACK_NODE_CHANGED', { node: { ...NODE, version: 'v22.23.5' } }],
  ['a changed SPX dependency', { 'app/node_modules/dep/index.js': 'module.exports = 2;\n' }, 'RELEASE_PACK_DEPENDENCIES_CHANGED'],
  ['a new SPX dependency', { 'app/node_modules/dep2/index.js': '1\n' }, 'RELEASE_PACK_DEPENDENCIES_CHANGED'],
  ['a changed licence', { 'licenses/Node-LICENSE.txt': 'licence 2\n' }, 'RELEASE_PACK_LICENSES_CHANGED']
]) {
  test('no pack for ' + label + ' (' + reason + '), and nothing is written', () => {
    const s = setup({ ...CODE_CHANGE, ...change }, options);
    const before = tree(s.newRelease);
    assert.deepEqual(packs.makePack(...s.args), { pack: null, reason });
    assert.deepEqual(tree(s.newRelease), before);
  });
}

test('no pack when the changed files are over the limit, before any is read for the pack', () => {
  const s = setup({ 'app/static/js/big.js': 'x'.repeat(5000) });
  const before = tree(s.newRelease);
  const read = fs.readFileSync;
  let reads = 0; // the build check reads every file once; the pack would read it a second time
  fs.readFileSync = (file, ...rest) => { if (String(file).endsWith('big.js')) reads++; return read(file, ...rest); };
  try {
    assert.deepEqual(packs.makePack(...s.args, { packBytesMax: 4000 }), { pack: null, reason: 'RELEASE_PACK_TOO_LARGE' });
  } finally { fs.readFileSync = read; }
  assert.equal(reads, 1);
  assert.deepEqual(tree(s.newRelease), before);
});

test('no pack when the written ZIP would be over the limit, though the files fit', () => {
  // Many one-byte files: the ZIP's headers and pack.json outweigh the files and the manifest.
  const tiny = {};
  for (let i = 0; i < 60; i++) tiny['app/static/t/' + crypto.createHash('md5').update(String(i)).digest('hex') + '.js'] = String(i % 10);
  const change = { ...CODE_CHANGE, ...tiny };
  const probe = packed(change);
  const zipBytes = probe.result.pack.bytes;
  const s = setup(change);
  const after = JSON.parse(fs.readFileSync(path.join(s.newRoot, 'BUILD-MANIFEST.json'), 'utf8'));
  const before = new Map(JSON.parse(fs.readFileSync(s.args[1], 'utf8')).files.map(item => [item.path, item.sha256]));
  const sum = after.files.filter(item => before.get(item.path) !== item.sha256).reduce((total, item) => total + item.bytes,
    fs.statSync(path.join(s.newRoot, 'BUILD-MANIFEST.json')).size);
  assert.ok(sum < zipBytes, 'the files fit where the ZIP does not');
  const tree0 = tree(s.newRelease);
  assert.deepEqual(packs.makePack(...s.args, { packBytesMax: zipBytes - 1 }), { pack: null, reason: 'RELEASE_PACK_TOO_LARGE' });
  assert.deepEqual(tree(s.newRelease), tree0);
  assert.equal(packs.makePack(...s.args, { packBytesMax: zipBytes }).pack.bytes, zipBytes);
});

test('a pack limit over 40 MB, or not a whole number, is refused', () => {
  const s = setup();
  assert.equal(codeOf(() => packs.makePack(...s.args, { packBytesMax: 40000001 })), 'RELEASE_PART_SIZE_INVALID');
  assert.equal(codeOf(() => packs.makePack(...s.args, { packBytesMax: 0 })), 'RELEASE_PART_SIZE_INVALID');
  assert.equal(codeOf(() => packs.makePack(...s.args, { packBytesMax: 1.5 })), 'RELEASE_PART_SIZE_INVALID');
});

// ---- making a pack: each refusal, and nothing left behind ----
function refusesToMake(s, code) {
  const before = tree(s.newRelease);
  assert.equal(codeOf(() => packs.makePack(...s.args)), code);
  assert.deepEqual(tree(s.newRelease), before);
}

test('making: a malformed previous release manifest is refused', () => {
  const s = setup();
  fs.writeFileSync(s.args[0], '{');
  refusesToMake(s, 'RELEASE_MANIFEST_INVALID');
});

test('making: a release that already names a pack is refused', () => {
  const s = setup();
  packs.makePack(...s.args);
  refusesToMake(s, 'RELEASE_PACK_EXISTS');
});

test('making: the same version twice is refused, in any letter case', () => {
  const dir = work();
  const oldRoot = makeBuild(dir, 'old-build', BASE, OLD_COMMIT);
  const newRoot = makeBuild(dir, 'new-build', { ...BASE, ...CODE_CHANGE }, NEW_COMMIT);
  const oldRelease = release(dir, 'old-release', '1.4.1-RC.1', OLD_COMMIT);
  const newRelease = release(dir, 'new-release', '1.4.1-rc.1', NEW_COMMIT);
  refusesToMake({ newRelease, args: [path.join(oldRelease, parts.MANIFEST_NAME), path.join(oldRoot, 'BUILD-MANIFEST.json'),
    newRoot, newRelease] }, 'RELEASE_PACK_SAME_VERSION');
});

test('making: a previous build manifest that is missing, a link, too large, not JSON or breaks a rule is refused', () => {
  const s = setup();
  const file = s.args[1];
  const good = fs.readFileSync(file, 'utf8');
  const manifest = JSON.parse(good);
  fs.rmSync(file);
  refusesToMake(s, 'RELEASE_PACK_OLD_MANIFEST_INVALID');
  fs.symlinkSync(path.join(s.newRoot, 'BUILD-MANIFEST.json'), file);
  refusesToMake(s, 'RELEASE_PACK_OLD_MANIFEST_INVALID');
  fs.rmSync(file);
  fs.writeFileSync(file, good.replace(/\n$/, ' '.repeat(16 * 1024 * 1024)));
  refusesToMake(s, 'RELEASE_PACK_OLD_MANIFEST_INVALID');
  fs.writeFileSync(file, '{');
  refusesToMake(s, 'RELEASE_PACK_OLD_MANIFEST_INVALID');
  fs.writeFileSync(file, JSON.stringify({ ...manifest, extra: 1 }));
  refusesToMake(s, 'RELEASE_PACK_OLD_MANIFEST_INVALID');
  fs.writeFileSync(file, good);
  assert.ok(packs.makePack(...s.args).pack);
});

test('making: a previous build manifest that grows or shrinks while it is read is refused', () => {
  for (const delta of [-1, 1]) {
    const s = setup();
    const fstat = fs.fstatSync;
    fs.fstatSync = (...args) => { const stat = fstat(...args); stat.size += delta; return stat; };
    try { refusesToMake(s, 'RELEASE_PACK_OLD_MANIFEST_INVALID'); } finally { fs.fstatSync = fstat; }
  }
});

test('making: a previous build manifest of another commit than the previous release is refused', () => {
  const s = setup();
  const manifest = JSON.parse(fs.readFileSync(s.args[1], 'utf8'));
  fs.writeFileSync(s.args[1], JSON.stringify({ ...manifest, commitSHA: 'c'.repeat(40) }));
  refusesToMake(s, 'RELEASE_PACK_OLD_MANIFEST_MISMATCH');
});

test('making: a new build folder that does not match its own manifest is refused', () => {
  const s = setup();
  fs.writeFileSync(path.join(s.newRoot, 'app/server.js'), 'edited after the build\n');
  refusesToMake(s, 'RELEASE_PACK_NEW_BUILD_INVALID');
  const t = setup();
  fs.writeFileSync(path.join(t.newRoot, 'app/unlisted.js'), 'not in the manifest\n');
  refusesToMake(t, 'RELEASE_PACK_NEW_BUILD_INVALID');
});

// Windows cannot hold such a file, so the stand-in build is made on Linux only; the rule itself is tested on every platform ("paths: ...").
test('making: a new build that is valid for the bundle check but names a file Windows refuses is refused',
  { skip: process.platform === 'win32' && 'Windows cannot create a file named aux.js' }, () => {
  const s = setup({ 'app/static/aux.js': 'device name\n' });
  refusesToMake(s, 'RELEASE_PACK_NEW_BUILD_INVALID');
});

test('making: a new build of another commit than this release is refused', () => {
  const dir = work();
  const oldRoot = makeBuild(dir, 'old-build', BASE, OLD_COMMIT);
  const newRoot = makeBuild(dir, 'new-build', { ...BASE, ...CODE_CHANGE }, 'c'.repeat(40));
  const oldRelease = release(dir, 'old-release', '1.4.0', OLD_COMMIT);
  const newRelease = release(dir, 'new-release', '1.4.1', NEW_COMMIT);
  refusesToMake({ newRelease, args: [path.join(oldRelease, parts.MANIFEST_NAME), path.join(oldRoot, 'BUILD-MANIFEST.json'),
    newRoot, newRelease] }, 'RELEASE_PACK_NEW_BUILD_MISMATCH');
});

test('making: a changed file that changes again after the build check is refused', () => {
  const s = setup();
  const read = fs.readFileSync;
  let reads = 0; // the build check reads it first; the pack's read comes second
  fs.readFileSync = (file, ...rest) => String(file).endsWith(path.join('app', 'server.js')) && ++reads === 2
    ? Buffer.from('changed meanwhile\n') : read(file, ...rest);
  try { refusesToMake(s, 'RELEASE_PACK_NEW_BUILD_INVALID'); } finally { fs.readFileSync = read; }
  assert.equal(reads, 2);
});

test('making: a pack name over 128 characters (long versions) is refused', () => {
  const dir = work();
  const oldRoot = makeBuild(dir, 'old-build', BASE, OLD_COMMIT);
  const newRoot = makeBuild(dir, 'new-build', { ...BASE, ...CODE_CHANGE }, NEW_COMMIT);
  const oldRelease = release(dir, 'old-release', '1.4.0-' + 'a'.repeat(60), OLD_COMMIT);
  const newRelease = release(dir, 'new-release', '1.4.1-' + 'a'.repeat(60), NEW_COMMIT);
  refusesToMake({ newRelease, args: [path.join(oldRelease, parts.MANIFEST_NAME), path.join(oldRoot, 'BUILD-MANIFEST.json'),
    newRoot, newRelease] }, 'RELEASE_MANIFEST_INVALID');
});

test('making: an existing file of the pack name is never overwritten', () => {
  const s = setup();
  fs.writeFileSync(path.join(s.newRelease, 'PiRaiders-1.4.1-update-from-1.4.0.zip'), 'already here');
  refusesToMake(s, 'RELEASE_OUTPUT_EXISTS');
  // Refused before anything is written.
  const write = fs.writeFileSync;
  fs.writeFileSync = () => { throw Error('WROTE'); };
  try { assert.equal(codeOf(() => packs.makePack(...s.args)), 'RELEASE_OUTPUT_EXISTS'); } finally { fs.writeFileSync = write; }
});

test('making: a failure while the release manifest is swapped in leaves the release as it was', () => {
  const s = setup();
  const before = tree(s.newRelease);
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (path.basename(to) === parts.MANIFEST_NAME) throw Object.assign(Error('EIO'), { code: 'EIO' });
    return rename(from, to);
  };
  try { assert.equal(codeOf(() => packs.makePack(...s.args)), 'EIO'); } finally { fs.renameSync = rename; }
  assert.deepEqual(tree(s.newRelease), before);
});

// ---- applying a pack: each refusal, and nothing left behind ----
function refusesToApply(s, code, packFile = s.packFile, oldRoot = s.oldRoot, out = path.join(s.dir, 'applied')) {
  const before = tree(s.dir);
  assert.equal(codeOf(() => packs.applyPack(packFile, oldRoot, out)), code);
  assert.deepEqual(tree(s.dir), before);
}
// Rewrites a pack's entries ({name: Buffer}) through `edit` and writes it as a new ZIP.
function repack(s, edit) {
  const entries = packs.readZip(fs.readFileSync(s.packFile));
  const list = [...entries].map(([name, read]) => ({ name, data: read() }));
  const out = path.join(s.dir, 'edited.zip');
  fs.writeFileSync(out, packs.writeZip(edit(list)));
  return out;
}
// The pack with its BUILD-MANIFEST.json rewritten through `edit` (pack.json not yet updated).
function withManifest(s, edit) {
  const out = repack(s, list => list.map(entry => entry.name !== 'BUILD-MANIFEST.json' ? entry
    : { name: entry.name, data: Buffer.from(JSON.stringify(edit(JSON.parse(entry.data.toString('utf8'))), null, 2) + '\n') }));
  const moved = path.join(s.dir, 'with-manifest.zip');
  fs.renameSync(out, moved);
  return moved;
}
function editPackJson(s, edit) {
  return repack(s, list => list.map(entry => entry.name !== 'pack.json' ? entry
    : { name: entry.name, data: Buffer.from(JSON.stringify(edit(JSON.parse(entry.data.toString('utf8'))))) }));
}

test('applying: an old build that is not the one the pack was made from is refused', () => {
  const s = packed();
  refusesToApply(s, 'RELEASE_PACK_WRONG_BUILD', s.packFile, s.newRoot);
  const manifest = path.join(s.oldRoot, 'BUILD-MANIFEST.json');
  fs.appendFileSync(manifest, ' ');
  refusesToApply(s, 'RELEASE_PACK_WRONG_BUILD');
});

test('applying: an old build manifest that breaks a rule is refused, even when the pack names it', () => {
  const s = packed();
  const manifest = path.join(s.oldRoot, 'BUILD-MANIFEST.json');
  const broken = JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), extra: 1 });
  fs.writeFileSync(manifest, broken);
  refusesToApply(s, 'RELEASE_PACK_INVALID', editPackJson(s, pack => ({ ...pack, fromManifestSha256: sha(broken) })));
});

test('applying: an old build manifest that is missing or a link is refused', () => {
  const s = packed();
  const manifest = path.join(s.oldRoot, 'BUILD-MANIFEST.json');
  const copy = path.join(s.dir, 'manifest-copy.json');
  fs.renameSync(manifest, copy);
  refusesToApply(s, 'RELEASE_PACK_WRONG_BUILD');
  fs.symlinkSync(copy, manifest);
  refusesToApply(s, 'RELEASE_PACK_WRONG_BUILD');
});

test('applying: an old build that is a link, or not a folder, is refused', () => {
  const s = packed();
  const link = path.join(s.dir, 'old-link');
  fs.symlinkSync(s.oldRoot, link);
  refusesToApply(s, 'RELEASE_PACK_WRONG_BUILD', s.packFile, link);
  refusesToApply(s, 'RELEASE_PACK_WRONG_BUILD', s.packFile, s.packFile);
});

test('applying: an old file the new build keeps that is changed, missing or a link is refused before anything is written', () => {
  for (const spoil of [
    root => fs.writeFileSync(path.join(root, 'runtime/caspar/casparcg.exe'), 'MZ caspar spoiled'),
    root => fs.rmSync(path.join(root, 'runtime/caspar/casparcg.exe')),
    root => { // a link to a file with the very same bytes, whose own size (its target's name) is that file's size too
      const caspar = path.join(root, 'runtime/caspar/casparcg.exe');
      const twin = 'x'.repeat(fs.statSync(caspar).size);
      fs.copyFileSync(caspar, path.join(root, 'runtime/caspar', twin));
      fs.rmSync(caspar); fs.symlinkSync(twin, caspar);
      // (Windows reports a link's own size as 0, which differs anyway.)
      if (process.platform !== 'win32') assert.equal(fs.lstatSync(caspar).size, fs.statSync(caspar).size);
    },
    root => { fs.renameSync(path.join(root, 'runtime/caspar'), path.join(root, 'caspar-real')); fs.symlinkSync(path.join(root, 'caspar-real'), path.join(root, 'runtime/caspar')); }
  ]) {
    const s = packed();
    spoil(s.oldRoot);
    refusesToApply(s, 'RELEASE_PACK_OLD_BUILD_CHANGED');
  }
});

test('applying: an old file the pack replaces or removes may differ (it is not read)', () => {
  const s = packed();
  fs.writeFileSync(path.join(s.oldRoot, 'app/server.js'), 'locally edited\n');
  fs.rmSync(path.join(s.oldRoot, 'app/scripts/lib/gone.cjs'));
  const out = path.join(s.dir, 'applied');
  packs.applyPack(s.packFile, s.oldRoot, out);
  assert.deepEqual(tree(out), tree(s.newRoot));
});

test('applying: an existing output folder or file is never replaced', () => {
  const s = packed();
  fs.mkdirSync(path.join(s.dir, 'applied'));
  fs.writeFileSync(path.join(s.dir, 'applied', 'mine.txt'), 'kept');
  refusesToApply(s, 'RELEASE_OUTPUT_EXISTS');
  assert.equal(fs.readFileSync(path.join(s.dir, 'applied', 'mine.txt'), 'utf8'), 'kept');
  // Refused before anything is written.
  let wrote = false;
  assert.equal(codeOf(() => packs.applyPack(s.packFile, s.oldRoot, path.join(s.dir, 'applied'), { afterWrite: () => { wrote = true; } })),
    'RELEASE_OUTPUT_EXISTS');
  assert.equal(wrote, false);
});

test('applying: a new folder that is the old build, inside it, or holds it is refused, and the old build is not touched', () => {
  const s = packed();
  const link = path.join(s.dir, 'old-alias');
  fs.symlinkSync(s.oldRoot, link);
  for (const out of [s.oldRoot, path.join(s.oldRoot, 'new'), path.join(s.oldRoot, 'app', 'new'),
    path.join(s.oldRoot, 'no-such', 'new'), path.join(link, 'new'), s.dir, path.dirname(s.dir)]) {
    refusesToApply(s, 'RELEASE_PACK_OUTPUT_OVERLAPS', s.packFile, s.oldRoot, out);
  }
  // Where the new folder does not exist yet: still refused by the relation, not by existence.
  const exists = fs.existsSync;
  fs.existsSync = () => false;
  try {
    for (const out of [s.oldRoot, s.dir]) {
      assert.equal(codeOf(() => packs.applyPack(s.packFile, s.oldRoot, out)), 'RELEASE_PACK_OUTPUT_OVERLAPS');
    }
  } finally { fs.existsSync = exists; }
  // A sibling whose name only starts with the old folder's name is fine.
  const sibling = s.oldRoot + '-new';
  packs.applyPack(s.packFile, s.oldRoot, sibling);
  assert.deepEqual(tree(sibling), tree(s.newRoot));
});

test('applying: an output folder whose parent does not exist is refused and nothing is made', () => {
  const s = packed();
  const before = tree(s.dir);
  assert.equal(codeOf(() => packs.applyPack(s.packFile, s.oldRoot, path.join(s.dir, 'no-such', 'applied'))), 'RELEASE_PACK_APPLY_FAILED');
  assert.deepEqual(tree(s.dir), before);
});

test('applying: the result is read back; a file changed after it was written is refused and removed', () => {
  const s = packed();
  const before = tree(s.dir);
  for (const spoil of [
    temporary => fs.appendFileSync(path.join(temporary, 'runtime/node.exe'), 'x'),
    temporary => fs.appendFileSync(path.join(temporary, 'app/server.js'), 'x'),
    temporary => fs.writeFileSync(path.join(temporary, 'extra.txt'), 'x'),
    temporary => fs.appendFileSync(path.join(temporary, 'BUILD-MANIFEST.json'), ' ')
  ]) {
    assert.equal(codeOf(() => packs.applyPack(s.packFile, s.oldRoot, path.join(s.dir, 'applied'), { afterWrite: spoil })),
      'RELEASE_PACK_RESULT_MISMATCH');
    assert.deepEqual(tree(s.dir), before);
  }
});

test('applying: an output folder made while the pack is applied is never replaced', () => {
  const s = packed();
  const out = path.join(s.dir, 'applied');
  assert.equal(codeOf(() => packs.applyPack(s.packFile, s.oldRoot, out, { afterWrite: () => fs.mkdirSync(out) })),
    'RELEASE_OUTPUT_EXISTS');
  assert.deepEqual(fs.readdirSync(out), []);
  assert.ok(!fs.readdirSync(s.dir).some(name => name.endsWith('.applying')));
});

test('applying: a pack that is missing, a link, a folder, over 40 MB or not a ZIP is refused', () => {
  const s = packed();
  refusesToApply(s, 'RELEASE_PACK_INVALID', path.join(s.dir, 'none.zip'));
  const link = path.join(s.dir, 'link.zip');
  fs.symlinkSync(s.packFile, link);
  refusesToApply(s, 'RELEASE_PACK_INVALID', link);
  refusesToApply(s, 'RELEASE_PACK_INVALID', s.dir);
  const big = path.join(s.dir, 'big.zip');
  fs.writeFileSync(big, Buffer.concat([Buffer.alloc(40000001 - fs.statSync(s.packFile).size), fs.readFileSync(s.packFile)]));
  refusesToApply(s, 'RELEASE_PACK_INVALID', big);
  fs.rmSync(big);
  const text = path.join(s.dir, 'text.zip');
  fs.writeFileSync(text, 'not a zip at all, but long enough to hold an end record');
  refusesToApply(s, 'RELEASE_PACK_INVALID', text);
  fs.writeFileSync(text, '');
  refusesToApply(s, 'RELEASE_PACK_INVALID', text);
});

test('applying: an extra, missing or renamed entry is refused', () => {
  const s = packed();
  refusesToApply(s, 'RELEASE_PACK_INVALID', repack(s, list => [...list, { name: 'files/app/extra.js', data: Buffer.from('x') }]));
  refusesToApply(s, 'RELEASE_PACK_INVALID', repack(s, list => list.filter(entry => entry.name !== 'files/app/server.js')));
  refusesToApply(s, 'RELEASE_PACK_INVALID', repack(s, list => list.filter(entry => entry.name !== 'BUILD-MANIFEST.json')));
  refusesToApply(s, 'RELEASE_PACK_INVALID', repack(s, list => list.filter(entry => entry.name !== 'pack.json')));
  refusesToApply(s, 'RELEASE_PACK_INVALID', repack(s, list => list.map(entry => entry.name === 'files/app/server.js'
    ? { ...entry, name: 'files/app/server2.js' } : entry)));
});

test('applying: a pack file whose bytes are not the ones the pack lists is refused', () => {
  const s = packed();
  refusesToApply(s, 'RELEASE_PACK_INVALID', repack(s, list => list.map(entry => entry.name === 'files/app/server.js'
    ? { ...entry, data: Buffer.from('console.log("NEW server");\n') } : entry)));
});

test('applying: a new manifest that is not the one the pack names is refused', () => {
  const s = packed();
  refusesToApply(s, 'RELEASE_PACK_INVALID', repack(s, list => list.map(entry => entry.name === 'BUILD-MANIFEST.json'
    ? { ...entry, data: Buffer.concat([entry.data, Buffer.from(' ')]) } : entry)));
});

test('applying: a new manifest of another commit, or one breaking a rule, is refused even when the pack names it', () => {
  const s = packed();
  const original = s.packFile;
  for (const edit of [m => ({ ...m, commitSHA: 'c'.repeat(40) }), m => ({ ...m, files: [...m.files].reverse() }),
    m => ({ ...m, files: m.files.map(item => item.path === 'app/static/js/game-day.js' ? { ...item, path: 'app/static/js/CON.js' } : item) })]) {
    s.packFile = original;
    s.packFile = withManifest(s, edit);
    const fixed = editPackJson(s, pack => ({ ...pack, toManifestSha256: sha(packs.readZip(fs.readFileSync(s.packFile)).get('BUILD-MANIFEST.json')()) }));
    s.packFile = original;
    refusesToApply(s, 'RELEASE_PACK_INVALID', fixed);
  }
  // The control: the same steps with no edit apply.
  s.packFile = withManifest(s, m => m);
  const same = editPackJson(s, pack => ({ ...pack, toManifestSha256: sha(packs.readZip(fs.readFileSync(s.packFile)).get('BUILD-MANIFEST.json')()) }));
  s.packFile = original;
  packs.applyPack(same, s.oldRoot, path.join(s.dir, 'applied'));
  assert.deepEqual(tree(path.join(s.dir, 'applied')), { ...tree(s.newRoot),
    'BUILD-MANIFEST.json': sha(packs.readZip(fs.readFileSync(same)).get('BUILD-MANIFEST.json')()) });
});

test('applying: a pack that carries a file the new manifest lists differently is refused', () => {
  const s = packed();
  refusesToApply(s, 'RELEASE_PACK_INVALID', editPackJson(s, pack => ({ ...pack,
    files: pack.files.map(item => item.path === 'app/server.js' ? { ...item, sha256: 'f'.repeat(64) } : item) })));
});

test('applying: a pack file and its record that agree with each other but not with the new manifest are refused', () => {
  const s = packed();
  const data = Buffer.from('console.log("other server");\n');
  const edited = repack(s, list => list.map(entry => {
    if (entry.name === 'files/app/server.js') return { ...entry, data };
    if (entry.name !== 'pack.json') return entry;
    const pack = JSON.parse(entry.data.toString('utf8'));
    return { name: entry.name, data: Buffer.from(JSON.stringify({ ...pack, files: pack.files.map(item => item.path === 'app/server.js'
      ? { ...item, bytes: data.length, sha256: sha(data) } : item) })) };
  }));
  refusesToApply(s, 'RELEASE_PACK_INVALID', edited);
});

test('applying: a pack whose removed list is not exactly the old files the new build drops is refused', () => {
  const s = packed();
  refusesToApply(s, 'RELEASE_PACK_INVALID', editPackJson(s, pack => ({ ...pack, removed: [] })));
  refusesToApply(s, 'RELEASE_PACK_INVALID', editPackJson(s, pack => ({ ...pack,
    removed: ['app/scripts/lib/gone.cjs', 'app/static/js/game-day.js'] })));
});

test('applying: a new file the pack does not carry must be the old build\'s, unchanged', () => {
  const s = packed();
  // Drop app/server.js from the pack: the new manifest still lists its new SHA-256, which the old build lacks.
  const dropped = repack(s, list => list.filter(entry => entry.name !== 'files/app/server.js').map(entry => entry.name !== 'pack.json'
    ? entry : { name: entry.name, data: Buffer.from(JSON.stringify((p => ({ ...p, files: p.files.filter(item => item.path !== 'app/server.js') }))(JSON.parse(entry.data.toString('utf8'))))) }));
  refusesToApply(s, 'RELEASE_PACK_INVALID', dropped);
});

test('applying: a pack that writes into a fixed place (runtime, Node, dependencies, licences) is refused', () => {
  const s = packed();
  for (const where of ['runtime/caspar/casparcg.exe', 'RUNTIME/x.dll', 'app/node_modules/dep/index.js', 'licenses/x.txt',
    'third-party-notices.md', 'runtime/node.exe']) {
    refusesToApply(s, 'RELEASE_PACK_INVALID', editPackJson(s, pack => ({ ...pack, removed: [where] })));
    refusesToApply(s, 'RELEASE_PACK_INVALID', editPackJson(s, pack => ({ ...pack,
      files: [...pack.files, { path: where, bytes: 1, sha256: 'f'.repeat(64) }].sort((a, b) => a.path < b.path ? -1 : 1) })));
  }
});

test('applying: a pack whose old and new manifests differ in a fixed place is refused', () => {
  // A pack made between builds with the same runtime, then pointed at a new manifest with another Node version.
  const s = packed();
  const original = s.packFile;
  s.packFile = withManifest(s, m => ({ ...m, node: { ...m.node, version: 'v22.0.0' } }));
  const fixed = editPackJson(s, pack => ({ ...pack, toManifestSha256: sha(packs.readZip(fs.readFileSync(s.packFile)).get('BUILD-MANIFEST.json')()) }));
  s.packFile = original;
  refusesToApply(s, 'RELEASE_PACK_INVALID', fixed);
});

test('pack.json rules: keys, format, versions, hashes, sorted unique safe paths', () => {
  const s = packed();
  const { pack } = packs.readPack(s.packFile);
  assert.ok(packs.validPack(pack));
  for (const bad of [
    { ...pack, extra: 1 }, { ...pack, format: 'other' }, { ...pack, formatVersion: 2 }, { ...pack, version: '../1' },
    { ...pack, appliesTo: pack.version }, { ...pack, commit: 'A'.repeat(40) }, { ...pack, fromManifestSha256: 'x' },
    { ...pack, toManifestSha256: 'F'.repeat(64) }, { ...pack, appliesToBuildSha256: null }, { ...pack, files: 'x' },
    { ...pack, removed: 'x' }, { ...pack, files: [...pack.files].reverse() }, { ...pack, files: [...pack.files, pack.files[1]] },
    { ...pack, removed: ['b', 'a'] }, { ...pack, files: [{ ...pack.files[0], bytes: -1 }] },
    { ...pack, files: [{ ...pack.files[0], bytes: 1.5 }] }, { ...pack, files: [{ ...pack.files[0], extra: 1 }] }
  ]) assert.equal(packs.validPack(bad), null, JSON.stringify(Object.keys(bad)));
  for (const where of ['runtime/x.dll', 'Runtime/node.exe', 'app/node_modules/x.js', 'LICENSES/x', 'third-party-notices.md']) {
    assert.equal(packs.validPack({ ...pack, removed: [where] }), null, where);
    assert.equal(packs.validPack({ ...pack, files: [{ path: where, bytes: 1, sha256: 'f'.repeat(64) }] }), null, where);
  }
  assert.ok(packs.validPack({ ...pack, removed: ['app/x.js'] }));
});

test('fixed places compare size and SHA-256, and the Node version, platform and arch', () => {
  const { manifest } = packs.readPack(packed().packFile);
  assert.equal(packs.fixedChange(manifest, manifest), null);
  const node = manifest.files.find(item => item.path === 'runtime/node.exe');
  const edit = change => ({ ...manifest, files: manifest.files.map(item => item === node ? { ...item, ...change } : item) });
  assert.equal(packs.fixedChange(manifest, edit({ bytes: node.bytes + 1 })), 'RELEASE_PACK_NODE_CHANGED');
  assert.equal(packs.fixedChange(manifest, edit({ sha256: 'f'.repeat(64) })), 'RELEASE_PACK_NODE_CHANGED');
  for (const key of ['version', 'platform', 'arch']) {
    assert.equal(packs.fixedChange(manifest, { ...manifest, node: { ...manifest.node, [key]: 'other' } }), 'RELEASE_PACK_NODE_CHANGED', key);
  }
});

test('paths: names Windows refuses or misreads are refused, ordinary ones pass', () => {
  for (const good of ['app/server.js', 'app/static/js/a-b_c.d.js', 'Launch-PiRaiders.cmd', 'app/con2/x.js', 'app/console.js',
    'app/.hidden', 'a/' + 'b'.repeat(255)]) assert.ok(packs.safeBundlePath(good), good);
  for (const bad of ['', '/abs', 'a//b', 'a/', './a', 'a/../b', '..', 'a\\b', 'C:/x', 'a:b', 'a/b.', 'a/b ', 'a<b', 'a>b',
    'a"b', 'a|b', 'a?b', 'a*b', 'a\u0001b', 'a\u007fb', 'CON', 'app/con.js', 'app/Nul.txt', 'aux', 'prn.x', 'com1', 'LPT9.log',
    'com\u00b9', 'conin$', 'CONOUT$.txt', 'a/' + 'b'.repeat(256), 'a/'.repeat(201) + 'b', 7, null]) {
    assert.equal(packs.safeBundlePath(bad), false, JSON.stringify(bad));
  }
});

test('build manifest rules: names Windows would take for the same file, or a file where a folder must be', () => {
  const { manifest } = packs.readPack(packed().packFile);
  assert.ok(packs.validBuildManifest(manifest));
  const withFiles = paths => ({ ...manifest, files: paths.sort().map(p => ({ path: p, bytes: 1, sha256: 'f'.repeat(64) })) });
  assert.ok(packs.validBuildManifest(withFiles(['app/a.js', 'app/b.js'])));
  assert.equal(packs.validBuildManifest(withFiles(['app/A.js', 'app/a.js'])), null);
  assert.equal(packs.validBuildManifest(withFiles(['app/a', 'app/a/b.js'])), null);
  assert.equal(packs.validBuildManifest(withFiles(['App/a', 'app/a/b.js'])), null);
  assert.equal(packs.validBuildManifest(withFiles(['build-manifest.json'])), null);
  assert.equal(packs.validBuildManifest(withFiles([])), null);
  for (const bad of [{ ...manifest, extra: 1 }, { ...manifest, schemaVersion: 2 }, { ...manifest, developmentOnly: false },
    { ...manifest, commitSHA: 'x' }, { ...manifest, spxVersion: 'a b' }, { ...manifest, node: { ...manifest.node, arch: 'arm64' } },
    { ...manifest, node: { ...manifest.node, platform: 'linux' } }, { ...manifest, node: { ...manifest.node, version: '22' } },
    { ...manifest, node: { ...manifest.node, extra: 1 } }, null, []]) assert.equal(packs.validBuildManifest(bad), null);
});

// ---- the ZIP reader: untrusted bytes ----
const zipOf = entries => packs.writeZip(entries.map(([name, text]) => ({ name, data: Buffer.from(text) })));
const zipCode = buffer => codeOf(() => { for (const read of packs.readZip(buffer).values()) read(); });

test('ZIP: what the writer writes, the reader reads back (stored and deflated)', () => {
  const entries = packs.readZip(zipOf([['a', 'x'], ['b', 'y'.repeat(1000)], ['c', '']]));
  assert.deepEqual([...entries].map(([name, read]) => [name, read().toString()]), [['a', 'x'], ['b', 'y'.repeat(1000)], ['c', '']]);
});

test('ZIP: a comment, a trailing byte, a short file or a wrong end record is refused', () => {
  const zip = zipOf([['a', 'x'], ['b', 'y']]);
  const comment = Buffer.concat([zip, Buffer.from('hi')]); comment.writeUInt16LE(2, zip.length - 2);
  assert.equal(zipCode(comment), 'RELEASE_PACK_INVALID');
  assert.equal(zipCode(Buffer.concat([zip, Buffer.alloc(1)])), 'RELEASE_PACK_INVALID');
  assert.equal(zipCode(zip.subarray(0, 21)), 'RELEASE_PACK_INVALID');
  const counts = Buffer.from(zip); counts.writeUInt16LE(3, zip.length - 22 + 10);
  assert.equal(zipCode(counts), 'RELEASE_PACK_INVALID');
  const disk = Buffer.from(zip); disk.writeUInt16LE(1, zip.length - 22 + 4);
  assert.equal(zipCode(disk), 'RELEASE_PACK_INVALID');
  const at = Buffer.from(zip); at.writeUInt32LE(at.readUInt32LE(zip.length - 6) - 1, zip.length - 6);
  assert.equal(zipCode(at), 'RELEASE_PACK_INVALID');
  // The comment length field alone, and the directory's size field alone.
  const commentLength = Buffer.from(zip); commentLength.writeUInt16LE(1, zip.length - 2);
  assert.equal(zipCode(commentLength), 'RELEASE_PACK_INVALID');
  for (const delta of [-1, 1]) {
    const size = Buffer.from(zip); size.writeUInt32LE(size.readUInt32LE(zip.length - 10) + delta, zip.length - 10);
    assert.equal(zipCode(size), 'RELEASE_PACK_INVALID', String(delta));
  }
  assert.equal(zipCode(zipOf([['a', 'x']])), 'RELEASE_PACK_INVALID');
});

// Offsets of each central record in a ZIP the writer made.
function centralAt(zip) {
  const end = zip.length - 22;
  const out = [];
  for (let at = zip.readUInt32LE(end + 16); at < end; at += 46 + zip.readUInt16LE(at + 28)) out.push(at);
  return out;
}
test('ZIP: encryption, a data descriptor, an unknown method, extra fields or comments in an entry are refused', () => {
  const zip = zipOf([['a', 'x'], ['b', 'y']]);
  const [first] = centralAt(zip);
  for (const [offset, value] of [[8, 0x0801], [8, 0x0808], [8, 0x0001], [10, 12], [30, 1], [32, 1], [34, 1]]) {
    const spoiled = Buffer.from(zip);
    spoiled.writeUInt16LE(value, first + offset);
    assert.equal(zipCode(spoiled), 'RELEASE_PACK_INVALID', String(offset));
  }
  // The same flags or method in the local header too (the headers agree).
  for (const [central, local, value] of [[8, 6, 0x0801], [8, 6, 0x0008], [10, 8, 12], [10, 8, 9]]) {
    const spoiled = Buffer.from(zip);
    spoiled.writeUInt16LE(value, first + central); spoiled.writeUInt16LE(value, local);
    assert.equal(zipCode(spoiled), 'RELEASE_PACK_INVALID', central + ':' + value);
  }
  // The control: flags 0 (no UTF-8 mark) in both headers is read.
  const plainFlags = Buffer.from(zip);
  plainFlags.writeUInt16LE(0, first + 8); plainFlags.writeUInt16LE(0, 6);
  assert.equal(zipCode(plainFlags), 'NO_ERROR');
});

test('ZIP: local and central headers that disagree are refused', () => {
  const zip = zipOf([['a', 'xxxxxxxxxxxxxxxxxxxxxxxx'], ['b', 'y']]);
  for (const [offset, size] of [[0, 4], [6, 2], [8, 2], [14, 4], [18, 4], [22, 4], [26, 2], [28, 2], [30, 1]]) {
    const spoiled = Buffer.from(zip);
    if (size === 4) spoiled.writeUInt32LE((spoiled.readUInt32LE(offset) + 1) >>> 0, offset);
    else if (size === 2) spoiled.writeUInt16LE(spoiled.readUInt16LE(offset) + 1, offset);
    else spoiled[offset] = 'z'.charCodeAt(0);
    assert.equal(zipCode(spoiled), 'RELEASE_PACK_INVALID', String(offset));
  }
});

test('ZIP: entries that overlap, leave a gap or point outside are refused', () => {
  const zip = zipOf([['a', 'x'], ['b', 'y']]);
  const [, second] = centralAt(zip);
  const overlap = Buffer.from(zip); overlap.writeUInt32LE(0, second + 42);
  assert.equal(zipCode(overlap), 'RELEASE_PACK_INVALID');
  const gap = Buffer.concat([Buffer.alloc(1), zip]);
  gap.writeUInt32LE(gap.readUInt32LE(gap.length - 6) + 1, gap.length - 6);
  assert.equal(zipCode(gap), 'RELEASE_PACK_INVALID');
  const outside = Buffer.from(zip); outside.writeUInt32LE(0xfffffff0, centralAt(zip)[0] + 42);
  assert.equal(zipCode(outside), 'RELEASE_PACK_INVALID');
  // One byte before the first entry, every offset moved to match.
  const shifted = Buffer.concat([Buffer.alloc(1), zip]);
  for (const at of centralAt(zip)) shifted.writeUInt32LE(shifted.readUInt32LE(at + 1 + 42) + 1, at + 1 + 42);
  shifted.writeUInt32LE(shifted.readUInt32LE(shifted.length - 6) + 1, shifted.length - 6);
  assert.equal(zipCode(shifted), 'RELEASE_PACK_INVALID');
  // One byte between the last entry and the directory, the directory's offset moved to match.
  const directoryAt = zip.readUInt32LE(zip.length - 6);
  const gapBefore = Buffer.concat([zip.subarray(0, directoryAt), Buffer.alloc(1), zip.subarray(directoryAt)]);
  gapBefore.writeUInt32LE(directoryAt + 1, gapBefore.length - 6);
  assert.equal(zipCode(gapBefore), 'RELEASE_PACK_INVALID');
  // One byte after the directory's records, the directory's size moved to match.
  const end = zip.length - 22;
  const gapAfter = Buffer.concat([zip.subarray(0, end), Buffer.alloc(1), zip.subarray(end)]);
  gapAfter.writeUInt32LE(gapAfter.readUInt32LE(gapAfter.length - 10) + 1, gapAfter.length - 10);
  assert.equal(zipCode(gapAfter), 'RELEASE_PACK_INVALID');
});

test('ZIP: a duplicate name, an empty name or a name that is not UTF-8 is refused', () => {
  assert.equal(zipCode(zipOf([['a', 'x'], ['a', 'y']])), 'RELEASE_PACK_INVALID');
  assert.equal(zipCode(zipOf([['', 'x'], ['b', 'y']])), 'RELEASE_PACK_INVALID');
  const zip = zipOf([['a', 'x'], ['b', 'y']]);
  const [first] = centralAt(zip);
  const spoiled = Buffer.from(zip); spoiled[first + 46] = 0xff; spoiled[30] = 0xff;
  assert.equal(zipCode(spoiled), 'RELEASE_PACK_INVALID');
});

test('ZIP: an entry whose bytes do not match its CRC or size, or inflate past its size, is refused', () => {
  const zip = zipOf([['a', 'x'.repeat(1000)], ['b', 'y']]);
  const [first] = centralAt(zip);
  assert.equal(zip.readUInt16LE(first + 10), 8, 'the first entry is deflated');
  const crc = Buffer.from(zip);
  crc.writeUInt32LE((crc.readUInt32LE(first + 16) ^ 1) >>> 0, first + 16); crc.writeUInt32LE(crc.readUInt32LE(first + 16), 14);
  assert.equal(zipCode(crc), 'RELEASE_PACK_INVALID');
  // Declares 10 bytes; inflates to 1000.
  const bomb = Buffer.from(zip);
  bomb.writeUInt32LE(10, first + 24); bomb.writeUInt32LE(10, 22);
  assert.equal(zipCode(bomb), 'RELEASE_PACK_INVALID');
  // Declares 2000 bytes; inflates to 1000.
  const short = Buffer.from(zip);
  short.writeUInt32LE(2000, first + 24); short.writeUInt32LE(2000, 22);
  assert.equal(zipCode(short), 'RELEASE_PACK_INVALID');
  // A stored entry must declare the same size packed and unpacked.
  const stored = zipOf([['a', 'x'], ['b', 'y']]);
  const [s1] = centralAt(stored);
  assert.equal(stored.readUInt16LE(s1 + 10), 0);
  stored.writeUInt32LE(2, s1 + 24); stored.writeUInt32LE(2, 22);
  assert.equal(zipCode(stored), 'RELEASE_PACK_INVALID');
  // Deflated bytes that are not deflate.
  const garbage = Buffer.from(zip);
  garbage.fill(0xff, 30 + 1, 30 + 1 + garbage.readUInt32LE(18));
  assert.equal(zipCode(garbage), 'RELEASE_PACK_INVALID');
});

test('ZIP: an entry is inflated to at most its declared size', () => {
  const zip = zipOf([['a', 'x'.repeat(1000)], ['b', 'y']]);
  const [first] = centralAt(zip);
  zip.writeUInt32LE(10, first + 24); zip.writeUInt32LE(10, 22);
  const zlib = require('node:zlib');
  const inflate = zlib.inflateRawSync;
  const limits = [];
  zlib.inflateRawSync = (body, options) => { limits.push(options && options.maxOutputLength); return inflate(body, options); };
  try { assert.equal(zipCode(zip), 'RELEASE_PACK_INVALID'); } finally { zlib.inflateRawSync = inflate; }
  assert.deepEqual(limits, [10]);
});

test('ZIP: more than 400,000,000 unpacked bytes in all is refused before anything is inflated', () => {
  const zip = zipOf([['a', 'x'.repeat(1000)], ['b', 'y'.repeat(1000)]]);
  const [first, second] = centralAt(zip);
  zip.writeUInt32LE(200000000, first + 24); zip.writeUInt32LE(200000000, 22);
  const secondLocal = zip.readUInt32LE(second + 42);
  zip.writeUInt32LE(200000001, second + 24); zip.writeUInt32LE(200000001, secondLocal + 22);
  assert.equal(codeOf(() => packs.readZip(zip)), 'RELEASE_PACK_INVALID');
  zip.writeUInt32LE(200000000, second + 24); zip.writeUInt32LE(200000000, secondLocal + 22);
  assert.equal(codeOf(() => packs.readZip(zip)), 'NO_ERROR');
});

// ---- the command line ----
const tool = path.join(__dirname, '..', 'scripts', 'release-parts.cjs');
const run = args => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });

test('the command line makes and applies a pack with fixed codes only, never a path', () => {
  const s = setup();
  const made = run(['pack', ...s.args]);
  assert.equal(made.status, 0);
  assert.match(made.stdout, /^RELEASE_PACK files=2 removed=1 bytes=\d+ sha256=[a-f0-9]{64}\n$/);
  const packFile = path.join(s.newRelease, 'PiRaiders-1.4.1-update-from-1.4.0.zip');
  const out = path.join(s.dir, 'applied');
  const applied = run(['apply', packFile, s.oldRoot, out]);
  assert.equal(applied.status, 0);
  assert.match(applied.stdout, /^RELEASE_PACK_APPLIED files=13 changed=2 removed=1 manifestSha256=[a-f0-9]{64}\n$/);
  assert.deepEqual(tree(out), tree(s.newRoot));
  const again = run(['apply', packFile, s.oldRoot, out]);
  assert.equal(again.status, 1);
  assert.equal(again.stdout, 'RELEASE_OUTPUT_EXISTS\n');
  for (const result of [made, applied, again]) assert.ok(!result.stdout.includes(s.dir) && !result.stderr.includes(s.dir));
});

test('the command line says when there is no pack, and exits 0', () => {
  const s = setup({ 'runtime/node.exe': 'MZ node 2' });
  const result = run(['pack', ...s.args]);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, 'RELEASE_PACK_NONE reason=RELEASE_PACK_NODE_CHANGED\n');
});

test('the command line refuses the wrong number of arguments', () => {
  const s = setup();
  for (const args of [['pack', ...s.args.slice(0, 3)], ['pack', ...s.args, 'x'], ['apply', 'a', 'b'], ['apply', 'a', 'b', 'c', 'd']]) {
    const result = run(args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, 'RELEASE_USAGE\n');
  }
});
