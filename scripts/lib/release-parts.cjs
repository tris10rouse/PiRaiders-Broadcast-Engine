'use strict';
// Q-103 (part 1 of Q-089): the Windows build cut into parts of at most 40 MB
// with a small manifest, and joined back to the same SHA-256. The manifest's
// format is docs/design/RELEASE_PARTS.md (format 1, proposed to the Scheduler,
// its row Q-079). Fixed codes only; no path is ever printed or kept in the
// manifest. The update pack field is read here and filled by Q-104.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FORMAT = 'piraiders-engine-release';
const FORMAT_VERSION = 1;
const PART_BYTES_MAX = 40000000;
const MANIFEST_NAME = 'release-manifest.json';
const MANIFEST_BYTES_MAX = 64 * 1024;
const PARTS_MAX = 99;
const CHUNK = 1024 * 1024;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const COMMIT = /^[a-f0-9]{40}$/;
const SHA = /^[a-f0-9]{64}$/;
// Windows (the show PC) refuses or misreads these as file names: device names
// with or without an extension, and a trailing dot.
const DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i;
const safeName = name => typeof name === 'string' && NAME.test(name) && !DEVICE.test(name) && !/[. ]$/.test(name) &&
  name.toLowerCase() !== MANIFEST_NAME;
// Two names Windows would take for the same file (trailing dots and spaces are refused above).
const nameKey = name => name.toLowerCase();

function fail(code) { return Object.assign(Error(code), { code }); }
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keysAre = (value, keys) => plain(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const count = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const fileRecord = value => keysAre(value, ['name', 'bytes', 'sha256']) && safeName(value.name) &&
  count(value.bytes, 1, Number.MAX_SAFE_INTEGER) && SHA.test(value.sha256);

/** The manifest's own checks (format 1). Throws RELEASE_MANIFEST_INVALID. */
function validManifest(m) {
  const keys = ['format', 'formatVersion', 'version', 'commit', 'build', 'partBytesMax', 'parts'];
  const ok = plain(m) && (keysAre(m, keys) || keysAre(m, [...keys, 'pack'])) &&
    m.format === FORMAT && m.formatVersion === FORMAT_VERSION &&
    typeof m.version === 'string' && VERSION.test(m.version) && typeof m.commit === 'string' && COMMIT.test(m.commit) &&
    fileRecord(m.build) && count(m.partBytesMax, 1, PART_BYTES_MAX) &&
    Array.isArray(m.parts) && m.parts.length >= 1 && m.parts.length <= PARTS_MAX &&
    m.parts.every(part => fileRecord(part) && part.bytes <= m.partBytesMax) &&
    new Set(m.parts.map(part => nameKey(part.name))).size === m.parts.length &&
    m.parts.reduce((sum, part) => sum + part.bytes, 0) === m.build.bytes &&
    (m.pack === undefined || (keysAre(m.pack, ['name', 'bytes', 'sha256', 'appliesTo', 'appliesToBuildSha256']) &&
      safeName(m.pack.name) && !m.parts.some(part => nameKey(part.name) === nameKey(m.pack.name)) &&
      count(m.pack.bytes, 1, PART_BYTES_MAX) && SHA.test(m.pack.sha256) &&
      typeof m.pack.appliesTo === 'string' && VERSION.test(m.pack.appliesTo) && SHA.test(m.pack.appliesToBuildSha256)));
  if (!ok) throw fail('RELEASE_MANIFEST_INVALID');
  return m;
}

function readManifest(file) {
  let m;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > MANIFEST_BYTES_MAX) throw Error();
    m = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) { throw fail('RELEASE_MANIFEST_INVALID'); }
  return validManifest(m);
}

/**
 * Cut `build` into parts in a new folder `outDir` and write the manifest there.
 * Parts are named PiRaiders-<version>-win-x64.zip.001, .002, …
 */
function splitBuild(build, outDir, { version, commit, partBytes = PART_BYTES_MAX } = {}) {
  if (typeof version !== 'string' || !VERSION.test(version)) throw fail('RELEASE_VERSION_INVALID');
  if (typeof commit !== 'string' || !COMMIT.test(commit)) throw fail('RELEASE_COMMIT_INVALID');
  if (!count(partBytes, 1, PART_BYTES_MAX)) throw fail('RELEASE_PART_SIZE_INVALID');
  let stat;
  try { stat = fs.lstatSync(build); } catch (error) { throw fail('RELEASE_BUILD_INVALID'); }
  if (!stat.isFile() || stat.size === 0 || !safeName(path.basename(build))) throw fail('RELEASE_BUILD_INVALID');
  if (Math.ceil(stat.size / partBytes) > PARTS_MAX) throw fail('RELEASE_BUILD_TOO_LARGE');
  if (fs.existsSync(outDir)) throw fail('RELEASE_OUTPUT_EXISTS');
  fs.mkdirSync(outDir, { recursive: true });
  const whole = crypto.createHash('sha256');
  const parts = [];
  const input = fs.openSync(build, 'r');
  const buffer = Buffer.allocUnsafe(Math.min(CHUNK, partBytes));
  try {
    let left = stat.size;
    while (left > 0) {
      const name = 'PiRaiders-' + version + '-win-x64.zip.' + String(parts.length + 1).padStart(3, '0');
      const size = Math.min(partBytes, left);
      const hash = crypto.createHash('sha256');
      const output = fs.openSync(path.join(outDir, name), 'wx');
      try {
        let done = 0;
        while (done < size) {
          const read = fs.readSync(input, buffer, 0, Math.min(buffer.length, size - done), null);
          if (read <= 0) throw fail('RELEASE_BUILD_INVALID');
          const chunk = buffer.subarray(0, read);
          hash.update(chunk); whole.update(chunk);
          fs.writeSync(output, chunk);
          done += read;
        }
      } finally { fs.closeSync(output); }
      parts.push({ name, bytes: size, sha256: hash.digest('hex') });
      left -= size;
    }
    const manifest = validManifest({ format: FORMAT, formatVersion: FORMAT_VERSION, version, commit,
      build: { name: path.basename(build), bytes: stat.size, sha256: whole.digest('hex') }, partBytesMax: partBytes, parts });
    fs.writeFileSync(path.join(outDir, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + '\n');
    return manifest;
  } catch (error) {
    fs.rmSync(outDir, { recursive: true, force: true });
    throw error;
  } finally { fs.closeSync(input); }
}

function sha256Of(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.allocUnsafe(CHUNK);
  try {
    let read;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, read));
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

/**
 * One part's check, size first (no read of a part of the wrong size), then its
 * SHA-256. Returns a fixed code or null. A link or folder is not a part.
 */
function partProblem(file, part, hashOf = sha256Of) {
  let stat;
  try { stat = fs.lstatSync(file); } catch (error) { return 'RELEASE_PART_MISSING'; }
  if (!stat.isFile()) return 'RELEASE_PART_MISSING';
  if (stat.size !== part.bytes) return 'RELEASE_PART_MISMATCH';
  return hashOf(file) === part.sha256 ? null : 'RELEASE_PART_MISMATCH';
}

/**
 * Join the parts named by the manifest (beside it) into `outFile`. Every part
 * is checked first; the joined file appears only when its SHA-256 matches.
 */
function joinParts(manifestFile, outFile) {
  const manifest = readManifest(manifestFile);
  const dir = path.dirname(manifestFile);
  for (const part of manifest.parts) {
    const problem = partProblem(path.join(dir, part.name), part);
    if (problem) throw fail(problem);
  }
  if (fs.existsSync(outFile)) throw fail('RELEASE_OUTPUT_EXISTS');
  const temporary = path.join(path.dirname(outFile), '.' + path.basename(outFile) + '.' + process.pid + '.' +
    crypto.randomBytes(6).toString('hex') + '.joining');
  const whole = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(CHUNK);
  let created = false;
  try {
    const output = fs.openSync(temporary, 'wx');
    created = true;
    try {
      for (const part of manifest.parts) {
        const input = fs.openSync(path.join(dir, part.name), 'r');
        try {
          let read, done = 0;
          while ((read = fs.readSync(input, buffer, 0, buffer.length, null)) > 0) {
            done += read;
            if (done > part.bytes) throw fail('RELEASE_PART_MISMATCH');
            whole.update(buffer.subarray(0, read)); fs.writeSync(output, buffer, 0, read);
          }
          if (done !== part.bytes) throw fail('RELEASE_PART_MISMATCH');
        } finally { fs.closeSync(input); }
      }
      fs.fsyncSync(output);
    } finally { fs.closeSync(output); }
    const sha256 = whole.digest('hex');
    if (sha256 !== manifest.build.sha256) throw fail('RELEASE_BUILD_MISMATCH');
    if (fs.existsSync(outFile)) throw fail('RELEASE_OUTPUT_EXISTS');
    fs.renameSync(temporary, outFile);
    return { bytes: manifest.build.bytes, sha256 };
  } finally { if (created) fs.rmSync(temporary, { force: true }); }
}

module.exports = { FORMAT, FORMAT_VERSION, VERSION, PART_BYTES_MAX, PARTS_MAX, MANIFEST_NAME, MANIFEST_BYTES_MAX, partProblem, validManifest, readManifest, splitBuild, joinParts };
