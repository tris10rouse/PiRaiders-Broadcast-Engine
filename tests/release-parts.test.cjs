'use strict';
// Q-103 (part 1 of Q-089): the Windows build cut into parts of at most 40 MB
// with a manifest, and joined back to the same SHA-256. Small stand-in builds
// and a small part size; the real ZIP is cut on hosted Windows (Q-105).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const parts = require('../scripts/lib/release-parts.cjs');

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const COMMIT = 'a'.repeat(40);
function work(bytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q103-'));
  const build = path.join(dir, 'PiRaiders-Development-win-x64.zip');
  fs.writeFileSync(build, bytes);
  return { dir, build, out: path.join(dir, 'release') };
}
const randomBytes = n => crypto.randomBytes(n);
function codeOf(fn) { try { fn(); } catch (error) { return error.message; } return 'NO_ERROR'; }

test('the limit is 40,000,000 bytes per part', () => {
  assert.equal(parts.PART_BYTES_MAX, 40000000);
});

test('split then join gives the same SHA-256; no part is over the limit', () => {
  const bytes = randomBytes(10500);
  const { dir, build, out } = work(bytes);
  const manifest = parts.splitBuild(build, out, { version: '1.4.1-build.7', commit: COMMIT, partBytes: 4000 });
  assert.equal(manifest.format, 'piraiders-engine-release');
  assert.equal(manifest.formatVersion, 1);
  assert.equal(manifest.version, '1.4.1-build.7');
  assert.equal(manifest.commit, COMMIT);
  assert.deepEqual(manifest.build, { name: 'PiRaiders-Development-win-x64.zip', bytes: 10500, sha256: sha(bytes) });
  assert.equal(manifest.partBytesMax, 4000);
  assert.deepEqual(manifest.parts.map(p => p.bytes), [4000, 4000, 2500]);
  assert.deepEqual(manifest.parts.map(p => p.name), ['PiRaiders-1.4.1-build.7-win-x64.zip.001',
    'PiRaiders-1.4.1-build.7-win-x64.zip.002', 'PiRaiders-1.4.1-build.7-win-x64.zip.003']);
  for (const part of manifest.parts) {
    const file = fs.readFileSync(path.join(out, part.name));
    assert.ok(file.length <= 4000);
    assert.equal(sha(file), part.sha256);
  }
  // The manifest file on disk is the same object, and is small.
  const written = path.join(out, parts.MANIFEST_NAME);
  assert.deepEqual(JSON.parse(fs.readFileSync(written, 'utf8')), manifest);
  assert.ok(fs.statSync(written).size < 64 * 1024);
  const joined = path.join(dir, 'joined.zip');
  const result = parts.joinParts(written, joined);
  assert.equal(result.sha256, sha(bytes));
  assert.equal(sha(fs.readFileSync(joined)), sha(bytes));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['PiRaiders-Development-win-x64.zip', 'joined.zip', 'release']);
});

test('a build that is an exact multiple of the part size has no empty part', () => {
  const { build, out } = work(randomBytes(8000));
  const manifest = parts.splitBuild(build, out, { version: '1.4.1', commit: COMMIT, partBytes: 4000 });
  assert.deepEqual(manifest.parts.map(p => p.bytes), [4000, 4000]);
});

test('the default part size is the 40 MB limit, and a larger one is refused', () => {
  const { build, out } = work(randomBytes(100));
  assert.equal(parts.splitBuild(build, out, { version: '1.4.1', commit: COMMIT }).partBytesMax, 40000000);
  assert.equal(codeOf(() => parts.splitBuild(build, out + '2', { version: '1.4.1', commit: COMMIT, partBytes: 40000001 })), 'RELEASE_PART_SIZE_INVALID');
});

test('a bad version, commit, empty build or existing output folder is refused', () => {
  const { dir, build, out } = work(randomBytes(100));
  assert.equal(codeOf(() => parts.splitBuild(build, out, { version: '../1', commit: COMMIT })), 'RELEASE_VERSION_INVALID');
  assert.equal(codeOf(() => parts.splitBuild(build, out, { version: '1.4.1', commit: 'abc' })), 'RELEASE_COMMIT_INVALID');
  const empty = path.join(dir, 'empty.zip'); fs.writeFileSync(empty, '');
  assert.equal(codeOf(() => parts.splitBuild(empty, out, { version: '1.4.1', commit: COMMIT })), 'RELEASE_BUILD_INVALID');
  fs.mkdirSync(out);
  assert.equal(codeOf(() => parts.splitBuild(build, out, { version: '1.4.1', commit: COMMIT })), 'RELEASE_OUTPUT_EXISTS');
});

function splitFixture() {
  const bytes = randomBytes(9000);
  const ctx = work(bytes);
  const manifest = parts.splitBuild(ctx.build, ctx.out, { version: '1.4.1', commit: COMMIT, partBytes: 4000 });
  return { ...ctx, bytes, manifest, manifestFile: path.join(ctx.out, parts.MANIFEST_NAME), joined: path.join(ctx.dir, 'joined.zip') };
}
const leftovers = dir => fs.readdirSync(dir).filter(name => name !== 'PiRaiders-Development-win-x64.zip' && name !== 'release');

test('a missing part is refused and nothing is left behind', () => {
  const f = splitFixture();
  fs.rmSync(path.join(f.out, f.manifest.parts[1].name));
  assert.equal(codeOf(() => parts.joinParts(f.manifestFile, f.joined)), 'RELEASE_PART_MISSING');
  assert.deepEqual(leftovers(f.dir), []);
});

test('a changed, short or too long part is refused and nothing is left behind', () => {
  for (const change of [
    bytes => { bytes[10] ^= 1; return bytes; },
    bytes => bytes.subarray(0, bytes.length - 1),
    bytes => Buffer.concat([bytes, Buffer.from([0])])
  ]) {
    const f = splitFixture();
    const file = path.join(f.out, f.manifest.parts[2].name);
    fs.writeFileSync(file, change(fs.readFileSync(file)));
    assert.equal(codeOf(() => parts.joinParts(f.manifestFile, f.joined)), 'RELEASE_PART_MISMATCH');
    assert.deepEqual(leftovers(f.dir), []);
  }
});

test('parts that each match but do not make the build are refused (whole-build SHA-256)', () => {
  const f = splitFixture();
  const manifest = JSON.parse(fs.readFileSync(f.manifestFile, 'utf8'));
  manifest.build.sha256 = sha(Buffer.from('another build'));
  fs.writeFileSync(f.manifestFile, JSON.stringify(manifest));
  assert.equal(codeOf(() => parts.joinParts(f.manifestFile, f.joined)), 'RELEASE_BUILD_MISMATCH');
  assert.deepEqual(leftovers(f.dir), []);
});

test('an existing output file is never overwritten', () => {
  const f = splitFixture();
  fs.writeFileSync(f.joined, 'keep');
  assert.equal(codeOf(() => parts.joinParts(f.manifestFile, f.joined)), 'RELEASE_OUTPUT_EXISTS');
  assert.equal(fs.readFileSync(f.joined, 'utf8'), 'keep');
});

test('a malformed manifest is refused before any part is read', () => {
  const f = splitFixture();
  const base = JSON.parse(fs.readFileSync(f.manifestFile, 'utf8'));
  const bad = [
    m => { m.formatVersion = 2; },
    m => { m.format = 'other'; },
    m => { m.parts[0].name = '../evil.001'; },
    m => { m.parts[0].name = 'C:evil'; },
    m => { m.parts[1].name = m.parts[0].name; },
    m => { m.parts[0].sha256 = 'XYZ'; },
    m => { m.parts[0].bytes = 4001; },
    m => { m.parts[0].bytes = 0; },
    m => { m.build.bytes = m.build.bytes + 1; },
    m => { m.parts = []; },
    m => { m.extra = 'free text'; },
    m => { m.pack = { name: 'x.zip' }; },
    m => { m.version = 'a b'; },
    m => { m.commit = 'g'.repeat(40); },
    m => { m.partBytesMax = 40000001; }
  ];
  for (const change of bad) {
    const m = JSON.parse(JSON.stringify(base)); change(m);
    fs.writeFileSync(f.manifestFile, JSON.stringify(m));
    assert.equal(codeOf(() => parts.joinParts(f.manifestFile, f.joined)), 'RELEASE_MANIFEST_INVALID', JSON.stringify(m).slice(0, 80));
    assert.deepEqual(leftovers(f.dir), []);
  }
  fs.writeFileSync(f.manifestFile, '{not json');
  assert.equal(codeOf(() => parts.joinParts(f.manifestFile, f.joined)), 'RELEASE_MANIFEST_INVALID');
  fs.writeFileSync(f.manifestFile, Buffer.alloc(70 * 1024, 0x20));
  assert.equal(codeOf(() => parts.joinParts(f.manifestFile, f.joined)), 'RELEASE_MANIFEST_INVALID');
});

test('a well-formed update pack entry is accepted by the reader (filled by Q-104)', () => {
  const f = splitFixture();
  const m = JSON.parse(fs.readFileSync(f.manifestFile, 'utf8'));
  m.pack = { name: 'PiRaiders-1.4.1-update-from-1.4.0.zip', bytes: 1234, sha256: 'b'.repeat(64), appliesTo: '1.4.0', appliesToBuildSha256: 'c'.repeat(64) };
  assert.doesNotThrow(() => parts.validManifest(m));
  m.pack.appliesTo = '../x';
  assert.equal(codeOf(() => parts.validManifest(m)), 'RELEASE_MANIFEST_INVALID');
});

test('the command line splits and joins with fixed codes only', () => {
  const { execFileSync } = require('node:child_process');
  const script = path.resolve(__dirname, '..', 'scripts', 'release-parts.cjs');
  const bytes = randomBytes(5000);
  const { dir, build, out } = work(bytes);
  const said = execFileSync(process.execPath, [script, 'split', build, out, '--version', '1.4.1', '--commit', COMMIT], { encoding: 'utf8' });
  assert.match(said, /^RELEASE_SPLIT parts=1 bytes=5000 sha256=[a-f0-9]{64}\n$/);
  const joined = path.join(dir, 'joined.zip');
  const again = execFileSync(process.execPath, [script, 'join', path.join(out, parts.MANIFEST_NAME), joined], { encoding: 'utf8' });
  assert.equal(again, 'RELEASE_JOINED bytes=5000 sha256=' + sha(bytes) + '\n');
  let failed;
  try { execFileSync(process.execPath, [script, 'join', path.join(out, parts.MANIFEST_NAME), joined], { encoding: 'utf8', stdio: 'pipe' }); }
  catch (error) { failed = error; }
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, 'RELEASE_OUTPUT_EXISTS\n');
  assert.ok(!failed.stdout.includes(dir) && !failed.stderr.includes(dir));
});
