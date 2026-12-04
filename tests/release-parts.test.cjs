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
// Every folder a test makes is removed when the file's tests end.
const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
function work(bytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q103-'));
  made.push(dir);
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

// Review round of #218: each guard below has a test that fails without it.

// Replace fs[name] for the length of fn, then put it back.
function stubbed(name, replacement, fn) {
  const original = fs[name];
  fs[name] = replacement(original);
  try { return fn(); } finally { fs[name] = original; }
}

test('split leaves nothing behind when the manifest cannot be written', () => {
  const { build, out } = work(randomBytes(100));
  const code = stubbed('writeFileSync', original => (file, ...rest) => {
    if (String(file).endsWith(parts.MANIFEST_NAME)) throw Object.assign(Error('disk full'), { code: 'ENOSPC' });
    return original(file, ...rest);
  }, () => codeOf(() => parts.splitBuild(build, out, { version: '1.4.1', commit: COMMIT, partBytes: 30 })));
  assert.equal(code, 'disk full');
  assert.equal(fs.existsSync(out), false);
});

test('split leaves nothing behind when a part cannot be written midway', () => {
  const { build, out } = work(randomBytes(100));
  let writes = 0;
  const code = stubbed('writeSync', original => (...args) => {
    if (++writes === 2) throw Error('write failed');
    return original(...args);
  }, () => codeOf(() => parts.splitBuild(build, out, { version: '1.4.1', commit: COMMIT, partBytes: 30 })));
  assert.equal(code, 'write failed');
  assert.equal(fs.existsSync(out), false);
});

test('split refuses a build that shrinks while it is read, and leaves nothing', () => {
  const { build, out } = work(randomBytes(100));
  let reads = 0;
  const code = stubbed('readSync', original => (...args) => (++reads === 2 ? 0 : original(...args)),
    () => codeOf(() => parts.splitBuild(build, out, { version: '1.4.1', commit: COMMIT, partBytes: 30 })));
  assert.equal(code, 'RELEASE_BUILD_INVALID');
  assert.equal(fs.existsSync(out), false);
});

test('at most 99 parts: 99 are cut, 100 are refused as too large', () => {
  const { dir, build, out } = work(randomBytes(99));
  assert.equal(parts.PARTS_MAX, 99);
  assert.equal(parts.splitBuild(build, out, { version: '1.4.1', commit: COMMIT, partBytes: 1 }).parts.length, 99);
  const larger = path.join(dir, 'larger.zip'); fs.writeFileSync(larger, randomBytes(100));
  assert.equal(codeOf(() => parts.splitBuild(larger, path.join(dir, 'r2'), { version: '1.4.1', commit: COMMIT, partBytes: 1 })), 'RELEASE_BUILD_TOO_LARGE');
  assert.equal(fs.existsSync(path.join(dir, 'r2')), false);
});

test('split refuses a build whose own file name is not a safe name', () => {
  const { dir } = work(Buffer.alloc(0));
  for (const name of ['bad name.zip', 'CON.zip', 'build.zip.']) {
    const file = path.join(dir, name); fs.writeFileSync(file, randomBytes(10));
    assert.equal(codeOf(() => parts.splitBuild(file, path.join(dir, 'out'), { version: '1.4.1', commit: COMMIT })), 'RELEASE_BUILD_INVALID', name);
  }
});

test('the part check reads the size first: a part of the wrong size is refused without hashing it', () => {
  const f = splitFixture();
  const part = f.manifest.parts[0];
  const file = path.join(f.out, part.name);
  let hashed = 0;
  const lying = () => { hashed++; return part.sha256; };
  assert.equal(parts.partProblem(file, part, lying), null);
  assert.equal(hashed, 1);
  fs.appendFileSync(file, 'x');
  assert.equal(parts.partProblem(file, part, lying), 'RELEASE_PART_MISMATCH');
  assert.equal(hashed, 1);
});

test('a symlinked part or a symlinked manifest is refused', () => {
  const f = splitFixture();
  const part = path.join(f.out, f.manifest.parts[0].name);
  const real = path.join(f.dir, 'real-part'); fs.renameSync(part, real); fs.symlinkSync(real, part);
  assert.equal(codeOf(() => parts.joinParts(f.manifestFile, f.joined)), 'RELEASE_PART_MISSING');
  const g = splitFixture();
  const link = path.join(g.out, 'linked.json'); fs.symlinkSync(g.manifestFile, link);
  assert.equal(codeOf(() => parts.joinParts(link, g.joined)), 'RELEASE_MANIFEST_INVALID');
  assert.equal(codeOf(() => parts.joinParts(g.out, g.joined)), 'RELEASE_MANIFEST_INVALID');
});

test('a valid manifest over 64 KiB is refused', () => {
  const f = splitFixture();
  const text = fs.readFileSync(f.manifestFile, 'utf8');
  fs.writeFileSync(f.manifestFile, text + ' '.repeat(parts.MANIFEST_BYTES_MAX - text.length));
  assert.equal(parts.joinParts(f.manifestFile, f.joined).sha256, f.manifest.build.sha256);
  fs.rmSync(f.joined);
  fs.writeFileSync(f.manifestFile, text + ' '.repeat(parts.MANIFEST_BYTES_MAX - text.length + 1));
  assert.equal(codeOf(() => parts.joinParts(f.manifestFile, f.joined)), 'RELEASE_MANIFEST_INVALID');
});

function manifestOf(partCount) {
  return { format: 'piraiders-engine-release', formatVersion: 1, version: '1.4.1', commit: COMMIT,
    build: { name: 'b.zip', bytes: partCount, sha256: 'd'.repeat(64) }, partBytesMax: 1,
    parts: Array.from({ length: partCount }, (_, i) => ({ name: 'p.' + String(i + 1).padStart(3, '0'), bytes: 1, sha256: 'e'.repeat(64) })) };
}

test('manifest rules: part size within partBytesMax, at most 99 parts', () => {
  assert.doesNotThrow(() => parts.validManifest(manifestOf(99)));
  assert.equal(codeOf(() => parts.validManifest(manifestOf(100))), 'RELEASE_MANIFEST_INVALID');
  const m = manifestOf(2); m.partBytesMax = 2; m.parts[0].bytes = 2; m.parts[1].bytes = 0; m.build.bytes = 2;
  assert.equal(codeOf(() => parts.validManifest(m)), 'RELEASE_MANIFEST_INVALID');
  const n = manifestOf(2); n.partBytesMax = 1; n.parts[0].bytes = 2; n.parts.pop(); n.build.bytes = 2;
  assert.equal(codeOf(() => parts.validManifest(n)), 'RELEASE_MANIFEST_INVALID');
  n.partBytesMax = 2;
  assert.doesNotThrow(() => parts.validManifest(n));
});

test('manifest rules: names Windows would refuse or take for the same file', () => {
  for (const name of ['CON', 'con', 'NUL.zip', 'aux.001', 'COM1', 'lpt9.txt', 'p.001.', 'release-manifest.json', 'Release-Manifest.JSON']) {
    const m = manifestOf(2); m.parts[1].name = name;
    assert.equal(codeOf(() => parts.validManifest(m)), 'RELEASE_MANIFEST_INVALID', name);
  }
  const caseTwin = manifestOf(2); caseTwin.parts[1].name = 'P.001';
  assert.equal(codeOf(() => parts.validManifest(caseTwin)), 'RELEASE_MANIFEST_INVALID');
  for (const name of ['console.001', 'nul-x.zip', 'com10']) {
    const m = manifestOf(2); m.parts[1].name = name;
    assert.doesNotThrow(() => parts.validManifest(m), name);
  }
});

test('manifest rules: the update pack entry', () => {
  const good = () => { const m = manifestOf(1); m.pack = { name: 'pack.zip', bytes: 40000000, sha256: 'b'.repeat(64), appliesTo: '1.4.0', appliesToBuildSha256: 'c'.repeat(64) }; return m; };
  assert.doesNotThrow(() => parts.validManifest(good()));
  for (const change of [
    m => { m.pack.bytes = 40000001; },
    m => { m.pack.appliesToBuildSha256 = 'C'.repeat(64); },
    m => { delete m.pack.appliesToBuildSha256; },
    m => { m.pack.name = 'NUL.zip'; },
    m => { m.pack.name = 'P.001'; }
  ]) {
    const m = good(); change(m);
    assert.equal(codeOf(() => parts.validManifest(m)), 'RELEASE_MANIFEST_INVALID');
  }
});

test('join checks the output again just before the swap and never overwrites it', () => {
  const f = splitFixture();
  const code = stubbed('fsyncSync', original => fd => { original(fd); fs.writeFileSync(f.joined, 'arrived'); },
    () => codeOf(() => parts.joinParts(f.manifestFile, f.joined)));
  assert.equal(code, 'RELEASE_OUTPUT_EXISTS');
  assert.equal(fs.readFileSync(f.joined, 'utf8'), 'arrived');
  assert.deepEqual(leftovers(f.dir), ['joined.zip']);
});

test('a part that changes after its check is refused while joining (longer or shorter)', () => {
  for (const change of [file => fs.appendFileSync(file, 'x'), file => fs.truncateSync(file, 10)]) {
    const f = splitFixture();
    const last = path.join(f.out, f.manifest.parts[2].name);
    const code = stubbed('openSync', original => (file, flags, ...rest) => {
      if (flags === 'wx') change(last);
      return original(file, flags, ...rest);
    }, () => codeOf(() => parts.joinParts(f.manifestFile, f.joined)));
    assert.equal(code, 'RELEASE_PART_MISMATCH');
    assert.deepEqual(leftovers(f.dir), []);
  }
});

test('join never removes a file it did not create', () => {
  const f = splitFixture();
  const other = path.join(f.dir, 'someone-else');
  fs.writeFileSync(other, 'theirs');
  const code = stubbed('openSync', original => (file, flags, ...rest) => {
    // The temporary name is taken: the open fails as it would on a clash.
    if (flags === 'wx') { fs.writeFileSync(file, 'theirs'); return original(file, flags, ...rest); }
    return original(file, flags, ...rest);
  }, () => codeOf(() => parts.joinParts(f.manifestFile, f.joined)));
  assert.notEqual(code, 'NO_ERROR');
  const temps = fs.readdirSync(f.dir).filter(name => name.endsWith('.joining'));
  assert.equal(temps.length, 1);
  assert.equal(fs.readFileSync(path.join(f.dir, temps[0]), 'utf8'), 'theirs');
});
