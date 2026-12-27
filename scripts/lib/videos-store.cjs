'use strict';
// The videos kept on this PC: each file under the SHA-256 it was checked against, with a record of what it says about itself.
// A video this PC can't play keeps only its record, so it is not copied again to be refused again. ADR: docs/adr/videos.md
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { describeVideoFile } = require('./video-file.cjs');

const SHA = /^[0-9a-f]{64}$/, TYPES = ['mp4', 'mov'], RECORD = /^([0-9a-f]{64})\.json$/, LONE = /^([0-9a-f]{64})\.(mp4|mov)$/, HALF = /^\.new-[0-9a-f]{16}$/;
// A new number here has every video looked at again, also one an older Engine refused.
const FORMAT = 1, PIECE = 4 * 1024 * 1024, STALL_MS = 120000, ROOM = 1024 * 1024 * 1024;
function fault(code) { return Object.assign(Error(code), { code }); }
const same = (a, b) => ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(key => a[key] === b[key]);

// The file `relative` names under `root`, with no link anywhere below it.
async function openSource(root, relative) {
  let at = path.resolve(root);
  for (const name of relative.split('/')) { at = path.join(at, name); if ((await fs.lstat(at)).isSymbolicLink()) throw fault('VIDEO_SOURCE_UNSAFE'); }
  const real = await fs.realpath(at), inside = path.relative(await fs.realpath(root), real);
  if (!inside || path.isAbsolute(inside) || inside.split(path.sep)[0] === '..') throw fault('VIDEO_SOURCE_UNSAFE');
  const handle = await fs.open(at, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try { const stat = await handle.stat({ bigint: true }); if (!stat.isFile()) throw fault('VIDEO_SOURCE_UNSAFE'); return { handle, stat }; }
  catch (error) { await handle.close(); throw error; }
}

function createVideosStore({ root, stallMs = STALL_MS, freeSpace = async dir => { const { bavail, bsize } = await fs.statfs(dir); return bavail * bsize; } }) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw fault('VIDEOS_STORE_INVALID');
  const place = name => path.join(root, name);
  // A read of the exchange folder can hang for as long as Drive likes: then this copy is given up, and the next one tries again.
  function inTime(work) {
    let timer; const late = new Promise((_, reject) => { timer = setTimeout(() => reject(fault('VIDEO_SOURCE_STALLED')), stallMs); });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
  }
  async function digest(file, active, kind = 'sha256') {
    const handle = await fs.open(file, 'r'), hash = crypto.createHash(kind), piece = Buffer.allocUnsafe(PIECE);
    try { for (let at = 0; ;) { active(); const { bytesRead } = await handle.read(piece, 0, PIECE, at); if (!bytesRead) return hash.digest('hex'); hash.update(piece.subarray(0, bytesRead)); at += bytesRead; } }
    finally { await handle.close(); }
  }
  async function keep(sha, record) {
    const temp = place('.new-' + crypto.randomBytes(8).toString('hex'));
    try { await fs.writeFile(temp, JSON.stringify({ format: FORMAT, sha256: sha, ...record }), { flag: 'wx' }); await fs.rename(temp, place(sha + '.json')); }
    catch (error) { await fs.rm(temp, { force: true }).catch(() => {}); throw error; }
  }
  const shape = (sha, { type, byteLength, video }) => Object.freeze({ sha256: sha, type, byteLength, ...video, file: place(sha + '.' + type) });
  async function look(sha, type, byteLength) {
    const file = place(sha + '.' + type), { mtimeMs } = await fs.stat(file);
    let record; try { record = { type, byteLength, mtimeMs, video: await describeVideoFile(file) }; } catch (error) { if (!error.refused) throw error; record = { type, byteLength, refused: error.code }; }
    await keep(sha, record);
    if (record.refused) { await fs.rm(file, { force: true }); throw fault(record.refused); }
    return shape(sha, record);
  }

  /** What is here: [sha256, { video } or { refused }]. A file that is not as it was left is read whole again, or goes. One
   *  that can't be read just now is left out, so it is copied again if a game needs it, and looked at again at the next start. */
  async function list() {
    let names; try { names = await fs.readdir(root); } catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
    const all = [], records = new Set(names.filter(name => RECORD.test(name)));
    for (const name of names.sort()) {
      const sha = RECORD.exec(name)?.[1]; if (!sha) continue;
      try {
        const record = JSON.parse(await fs.readFile(place(name), 'utf8'));
        if (record.sha256 !== sha || !TYPES.includes(record.type)) throw fault('VIDEO_RECORD_INVALID');
        if (record.refused) { if (record.format === FORMAT) all.push([sha, { refused: record.refused }]); continue; }
        const file = place(sha + '.' + record.type), stat = await fs.lstat(file);
        if (!stat.isFile() || stat.size !== record.byteLength) throw fault('VIDEO_CHANGED');
        if (record.format === FORMAT && stat.mtimeMs === record.mtimeMs) { all.push([sha, { video: shape(sha, record) }]); continue; }
        if (await digest(file, () => {}) !== sha) throw fault('VIDEO_CHANGED');
        try { all.push([sha, { video: await look(sha, record.type, record.byteLength) }]); } catch (error) { if (/^VIDEO_/.test(error?.code)) all.push([sha, { refused: error.code }]); }
      } catch { records.delete(name); await fs.rm(place(name), { force: true }).catch(() => {}); }
    }
    // A video without its record (a power cut between the two, or one that couldn't be read at an earlier start) stays too.
    for (const name of names) {
      const [, sha, type] = LONE.exec(name) || []; if (!sha || records.has(sha + '.json')) continue;
      try {
        if (await digest(place(name), () => {}) !== sha) { await fs.rm(place(name), { force: true }); continue; }
        all.push([sha, { video: await look(sha, type, (await fs.stat(place(name))).size) }]);
      } catch (error) { if (/^VIDEO_/.test(error?.code)) all.push([sha, { refused: error.code }]); }
    }
    return all;
  }

  /** Copies one file in. `active()` throws when it must stop. Answers the video, or throws why it can't play (VIDEO_…). */
  async function put({ from, relative, sha256: sha, type, byteLength }, { active = () => {} } = {}) {
    if (!SHA.test(sha) || !TYPES.includes(type)) throw fault('VIDEO_SOURCE_UNSAFE');
    await fs.mkdir(root, { recursive: true });
    const source = await inTime(openSource(from, relative)), temp = place('.new-' + crypto.randomBytes(8).toString('hex'));
    let out = null;
    try {
      if (source.stat.size !== BigInt(byteLength)) throw fault('VIDEO_ARRIVING');
      if (await freeSpace(root) < byteLength + ROOM) throw fault('VIDEO_NO_ROOM');
      out = await fs.open(temp, 'wx');
      const hash = crypto.createHash('sha256'); let at = 0;
      for (;;) {
        // A piece of its own each time: a read that was given up may still write into its piece.
        active(); const piece = Buffer.allocUnsafe(PIECE), { bytesRead } = await inTime(source.handle.read(piece, 0, PIECE, at)); if (!bytesRead) break;
        at += bytesRead; if (at > byteLength) throw fault('VIDEO_ARRIVING');
        hash.update(piece.subarray(0, bytesRead)); await out.writeFile(piece.subarray(0, bytesRead));
      }
      if (at !== byteLength || !same(await inTime(source.handle.stat({ bigint: true })), source.stat) || hash.digest('hex') !== sha) throw fault('VIDEO_ARRIVING');
      await out.sync(); await out.close(); out = null; active();
      await fs.rename(temp, place(sha + '.' + type));
    } catch (error) { await out?.close().catch(() => {}); await fs.rm(temp, { force: true }).catch(() => {}); throw error?.code === 'ENOSPC' ? fault('VIDEO_NO_ROOM') : error; }
    finally { void source.handle.close().catch(() => {}); }
    return look(sha, type, byteLength);
  }
  /** What an earlier run left half made goes, and the records of refused videos in `gone`. A video stays. */
  async function tidy(gone) {
    let names; try { names = await fs.readdir(root); } catch { return; }
    for (const name of names) if (HALF.test(name) || (RECORD.test(name) && gone.has(name.slice(0, 64)))) await fs.rm(place(name), { force: true }).catch(() => {});
  }
  /** The MD5 of a video here, which is what a mark in the Scheduler names. Read once and kept in its record. */
  async function md5Of(sha, { active = () => {} } = {}) {
    const record = JSON.parse(await fs.readFile(place(sha + '.json'), 'utf8'));
    if (/^[0-9a-f]{32}$/.test(record.md5 || '')) return record.md5;
    const md5 = await digest(place(sha + '.' + record.type), active, 'md5'), { format, sha256, ...rest } = record;
    if (format === FORMAT && sha256 === sha) await keep(sha, { ...rest, md5 }).catch(() => {});
    return md5;
  }
  /** Only for what he cleared out himself. A video that is open stays whole, and this throws. */
  async function remove(sha) {
    if (!SHA.test(sha)) throw fault('VIDEO_SOURCE_UNSAFE');
    for (const type of TYPES) await fs.rm(place(sha + '.' + type), { force: true });
    await fs.rm(place(sha + '.json'), { force: true }).catch(() => {});
  }
  return Object.freeze({ root, list, put, tidy, md5Of, remove });
}
module.exports = { createVideosStore };
