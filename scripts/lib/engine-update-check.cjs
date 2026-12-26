'use strict';
// Q-145 (part 1 of Q-090): which version in `Engine updates` this PC may install.
//
// The Scheduler (its row Q-079, docs/engine/Q-079-engine-updates.md) copies a published build into
// `<exchange folder>/Engine updates/<version>/`: `release-manifest.json` (format 1, RELEASE_PARTS.md), the
// parts or the update pack, and last one note per paired Engine, `complete-<installationId>.json`
// (`piraiders-engine-update/1`, signed with that PC's pairing key exactly as its reports are, 8.2 mode B).
// This module reads that folder and answers, in fixed codes only (never a path, a key or a mac), the newest
// version above the installed one whose note is this PC's own, signed with its current key, and whose files
// all match the manifest. It installs nothing and decides nothing about when (Q-146 to Q-149 do).
//
// - The note is accepted as the Scheduler wrote it: exactly its keys, `mode` the only one that may be missing.
//   `mode` other than exactly `fast` (or missing) is Safe; `now` is read as written.
// - The mac is HMAC-SHA256(secret, JCS(note without auth)), compared in constant time.
// - The manifest's bytes are the ones the note's `manifestSha256` names; the note's version, commit and build
//   SHA-256 are the manifest's; the version is the folder's name.
// - A full build: every part's size first (no read of a wrong-size part), then one pass over the parts in order
//   that checks each part's SHA-256 and the whole build's SHA-256. A pack: it applies to exactly the installed
//   version and build SHA-256; its size, then its SHA-256.
// - A newer version that fails is skipped with its code (`refused`), and an older one above the installed version
//   is still offered. Nothing at or below the installed version is offered. With no installed version known (a
//   build installed by hand, until engine-update-record.cjs proves and records it), only a full build is offered.
// Reads are bounded (a note at most 4096 bytes, a manifest at most 64 KiB, the 64 newest version folders); a link
// is never followed (a link where a folder, note, manifest or part should be counts as missing).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { canonicalExchangeJSON } = require('./exchange-fingerprints.cjs');
const { parseExchangeJSON } = require('./exchange-json.cjs');
const { MANIFEST_NAME, MANIFEST_BYTES_MAX, VERSION, validManifest } = require('./release-parts.cjs');

const UPDATES_FOLDER = 'Engine updates';
const NOTE_FORMAT = 'piraiders-engine-update';
const NOTE_FORMAT_VERSION = 1;
const NOTE_PREFIX = 'complete-';
const NOTE_BYTES_MAX = 4096;
const FOLDERS_MAX = 64;
const CHUNK = 1024 * 1024;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const KEY_ID = /^k[0-9]{1,4}$/;
const STAMP = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?(Z|[+-][0-9]{2}:[0-9]{2})$/;
const NOTE_KEYS = ['format', 'formatVersion', 'installationId', 'version', 'commit', 'kind', 'buildSha256', 'manifestSha256',
  'appliesTo', 'now', 'completedAt', 'auth'];
const CODES = Object.freeze(['UPDATE_READY', 'UPDATE_NONE', 'UPDATE_NOT_PAIRED', 'UPDATE_NOTE_MISSING', 'UPDATE_NOTE_INVALID',
  'UPDATE_NOTE_UNSIGNED', 'UPDATE_NOTE_OTHER_MACHINE', 'UPDATE_NOTE_OLD_KEY', 'UPDATE_NOTE_MAC', 'UPDATE_NOTE_MISMATCH',
  'UPDATE_MANIFEST_INVALID', 'UPDATE_MANIFEST_CHANGED', 'UPDATE_PART_MISSING', 'UPDATE_PART_MISMATCH', 'UPDATE_BUILD_MISMATCH',
  'UPDATE_PACK_NOT_FOR_THIS', 'UPDATE_PACK_MISSING', 'UPDATE_PACK_MISMATCH', 'UPDATE_FOLDER_UNREADABLE']);

function fault(code) { return Object.assign(Error(code), { code }); }
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

/** Release versions compared as the Scheduler's `engineVerCmp` does (semver 11 order). Both must match VERSION. */
function compareVersions(a, b) {
  const parse = v => { const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(v); return { n: [+m[1], +m[2], +m[3]], pre: m[4] || '' }; };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] < y.n[i] ? -1 : 1;
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  const xa = x.pre.split('.'), ya = y.pre.split('.');
  for (let j = 0; j < Math.min(xa.length, ya.length); j++) {
    const u = xa[j], w = ya[j], un = /^\d+$/.test(u), wn = /^\d+$/.test(w);
    if (u === w) continue;
    if (un && wn) return Number(u) < Number(w) ? -1 : 1;
    if (un !== wn) return un ? -1 : 1;
    return u < w ? -1 : 1;
  }
  return xa.length === ya.length ? 0 : xa.length < ya.length ? -1 : 1;
}

/** A small regular file's bytes, or null when it is missing, a link, not a file or over `max`. */
async function readSmall(file, max) {
  let stat;
  try { stat = await fs.promises.lstat(file); } catch { return null; }
  if (!stat.isFile() || stat.size > max) return null;
  let bytes;
  try { bytes = await fs.promises.readFile(file); } catch { return null; }
  return bytes.length <= max ? bytes : null;
}

/** The note's own checks against this PC. Returns a fixed code or null. */
function noteProblem(note, { installationId, key, version }) {
  if (!plain(note)) return 'UPDATE_NOTE_INVALID';
  if (!hasOwn(note, 'auth')) return 'UPDATE_NOTE_UNSIGNED';
  const keys = Object.keys(note).sort().join();
  if (keys !== [...NOTE_KEYS].sort().join() && keys !== [...NOTE_KEYS, 'mode'].sort().join()) return 'UPDATE_NOTE_INVALID';
  const auth = note.auth;
  if (!plain(auth) || Object.keys(auth).sort().join() !== 'alg,keyId,mac' || auth.alg !== 'HMAC-SHA256' ||
    typeof auth.keyId !== 'string' || !KEY_ID.test(auth.keyId) || typeof auth.mac !== 'string' || !SHA.test(auth.mac)) {
    return 'UPDATE_NOTE_UNSIGNED';
  }
  const shaped = note.format === NOTE_FORMAT && note.formatVersion === NOTE_FORMAT_VERSION &&
    typeof note.installationId === 'string' && UUID_V4.test(note.installationId) &&
    typeof note.version === 'string' && VERSION.test(note.version) && typeof note.commit === 'string' && COMMIT.test(note.commit) &&
    (note.kind === 'full' || note.kind === 'pack') && typeof note.buildSha256 === 'string' && SHA.test(note.buildSha256) &&
    typeof note.manifestSha256 === 'string' && SHA.test(note.manifestSha256) &&
    (note.kind === 'full' ? note.appliesTo === null : typeof note.appliesTo === 'string' && VERSION.test(note.appliesTo)) &&
    typeof note.now === 'boolean' && typeof note.completedAt === 'string' && STAMP.test(note.completedAt) &&
    (!hasOwn(note, 'mode') || typeof note.mode === 'string' && note.mode.length <= 32);
  if (!shaped) return 'UPDATE_NOTE_INVALID';
  if (note.installationId !== installationId) return 'UPDATE_NOTE_OTHER_MACHINE';
  if (auth.keyId !== key.keyId) return 'UPDATE_NOTE_OLD_KEY';
  const { auth: _auth, ...unsigned } = note;
  let expected;
  try { expected = crypto.createHmac('sha256', key.secret).update(canonicalExchangeJSON(unsigned), 'utf8').digest(); }
  catch { return 'UPDATE_NOTE_INVALID'; }
  if (!crypto.timingSafeEqual(expected, Buffer.from(auth.mac, 'hex'))) return 'UPDATE_NOTE_MAC';
  if (note.version !== version) return 'UPDATE_NOTE_MISMATCH';
  return null;
}

/** A file's size against the record, without reading it. 'missing', 'mismatch' or null. */
async function sizeProblem(file, record) {
  let stat;
  try { stat = await fs.promises.lstat(file); } catch { return 'missing'; }
  if (!stat.isFile()) return 'missing';
  return stat.size === record.bytes ? null : 'mismatch';
}

/** Read `file` in chunks into each hash; exactly `bytes` long or 'mismatch'; unreadable is 'missing'. */
async function hashInto(file, bytes, hashes) {
  let handle;
  try { handle = await fs.promises.open(file, 'r'); } catch { return 'missing'; }
  try {
    const buffer = Buffer.allocUnsafe(CHUNK);
    let done = 0;
    for (;;) {
      let read;
      try { ({ bytesRead: read } = await handle.read(buffer, 0, buffer.length, null)); } catch { return 'missing'; }
      if (read <= 0) break;
      done += read;
      if (done > bytes) return 'mismatch';
      for (const hash of hashes) hash.update(buffer.subarray(0, read));
    }
    return done === bytes ? null : 'mismatch';
  } finally { await handle.close().catch(() => {}); }
}

async function fullBuildProblem(dir, manifest) {
  for (const part of manifest.parts) {
    const problem = await sizeProblem(path.join(dir, part.name), part);
    if (problem) return problem === 'missing' ? 'UPDATE_PART_MISSING' : 'UPDATE_PART_MISMATCH';
  }
  const whole = crypto.createHash('sha256');
  for (const part of manifest.parts) {
    const own = crypto.createHash('sha256');
    const problem = await hashInto(path.join(dir, part.name), part.bytes, [own, whole]);
    if (problem) return problem === 'missing' ? 'UPDATE_PART_MISSING' : 'UPDATE_PART_MISMATCH';
    if (own.digest('hex') !== part.sha256) return 'UPDATE_PART_MISMATCH';
  }
  return whole.digest('hex') === manifest.build.sha256 ? null : 'UPDATE_BUILD_MISMATCH';
}

async function packProblem(dir, manifest, note, installed) {
  const pack = manifest.pack;
  if (!pack || note.appliesTo !== pack.appliesTo) return 'UPDATE_NOTE_MISMATCH';
  if (!installed || installed.version !== pack.appliesTo || installed.buildSha256 !== pack.appliesToBuildSha256) {
    return 'UPDATE_PACK_NOT_FOR_THIS';
  }
  const file = path.join(dir, pack.name);
  const size = await sizeProblem(file, pack);
  if (size) return size === 'missing' ? 'UPDATE_PACK_MISSING' : 'UPDATE_PACK_MISMATCH';
  const hash = crypto.createHash('sha256');
  const problem = await hashInto(file, pack.bytes, [hash]);
  if (problem) return problem === 'missing' ? 'UPDATE_PACK_MISSING' : 'UPDATE_PACK_MISMATCH';
  return hash.digest('hex') === pack.sha256 ? null : 'UPDATE_PACK_MISMATCH';
}

/** A version folder's note and manifest, both checked. Returns { code } or { note, manifest }. */
async function signedRelease(dir, version, context) {
  const noteBytes = await readSmall(path.join(dir, NOTE_PREFIX + context.installationId + '.json'), NOTE_BYTES_MAX);
  if (!noteBytes) {
    try { await fs.promises.lstat(path.join(dir, NOTE_PREFIX + context.installationId + '.json')); }
    catch { return { code: 'UPDATE_NOTE_MISSING' }; }
    return { code: 'UPDATE_NOTE_INVALID' };
  }
  let note;
  try { note = parseExchangeJSON(noteBytes); } catch { return { code: 'UPDATE_NOTE_INVALID' }; }
  const noteCode = noteProblem(note, { ...context, version });
  if (noteCode) return { code: noteCode };
  const manifestBytes = await readSmall(path.join(dir, MANIFEST_NAME), MANIFEST_BYTES_MAX);
  if (!manifestBytes) return { code: 'UPDATE_MANIFEST_INVALID' };
  if (crypto.createHash('sha256').update(manifestBytes).digest('hex') !== note.manifestSha256) return { code: 'UPDATE_MANIFEST_CHANGED' };
  let manifest;
  try { manifest = validManifest(parseExchangeJSON(manifestBytes)); } catch { return { code: 'UPDATE_MANIFEST_INVALID' }; }
  if (manifest.version !== version || manifest.commit !== note.commit || manifest.build.sha256 !== note.buildSha256) {
    return { code: 'UPDATE_NOTE_MISMATCH' };
  }
  return { note, manifest };
}

/** One version folder. Returns { code } or { code: 'UPDATE_READY', update }. */
async function checkVersion(dir, version, context) {
  const release = await signedRelease(dir, version, context);
  if (release.code) return { code: release.code };
  const { note, manifest } = release;
  const fileCode = note.kind === 'full' ? await fullBuildProblem(dir, manifest) : await packProblem(dir, manifest, note, context.installed);
  if (fileCode) return { code: fileCode };
  return {
    code: 'UPDATE_READY',
    update: Object.freeze({
      version, commit: note.commit, kind: note.kind, appliesTo: note.appliesTo, buildSha256: note.buildSha256,
      manifestSha256: note.manifestSha256, mode: note.mode === 'fast' ? 'fast' : 'safe', now: note.now, completedAt: note.completedAt,
    }),
  };
}

function checkOptions(options) {
  if (!plain(options)) throw fault('UPDATE_OPTIONS_INVALID');
  const { exchangeFolder, installationId, key, installed, only = null, ownCommit = null } = options;
  if (typeof exchangeFolder !== 'string' || !exchangeFolder || typeof installationId !== 'string' || !UUID_V4.test(installationId)) {
    throw fault('UPDATE_OPTIONS_INVALID');
  }
  if (installed !== null && installed !== undefined &&
    !(plain(installed) && typeof installed.version === 'string' && VERSION.test(installed.version) &&
      typeof installed.buildSha256 === 'string' && SHA.test(installed.buildSha256))) {
    throw fault('UPDATE_OPTIONS_INVALID');
  }
  if (only !== null && !(Array.isArray(only) && only.length <= FOLDERS_MAX && only.every(item => typeof item === 'string' && VERSION.test(item)))) {
    throw fault('UPDATE_OPTIONS_INVALID');
  }
  if (ownCommit !== null && !(typeof ownCommit === 'string' && COMMIT.test(ownCommit))) throw fault('UPDATE_OPTIONS_INVALID');
  const paired = plain(key) && typeof key.keyId === 'string' && KEY_ID.test(key.keyId) && Buffer.isBuffer(key.secret) && key.secret.length === 32;
  return { exchangeFolder, installationId, key: paired ? key : null, installed: installed || null, only, ownCommit: installed ? null : ownCommit };
}

/**
 * The newest version this PC may install.
 * options: { exchangeFolder, installationId, key: { keyId, secret (32 bytes) } or null, installed: { version, buildSha256 } or null }.
 * Answers { code: 'UPDATE_READY', update, refused } or { code: 'UPDATE_NONE' | 'UPDATE_NOT_PAIRED' | 'UPDATE_FOLDER_UNREADABLE', refused },
 * `refused` listing each newer version skipped with its code, newest first: [{ version, code }]. Never a path or a key.
 */
async function checkEngineUpdates(options) {
  const context = checkOptions(options);
  if (!context.key) return Object.freeze({ code: 'UPDATE_NOT_PAIRED', refused: Object.freeze([]) });
  const root = path.join(context.exchangeFolder, UPDATES_FOLDER);
  let entries;
  try {
    const stat = await fs.promises.lstat(root);
    if (!stat.isDirectory()) return Object.freeze({ code: 'UPDATE_NONE', refused: Object.freeze([]) });
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return Object.freeze({ code: 'UPDATE_NONE', refused: Object.freeze([]) });
    return Object.freeze({ code: 'UPDATE_FOLDER_UNREADABLE', refused: Object.freeze([]) });
  }
  const named = entries.filter(entry => entry.isDirectory() && VERSION.test(entry.name)).map(entry => entry.name)
    .sort((a, b) => compareVersions(b, a)).slice(0, FOLDERS_MAX);
  const own = context.ownCommit ? await ownVersion(root, named, context) : undefined;
  const above = context.installed ? context.installed.version : own || null;
  const versions = named.filter(name => (above === null || compareVersions(name, above) > 0) && (context.only === null || context.only.includes(name)));
  const extra = own === undefined ? {} : { own };
  const refused = [];
  for (const version of versions) {
    const answer = await checkVersion(path.join(root, version), version, context);
    if (answer.code === 'UPDATE_READY') return Object.freeze({ code: 'UPDATE_READY', update: answer.update, refused: Object.freeze(refused), ...extra });
    refused.push(Object.freeze({ version, code: answer.code }));
  }
  return Object.freeze({ code: 'UPDATE_NONE', refused: Object.freeze(refused), ...extra });
}

async function ownVersion(root, versions, context) {
  for (const version of versions) {
    const bytes = await readSmall(path.join(root, version, NOTE_PREFIX + context.installationId + '.json'), NOTE_BYTES_MAX);
    if (!bytes) continue;
    let note;
    try { note = parseExchangeJSON(bytes); } catch { continue; }
    if (!noteProblem(note, { ...context, version }) && note.commit === context.ownCommit) return version;
  }
  return null;
}

async function noteMode(options) {
  let context;
  try { context = checkOptions(options); } catch { return null; }
  if (!context.key || !context.installed) return null;
  const { version, buildSha256 } = context.installed;
  const dir = path.join(context.exchangeFolder, UPDATES_FOLDER, version);
  try { if (!(await fs.promises.lstat(dir)).isDirectory()) return null; } catch { return null; }
  const bytes = await readSmall(path.join(dir, NOTE_PREFIX + context.installationId + '.json'), NOTE_BYTES_MAX);
  if (!bytes) return null;
  let note;
  try { note = parseExchangeJSON(bytes); } catch { return null; }
  if (noteProblem(note, { ...context, version }) || note.buildSha256 !== buildSha256) return null;
  return note.mode === 'fast' ? 'fast' : 'safe';
}

module.exports = { noteMode, UPDATES_FOLDER, NOTE_FORMAT, NOTE_FORMAT_VERSION, NOTE_PREFIX, NOTE_BYTES_MAX, FOLDERS_MAX, CODES, compareVersions, noteProblem, signedRelease, checkEngineUpdates };
