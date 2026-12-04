'use strict';
// Q-104 (part 2 of Q-089): the small update pack. When only the PiRaiders code
// changed since the previous published build (the bundled SPX dependencies,
// CasparCG, Mesa, NDI, the VC++ runtime installer, Node and the licences are
// byte for byte the same), one ZIP of at most 40,000,000 bytes carries the
// changed and new files, the list of removed files and the new build's
// BUILD-MANIFEST.json; release-manifest.json names it in its `pack` field.
// Applying it to the exact old build makes a new folder with exactly the new
// build's files. Format: docs/design/RELEASE_PARTS.md (pack format 1, proposed
// to the Scheduler, its row Q-079). Fixed codes only; no path is ever printed.
// Applying never touches the old folder; when it may run on a show PC (never
// during a game) is Q-090's to decide.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const parts = require('./release-parts.cjs');
const { verifyManifest } = require('./windows-bundle.cjs');

const PACK_FORMAT = 'piraiders-engine-pack';
const PACK_FORMAT_VERSION = 1;
const PACK_BYTES_MAX = parts.PART_BYTES_MAX;
const BUILD_MANIFEST = 'BUILD-MANIFEST.json';
const PACK_JSON = 'pack.json';
const FILES_PREFIX = 'files/';
// Bounds on what a pack may claim (untrusted input).
const JSON_BYTES_MAX = 16 * 1024 * 1024;
const FILES_MAX = 20000;
const UNPACKED_BYTES_MAX = 400000000;
const PATH_MAX = 400;
const SEGMENT_MAX = 255;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const COMMIT = /^[a-f0-9]{40}$/;
const SHA = /^[a-f0-9]{64}$/;
// Windows (the show PC) refuses these in a name, or takes the name for a device.
const WINDOWS_BAD = /[\x00-\x1f\x7f<>:"\\|?*]/;
const DEVICE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)(?:\..*)?$/i;

// What must be byte for byte the same for a pack, by place (any letter case).
const PLACES = [
  ['RELEASE_PACK_NODE_CHANGED', p => p === 'runtime/node.exe'],
  ['RELEASE_PACK_RUNTIME_CHANGED', p => p.startsWith('runtime/') || p === 'third-party-notices.md'],
  ['RELEASE_PACK_DEPENDENCIES_CHANGED', p => p.startsWith('app/node_modules/')],
  ['RELEASE_PACK_LICENSES_CHANGED', p => p.startsWith('licenses/')]
];
/** The fixed code of the place a bundle path is in, or null for PiRaiders code. */
function fixedPlace(relative) {
  const lower = relative.toLowerCase();
  const place = PLACES.find(([, inside]) => inside(lower));
  return place ? place[0] : null;
}

function fail(code) { return Object.assign(Error(code), { code }); }
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keysAre = (value, keys) => plain(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/** A bundle-relative path every segment of which Windows writes as named ('.' and '..' end in a dot). */
function safeBundlePath(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= PATH_MAX &&
    value.split('/').every(segment => segment.length >= 1 && segment.length <= SEGMENT_MAX &&
      !WINDOWS_BAD.test(segment) && !/[. ]$/.test(segment) &&
      !DEVICE.test(segment));
}
const fileRecord = value => keysAre(value, ['path', 'bytes', 'sha256']) && safeBundlePath(value.path) &&
  Number.isSafeInteger(value.bytes) && value.bytes >= 0 && SHA.test(value.sha256);
// Strictly ascending (the build's own order) also means no duplicate.
const ascending = list => list.every((item, at) => at === 0 || list[at - 1] < item);
// No two paths Windows takes for the same file, and no file where another needs a folder.
function windowsDistinct(paths) {
  const keys = new Set();
  for (const item of paths) {
    const key = item.toLowerCase();
    if (keys.has(key)) return false;
    keys.add(key);
  }
  return paths.every(item => {
    const segments = item.toLowerCase().split('/');
    return segments.slice(0, -1).every((_, at) => !keys.has(segments.slice(0, at + 1).join('/')));
  });
}

/** A BUILD-MANIFEST.json (windows-bundle.cjs createManifest), checked strictly. Returns it or null. */
function validBuildManifest(m) {
  const ok = keysAre(m, ['schemaVersion', 'developmentOnly', 'commitSHA', 'spxVersion', 'node', 'files']) &&
    m.schemaVersion === 1 && m.developmentOnly === true && typeof m.commitSHA === 'string' && COMMIT.test(m.commitSHA) &&
    typeof m.spxVersion === 'string' && /^[0-9A-Za-z.+-]{1,64}$/.test(m.spxVersion) &&
    keysAre(m.node, ['version', 'platform', 'arch']) && typeof m.node.version === 'string' &&
    /^v?\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(m.node.version) && m.node.platform === 'win32' && m.node.arch === 'x64' &&
    Array.isArray(m.files) && m.files.length >= 1 && m.files.length <= FILES_MAX && m.files.every(fileRecord) &&
    ascending(m.files.map(item => item.path)) && windowsDistinct([BUILD_MANIFEST, ...m.files.map(item => item.path)]);
  return ok ? m : null;
}

/**
 * Reads a regular file (never a link) of at most `max` bytes, or null. Its
 * size is taken first and never more than size + 1 bytes are read: a file
 * that grows or shrinks while it is read gives null.
 */
function readBounded(file, max) {
  let fd;
  try {
    if (!fs.lstatSync(file).isFile()) return null;
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (size > max) return null;
    const buffer = Buffer.alloc(size + 1);
    let read = 0, got;
    while (read < buffer.length && (got = fs.readSync(fd, buffer, read, buffer.length - read, null)) > 0) read += got;
    return read === size ? buffer.subarray(0, size) : null;
  } catch (error) { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function parseJson(bytes) {
  try { return JSON.parse(bytes.toString('utf8')); } catch (error) { return null; }
}
/** Each folder of a bundle-relative path under root must be a real folder, not a link. */
function insideRoot(root, relative) {
  let current = path.resolve(root);
  if (!fs.lstatSync(current).isDirectory()) throw fail('RELEASE_PACK_PATH');
  for (const segment of relative.split('/').slice(0, -1)) {
    current = path.join(current, segment);
    if (!fs.lstatSync(current).isDirectory()) throw fail('RELEASE_PACK_PATH');
  }
  return path.join(current, relative.split('/').pop());
}

/** The first fixed place that differs between two build manifests, or null. */
function fixedChange(before, after) {
  const node = m => [m.node.version, m.node.platform, m.node.arch].join('|');
  if (node(before) !== node(after)) return 'RELEASE_PACK_NODE_CHANGED';
  const fixed = m => new Map(m.files.filter(item => fixedPlace(item.path)).map(item => [item.path, item]));
  const a = fixed(before), b = fixed(after);
  for (const key of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const x = a.get(key), y = b.get(key);
    if (!x || !y || x.bytes !== y.bytes || x.sha256 !== y.sha256) return fixedPlace(key);
  }
  return null;
}

// ---- ZIP (stored or deflated entries, no comment, no extra fields, UTF-8 names) ----
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const UTF8_FLAG = 0x0800;
const DOS_DATE = 0x21; // 1980-01-01: the same files make the same pack
/** Writes entries [{name, data}] as one ZIP (deflated unless that is not smaller). */
function writeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const method = deflated.length < data.length ? 8 : 0;
    const body = method === 8 ? deflated : data;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(method, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(UTF8_FLAG, 8); central.writeUInt16LE(method, 10); central.writeUInt16LE(0, 12);
    central.writeUInt16LE(DOS_DATE, 14); central.writeUInt32LE(crc, 16); central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, body);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/**
 * Reads a ZIP from untrusted bytes: the end record exactly at the end (no
 * comment), entries back to back from byte 0 in directory order, local and
 * central headers that agree, no encryption, no data descriptor, no extra
 * field, valid UTF-8 names, unique names, bounded sizes. Returns a Map of
 * name to a function giving its checked bytes. Throws RELEASE_PACK_INVALID.
 */
function readZip(buffer) {
  const bad = () => fail('RELEASE_PACK_INVALID');
  const end = buffer.length - 22;
  if (end < 0 || buffer.readUInt32LE(end) !== 0x06054b50 || buffer.readUInt16LE(end + 4) !== 0 ||
      buffer.readUInt16LE(end + 6) !== 0 || buffer.readUInt16LE(end + 20) !== 0) throw bad();
  const count = buffer.readUInt16LE(end + 8);
  if (count !== buffer.readUInt16LE(end + 10) || count < 2) throw bad();
  const directoryBytes = buffer.readUInt32LE(end + 12), directoryAt = buffer.readUInt32LE(end + 16);
  if (directoryAt + directoryBytes !== end) throw bad();
  const entries = new Map();
  let at = directoryAt, next = 0, unpacked = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || buffer.readUInt32LE(at) !== 0x02014b50) throw bad();
    const flags = buffer.readUInt16LE(at + 8), method = buffer.readUInt16LE(at + 10), crc = buffer.readUInt32LE(at + 16);
    const packed = buffer.readUInt32LE(at + 20), size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28), local = buffer.readUInt32LE(at + 42);
    if ((flags !== 0 && flags !== UTF8_FLAG) || (method !== 0 && method !== 8) || buffer.readUInt16LE(at + 30) !== 0 ||
        buffer.readUInt16LE(at + 32) !== 0 || buffer.readUInt16LE(at + 34) !== 0 || nameLength === 0 ||
        at + 46 + nameLength > end || local !== next) throw bad();
    const nameBytes = buffer.subarray(at + 46, at + 46 + nameLength);
    const name = nameBytes.toString('utf8');
    if (!Buffer.from(name, 'utf8').equals(nameBytes) || entries.has(name)) throw bad();
    if (local + 30 + nameLength > directoryAt || buffer.readUInt32LE(local) !== 0x04034b50 ||
        buffer.readUInt16LE(local + 6) !== flags || buffer.readUInt16LE(local + 8) !== method ||
        buffer.readUInt32LE(local + 14) !== crc || buffer.readUInt32LE(local + 18) !== packed ||
        buffer.readUInt32LE(local + 22) !== size || buffer.readUInt16LE(local + 26) !== nameLength ||
        buffer.readUInt16LE(local + 28) !== 0 || !buffer.subarray(local + 30, local + 30 + nameLength).equals(nameBytes)) throw bad();
    const start = local + 30 + nameLength;
    next = start + packed;
    unpacked += size;
    if (next > directoryAt || unpacked > UNPACKED_BYTES_MAX) throw bad();
    const body = buffer.subarray(start, next);
    entries.set(name, () => {
      let data;
      try { data = method === 8 ? zlib.inflateRawSync(body, { maxOutputLength: Math.max(size, 1) }) : body; } catch (error) { throw bad(); }
      if (data.length !== size || crc32(data) !== crc) throw bad();
      return data;
    });
    at += 46 + nameLength;
  }
  if (next !== directoryAt || at !== end) throw bad();
  return entries;
}

/** pack.json format 1, checked strictly. Returns it or null. */
function validPack(p) {
  const ok = keysAre(p, ['format', 'formatVersion', 'version', 'commit', 'appliesTo', 'appliesToBuildSha256',
    'fromManifestSha256', 'toManifestSha256', 'files', 'removed']) &&
    p.format === PACK_FORMAT && p.formatVersion === PACK_FORMAT_VERSION &&
    typeof p.version === 'string' && VERSION.test(p.version) && typeof p.appliesTo === 'string' && VERSION.test(p.appliesTo) &&
    p.version !== p.appliesTo && typeof p.commit === 'string' && COMMIT.test(p.commit) &&
    [p.appliesToBuildSha256, p.fromManifestSha256, p.toManifestSha256].every(value => typeof value === 'string' && SHA.test(value)) &&
    Array.isArray(p.files) && p.files.length <= FILES_MAX && p.files.every(fileRecord) &&
    ascending(p.files.map(item => item.path)) &&
    Array.isArray(p.removed) && p.removed.length <= FILES_MAX && p.removed.every(safeBundlePath) && ascending(p.removed) &&
    p.files.every(item => !fixedPlace(item.path)) && p.removed.every(item => !fixedPlace(item));
  return ok ? p : null;
}

/** A pack ZIP's contents, every rule checked except those that need the old build. */
function readPack(file) {
  const buffer = readBounded(file, PACK_BYTES_MAX);
  if (!buffer) throw fail('RELEASE_PACK_INVALID');
  const entries = readZip(buffer);
  const bad = () => fail('RELEASE_PACK_INVALID');
  if (!entries.has(PACK_JSON) || !entries.has(BUILD_MANIFEST)) throw bad();
  const packBytes = entries.get(PACK_JSON)();
  const pack = packBytes.length <= JSON_BYTES_MAX ? validPack(parseJson(packBytes)) : null;
  if (!pack) throw bad();
  if (entries.size !== pack.files.length + 2 || !pack.files.every(item => entries.has(FILES_PREFIX + item.path))) throw bad();
  const manifestBytes = entries.get(BUILD_MANIFEST)();
  if (manifestBytes.length > JSON_BYTES_MAX || sha256(manifestBytes) !== pack.toManifestSha256) throw bad();
  const manifest = validBuildManifest(parseJson(manifestBytes));
  if (!manifest || manifest.commitSHA !== pack.commit) throw bad();
  // Every file the pack carries is the new build's, as the new manifest lists it.
  const listed = new Map(manifest.files.map(item => [item.path, item]));
  if (!pack.files.every(item => {
    const entry = listed.get(item.path);
    return entry && entry.bytes === item.bytes && entry.sha256 === item.sha256;
  })) throw bad();
  return { pack, manifest, manifestBytes, entries };
}

/**
 * Makes the update pack for the release in `releaseDir` (its manifest written
 * by split, no pack yet) from the previous release's manifest, that release's
 * BUILD-MANIFEST.json and this build's extracted folder. Returns
 * { pack: null, reason } when a fixed place changed or the pack would be over
 * the limit (nothing written), else { pack, files, removed } with the pack
 * file written and named in release-manifest.json.
 */
function makePack(oldReleaseFile, oldBuildManifestFile, newRoot, releaseDir, { packBytesMax = PACK_BYTES_MAX } = {}) {
  if (!Number.isSafeInteger(packBytesMax) || packBytesMax < 1 || packBytesMax > PACK_BYTES_MAX) throw fail('RELEASE_PART_SIZE_INVALID');
  const oldRelease = parts.readManifest(oldReleaseFile);
  const releaseFile = path.join(releaseDir, parts.MANIFEST_NAME);
  const release = parts.readManifest(releaseFile);
  if (release.pack) throw fail('RELEASE_PACK_EXISTS');
  if (release.version.toLowerCase() === oldRelease.version.toLowerCase()) throw fail('RELEASE_PACK_SAME_VERSION');
  const oldBytes = readBounded(oldBuildManifestFile, JSON_BYTES_MAX);
  const before = oldBytes && validBuildManifest(parseJson(oldBytes));
  if (!before) throw fail('RELEASE_PACK_OLD_MANIFEST_INVALID');
  if (before.commitSHA !== oldRelease.commit) throw fail('RELEASE_PACK_OLD_MANIFEST_MISMATCH');
  let newBytes, after;
  try {
    verifyManifest(newRoot);
    newBytes = readBounded(insideRoot(newRoot, BUILD_MANIFEST), JSON_BYTES_MAX);
    after = newBytes && validBuildManifest(parseJson(newBytes));
  } catch (error) { after = null; }
  if (!after) throw fail('RELEASE_PACK_NEW_BUILD_INVALID');
  if (after.commitSHA !== release.commit) throw fail('RELEASE_PACK_NEW_BUILD_MISMATCH');
  const reason = fixedChange(before, after);
  if (reason) return { pack: null, reason };
  const old = new Map(before.files.map(item => [item.path, item]));
  const changed = after.files.filter(item => {
    const was = old.get(item.path);
    return !was || was.bytes !== item.bytes || was.sha256 !== item.sha256;
  });
  const kept = new Set(after.files.map(item => item.path));
  const removed = before.files.map(item => item.path).filter(item => !kept.has(item));
  if (changed.reduce((sum, item) => sum + item.bytes, newBytes.length) > packBytesMax) return { pack: null, reason: 'RELEASE_PACK_TOO_LARGE' };
  const pack = { format: PACK_FORMAT, formatVersion: PACK_FORMAT_VERSION, version: release.version, commit: release.commit,
    appliesTo: oldRelease.version, appliesToBuildSha256: oldRelease.build.sha256,
    fromManifestSha256: sha256(oldBytes), toManifestSha256: sha256(newBytes), files: changed, removed };
  const entries = [{ name: PACK_JSON, data: Buffer.from(JSON.stringify(pack, null, 2) + '\n') },
    { name: BUILD_MANIFEST, data: newBytes }];
  for (const item of changed) {
    let data;
    try { data = fs.readFileSync(insideRoot(newRoot, item.path)); } catch (error) { data = null; }
    if (!data || data.length !== item.bytes || sha256(data) !== item.sha256) throw fail('RELEASE_PACK_NEW_BUILD_INVALID');
    entries.push({ name: FILES_PREFIX + item.path, data });
  }
  const zip = writeZip(entries);
  if (zip.length > packBytesMax) return { pack: null, reason: 'RELEASE_PACK_TOO_LARGE' };
  const named = { ...release, pack: { name: 'PiRaiders-' + release.version + '-update-from-' + oldRelease.version + '.zip',
    bytes: zip.length, sha256: sha256(zip), appliesTo: oldRelease.version, appliesToBuildSha256: oldRelease.build.sha256 } };
  parts.validManifest(named);
  const packFile = path.join(releaseDir, named.pack.name);
  if (fs.existsSync(packFile)) throw fail('RELEASE_OUTPUT_EXISTS');
  const stamp = '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.packing';
  const packTemporary = path.join(releaseDir, '.' + named.pack.name + stamp);
  const manifestTemporary = path.join(releaseDir, '.' + parts.MANIFEST_NAME + stamp);
  let packMade = false;
  try {
    fs.writeFileSync(packTemporary, zip, { flag: 'wx' });
    fs.writeFileSync(manifestTemporary, JSON.stringify(named, null, 2) + '\n', { flag: 'wx' });
    if (fs.existsSync(packFile)) throw fail('RELEASE_OUTPUT_EXISTS');
    fs.renameSync(packTemporary, packFile);
    packMade = true;
    fs.renameSync(manifestTemporary, releaseFile);
    packMade = false;
    return { pack: named.pack, files: changed.length, removed: removed.length };
  } finally {
    fs.rmSync(packTemporary, { force: true });
    fs.rmSync(manifestTemporary, { force: true });
    if (packMade) fs.rmSync(packFile, { force: true });
  }
}

function fileMatches(file, item) {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.size === item.bytes && sha256(fs.readFileSync(file)) === item.sha256;
  } catch (error) { return false; }
}
/**
 * The real path of `target`: its nearest existing folder resolved (links and
 * all), then the rest of its name. Windows compares names in any letter case.
 */
function realTarget(target) {
  const rest = [];
  let current = path.resolve(target);
  for (;;) {
    try { return path.join(fs.realpathSync.native(current), ...rest); } catch (error) {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}
/** True when the new folder is the old build, inside it, or holds it. */
function overlaps(oldRoot, outDir) {
  const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const a = key(realTarget(oldRoot)), b = key(realTarget(outDir));
  const inside = (child, parent) => child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
  return a === b || inside(b, a) || inside(a, b);
}
function listFiles(root, prefix = '') {
  const files = [];
  for (const entry of fs.readdirSync(prefix ? path.join(root, ...prefix.split('/')) : root, { withFileTypes: true })) {
    const relative = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) files.push(...listFiles(root, relative));
    else files.push(relative);
  }
  return files;
}

/**
 * Applies `packFile` to the exact old build in `oldRoot` (its
 * BUILD-MANIFEST.json must be the one the pack was made from) and makes the
 * new build in the new folder `outDir`: the old build's unchanged files
 * copied, the pack's files written, the new BUILD-MANIFEST.json, every file
 * checked, then swapped into place. The old folder is only read. A refusal
 * leaves nothing behind. Operator files that the old manifest does not list
 * are not carried over (Q-090 installs). `afterWrite` is for tests only.
 */
function applyPack(packFile, oldRoot, outDir, { afterWrite } = {}) {
  const { pack, manifest: after, manifestBytes, entries } = readPack(packFile);
  let oldBytes;
  try { oldBytes = readBounded(insideRoot(oldRoot, BUILD_MANIFEST), JSON_BYTES_MAX); } catch (error) { oldBytes = null; }
  if (!oldBytes || sha256(oldBytes) !== pack.fromManifestSha256) throw fail('RELEASE_PACK_WRONG_BUILD');
  const before = validBuildManifest(parseJson(oldBytes));
  if (!before || fixedChange(before, after)) throw fail('RELEASE_PACK_INVALID');
  // The pack must turn exactly this old list into exactly the new one.
  const old = new Map(before.files.map(item => [item.path, item]));
  const carried = new Map(pack.files.map(item => [item.path, item]));
  const kept = new Set(after.files.map(item => item.path));
  const removed = before.files.map(item => item.path).filter(item => !kept.has(item));
  if (removed.join('\n') !== pack.removed.join('\n') || !after.files.every(item => {
    if (carried.has(item.path)) return true;
    const was = old.get(item.path);
    return was && was.bytes === item.bytes && was.sha256 === item.sha256;
  })) throw fail('RELEASE_PACK_INVALID');
  const fromOld = after.files.filter(item => !carried.has(item.path));
  for (const item of fromOld) {
    let file;
    try { file = insideRoot(oldRoot, item.path); } catch (error) { throw fail('RELEASE_PACK_OLD_BUILD_CHANGED'); }
    if (!fileMatches(file, item)) throw fail('RELEASE_PACK_OLD_BUILD_CHANGED');
  }
  // Every pack file's bytes, checked before anything is written.
  const data = new Map(pack.files.map(item => {
    const bytes = entries.get(FILES_PREFIX + item.path)();
    if (bytes.length !== item.bytes || sha256(bytes) !== item.sha256) throw fail('RELEASE_PACK_INVALID');
    return [item.path, bytes];
  }));
  if (overlaps(oldRoot, outDir)) throw fail('RELEASE_PACK_OUTPUT_OVERLAPS');
  if (fs.existsSync(outDir)) throw fail('RELEASE_OUTPUT_EXISTS');
  const temporary = path.join(path.dirname(outDir), '.' + path.basename(outDir) + '.' + process.pid + '.' +
    crypto.randomBytes(6).toString('hex') + '.applying');
  let created = false;
  try {
    try {
      fs.mkdirSync(temporary);
      created = true;
      for (const item of after.files) {
        const target = path.join(temporary, ...item.path.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (data.has(item.path)) fs.writeFileSync(target, data.get(item.path), { flag: 'wx' });
        else fs.copyFileSync(insideRoot(oldRoot, item.path), target, fs.constants.COPYFILE_EXCL);
      }
      fs.writeFileSync(path.join(temporary, BUILD_MANIFEST), manifestBytes, { flag: 'wx' });
    } catch (error) { throw fail('RELEASE_PACK_APPLY_FAILED'); }
    if (afterWrite) afterWrite(temporary); // tests only: a change made after the writes
    // The result, read back: exactly the new build's files, each its size and SHA-256.
    const listed = [BUILD_MANIFEST, ...after.files.map(item => item.path)].sort();
    if (listFiles(temporary).sort().join('\n') !== listed.join('\n') ||
        !after.files.every(item => fileMatches(path.join(temporary, ...item.path.split('/')), item)) ||
        sha256(fs.readFileSync(path.join(temporary, BUILD_MANIFEST))) !== pack.toManifestSha256) {
      throw fail('RELEASE_PACK_RESULT_MISMATCH');
    }
    if (fs.existsSync(outDir)) throw fail('RELEASE_OUTPUT_EXISTS');
    fs.renameSync(temporary, outDir);
    created = false;
    return { files: after.files.length, changed: pack.files.length, removed: pack.removed.length, manifestSha256: pack.toManifestSha256 };
  } finally { if (created) fs.rmSync(temporary, { recursive: true, force: true }); }
}

module.exports = { PACK_FORMAT, PACK_FORMAT_VERSION, PACK_BYTES_MAX, BUILD_MANIFEST, PACK_JSON, FILES_PREFIX,
  fixedPlace, fixedChange, safeBundlePath, validBuildManifest, validPack, writeZip, readZip, readPack, makePack, applyPack };
