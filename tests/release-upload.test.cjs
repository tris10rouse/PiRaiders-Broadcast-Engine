'use strict';
// Q-115 (part 3c of Q-105): the publishing job's privacy scan and its writes to
// GitHub. Small stand-in builds made with the real BUILD-MANIFEST.json writer
// and a stand-in GitHub (an in-memory list of tags, releases and files);
// nothing is read from or written to GitHub. The workflow file itself is
// checked last. Every folder a test makes is removed when the file ends.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const parts = require('../scripts/lib/release-parts.cjs');
const packs = require('../scripts/lib/release-pack.cjs');
const privacy = require('../scripts/lib/release-privacy.cjs');
const upload = require('../scripts/lib/release-upload.cjs');
const publish = require('../scripts/lib/release-publish.cjs');
const cli = require('../scripts/release-upload.cjs');
const { createManifest } = require('../scripts/lib/windows-bundle.cjs');

const ROOT = path.resolve(__dirname, '..');
const REPO = 'owner/engine';
const COMMIT = 'b'.repeat(40), OLD_COMMIT = 'a'.repeat(40);
const NODE = { version: 'v22.23.4', platform: 'win32', arch: 'x64' };
const VERSION = '1.4.1-build.912', TAG = 'engine-' + VERSION;
const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
function work() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q115-')); made.push(dir); return dir; }
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
async function codeOf(fn) { try { await fn(); } catch (error) { return error.code || error.message; } return 'NO_ERROR'; }

// What the repository tracks at the commit (repository path → bytes), and the build made from it.
const TRACKED = {
  'server.js': 'console.log("server");\n',
  'static/js/game-day.js': 'game day\n',
  'packaging/windows/Launch-PiRaiders.cmd': '@echo launch\n'
};
const BUILD = {
  'app/server.js': TRACKED['server.js'],
  // A Windows checkout writes CRLF: still the tracked file.
  'app/static/js/game-day.js': 'game day\r\n',
  'Launch-PiRaiders.cmd': '@echo launch\r\n',
  'app/node_modules/dep/index.js': 'module.exports = 1;\n',
  'app/build/windows/PiRaiders.JobHost.exe': 'MZ job host',
  'runtime/node.exe': 'MZ node',
  'runtime/caspar/casparcg.exe': 'MZ caspar',
  'licenses/Node-LICENSE.txt': 'node licence\n',
  'THIRD-PARTY-NOTICES.md': '# notices\n'
};
function tracked() { return new Map(Object.entries(TRACKED).map(([p, text]) => [p, privacy.blobId(Buffer.from(text))])); }
function makeBuild(files = BUILD, commit = COMMIT) {
  const root = path.join(work(), 'PiRaiders-Development');
  for (const [relative, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    fs.writeFileSync(path.join(root, relative), text);
  }
  const manifest = createManifest(root, { commitSHA: commit, spxVersion: '1.4.1', node: NODE });
  fs.writeFileSync(path.join(root, 'BUILD-MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
  return root;
}
// A release folder: a stand-in build ZIP cut into parts (two parts of at most 10 bytes, for speed).
function makeRelease({ version = VERSION, commit = COMMIT, bytes = Buffer.from('a stand-in build zip') } = {}) {
  const dir = work(), zip = path.join(dir, 'PiRaiders-Development-win-x64.zip');
  fs.writeFileSync(zip, bytes);
  const out = path.join(dir, 'release');
  parts.splitBuild(zip, out, { version, commit, partBytes: 10 });
  return out;
}
const scan = (change = {}) => privacy.scanRelease({ releaseDir: makeRelease(), buildRoot: makeBuild(), commit: COMMIT, tracked: tracked(), ...change });

test('the scan passes a release of tracked files, third-party places and the compiled helpers', () => {
  assert.deepEqual(scan(), { files: 9, tracked: 3, thirdParty: 5, compiled: 1, searched: 6 });
});

test('a build file that is not in the repository at the commit, nor third-party, is refused', () => {
  for (const extra of ['app/config/piraiders-app.json', 'app/DATAROOT/roster.json', 'notes.txt', 'app/build/windows/Other.exe']) {
    assert.throws(() => scan({ buildRoot: makeBuild({ ...BUILD, [extra]: '{}' }) }), { code: 'RELEASE_PRIVACY_UNEXPECTED_FILE' }, extra);
  }
});

test('a tracked file whose bytes differ from the commit\'s is refused (more than line ends)', () => {
  assert.throws(() => scan({ buildRoot: makeBuild({ ...BUILD, 'app/server.js': 'console.log("server"); // added\n' }) }),
    { code: 'RELEASE_PRIVACY_CHANGED_FILE' });
  assert.throws(() => scan({ buildRoot: makeBuild({ ...BUILD, 'Launch-PiRaiders.cmd': '@echo launch\r\nset X=1\r\n' }) }),
    { code: 'RELEASE_PRIVACY_CHANGED_FILE' });
});

test('the build machine\'s own folders named anywhere outside the tracked files are refused', () => {
  const home = '/home/runner/work/engine';
  assert.equal(scan({ privatePaths: [home] }).searched, 6);
  for (const at of ['runtime/caspar/casparcg.exe', 'app/build/windows/PiRaiders.JobHost.exe', 'app/node_modules/dep/index.js']) {
    const files = { ...BUILD, [at]: BUILD[at] + ' built in ' + home.toUpperCase() + '/x' };
    assert.throws(() => scan({ buildRoot: makeBuild(files), privatePaths: [home] }), { code: 'RELEASE_PRIVACY_PRIVATE_PATH' }, at);
  }
  // A Windows folder in UTF-16, with either separator.
  const win = 'D:\\a\\engine\\engine';
  const utf16 = { ...BUILD, 'runtime/node.exe': Buffer.concat([Buffer.from('MZ'), Buffer.from('d:/a/engine/engine/x', 'utf16le')]) };
  assert.throws(() => scan({ buildRoot: makeBuild(utf16), privatePaths: [win] }), { code: 'RELEASE_PRIVACY_PRIVATE_PATH' });
});

test('the release folder holds only the manifest, its parts and its pack, of the built commit', () => {
  const release = makeRelease();
  fs.writeFileSync(path.join(release, 'roster.csv'), 'x');
  assert.throws(() => scan({ releaseDir: release }), { code: 'RELEASE_PRIVACY_EXTRA_FILE' });
  const missing = makeRelease();
  fs.rmSync(path.join(missing, parts.readManifest(path.join(missing, parts.MANIFEST_NAME)).parts[0].name));
  assert.throws(() => scan({ releaseDir: missing }), { code: 'RELEASE_PRIVACY_EXTRA_FILE' });
  assert.throws(() => scan({ releaseDir: makeRelease({ commit: OLD_COMMIT }) }), { code: 'RELEASE_PRIVACY_COMMIT_MISMATCH' });
  assert.throws(() => scan({ buildRoot: makeBuild(BUILD, OLD_COMMIT) }), { code: 'RELEASE_PRIVACY_COMMIT_MISMATCH' });
  const unlisted = makeBuild();
  fs.writeFileSync(path.join(unlisted, 'app', 'unlisted.json'), '{}');
  assert.throws(() => scan({ buildRoot: unlisted }), { code: 'RELEASE_PRIVACY_BUILD_INVALID' });
  assert.throws(() => scan({ tracked: new Map() }), { code: 'RELEASE_PRIVACY_INPUT_INVALID' });
});

test('the pack must carry only this build\'s files and its own BUILD-MANIFEST.json', () => {
  const oldBuild = makeBuild({ ...BUILD, 'app/server.js': 'console.log("old");\n' }, OLD_COMMIT);
  const oldRelease = makeRelease({ version: '1.4.1-build.911', commit: OLD_COMMIT });
  const newBuild = makeBuild();
  const release = makeRelease();
  const made = packs.makePack(path.join(oldRelease, parts.MANIFEST_NAME), path.join(oldBuild, 'BUILD-MANIFEST.json'), newBuild, release);
  assert.ok(made.pack);
  assert.equal(scan({ releaseDir: release, buildRoot: newBuild }).files, 9);
  // The same pack beside another build of the same commit (one more file) does not match it.
  const other = makeBuild({ ...BUILD, 'runtime/mesa/opengl32.dll': 'MZ mesa' });
  assert.throws(() => scan({ releaseDir: release, buildRoot: other }), { code: 'RELEASE_PRIVACY_PACK_MISMATCH' });
});

// The third-party files as master's tools make them again from the pins (a stand-in stage, node_modules and Node).
function makeReference(files = BUILD) {
  const dir = work(), stage = path.join(dir, 'stage'), app = path.join(dir, 'app'), node = path.join(dir, 'node');
  const put = (root, relative, text) => { fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true }); fs.writeFileSync(path.join(root, relative), text); };
  for (const [relative, text] of Object.entries(files)) {
    if (relative.startsWith('runtime/') && relative !== 'runtime/node.exe') put(stage, relative, text);
    if (relative === 'THIRD-PARTY-NOTICES.md') put(stage, relative, text);
    if (relative.startsWith('app/node_modules/')) put(app, relative.slice(4), text);
  }
  put(app, 'node_modules/pngjs/LICENSE', 'pngjs licence\n'); put(app, 'node_modules/jpeg-js/LICENSE', 'jpeg licence\n');
  put(node, 'node.exe', files['runtime/node.exe']); put(node, 'LICENSE', files['licenses/Node-LICENSE.txt']);
  return { stage, appDir: app, nodeExe: path.join(node, 'node.exe'), nodeLicense: path.join(node, 'LICENSE') };
}
const PINNED_BUILD = { ...BUILD, 'app/node_modules/pngjs/LICENSE': 'pngjs licence\n', 'app/node_modules/jpeg-js/LICENSE': 'jpeg licence\n',
  'licenses/PNGJS-LICENSE.txt': 'pngjs licence\n', 'licenses/JPEG-JS-LICENSE.txt': 'jpeg licence\n' };

test('the write job: every third-party file must be the one master\'s tools make again from the pins, and all of them', () => {
  const reference = privacy.referenceList(makeReference(PINNED_BUILD));
  assert.equal(reference.length, 9);
  assert.equal(scan({ buildRoot: makeBuild(PINNED_BUILD), reference }).thirdParty, 9);
  for (const [at, text] of [['runtime/caspar/casparcg.exe', 'MZ caspar, changed'], ['app/node_modules/dep/index.js', 'module.exports = 2;\n'],
    ['licenses/Node-LICENSE.txt', 'another licence\n'], ['THIRD-PARTY-NOTICES.md', '# notices, changed\n'], ['runtime/caspar/extra.dll', 'MZ extra'],
    ['app/node_modules/other/index.js', 'x']]) {
    assert.throws(() => scan({ buildRoot: makeBuild({ ...PINNED_BUILD, [at]: text }), reference }), { code: 'RELEASE_PRIVACY_THIRD_PARTY_MISMATCH' }, at);
  }
  const missing = { ...PINNED_BUILD }; delete missing['runtime/caspar/casparcg.exe'];
  assert.throws(() => scan({ buildRoot: makeBuild(missing), reference }), { code: 'RELEASE_PRIVACY_THIRD_PARTY_MISMATCH' });
  assert.throws(() => scan({ reference: [{ path: 'app/server.js', bytes: 1, sha256: 'a'.repeat(64) }] }), { code: 'RELEASE_PRIVACY_INPUT_INVALID' });
});

// Q-128: "Publish release" stopped at RELEASE_PRIVACY_THIRD_PARTY_MISMATCH and said nothing more. The refusal
// now says, per place in fixed words, how many files changed (and how many only in line ends), are missing from
// the build or are not in the reference; never a path or a file name.
test('a third-party mismatch says which place differs and how, in fixed words and counts only', () => {
  const withLock = { ...PINNED_BUILD, 'app/node_modules/.package-lock.json': '{\n  "name": "app"\n}\n' };
  const reference = privacy.referenceList(makeReference(withLock));
  assert.equal(scan({ buildRoot: makeBuild(withLock), reference }).thirdParty, 10);
  const build = { ...withLock, 'app/node_modules/.package-lock.json': '{\r\n  "name": "app"\r\n}\r\n',
    'runtime/caspar/casparcg.exe': 'MZ caspar, changed', 'app/node_modules/other/index.js': 'x' };
  delete build['licenses/Node-LICENSE.txt'];
  let refused;
  try { scan({ buildRoot: makeBuild(build), reference }); } catch (error) { refused = error; }
  assert.equal(refused && refused.code, 'RELEASE_PRIVACY_THIRD_PARTY_MISMATCH');
  assert.equal(refused.detail, [
    'runtime changed=1 line-ends-only=0 missing-from-the-build=0 not-in-the-reference=0',
    'dependencies changed=0 line-ends-only=0 missing-from-the-build=0 not-in-the-reference=1',
    'dependencies-lock changed=1 line-ends-only=1 missing-from-the-build=0 not-in-the-reference=0',
    'licenses changed=0 line-ends-only=0 missing-from-the-build=1 not-in-the-reference=0'].join(' ; '));
  for (const name of ['casparcg', 'other', 'package-lock', 'LICENSE', 'index', '/', '\\']) assert.ok(!refused.detail.includes(name), name);
  // The one line the publishing step prints: the code, then that detail; never a detail with anything else in it.
  assert.equal(cli.failureLine(refused), 'RELEASE_PRIVACY_THIRD_PARTY_MISMATCH ' + refused.detail);
  assert.equal(cli.failureLine(Object.assign(Error('x'), { code: 'RELEASE_PRIVACY_PRIVATE_PATH', detail: 'C:\\Users\\someone' })), 'RELEASE_PRIVACY_PRIVATE_PATH');
  assert.equal(cli.failureLine(Object.assign(Error('x'), { code: 'EACCES', detail: 'runtime changed=1' })), 'PUBLISH_FAILED');
  assert.equal(cli.failureLine(Object.assign(Error('x'), { code: 'RELEASE_PRIVACY_PRIVATE_PATH', detail: refused.detail })), 'RELEASE_PRIVACY_PRIVATE_PATH');
  assert.equal(cli.failureLine(Object.assign(Error('x'), { code: refused.code, detail: 'someone changed=1' })), refused.code);
  // The other way round: a CRLF file pinned, an LF one built, is also counted as line ends only.
  const crlfPinned = { ...PINNED_BUILD, 'app/node_modules/.package-lock.json': '{\r\n  "name": "app"\r\n}\r\n' };
  const crlfReference = privacy.referenceList(makeReference(crlfPinned));
  let reversed;
  try { scan({ buildRoot: makeBuild({ ...crlfPinned, 'app/node_modules/.package-lock.json': '{\n  "name": "app"\n}\n' }), reference: crlfReference }); } catch (error) { reversed = error; }
  assert.equal(reversed && reversed.code, 'RELEASE_PRIVACY_THIRD_PARTY_MISMATCH');
  assert.equal(reversed.detail, 'dependencies-lock changed=1 line-ends-only=1 missing-from-the-build=0 not-in-the-reference=0');
});

test('the write job searches every file that is not a tracked one for the hosted Windows runner\'s folders', () => {
  const known = privacy.knownRunnerPaths('owner/engine');
  assert.deepEqual(known, ['C:\\Users\\runneradmin', 'D:\\a\\_temp', 'D:\\a\\engine\\engine']);
  assert.equal(scan({ privatePaths: known }).searched, 6);
  for (const text of ['c:/users/runneradmin/x', 'D:\\a\\engine\\engine\\build', 'd:\\a\\_temp\\x']) {
    assert.throws(() => scan({ buildRoot: makeBuild({ ...BUILD, 'licenses/Node-LICENSE.txt': 'built in ' + text }), privatePaths: known }),
      { code: 'RELEASE_PRIVACY_PRIVATE_PATH' }, text);
  }
});

// Q-120: CasparCG's own download carries a scanner its makers built on a hosted Windows runner, so its bytes name
// that runner's user folder, which is also this build machine's. Their published bytes are not this build's leak.
test('a third-party file byte for byte as its pin is not searched: the runner folder its makers\' download held is not refused', () => {
  const known = privacy.knownRunnerPaths('owner/engine');
  const scanner = 'MZ scanner built in C:\\Users\\runneradmin\\AppData\\Local\\Temp\\pkg\\x';
  const withScanner = { ...PINNED_BUILD, 'runtime/caspar/casparcg-scanner.exe': scanner };
  const reference = privacy.referenceList(makeReference(withScanner));
  // The write job (hosted runner's folders) and the build job (its own folders, here the same) both pass.
  for (const privatePaths of [known, ['C:\\Users\\runneradmin', 'D:\\a\\_temp']]) {
    const counts = scan({ buildRoot: makeBuild(withScanner), reference, privatePaths });
    assert.equal(counts.thirdParty, 10);
    assert.equal(counts.searched, 2, 'among build files, only the compiled helper and THIRD-PARTY-NOTICES.md are searched');
  }
  // A third-party file that differs from its pin is refused, whatever it holds.
  assert.throws(() => scan({ buildRoot: makeBuild({ ...withScanner, 'runtime/caspar/casparcg-scanner.exe': scanner + ' changed' }), reference, privatePaths: known }),
    { code: 'RELEASE_PRIVACY_THIRD_PARTY_MISMATCH' });
  // Without a reference every third-party file is still searched and refused.
  assert.throws(() => scan({ buildRoot: makeBuild(withScanner), privatePaths: known }), { code: 'RELEASE_PRIVACY_PRIVATE_PATH' });
  // Files of this repository's own making are still searched and refused, pinned or not.
  const runner = ' built in c:/users/runneradmin/x';
  const notices = { ...withScanner, 'THIRD-PARTY-NOTICES.md': '# notices' + runner + '\n' };
  assert.throws(() => scan({ buildRoot: makeBuild(notices), reference: privacy.referenceList(makeReference(notices)), privatePaths: known }),
    { code: 'RELEASE_PRIVACY_PRIVATE_PATH' }, 'THIRD-PARTY-NOTICES.md');
  // npm writes app/node_modules/.package-lock.json on this build machine: searched even when it matches its pin.
  const lock = { ...withScanner, 'app/node_modules/.package-lock.json': '{"name":"app"' + runner + '}\n' };
  assert.throws(() => scan({ buildRoot: makeBuild(lock), reference: privacy.referenceList(makeReference(lock)), privatePaths: known }),
    { code: 'RELEASE_PRIVACY_PRIVATE_PATH' }, 'app/node_modules/.package-lock.json');
  assert.throws(() => scan({ buildRoot: makeBuild({ ...withScanner, 'app/build/windows/PiRaiders.JobHost.exe': 'MZ job host' + runner }), reference, privatePaths: known }),
    { code: 'RELEASE_PRIVACY_PRIVATE_PATH' }, 'compiled helper');
  assert.throws(() => scan({ buildRoot: makeBuild({ ...withScanner, 'app/server.js': TRACKED['server.js'] + '//' + runner + '\n' }), reference, privatePaths: known }),
    { code: 'RELEASE_PRIVACY_CHANGED_FILE' }, 'tracked file');
});

test('the pack against a previous release is never fatal: a missing or invalid BUILD-MANIFEST.json means the full parts alone', () => {
  const oldRelease = makeRelease({ version: '1.4.1-build.911', commit: OLD_COMMIT });
  const newBuild = makeBuild();
  for (const bad of [null, 'not json', JSON.stringify({ schemaVersion: 1 }),
    fs.readFileSync(path.join(makeBuild(BUILD, 'c'.repeat(40)), 'BUILD-MANIFEST.json'), 'utf8')]) {
    const release = makeRelease();
    const before = fs.readdirSync(release).sort();
    const file = path.join(work(), 'BUILD-MANIFEST.json');
    if (bad !== null) fs.writeFileSync(file, bad);
    const out = upload.packAgainst({ previousManifest: path.join(oldRelease, parts.MANIFEST_NAME), previousBuildManifest: file, buildRoot: newBuild, releaseDir: release });
    assert.match(out.line, /^RELEASE_PACK_NONE reason=RELEASE_PACK_OLD_MANIFEST_(INVALID|MISMATCH)$/, String(bad).slice(0, 20));
    assert.equal(out.exit, 0);
    assert.deepEqual(fs.readdirSync(release).sort(), before);
    assert.equal(parts.readManifest(path.join(release, parts.MANIFEST_NAME)).pack, undefined);
  }
  // A good previous build: the pack is made.
  const oldBuild = makeBuild({ ...BUILD, 'app/server.js': 'console.log("old");\n' }, OLD_COMMIT);
  const release = makeRelease();
  assert.match(upload.packAgainst({ previousManifest: path.join(oldRelease, parts.MANIFEST_NAME), previousBuildManifest: path.join(oldBuild, 'BUILD-MANIFEST.json'),
    buildRoot: newBuild, releaseDir: release }).line, /^RELEASE_PACK files=1 removed=0 bytes=\d+$/);
});

test('the reference command writes the pinned list once, from the stage master\'s tools made', async () => {
  const r = makeReference(PINNED_BUILD);
  const out = path.join(work(), 'reference.json');
  const answer = await cli.main(['reference', out, '--app', r.appDir], { stageRuntime: async () => r.stage, nodeExe: r.nodeExe });
  assert.deepEqual(answer, { line: 'RELEASE_REFERENCE files=9', exit: 0 });
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), privacy.referenceList(r));
  assert.match(await codeOf(() => cli.main(['reference', out, '--app', r.appDir], { stageRuntime: async () => r.stage, nodeExe: r.nodeExe })), /EEXIST/);
});

test('git ls-tree output is read as regular files only', () => {
  const id = 'c'.repeat(40);
  const map = privacy.parseTree('100644 blob ' + id + '\tserver.js\0' + '120000 blob ' + id + '\tlink\0' + '160000 commit ' + id + '\tsub\0' +
    '100755 blob ' + id + '\ta b/run.sh\0');
  assert.deepEqual([...map.keys()], ['server.js', 'a b/run.sh']);
  assert.equal(privacy.blobId(Buffer.from('')), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
});

// ---- A stand-in GitHub ----
function fakeGitHub({ head = COMMIT, releases = [], tags = [], latestLag = 0, failUpload = false, failPatch = false, onLive = null,
  digest = 'none', corruptUpload = false, otherTagError = false } = {}) {
  const gh = { head, releases: releases.map((r, i) => ({ id: 500 + i, assets: [], ...r })), tags: new Map(tags.map(t => [t, 'e'.repeat(40)])),
    calls: [], nextId: 900, nextAsset: 7000, latestLag };
  gh.request = async (method, url, { body } = {}) => {
    gh.calls.push(method + ' ' + url.replace('https://uploads.github.com/', 'UPLOAD '));
    const base = 'repos/' + REPO;
    let m;
    if (method === 'POST' && url === base + '/git/refs') {
      const tag = body.ref.replace('refs/tags/', '');
      if (otherTagError) return { status: 422, json: { message: 'Object does not exist' } };
      if (gh.tags.has(tag)) return { status: 422, json: { message: 'Reference already exists' } };
      gh.tags.set(tag, body.sha); return { status: 201, json: {} };
    }
    if (method === 'DELETE' && (m = /^repos\/owner\/engine\/git\/refs\/tags\/(.+)$/.exec(url))) {
      return gh.tags.delete(m[1]) ? { status: 204, json: null } : { status: 422, json: {} };
    }
    if (method === 'POST' && url === base + '/releases') {
      const r = { id: gh.nextId++, tag_name: body.tag_name, draft: true, prerelease: false, assets: [] };
      gh.releases.push(r); return { status: 201, json: { ...r } };
    }
    if (method === 'POST' && (m = /^https:\/\/uploads\.github\.com\/repos\/owner\/engine\/releases\/(\d+)\/assets\?name=(.+)$/.exec(url))) {
      const r = gh.releases.find(x => x.id === Number(m[1]));
      if (!r || failUpload) return { status: 500, json: {} };
      const stored = corruptUpload ? Buffer.from(Buffer.from(body).toString('latin1').replace(/a/, 'b'), 'latin1') : Buffer.from(body);
      const asset = { id: gh.nextAsset++, name: decodeURIComponent(m[2]), bytes: stored };
      r.assets.push(asset);
      const shown = digest === 'good' ? { digest: 'sha256:' + sha(stored) } : digest === 'claimed' ? { digest: 'sha256:' + sha(Buffer.from(body)) } : {};
      return { status: 201, json: { id: asset.id, name: asset.name, size: body.length, ...shown } };
    }
    if (method === 'GET' && (m = /^repos\/owner\/engine\/git\/matching-refs\/tags\/(.+)$/.exec(url))) {
      return { status: 200, json: [...gh.tags].filter(([t]) => t.startsWith(m[1])).map(([t, at]) => ({ ref: 'refs/tags/' + t, object: { sha: at } })) };
    }
    if (method === 'GET' && url === base + '/commits/master') return { status: 200, json: { sha: gh.head } };
    if (method === 'GET' && url === base + '/releases?per_page=100') return { status: 200, json: gh.releases.map(r => ({ ...r })) };
    if (method === 'PATCH' && (m = /^repos\/owner\/engine\/releases\/(\d+)$/.exec(url))) {
      const r = gh.releases.find(x => x.id === Number(m[1]));
      if (!r || failPatch) return { status: 500, json: {} };
      if (body.draft === false && onLive) { onLive(gh); onLive = null; }
      if (body.draft !== undefined) r.draft = body.draft;
      r.latest = body.make_latest === 'true'; if (r.latest) for (const o of gh.releases) if (o !== r) o.latest = false;
      return { status: 200, json: { ...r } };
    }
    if (method === 'GET' && url === base + '/releases/latest') {
      if (gh.latestLag > 0) { gh.latestLag--; return { status: 404, json: {} }; }
      const r = gh.releases.find(x => x.latest && !x.draft);
      return r ? { status: 200, json: { ...r } } : { status: 404, json: {} };
    }
    if (method === 'DELETE' && (m = /^repos\/owner\/engine\/releases\/(\d+)$/.exec(url))) {
      const at = gh.releases.findIndex(x => x.id === Number(m[1]));
      if (at < 0) return { status: 404, json: null };
      gh.releases.splice(at, 1); return { status: 204, json: null };
    }
    throw Error('unexpected ' + method + ' ' + url);
  };
  gh.fetchAsset = async (repo, id) => {
    gh.calls.push('ASSET ' + id);
    for (const r of gh.releases) for (const a of r.assets) if (a.id === id) return { status: 200, bytes: a.bytes };
    return { status: 404, bytes: null };
  };
  // The public download links, with no login: only a live release's files.
  gh.download = async url => {
    gh.calls.push('DOWNLOAD ' + url);
    const latest = /^https:\/\/github\.com\/owner\/engine\/releases\/latest\/download\/(.+)$/.exec(url);
    const m = latest ? [null, null, latest[1]] : /^https:\/\/github\.com\/owner\/engine\/releases\/download\/([^/]+)\/(.+)$/.exec(url);
    const r = m && gh.releases.find(x => (latest ? x.latest : x.tag_name === decodeURIComponent(m[1])) && !x.draft);
    const a = r && r.assets.find(x => x.name === decodeURIComponent(m[2]));
    return a ? { status: 200, bytes: a.bytes } : { status: 404, bytes: null };
  };
  return gh;
}
const own = (count, extra = {}) => ({ tag_name: 'engine-1.4.1-build.' + count, draft: false, prerelease: false, ...extra });
const noSleep = async () => {};
function publishIn(gh, release = makeRelease(), stateFile = path.join(work(), 'state.json')) {
  return { stateFile, release, run: () => upload.publishRelease({ repo: REPO, releaseDir: release, sha: COMMIT, tag: TAG, stateFile, request: gh.request, fetchAsset: gh.fetchAsset, sleep: noSleep }) };
}

test('publish: the tag is claimed, the draft filled by id, then made live and latest, read back without a login', async () => {
  const gh = fakeGitHub({ releases: [own(911, { latest: true })], tags: ['engine-1.4.1-build.911'] });
  const p = publishIn(gh);
  assert.deepEqual(await p.run(), { line: 'PUBLISH_LIVE tag=' + TAG + ' files=3', exit: 0 });
  const r = gh.releases.find(x => x.tag_name === TAG);
  assert.equal(r.draft, false); assert.equal(r.latest, true);
  assert.deepEqual(r.assets.map(a => a.name), [...parts.readManifest(path.join(p.release, parts.MANIFEST_NAME)).parts.map(x => x.name), parts.MANIFEST_NAME]);
  // The claim comes first, the uploads go to the draft's id, the last look comes before it goes live.
  const order = gh.calls.map(c => c.split(' ').slice(0, 2).join(' '));
  assert.equal(order[0], 'POST repos/' + REPO + '/git/refs');
  assert.ok(gh.calls.every(c => !c.startsWith('UPLOAD') || c.includes('/releases/' + r.id + '/assets')));
  assert.ok(order.indexOf('GET repos/' + REPO + '/commits/master') < order.indexOf('PATCH repos/' + REPO + '/releases/' + r.id));
  const out = path.join(work(), 'readback');
  const back = await upload.readBack({ repo: REPO, releaseDir: p.release, outDir: out, tag: TAG, stateFile: p.stateFile, download: gh.download, sleep: noSleep });
  assert.match(back.line, /^PUBLISH_READBACK files=3 bytes=20 sha256=[0-9a-f]{64}$/);
  assert.equal(sha(fs.readFileSync(path.join(out, 'joined-build.zip'))), sha(Buffer.from('a stand-in build zip')));
  // Once read back, a failure cleanup leaves the live release alone.
  assert.deepEqual(await upload.cleanup({ repo: REPO, stateFile: p.stateFile, request: gh.request }), { line: 'PUBLISH_CLEANUP_NONE', exit: 0 });
  assert.ok(gh.releases.some(x => x.tag_name === TAG));
});

test('two runs for one build: the second finds the tag taken and publishes nothing', async () => {
  const gh = fakeGitHub();
  assert.equal((await publishIn(gh).run()).exit, 0);
  const second = publishIn(gh);
  assert.deepEqual(await second.run(), { line: 'PUBLISH_TAG_EXISTS', exit: 2 });
  assert.equal(gh.releases.filter(x => x.tag_name === TAG).length, 1);
  // Its cleanup never deletes the tag or the release it did not make.
  await upload.cleanup({ repo: REPO, stateFile: second.stateFile, request: gh.request });
  assert.ok(gh.tags.has(TAG)); assert.equal(gh.releases.length, 1);
});

test('master moved on, or a newer build went live, before the last look: the draft and tag are withdrawn', async () => {
  for (const [gh, code] of [[fakeGitHub({ head: 'd'.repeat(40) }), 'PUBLISH_NOT_HEAD'], [fakeGitHub({ releases: [own(913)] }), 'PUBLISH_NEWER_EXISTS']]) {
    assert.deepEqual(await publishIn(gh).run(), { line: code, exit: 2 });
    assert.ok(!gh.releases.some(x => x.tag_name === TAG), code);
    assert.ok(!gh.tags.has(TAG), code);
    assert.ok(!gh.calls.some(c => c.startsWith('PATCH')), code);
  }
});

test('a failed upload or a failed go-live deletes its own draft by id and its tag, so a rerun can publish', async () => {
  for (const change of [{ failUpload: true }, { failPatch: true }]) {
    const gh = fakeGitHub({ releases: [own(800)], ...change });
    const code = await codeOf(publishIn(gh).run);
    assert.match(code, /^PUBLISH_(UPLOAD|LIVE)_FAILED$/);
    assert.deepEqual(gh.releases.map(x => x.tag_name), ['engine-1.4.1-build.800'], JSON.stringify(change));
    assert.ok(!gh.tags.has(TAG));
    assert.ok(gh.calls.some(c => /^DELETE repos\/owner\/engine\/releases\/9\d\d$/.test(c)), 'deleted by id');
  }
  // A job killed after the draft was made: the cleanup step reads the state file and deletes by id.
  const gh = fakeGitHub();
  const stateFile = path.join(work(), 'state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ tag: TAG, tagCreated: true, releaseId: 777, phase: 'draft' }));
  gh.releases.push({ id: 777, tag_name: TAG, draft: true, assets: [] }); gh.tags.set(TAG, COMMIT);
  assert.deepEqual(await upload.cleanup({ repo: REPO, stateFile, request: gh.request }), { line: 'PUBLISH_CLEANED release=1 tag=1', exit: 0 });
  assert.equal(gh.releases.length, 0); assert.ok(!gh.tags.has(TAG));
});

test('a newer build that went live during the last moment stays latest; this one stays published', async () => {
  const gh = fakeGitHub({ onLive: g => g.releases.push({ id: 600, tag_name: 'engine-1.4.1-build.913', draft: false, latest: true, assets: [] }) });
  assert.deepEqual(await publishIn(gh).run(), { line: 'PUBLISH_LIVE_NOT_LATEST tag=' + TAG + ' files=3', exit: 0 });
  assert.equal(gh.releases.find(r => r.latest).tag_name, 'engine-1.4.1-build.913');
  assert.equal(gh.releases.find(r => r.tag_name === TAG).draft, false);
});

test('each file\'s content is checked on the draft before it goes live (digest, else read back by id)', async () => {
  for (const digest of ['none', 'good']) {
    const gh = fakeGitHub({ digest, corruptUpload: true });
    assert.equal(await codeOf(publishIn(gh).run), 'PUBLISH_UPLOAD_MISMATCH', digest);
    assert.ok(!gh.calls.some(c => c.startsWith('PATCH')), digest);
    assert.equal(gh.releases.length, 0); assert.ok(!gh.tags.has(TAG));
  }
  const byDigest = fakeGitHub({ digest: 'good' });
  assert.equal((await publishIn(byDigest).run()).exit, 0);
  assert.ok(!byDigest.calls.some(c => c.startsWith('ASSET')));
  const byId = fakeGitHub();
  assert.equal((await publishIn(byId).run()).exit, 0);
  assert.equal(byId.calls.filter(c => c.startsWith('ASSET')).length, 3);
});

test('cleanup runs once: a second cleanup, or one after the tag was found taken, deletes nothing', async () => {
  const gh = fakeGitHub({ failPatch: true });
  const p = publishIn(gh);
  await codeOf(p.run);
  // A sibling claims the same tag after this run cleaned up; this run's cleanup step must not delete it.
  gh.tags.set(TAG, COMMIT);
  assert.deepEqual(await upload.cleanup({ repo: REPO, stateFile: p.stateFile, request: gh.request }), { line: 'PUBLISH_CLEANUP_NONE', exit: 0 });
  assert.ok(gh.tags.has(TAG));
  const taken = fakeGitHub({ tags: [TAG] });
  const second = publishIn(taken);
  assert.equal((await second.run()).line, 'PUBLISH_TAG_EXISTS');
  assert.deepEqual(await upload.cleanup({ repo: REPO, stateFile: second.stateFile, request: taken.request }), { line: 'PUBLISH_CLEANUP_NONE', exit: 0 });
});

test('a claim whose answer was lost is cleaned up only when the tag points at this commit with no other release on it', async () => {
  const lost = gh => async (method, url, opts) => {
    const answer = await gh.request(method, url, opts);
    if (method === 'POST' && url.endsWith('/git/refs')) throw Object.assign(Error('lost'), { code: 'PUBLISH_FAILED' });
    return answer;
  };
  const gh = fakeGitHub();
  const stateFile = path.join(work(), 'state.json');
  const run = () => upload.publishRelease({ repo: REPO, releaseDir: makeRelease(), sha: COMMIT, tag: TAG, stateFile, request: lost(gh), fetchAsset: gh.fetchAsset, sleep: noSleep });
  assert.equal(await codeOf(run), 'PUBLISH_FAILED');
  assert.ok(!gh.tags.has(TAG), 'its own tag at this commit is deleted');
  // At another commit (not this run's), it stays.
  const other = fakeGitHub();
  const state2 = path.join(work(), 'state.json');
  fs.writeFileSync(state2, JSON.stringify({ tag: TAG, sha: COMMIT, tagAttempted: true, tagCreated: false, releaseId: null, phase: 'claiming' }));
  other.tags.set(TAG, 'f'.repeat(40));
  assert.deepEqual(await upload.cleanup({ repo: REPO, stateFile: state2, request: other.request }), { line: 'PUBLISH_CLEANED release=0 tag=0', exit: 0 });
  assert.ok(other.tags.has(TAG));
});

test('only "Reference already exists" is the tag taken; any other refusal is a failure', async () => {
  const gh = fakeGitHub({ otherTagError: true });
  assert.equal(await codeOf(publishIn(gh).run), 'PUBLISH_TAG_FAILED');
});

test('a newer build already latest while this one goes live: success, this one stays published, never withdrawn', async () => {
  const gh = fakeGitHub({ onLive: g => g.releases.push({ id: 601, tag_name: 'engine-1.4.1-build.914', draft: false, latest: false, assets: [] }) });
  const real = gh.request;
  gh.request = async (method, url, opts) => {
    if (method === 'GET' && url.endsWith('/releases/latest')) return { status: 200, json: { id: 601, tag_name: 'engine-1.4.1-build.914', draft: false } };
    return real(method, url, opts);
  };
  assert.deepEqual(await publishIn(gh).run(), { line: 'PUBLISH_LIVE_NOT_LATEST tag=' + TAG + ' files=3', exit: 0 });
  assert.equal(gh.releases.find(r => r.tag_name === TAG).draft, false);
});

test('/releases/latest is read a few times after going live; never ours → the release is withdrawn', async () => {
  const slow = fakeGitHub({ latestLag: upload.LATEST_TRIES - 1 });
  assert.equal((await publishIn(slow).run()).exit, 0);
  const never = fakeGitHub({ latestLag: upload.LATEST_TRIES });
  assert.equal(await codeOf(publishIn(never).run), 'PUBLISH_NOT_LATEST');
  assert.equal(never.releases.length, 0);
});

test('a read-back that does not match deletes the live release in the job\'s cleanup', async () => {
  const gh = fakeGitHub();
  const p = publishIn(gh);
  await p.run();
  gh.releases[0].assets[0].bytes = Buffer.from('changed!!!');
  const code = await codeOf(() => upload.readBack({ repo: REPO, releaseDir: p.release, outDir: path.join(work(), 'rb'), tag: TAG,
    stateFile: p.stateFile, download: gh.download, sleep: noSleep }));
  assert.equal(code, 'PUBLISH_READBACK_MISMATCH');
  await upload.cleanup({ repo: REPO, stateFile: p.stateFile, request: gh.request });
  assert.equal(gh.releases.length, 0); assert.ok(!gh.tags.has(TAG));
});

test('the newest published release is fetched without a login for the pack; anything wrong means no pack', async () => {
  const gh = fakeGitHub();
  const none = await upload.fetchPrevious({ repo: REPO, outDir: path.join(work(), 'p'), buildFile: path.join(work(), 'b.zip'), download: gh.download, sleep: noSleep });
  assert.deepEqual(none, { line: 'PUBLISH_PREVIOUS_NONE reason=PUBLISH_PREVIOUS_MISSING', exit: 0 });
  await publishIn(gh).run();
  const buildFile = path.join(work(), 'previous.zip');
  const found = await upload.fetchPrevious({ repo: REPO, outDir: path.join(work(), 'p'), buildFile, download: gh.download, sleep: noSleep });
  assert.deepEqual(found, { line: 'PUBLISH_PREVIOUS version=' + VERSION + ' parts=2', exit: 0 });
  assert.equal(fs.readFileSync(buildFile, 'utf8'), 'a stand-in build zip');
  assert.ok(gh.calls.filter(c => c.startsWith('DOWNLOAD')).every(c => c.startsWith('DOWNLOAD https://github.com/' + REPO + '/releases/')));
  gh.releases[0].assets[1].bytes = Buffer.from('changed');
  const changed = await upload.fetchPrevious({ repo: REPO, outDir: path.join(work(), 'p'), buildFile: path.join(work(), 'c.zip'), download: gh.download, sleep: noSleep });
  assert.deepEqual(changed, { line: 'PUBLISH_PREVIOUS_NONE reason=RELEASE_PART_MISMATCH', exit: 0 });
});

test('a download that fails to connect is answered as status 0 and tried again, never thrown', async () => {
  assert.deepEqual(await upload.publicDownload('not a url'), { status: 0, bytes: null });
  let calls = 0;
  const flaky = async url => (++calls < 3 ? { status: 0, bytes: null } : fakeGitHub().download(url));
  const out = await upload.fetchPrevious({ repo: REPO, outDir: path.join(work(), 'p'), buildFile: path.join(work(), 'b.zip'), download: flaky, sleep: noSleep });
  assert.equal(out.line, 'PUBLISH_PREVIOUS_NONE reason=PUBLISH_PREVIOUS_MISSING');
  assert.equal(calls, 3);
});

test('prune deletes this job\'s releases beyond the newest 5, by id, and their tags; never another\'s', async () => {
  const gh = fakeGitHub({ releases: [own(1), own(2), own(3), own(4), own(5), own(6), own(7), { tag_name: 'v1.0.0', draft: false }],
    tags: ['engine-1.4.1-build.1', 'engine-1.4.1-build.2', 'v1.0.0'] });
  assert.deepEqual(await upload.pruneReleases({ repo: REPO, request: gh.request }),
    { line: 'PUBLISH_PRUNED n=2 engine-1.4.1-build.2,engine-1.4.1-build.1', exit: 0 });
  assert.deepEqual(gh.releases.map(r => r.tag_name), ['engine-1.4.1-build.3', 'engine-1.4.1-build.4', 'engine-1.4.1-build.5',
    'engine-1.4.1-build.6', 'engine-1.4.1-build.7', 'v1.0.0']);
  assert.deepEqual([...gh.tags.keys()], ['v1.0.0']);
});

test('the command: usage, inputs that do not match the release, and the scan read at the commit', async () => {
  assert.equal(await codeOf(() => cli.main(['nothing'])), 'PUBLISH_USAGE');
  const gh = fakeGitHub();
  const release = makeRelease();
  const stateFile = path.join(work(), 's.json');
  const wrongTag = ['publish', release, '--sha', COMMIT, '--tag', 'engine-1.4.1-build.913', '--state', stateFile, '--repo', REPO];
  assert.equal(await codeOf(() => cli.main(wrongTag, { request: gh.request })), 'PUBLISH_INPUT_INVALID');
  assert.equal(gh.calls.length, 0);
  const tree = Object.entries(TRACKED).map(([p, t]) => '100644 blob ' + privacy.blobId(Buffer.from(t)) + '\t' + p).join('\0') + '\0';
  const scanned = await cli.main(['scan', release, makeBuild(), '--sha', COMMIT], { tree: () => tree });
  assert.deepEqual(scanned, { line: 'RELEASE_PRIVACY_CLEAN files=9 tracked=3 thirdParty=5 compiled=1 searched=6', exit: 0 });
});

// ---- The workflow (no YAML library: the lines as written) ----
const WORKFLOW = fs.readFileSync(path.join(ROOT, publish.PUBLISH_WORKFLOW), 'utf8').replace(/\r\n/g, '\n');
function job(name) {
  const m = new RegExp('^  ' + name + ':\\n((?: {4,}.*\\n|\\n)*)', 'm').exec(WORKFLOW);
  assert.ok(m, name);
  return m[1];
}

test('the workflow runs when each check workflow of master finishes, named as they name themselves', () => {
  const on = /^on:\n((?:[ \t]+.*\n)*)/m.exec(WORKFLOW)[1];
  assert.match(on, /^ {2}workflow_run:$/m);
  assert.match(on, /^ {4}types: \[completed\]$/m);
  assert.match(on, /^ {4}branches: \[master\]$/m);
  const listed = /^ {4}workflows:\n((?: {6}- .*\n)+)/m.exec(on)[1].split('\n').filter(Boolean).map(l => l.replace(/^ {6}- /, '').replace(/^'(.*)'$/, '$1'));
  const names = publish.EXPECTED_WORKFLOWS.map(f => /^name: (.+)$/m.exec(fs.readFileSync(path.join(ROOT, f), 'utf8'))[1].trim());
  assert.deepEqual([...listed].sort(), [...names].sort());
  assert.doesNotMatch(on, /^ {2}(push|pull_request|pull_request_target):/m);
});

test('only the write job may write; the build job holds no credentials; the write job runs master\'s tools', () => {
  assert.match(WORKFLOW, /^permissions:\n {2}contents: read\n(?! )/m);
  const decide = job('decide'), build = job('build'), write = job('write');
  assert.doesNotMatch(decide + build, /: write\b/);
  assert.match(write, /^ {6}contents: write$/m);
  assert.equal((WORKFLOW.match(/: write\b/g) || []).length, 1);
  // The build checks out the built commit without keeping a token and uploads an artifact.
  assert.match(build, /ref: \$\{\{ needs\.decide\.outputs\.sha \}\}/);
  assert.match(build, /persist-credentials: false/);
  assert.match(build, /^ {8}run: npm run package:windows -- --without-vc-redist$/m);
  assert.match(build, /actions\/upload-artifact@v4/);
  assert.match(build, /name: release-files\n {10}path: build\/release\n {10}compression-level: 0\n/);
  assert.match(decide, /if: github.event.workflow_run.event == 'push' && github.event.workflow_run.conclusion == 'success'/);
  assert.doesNotMatch(build, /GITHUB_TOKEN|github\.token|secrets\./);
  // The write job checks out master, never the built commit, and runs the scan, publish, read-back and prune from it.
  assert.match(write, /ref: master/);
  assert.doesNotMatch(write, /ref: \$\{\{ needs/);
  for (const step of ['release-upload.cjs scan', 'release-upload.cjs publish', 'release-upload.cjs readback', 'release-upload.cjs prune']) {
    assert.ok(write.includes(step), step);
  }
  // A failed or cancelled write job deletes its own draft by id so a rerun can publish.
  assert.match(write, /if: failure\(\) \|\| cancelled\(\)\n[\s\S]*release-upload\.cjs cleanup/);
  // Its scan checks the third-party files against the reference and searches for the hosted runner's folders.
  assert.match(write, /release-upload\.cjs scan .* --reference reference\/reference\.json --known-runner-paths$/m);
  assert.match(write, /RELEASE_ZIP_DUPLICATE_ENTRY/);
  assert.match(WORKFLOW, /^ {4}needs: \[decide, build, reference\]$/m);
  // Q-120: the build job's scan also compares each third-party file with the reference (so pinned bytes are not searched).
  assert.match(build, /^ {4}needs: \[decide, reference\]$/m);
  assert.match(build, /name: reference-files\n {10}path: build\/reference\n/);
  assert.match(build, /release-upload\.cjs scan build\/release \S+ --sha "\$SHA" --reference build\/reference\/reference\.json --private-path "\$GITHUB_WORKSPACE" --private-path "\$RUNNER_TEMP" --private-path "\$USERPROFILE"$/m);
  // The reference is made by master's tools, read only.
  const reference = job('reference');
  assert.match(reference, /cache: npm/);
  assert.match(reference, /ref: master/);
  assert.match(reference, /release-upload\.cjs reference/);
  assert.doesNotMatch(reference, /GITHUB_TOKEN|github\.token|secrets\./);
  // One run at a time; a bad previous release never stops a publish.
  assert.match(WORKFLOW, /^concurrency:\n {2}group: publish-release\n {2}cancel-in-progress: false$/m);
  assert.match(build, /continue-on-error: true\n {8}shell: pwsh/);
  assert.match(build, /release-upload\.cjs pack /);
  // decide reads the whole history and the finished workflow's fields only through the environment.
  assert.match(decide, /fetch-depth: 0/);
  assert.match(decide, /release-publish\.cjs decide/);
  for (const scope of ['contents', 'actions', 'checks', 'pull-requests']) assert.match(decide, new RegExp('^ {6}' + scope + ': read$', 'm'));
});

test('no event field reaches a shell line directly (a branch name is the pusher\'s text)', () => {
  for (const line of WORKFLOW.split('\n').filter(l => /\$\{\{\s*github\.event\./.test(l))) {
    assert.match(line, /^\s+[A-Z_]+: \$\{\{ github\.event\.workflow_run\.[a-z_.]+ \}\}$/, line);
  }
});

// Q-130: on Windows (core.autocrlf true) the build checked out package.json with CRLF, so npm ci wrote the bundle's
// app/node_modules/.package-lock.json with CRLF, while the reference job's npm ci read the files as git stores them
// (LF): the publish run's scan refused it ("dependencies-lock changed=1 line-ends-only=1"). Both files npm reads
// are checked out with LF on every platform, so both jobs give npm the same bytes.
test('package.json and package-lock.json are checked out with LF even where core.autocrlf is on (Q-130)', () => {
  const { execFileSync } = require('node:child_process');
  for (const relative of ['package.json', 'package-lock.json']) {
    assert.match(execFileSync('git', ['check-attr', 'eol', '--', relative], { cwd: ROOT, encoding: 'utf8' }), /: eol: lf\n$/, relative);
    const checkedOut = execFileSync('git', ['-c', 'core.autocrlf=true', 'cat-file', '--filters', 'HEAD:' + relative],
      { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
    assert.equal(checkedOut.includes(0x0d), false, relative + ' would be checked out with CR on Windows');
    assert.ok(checkedOut.equals(execFileSync('git', ['show', 'HEAD:' + relative], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })), relative);
  }
});
