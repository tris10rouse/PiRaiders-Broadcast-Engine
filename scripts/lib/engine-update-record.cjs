'use strict';
// ADR: docs/adr/engine-look.md
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { signedRelease, UPDATES_FOLDER } = require('./engine-update-check.cjs');
const packs = require('./release-pack.cjs');
const unpack = require('./engine-update-unpack.cjs');

const CHUNK = 1024 * 1024;
const NOT_AN_INSTALL = new Date('1980-01-01T12:00:00Z');
const BUILD_MANIFEST_BYTES_MAX = 16 * 1024 * 1024;
const CODES = Object.freeze(['UPDATE_INSTALLED_RECORDED', 'UPDATE_INSTALLED_CHANGED', 'UPDATE_RECORD_FAILED', 'UPDATE_LOOK_CLOSED']);

function fault(code) { return Object.assign(Error(code), { code }); }
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/** The SHA-256 of the BUILD-MANIFEST.json the published pack makes. */
async function manifestInPack(dir, manifest) {
  const { pack } = manifest;
  if (!pack) throw fault('UPDATE_NOTE_MISMATCH');
  const bytes = await unpack.readOnce(path.join(dir, pack.name), pack.bytes);
  if (!bytes) throw fault('UPDATE_PACK_MISSING');
  if (bytes.length !== pack.bytes || sha256(bytes) !== pack.sha256) throw fault('UPDATE_PACK_MISMATCH');
  let inside = null;
  try {
    const entries = packs.readZip(bytes);
    inside = packs.validPack(JSON.parse(entries.get(packs.PACK_JSON)().toString('utf8')));
  } catch { inside = null; }
  if (!inside || inside.version !== manifest.version || inside.commit !== manifest.commit) throw fault('UPDATE_PACK_INVALID');
  return inside.toManifestSha256;
}

/** The SHA-256 of the BUILD-MANIFEST.json inside the published build, its parts checked and read through the same open files. */
async function manifestInBuild(dir, manifest, halted) {
  const opened = [];
  try {
    const whole = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(CHUNK);
    let start = 0;
    for (const part of manifest.parts) {
      const file = await unpack.openRegular(path.join(dir, part.name));
      if (!file) throw fault('UPDATE_PART_MISSING');
      opened.push({ handle: file.handle, start, end: start + part.bytes });
      if (file.size !== part.bytes) throw fault('UPDATE_PART_MISMATCH');
      const own = crypto.createHash('sha256');
      for (let at = 0; at < part.bytes;) {
        if (halted()) throw fault('UPDATE_LOOK_CLOSED');
        const { bytesRead } = await file.handle.read(buffer, 0, Math.min(CHUNK, part.bytes - at), at);
        if (bytesRead <= 0) throw fault('UPDATE_PART_MISMATCH');
        own.update(buffer.subarray(0, bytesRead));
        whole.update(buffer.subarray(0, bytesRead));
        at += bytesRead;
      }
      if (own.digest('hex') !== part.sha256) throw fault('UPDATE_PART_MISMATCH');
      start += part.bytes;
    }
    if (whole.digest('hex') !== manifest.build.sha256) throw fault('UPDATE_BUILD_MISMATCH');
    const joined = { read(target, offset, length, position) {
      const part = opened.find(item => position >= item.start && position < item.end);
      if (!part) return { bytesRead: 0 };
      return part.handle.read(target, offset, Math.min(length, part.end - position), position - part.start);
    } };
    const { entries, directoryAt } = await unpack.zipEntries(joined, manifest.build.bytes);
    const slashed = entry => entry.name.replaceAll('\\', '/');
    const name = slashed(entries[0]).split('/')[0] + '/' + packs.BUILD_MANIFEST;
    const found = entries.filter(entry => slashed(entry) === name);
    if (found.length !== 1 || found[0].size > BUILD_MANIFEST_BYTES_MAX || found[0].packed > BUILD_MANIFEST_BYTES_MAX) throw fault('UPDATE_BUILD_INVALID');
    const [entry] = found;
    const packed = await unpack.readAt(joined, await unpack.dataStart(joined, entry, directoryAt), entry.packed);
    let bytes;
    try { bytes = entry.method === 8 ? zlib.inflateRawSync(packed, { maxOutputLength: Math.max(entry.size, 1) }) : packed; }
    catch { throw fault('UPDATE_BUILD_INVALID'); }
    if (bytes.length !== entry.size) throw fault('UPDATE_BUILD_INVALID');
    return sha256(bytes);
  } finally { for (const item of opened) await item.handle.close().catch(() => {}); }
}

/** A record is there that is this build's, or cannot be read: only one of another build may be replaced. */
async function blocked(root) {
  return await unpack.exists(path.join(root, ...unpack.INSTALLED_FILE.split('/'))) && !await unpack.recordOutdated(root);
}

async function write(root, record) {
  const file = path.join(root, ...unpack.INSTALLED_FILE.split('/'));
  const temporary = file + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  let handle;
  try {
    handle = await fs.promises.open(temporary, 'wx');
    await handle.writeFile(JSON.stringify(record, null, 2) + '\n');
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.promises.utimes(temporary, NOT_AN_INSTALL, NOT_AN_INSTALL);
    if (await blocked(root)) throw Error();
    await fs.promises.rename(temporary, file);
  } catch {
    if (handle) await handle.close().catch(() => {});
    await fs.promises.rm(temporary, { force: true }).catch(() => {});
    throw fault('UPDATE_RECORD_FAILED');
  }
}

/**
 * Writes `app/installed-version.json` for a build installed by hand, only when it is proven to be the published
 * `version`: this PC's own signed note names the release, the release's files match its manifest, the
 * BUILD-MANIFEST.json in them is this folder's to the byte, and every file it lists here matches it.
 * Writes over a record only when that is a sound one of another build (a build extracted by hand over this folder). Answers { code }: UPDATE_INSTALLED_RECORDED, or why nothing was written.
 */
async function recordInstalled({ exchangeFolder, installationId, key, root, version, halted = () => false } = {}) {
  try {
    if (await blocked(root)) throw fault('UPDATE_RECORD_FAILED');
    const own = await unpack.buildManifestOf(root);
    if (!own || !own.build) throw fault('UPDATE_INSTALLED_CHANGED');
    const dir = path.join(exchangeFolder, UPDATES_FOLDER, version);
    const release = await signedRelease(dir, version, { installationId, key });
    if (release.code) throw fault(release.code);
    const { note, manifest } = release;
    if (note.commit !== own.build.commitSHA) throw fault('UPDATE_NOTE_MISMATCH');
    const published = note.kind === 'pack' ? await manifestInPack(dir, manifest) : await manifestInBuild(dir, manifest, halted);
    if (published !== sha256(own.bytes)) throw fault('UPDATE_INSTALLED_CHANGED');
    for (const item of own.build.files) {
      if (halted()) throw fault('UPDATE_LOOK_CLOSED');
      const found = await unpack.fileSha(path.join(root, ...item.path.split('/')));
      if (!found || found.bytes !== item.bytes || found.sha256 !== item.sha256) throw fault('UPDATE_INSTALLED_CHANGED');
    }
    await write(root, { format: unpack.INSTALLED_FORMAT, formatVersion: 1, version, commit: note.commit, buildSha256: manifest.build.sha256 });
    return Object.freeze({ code: 'UPDATE_INSTALLED_RECORDED' });
  } catch (error) {
    return Object.freeze({ code: error && typeof error.code === 'string' && /^UPDATE_[A-Z_]{1,57}$/.test(error.code) ? error.code : 'UPDATE_RECORD_FAILED' });
  }
}

module.exports = { recordInstalled, CODES };
