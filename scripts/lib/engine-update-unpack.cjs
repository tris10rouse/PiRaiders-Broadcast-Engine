'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { parseExchangeJSON } = require('./exchange-json.cjs');
const parts = require('./release-parts.cjs');
const packs = require('./release-pack.cjs');
const { UPDATES_FOLDER } = require('./engine-update-check.cjs');

const BUILD_MANIFEST = packs.BUILD_MANIFEST;
const BUILD_MANIFEST_BYTES_MAX = 16 * 1024 * 1024;
const INSTALLED_FILE = 'app/installed-version.json';
const INSTALLED_FORMAT = 'piraiders-engine-installed';
const INSTALLED_BYTES_MAX = 4096;
const SWITCH_DIR = 'app/engine-switch';
const NOT_CARRIED = Object.freeze([INSTALLED_FILE, 'runtime-software', SWITCH_DIR]);
const CARRY_PREFIX = 'carry-';
const SPACE_MARGIN = 256 * 1024 * 1024;
const CHUNK = 1024 * 1024;
const ZIP_ENTRIES_MAX = 65535;
const SHA = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const CODES = Object.freeze(['UPDATE_UNPACKED', 'UPDATE_OUTPUT_EXISTS', 'UPDATE_MANIFEST_INVALID', 'UPDATE_MANIFEST_CHANGED',
  'UPDATE_NOTE_MISMATCH', 'UPDATE_PART_MISSING', 'UPDATE_PART_MISMATCH', 'UPDATE_BUILD_MISMATCH', 'UPDATE_BUILD_INVALID',
  'UPDATE_PACK_NOT_FOR_THIS', 'UPDATE_PACK_MISSING', 'UPDATE_PACK_MISMATCH', 'UPDATE_PACK_INVALID', 'UPDATE_INSTALLED_CHANGED',
  'UPDATE_RESULT_MISMATCH', 'UPDATE_STATE_CONFLICT', 'UPDATE_STATE_UNSUPPORTED', 'UPDATE_NO_SPACE', 'UPDATE_UNPACK_FAILED']);

function fault(code) { return Object.assign(Error(code), { code }); }
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keysAre = (value, keys) => plain(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const nameKey = value => value.toLowerCase();
const noSpace = error => error && (error.code === 'ENOSPC' || error.code === 'EDQUOT');

async function openRegular(file) {
  let before, handle;
  try {
    before = await fs.promises.lstat(file, { bigint: true });
    if (!before.isFile()) return null;
    handle = await fs.promises.open(file, 'r');
    const after = await handle.stat({ bigint: true });
    if (!after.isFile() || after.ino !== before.ino || after.dev !== before.dev) throw Error();
    return { handle, size: Number(after.size) };
  } catch {
    if (handle) await handle.close().catch(() => {});
    return null;
  }
}

async function readInto(handle, bytes, sink) {
  const buffer = Buffer.allocUnsafe(CHUNK);
  let done = 0;
  for (;;) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
    if (bytesRead <= 0) break;
    done += bytesRead;
    if (done > bytes) return 'mismatch';
    await sink(buffer.subarray(0, bytesRead));
  }
  return done === bytes ? null : 'mismatch';
}

async function readOnce(file, max) {
  const opened = await openRegular(file);
  if (!opened) return null;
  try {
    if (opened.size > max) return null;
    const chunks = [];
    const problem = await readInto(opened.handle, opened.size, chunk => { chunks.push(Buffer.from(chunk)); });
    return problem ? null : Buffer.concat(chunks);
  } catch { return null; } finally { await opened.handle.close().catch(() => {}); }
}

async function writeAll(handle, chunk) {
  let at = 0;
  while (at < chunk.length) at += (await handle.write(chunk, at, chunk.length - at)).bytesWritten;
}

async function joinChecked(dir, manifest, outFile) {
  const output = await fs.promises.open(outFile, 'wx');
  try {
    const whole = crypto.createHash('sha256');
    for (const part of manifest.parts) {
      const opened = await openRegular(path.join(dir, part.name));
      if (!opened) throw fault('UPDATE_PART_MISSING');
      try {
        if (opened.size !== part.bytes) throw fault('UPDATE_PART_MISMATCH');
        const own = crypto.createHash('sha256');
        const problem = await readInto(opened.handle, part.bytes, async chunk => { own.update(chunk); whole.update(chunk); await writeAll(output, chunk); });
        if (problem || own.digest('hex') !== part.sha256) throw fault('UPDATE_PART_MISMATCH');
      } finally { await opened.handle.close().catch(() => {}); }
    }
    if (whole.digest('hex') !== manifest.build.sha256) throw fault('UPDATE_BUILD_MISMATCH');
    await output.sync();
  } finally { await output.close().catch(() => {}); }
}


async function readAt(handle, position, length) {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await handle.read(buffer, done, length - done, position + done);
    if (bytesRead <= 0) throw fault('UPDATE_BUILD_INVALID');
    done += bytesRead;
  }
  return buffer;
}

async function zipEntries(handle, fileBytes) {
  const bad = () => fault('UPDATE_BUILD_INVALID');
  const tailLength = Math.min(fileBytes, 22 + 65535);
  const tail = await readAt(handle, fileBytes - tailLength, tailLength);
  let end = -1;
  for (let at = tail.length - 22; at >= 0; at--) {
    if (tail.readUInt32LE(at) === 0x06054b50 && at + 22 + tail.readUInt16LE(at + 20) === tail.length) { end = at; break; }
  }
  if (end < 0) throw bad();
  const count = tail.readUInt16LE(end + 10), directoryBytes = tail.readUInt32LE(end + 12), directoryAt = tail.readUInt32LE(end + 16);
  if (tail.readUInt16LE(end + 4) !== 0 || tail.readUInt16LE(end + 6) !== 0 || tail.readUInt16LE(end + 8) !== count ||
    count === 0 || count >= ZIP_ENTRIES_MAX || directoryBytes === 0xffffffff || directoryAt === 0xffffffff ||
    directoryAt + directoryBytes !== fileBytes - tailLength + end) throw bad();
  const directory = await readAt(handle, directoryAt, directoryBytes);
  const entries = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > directory.length || directory.readUInt32LE(at) !== 0x02014b50) throw bad();
    const flags = directory.readUInt16LE(at + 8), method = directory.readUInt16LE(at + 10);
    const packed = directory.readUInt32LE(at + 20), size = directory.readUInt32LE(at + 24);
    const nameLength = directory.readUInt16LE(at + 28), extraLength = directory.readUInt16LE(at + 30), commentLength = directory.readUInt16LE(at + 32);
    const local = directory.readUInt32LE(at + 42);
    if ((flags & ~0x0808) !== 0 || (method !== 0 && method !== 8) || packed === 0xffffffff || size === 0xffffffff ||
      local === 0xffffffff || nameLength === 0 || at + 46 + nameLength + extraLength + commentLength > directory.length ||
      (method === 0 && packed !== size) || local + 30 > directoryAt) throw bad();
    const nameBytes = directory.subarray(at + 46, at + 46 + nameLength);
    const name = nameBytes.toString('utf8');
    if (!Buffer.from(name, 'utf8').equals(nameBytes)) throw bad();
    entries.push({ name, method, packed, size, local });
    at += 46 + nameLength + extraLength + commentLength;
  }
  if (at !== directory.length) throw bad();
  return { entries, directoryAt };
}

async function dataStart(handle, entry, directoryAt) {
  const header = await readAt(handle, entry.local, 30);
  if (header.readUInt32LE(0) !== 0x04034b50 || header.readUInt16LE(8) !== entry.method) throw fault('UPDATE_BUILD_INVALID');
  const start = entry.local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  if (start + entry.packed > directoryAt) throw fault('UPDATE_BUILD_INVALID');
  return start;
}

async function* sliceOf(handle, start, length) {
  let at = 0;
  while (at < length) {
    const chunk = await readAt(handle, start + at, Math.min(CHUNK, length - at));
    at += chunk.length;
    yield chunk;
  }
}

async function extractEntry(handle, entry, directoryAt, target) {
  const start = await dataStart(handle, entry, directoryAt);
  const hash = crypto.createHash('sha256');
  let written = 0;
  const bound = new Transform({ transform(chunk, _encoding, done) {
    written += chunk.length;
    if (written > entry.size) return done(fault('UPDATE_BUILD_INVALID'));
    hash.update(chunk);
    done(null, chunk);
  } });
  const steps = [sliceOf(handle, start, entry.packed)];
  if (entry.method === 8) steps.push(zlib.createInflateRaw());
  try { await pipeline(...steps, bound, fs.createWriteStream(target, { flags: 'wx' })); }
  catch (error) { throw noSpace(error) || (error && error.code === 'UPDATE_BUILD_INVALID') ? error : fault('UPDATE_BUILD_INVALID'); }
  if (written !== entry.size) throw fault('UPDATE_BUILD_INVALID');
  return hash.digest('hex');
}

async function extractBuild(zipFile, outDir, commit, beforeFiles) {
  const handle = await fs.promises.open(zipFile, 'r');
  try {
    const { size: fileBytes } = await handle.stat();
    const { entries, directoryAt } = await zipEntries(handle, fileBytes);
    const slashed = entry => entry.name.replaceAll('\\', '/');
    const top = slashed(entries[0]).split('/')[0];
    const files = new Map();
    for (const entry of entries) {
      const name = slashed(entry);
      if (!name.startsWith(top + '/')) throw fault('UPDATE_BUILD_INVALID');
      const relative = name.slice(top.length + 1);
      if (relative === '' || relative.endsWith('/')) {
        if (entry.size !== 0 || (relative && !packs.safeBundlePath(relative.slice(0, -1)))) throw fault('UPDATE_BUILD_INVALID');
        continue;
      }
      if (!packs.safeBundlePath(relative) || files.has(nameKey(relative))) throw fault('UPDATE_BUILD_INVALID');
      files.set(nameKey(relative), { ...entry, relative });
    }
    if (!packs.safeBundlePath(top)) throw fault('UPDATE_BUILD_INVALID');
    const manifestEntry = files.get(nameKey(BUILD_MANIFEST));
    if (!manifestEntry || manifestEntry.relative !== BUILD_MANIFEST || manifestEntry.size > BUILD_MANIFEST_BYTES_MAX) throw fault('UPDATE_BUILD_INVALID');
    const manifestFile = path.join(outDir, BUILD_MANIFEST);
    await extractEntry(handle, manifestEntry, directoryAt, manifestFile);
    const manifestBytes = await fs.promises.readFile(manifestFile);
    let build = null;
    try { build = packs.validBuildManifest(JSON.parse(manifestBytes.toString('utf8'))); } catch { build = null; }
    if (!build || build.commitSHA !== commit || files.size !== build.files.length + 1) throw fault('UPDATE_BUILD_INVALID');
    await beforeFiles(build);
    for (const item of build.files) {
      const entry = files.get(nameKey(item.path));
      if (!entry || entry.relative !== item.path || entry.size !== item.bytes) throw fault('UPDATE_BUILD_INVALID');
      const target = path.join(outDir, ...item.path.split('/'));
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      if (await extractEntry(handle, entry, directoryAt, target) !== item.sha256) throw fault('UPDATE_BUILD_INVALID');
    }
    return { build, manifestBytes };
  } finally { await handle.close().catch(() => {}); }
}


async function walk(root, prefix = '', skip = () => false) {
  const found = [];
  const dir = prefix ? path.join(root, ...prefix.split('/')) : root;
  for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? prefix + '/' + entry.name : entry.name;
    if (skip(relative)) continue;
    const stat = await fs.promises.lstat(path.join(dir, entry.name));
    const kind = stat.isDirectory() ? 'folder' : stat.isFile() ? 'file' : 'other';
    found.push({ relative, kind, bytes: kind === 'file' ? stat.size : 0 });
    if (kind === 'folder') found.push(...await walk(root, relative, skip));
  }
  return found;
}

async function fileSha(file) {
  const opened = await openRegular(file);
  if (!opened) return null;
  try {
    const hash = crypto.createHash('sha256');
    const problem = await readInto(opened.handle, opened.size, chunk => { hash.update(chunk); });
    return problem ? null : { bytes: opened.size, sha256: hash.digest('hex') };
  } finally { await opened.handle.close().catch(() => {}); }
}

async function readBack(root, build, manifestSha256) {
  const files = (await walk(root)).filter(entry => entry.kind !== 'folder');
  const listed = [BUILD_MANIFEST, ...build.files.map(item => item.path)].sort();
  if (files.some(entry => entry.kind !== 'file') || files.map(entry => entry.relative).sort().join('\n') !== listed.join('\n')) return false;
  const manifest = await fileSha(path.join(root, BUILD_MANIFEST));
  if (!manifest || manifest.sha256 !== manifestSha256) return false;
  for (const item of build.files) {
    const found = await fileSha(path.join(root, ...item.path.split('/')));
    if (!found || found.bytes !== item.bytes || found.sha256 !== item.sha256) return false;
  }
  return true;
}

async function buildManifestOf(root) {
  const bytes = await readOnce(path.join(root, BUILD_MANIFEST), BUILD_MANIFEST_BYTES_MAX);
  if (!bytes) return null;
  try { return { build: packs.validBuildManifest(JSON.parse(bytes.toString('utf8'))), bytes }; } catch { return null; }
}

const notCarried = relative => NOT_CARRIED.some(place => nameKey(relative) === place || nameKey(relative).startsWith(place + '/'));

async function stateOf(fromRoot) {
  const own = await buildManifestOf(fromRoot);
  if (!own || !own.build) throw fault('UPDATE_INSTALLED_CHANGED');
  const listed = new Set([BUILD_MANIFEST, ...own.build.files.map(item => item.path)]);
  const listedFolders = new Set();
  for (const item of listed) {
    const segments = item.split('/');
    for (let i = 1; i < segments.length; i++) listedFolders.add(segments.slice(0, i).join('/'));
  }
  const state = [];
  for (const entry of await walk(fromRoot)) {
    if (listed.has(entry.relative) || notCarried(entry.relative)) continue;
    if (entry.kind === 'folder' && listedFolders.has(entry.relative)) continue;
    if (entry.kind === 'other') throw fault('UPDATE_STATE_UNSUPPORTED');
    state.push(entry);
  }
  return state;
}

async function copyState(source, target) {
  const opened = await openRegular(source);
  if (!opened) throw fault('UPDATE_STATE_UNSUPPORTED');
  const hash = crypto.createHash('sha256');
  let output;
  try {
    output = await fs.promises.open(target, 'wx');
    await readInto(opened.handle, Number.MAX_SAFE_INTEGER, async chunk => { hash.update(chunk); await writeAll(output, chunk); });
    await output.sync();
  } finally {
    await opened.handle.close().catch(() => {});
    if (output) await output.close().catch(() => {});
  }
  const copied = await fileSha(target);
  if (!copied || copied.sha256 !== hash.digest('hex')) throw fault('UPDATE_UNPACK_FAILED');
}

// A kept video is never written into, only replaced, so both versions can hold the same file under a name of their own:
// taking one away leaves the other. A season of them would not fit twice. ADR: docs/adr/engine-switch.md
const SHARED = /^app\/cache\/videos\/[0-9a-f]{64}\.(?:mp4|mov)$/;
const shared = entry => entry.kind === 'file' && SHARED.test(entry.relative);
async function shareState(source, target) {
  try { await fs.promises.link(source, target); return true; } catch { return false; }
}

/** Makes the kept videos of a version that isn't running names of the running version's files, and takes away those the running
 *  version no longer has: a carry by an older version's code copied them. Whatever can't be done now is left for the next time. */
async function shareVideos(running, other) {
  const dir = root => path.join(root, 'app', 'cache', 'videos'), kept = name => SHARED.test('app/cache/videos/' + name);
  const names = async root => (await fs.promises.readdir(dir(root))).filter(kept);
  const seen = file => fs.promises.lstat(file, { bigint: true });
  let ours, theirs;
  try { ours = new Set(await names(running)); theirs = await names(other); } catch { return 0; }
  let changed = 0;
  for (const name of theirs) {
    const mine = path.join(dir(running), name), file = path.join(dir(other), name), second = file + '.link';
    try {
      if (!ours.has(name)) { await fs.promises.rm(file); changed++; continue; }
      const [a, b] = [await seen(mine), await seen(file)];
      if (!a.isFile() || !b.isFile() || a.size !== b.size || (a.dev === b.dev && a.ino === b.ino)) continue;
      await fs.promises.rm(second, { force: true });
      await fs.promises.link(mine, second);
      try { await fs.promises.rename(second, file); changed++; } catch (error) { await fs.promises.rm(second, { force: true }).catch(() => {}); throw error; }
    } catch { /* in use, or a drive without second names */ }
  }
  return changed;
}

async function holdsNoFile(dir) {
  try { return (await walk(dir)).every(entry => entry.kind === 'folder'); } catch (error) { return !!error && error.code === 'ENOENT'; }
}

async function carryState(fromRoot, toRoot) {
  const state = await stateOf(fromRoot);
  const target = await buildManifestOf(toRoot);
  if (!target || !target.build) throw fault('UPDATE_RESULT_MISMATCH');
  const targetListed = new Set([BUILD_MANIFEST, ...target.build.files.map(item => item.path)].map(nameKey));
  const targetFolders = new Set();
  for (const item of targetListed) {
    const segments = item.split('/');
    for (let i = 1; i < segments.length; i++) targetFolders.add(segments.slice(0, i).join('/'));
  }
  const clashes = entry => {
    const segments = nameKey(entry.relative).split('/');
    return segments.some((_, at) => targetListed.has(segments.slice(0, at + 1).join('/'))) ||
      (entry.kind === 'file' && targetFolders.has(nameKey(entry.relative)));
  };
  if (state.some(clashes)) throw fault('UPDATE_STATE_CONFLICT');
  const switchDir = path.join(toRoot, ...SWITCH_DIR.split('/'));
  const madeSwitchDir = !(await exists(switchDir));
  await fs.promises.mkdir(switchDir, { recursive: true });
  for (const old of await fs.promises.readdir(switchDir).catch(() => [])) {
    const left = path.join(switchDir, old);
    if (old.startsWith(CARRY_PREFIX) && await holdsNoFile(path.join(left, 'out'))) await fs.promises.rm(left, { recursive: true, force: true }).catch(() => {});
  }
  const work = path.join(switchDir, CARRY_PREFIX + crypto.randomBytes(6).toString('hex'));
  const incoming = path.join(work, 'in');
  const outgoing = path.join(work, 'out');
  const at = (root, relative) => path.join(root, ...relative.split('/'));
  const topmost = list => {
    const folders = new Set(list.filter(entry => entry.kind === 'folder').map(entry => entry.relative));
    return list.filter(entry => !entry.relative.split('/').some((_, i, segments) => i > 0 && folders.has(segments.slice(0, i).join('/'))));
  };
  const moved = [], placed = [], made = [];
  let files = 0;
  try {
    for (const entry of state) {
      if (entry.kind === 'folder') { await fs.promises.mkdir(at(incoming, entry.relative), { recursive: true }); continue; }
      await fs.promises.mkdir(path.dirname(at(incoming, entry.relative)), { recursive: true });
      // A drive that knows no second name gets a copy, like everything else here.
      if (!shared(entry) || !await shareState(at(fromRoot, entry.relative), at(incoming, entry.relative))) await copyState(at(fromRoot, entry.relative), at(incoming, entry.relative));
      files++;
    }
    const old = (await walk(toRoot, '', notCarried)).filter(entry => {
      const key = nameKey(entry.relative);
      return !(targetListed.has(key) || (entry.kind === 'folder' && targetFolders.has(key)));
    });
    for (const entry of topmost(old)) {
      await fs.promises.mkdir(path.dirname(at(outgoing, entry.relative)), { recursive: true });
      await fs.promises.rename(at(toRoot, entry.relative), at(outgoing, entry.relative));
      moved.push(entry.relative);
    }
    const placedFolders = new Set();
    for (const entry of state) {
      if ([...placedFolders].some(folder => entry.relative.startsWith(folder + '/'))) continue;
      if (entry.kind === 'folder' && await exists(at(toRoot, entry.relative))) continue;
      const parent = await fs.promises.mkdir(path.dirname(at(toRoot, entry.relative)), { recursive: true });
      if (parent) made.push(parent);
      await fs.promises.rename(at(incoming, entry.relative), at(toRoot, entry.relative));
      placed.push(entry.relative);
      if (entry.kind === 'folder') placedFolders.add(entry.relative);
    }
  } catch (error) {
    let restored = true;
    const back = async (from, to) => { try { await fs.promises.rename(from, to); } catch { restored = false; } };
    for (const relative of placed.reverse()) await back(at(toRoot, relative), at(incoming, relative));
    for (const dir of made.reverse()) if (await holdsNoFile(dir)) await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    for (const relative of moved.reverse()) await back(at(outgoing, relative), at(toRoot, relative));
    if (restored) {
      await fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
      if (madeSwitchDir) await fs.promises.rmdir(switchDir).catch(() => {});
    }
    throw error;
  }
  await fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
  if (madeSwitchDir) await fs.promises.rmdir(switchDir).catch(() => {});
  return files;
}


function validInstalled(record) {
  return keysAre(record, ['format', 'formatVersion', 'version', 'commit', 'buildSha256']) && record.format === INSTALLED_FORMAT &&
    record.formatVersion === 1 && typeof record.version === 'string' && parts.VERSION.test(record.version) &&
    typeof record.commit === 'string' && COMMIT.test(record.commit) && typeof record.buildSha256 === 'string' && SHA.test(record.buildSha256);
}

async function installedRecord(root) {
  const bytes = await readOnce(path.join(root, ...INSTALLED_FILE.split('/')), INSTALLED_BYTES_MAX);
  if (!bytes) return null;
  let record;
  try { record = parseExchangeJSON(bytes); } catch { return null; }
  if (!validInstalled(record)) return null;
  const own = await buildManifestOf(root);
  return own && own.build ? { record, own: own.build.commitSHA === record.commit } : null;
}

/** A sound record of another build than the one in this folder: a build was extracted by hand over it. */
async function recordOutdated(root) {
  const found = await installedRecord(root);
  return found !== null && !found.own;
}

async function readInstalled(root) {
  const found = await installedRecord(root);
  if (!found || !found.own) return null;
  const { record } = found;
  return Object.freeze({ version: record.version, buildSha256: record.buildSha256 });
}


async function realParent(dir) {
  try { return await fs.promises.realpath(path.dirname(dir)); } catch { return null; }
}

async function checkOptions(options) {
  if (!plain(options)) throw fault('UPDATE_OPTIONS_INVALID');
  const { exchangeFolder, update, installedRoot, outDir, installed = null, freeBytes = defaultFreeBytes } = options;
  const absolute = value => typeof value === 'string' && path.isAbsolute(value) && path.resolve(value) === value;
  if (!absolute(exchangeFolder) || !absolute(installedRoot) || !absolute(outDir) || typeof freeBytes !== 'function' ||
    !plain(update) || typeof update.version !== 'string' || !parts.VERSION.test(update.version) ||
    typeof update.commit !== 'string' || !COMMIT.test(update.commit) || (update.kind !== 'full' && update.kind !== 'pack') ||
    typeof update.buildSha256 !== 'string' || !SHA.test(update.buildSha256) ||
    typeof update.manifestSha256 !== 'string' || !SHA.test(update.manifestSha256) ||
    (installed !== null && !(plain(installed) && typeof installed.version === 'string' && parts.VERSION.test(installed.version) &&
      typeof installed.buildSha256 === 'string' && SHA.test(installed.buildSha256)))) throw fault('UPDATE_OPTIONS_INVALID');
  const home = await realParent(installedRoot), beside = await realParent(outDir);
  const key = value => process.platform === 'win32' ? value.toLowerCase() : value;
  if (!home || !beside || key(home) !== key(beside) || key(path.basename(installedRoot)) === key(path.basename(outDir))) {
    throw fault('UPDATE_OPTIONS_INVALID');
  }
  return { exchangeFolder, update, installedRoot, outDir, installed, freeBytes, parent: beside };
}

async function defaultFreeBytes(dir) {
  const stat = await fs.promises.statfs(dir);
  return Number(stat.bavail) * Number(stat.bsize);
}

async function needSpace(context, bytes) {
  let free;
  try { free = await context.freeBytes(context.parent); } catch { free = NaN; }
  if (!(Number.isFinite(free) && free >= bytes + SPACE_MARGIN)) throw fault('UPDATE_NO_SPACE');
}

async function isFolder(dir) {
  try { return (await fs.promises.lstat(dir)).isDirectory(); } catch { return false; }
}

async function exists(file) {
  try { await fs.promises.lstat(file); return true; } catch (error) { return !(error && error.code === 'ENOENT'); }
}

async function unpackBeside(options) {
  const context = await checkOptions(options);
  const { update, installedRoot, outDir } = context;
  if (await exists(outDir)) return Object.freeze({ code: 'UPDATE_OUTPUT_EXISTS' });
  const staging = path.join(context.parent, '.' + path.basename(outDir) + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.unpacking');
  let made = false;
  try {
    const versionDir = path.join(context.exchangeFolder, UPDATES_FOLDER, update.version);
    if (!await isFolder(path.join(context.exchangeFolder, UPDATES_FOLDER)) || !await isFolder(versionDir)) throw fault('UPDATE_MANIFEST_INVALID');
    const manifestBytes = await readOnce(path.join(versionDir, parts.MANIFEST_NAME), parts.MANIFEST_BYTES_MAX);
    if (!manifestBytes) throw fault('UPDATE_MANIFEST_INVALID');
    if (sha256(manifestBytes) !== update.manifestSha256) throw fault('UPDATE_MANIFEST_CHANGED');
    let manifest;
    try { manifest = parts.validManifest(parseExchangeJSON(manifestBytes)); } catch { throw fault('UPDATE_MANIFEST_INVALID'); }
    if (manifest.version !== update.version || manifest.commit !== update.commit || manifest.build.sha256 !== update.buildSha256) {
      throw fault('UPDATE_NOTE_MISMATCH');
    }
    const stateBytes = (await stateOf(installedRoot)).reduce((sum, entry) => sum + entry.bytes, 0);
    await fs.promises.mkdir(staging);
    made = true;
    const buildDir = path.join(staging, 'build');
    let build, buildManifestSha256;
    if (update.kind === 'full') {
      await needSpace(context, manifest.build.bytes + stateBytes);
      const zipFile = path.join(staging, 'build.zip');
      await joinChecked(versionDir, manifest, zipFile);
      await fs.promises.mkdir(buildDir);
      const extracted = await extractBuild(zipFile, buildDir, update.commit,
        listed => needSpace(context, listed.files.reduce((sum, item) => sum + item.bytes, 0) + stateBytes));
      build = extracted.build;
      buildManifestSha256 = sha256(extracted.manifestBytes);
      await fs.promises.rm(zipFile, { force: true });
    } else {
      const pack = manifest.pack;
      if (!pack || update.appliesTo !== pack.appliesTo) throw fault('UPDATE_NOTE_MISMATCH');
      const installed = context.installed;
      if (!installed || installed.version !== pack.appliesTo || installed.buildSha256 !== pack.appliesToBuildSha256) throw fault('UPDATE_PACK_NOT_FOR_THIS');
      const opened = await openRegular(path.join(versionDir, pack.name));
      if (!opened) throw fault('UPDATE_PACK_MISSING');
      const packFile = path.join(staging, 'pack.zip');
      try {
        if (opened.size !== pack.bytes) throw fault('UPDATE_PACK_MISMATCH');
        await needSpace(context, pack.bytes + (await installedBytes(installedRoot)) + stateBytes);
        const hash = crypto.createHash('sha256');
        const output = await fs.promises.open(packFile, 'wx');
        try {
          const problem = await readInto(opened.handle, pack.bytes, async chunk => { hash.update(chunk); await writeAll(output, chunk); });
          if (problem || hash.digest('hex') !== pack.sha256) throw fault('UPDATE_PACK_MISMATCH');
          await output.sync();
        } finally { await output.close().catch(() => {}); }
      } finally { await opened.handle.close().catch(() => {}); }
      try { packs.applyPack(packFile, installedRoot, buildDir); }
      catch (error) {
        const code = error && error.code;
        if (code === 'RELEASE_PACK_WRONG_BUILD' || code === 'RELEASE_PACK_OLD_BUILD_CHANGED') throw fault('UPDATE_INSTALLED_CHANGED');
        if (code === 'RELEASE_PACK_INVALID' || code === 'RELEASE_PACK_RESULT_MISMATCH') throw fault('UPDATE_PACK_INVALID');
        throw fault('UPDATE_UNPACK_FAILED');
      }
      await fs.promises.rm(packFile, { force: true });
      const own = await buildManifestOf(buildDir);
      if (!own || !own.build || own.build.commitSHA !== update.commit) throw fault('UPDATE_PACK_INVALID');
      build = own.build;
      buildManifestSha256 = sha256(own.bytes);
    }
    if (options.afterUnpack) await options.afterUnpack(buildDir);
    if (!await readBack(buildDir, build, buildManifestSha256)) throw fault('UPDATE_RESULT_MISMATCH');
    const stateFiles = await carryState(installedRoot, buildDir);
    const record = { format: INSTALLED_FORMAT, formatVersion: 1, version: update.version, commit: update.commit, buildSha256: update.buildSha256 };
    await fs.promises.mkdir(path.dirname(path.join(buildDir, ...INSTALLED_FILE.split('/'))), { recursive: true });
    await fs.promises.writeFile(path.join(buildDir, ...INSTALLED_FILE.split('/')), JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
    if (await exists(outDir)) throw fault('UPDATE_OUTPUT_EXISTS');
    await fs.promises.rename(buildDir, outDir);
    return Object.freeze({ code: 'UPDATE_UNPACKED', version: update.version, kind: update.kind, files: build.files.length, stateFiles });
  } catch (error) {
    if (noSpace(error)) return Object.freeze({ code: 'UPDATE_NO_SPACE' });
    return Object.freeze({ code: error && CODES.includes(error.code) ? error.code : 'UPDATE_UNPACK_FAILED' });
  } finally {
    if (made) await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

async function installedBytes(root) {
  const own = await buildManifestOf(root);
  if (!own || !own.build) throw fault('UPDATE_INSTALLED_CHANGED');
  return own.build.files.reduce((sum, item) => sum + item.bytes, own.bytes.length);
}

module.exports = { CODES, INSTALLED_FILE, INSTALLED_FORMAT, NOT_CARRIED, SWITCH_DIR, SPACE_MARGIN, unpackBeside, carryState, shareVideos, readInstalled, recordOutdated, validInstalled,
  openRegular, readOnce, readAt, zipEntries, dataStart, fileSha, buildManifestOf, exists };
