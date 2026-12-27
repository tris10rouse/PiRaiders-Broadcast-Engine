'use strict';
// The graphics kept on this PC: each checked package unpacked in a folder of its own, named by the SHA-256 of its
// zip. A folder is put in place only when every check passed, and never changes after. ADR: docs/adr/graphics.md
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readGraphicPackage, bad, refusal } = require('./graphics-package.cjs');

const SHA = /^[0-9a-f]{64}$/, RECORD = 'graphic.json', FILES = 'files', FORMAT = 1;
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const tagOf = graphic => graphic.id + '-v' + graphic.version;
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }

function createGraphicsStore({ root }) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw Object.assign(Error('GRAPHICS_STORE_INVALID'), { code: 'GRAPHICS_STORE_INVALID' });
  const known = new Map();   // sha256 -> the graphic, once its folder was verified in this run
  let chain = Promise.resolve();
  const place = name => path.join(root, name);

  // The folder's own record, or null when any file of it is missing or not what was unpacked.
  async function verify(sha) {
    try {
      const record = JSON.parse(await fs.readFile(path.join(place(sha), RECORD), 'utf8'));
      if (record.format !== FORMAT || record.sha256 !== sha) return null;
      for (const file of record.graphic.files) {
        const full = path.join(place(sha), FILES, ...file.path.split('/')), stat = await fs.lstat(full);
        if (!stat.isFile() || stat.size !== file.bytes || sha256(await fs.readFile(full)) !== file.sha256) return null;
      }
      return freeze({ ...record.graphic, sha256: sha, folder: path.join(place(sha), FILES) });
    } catch { return null; }
  }
  async function find(sha) {
    if (!SHA.test(sha)) return null;
    if (known.has(sha)) return known.get(sha);
    const graphic = await verify(sha);
    if (graphic) known.set(sha, graphic);
    return graphic;
  }
  async function list() {
    let names; try { names = (await fs.readdir(root)).filter(name => SHA.test(name)).sort(); } catch (error) { if (error?.code === 'ENOENT') return []; throw error; }
    const all = []; for (const name of names) { const graphic = await find(name); if (graphic) all.push(graphic); }
    return all;
  }
  // The renderer registers a graphic by id and version, once per page: other bytes under the same two are refused.
  // `replace`: true, or which of the others may give way (by SHA-256).
  async function conflict(graphic, sha, replace) { return (await list()).some(other => other.sha256 !== sha && tagOf(other) === tagOf(graphic) && !mayGo(replace, other.sha256)); }
  const mayGo = (replace, sha) => (typeof replace === 'function' ? replace(sha) : replace);

  // Out of its place first: what can't be deleted now is then cleared as half made (tidy). A folder in use stays whole.
  async function drop(name) {
    const temp = place('.new-' + crypto.randomBytes(8).toString('hex'));
    try { await fs.rename(place(name), temp); } catch { return false; }
    known.delete(name); await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    return true;
  }
  /** Only for what he cleared out himself. Answers whether it went. */
  function remove(sha) {
    const work = chain.then(() => SHA.test(sha) && drop(sha));
    chain = work.catch(() => {});
    return work;
  }
  // Only for a store whose owner says so: the others of its id and version go, once the new one is whole and in place.
  async function replaceOthers(graphic, sha, replace = true) {
    for (const other of await list()) if (other.sha256 !== sha && tagOf(other) === tagOf(graphic) && mayGo(replace, other.sha256)) await drop(other.sha256);
  }

  async function unpack(sha, bytes, active, replace) {
    if (!SHA.test(sha) || sha256(bytes) !== sha) throw bad('checksums_mismatch');
    const before = await find(sha); if (before) return before;
    const temp = place('.new-' + crypto.randomBytes(8).toString('hex'));
    try {
      await fs.mkdir(path.join(temp, FILES), { recursive: true });
      const graphic = await readGraphicPackage(bytes, { active, save: async (name, data) => {
        const full = path.join(temp, FILES, ...name.split('/'));
        await fs.mkdir(path.dirname(full), { recursive: true });
        await fs.writeFile(full, data, { flag: 'wx' });
      } });
      if (await conflict(graphic, sha, replace)) throw bad('version_conflict');
      await fs.writeFile(path.join(temp, RECORD), JSON.stringify({ format: FORMAT, sha256: sha, graphic }), { flag: 'wx' });
      active();
      // Only a folder that failed `verify` can still be here.
      await fs.rm(place(sha), { recursive: true, force: true });
      await fs.rename(temp, place(sha));
      if (replace) await replaceOthers(graphic, sha, replace);
    } catch (error) { await fs.rm(temp, { recursive: true, force: true }).catch(() => {}); throw error; }
    return find(sha);
  }
  // One at a time: a second package of the same id and version must see the first.
  function put(sha, bytes, { active = () => {}, replace = false } = {}) {
    const work = chain.then(() => unpack(sha, bytes, active, replace));
    chain = work.catch(() => {});
    return work;
  }
  // Another store's graphic in place of any other of its id and version, each file checked again on the way. It keeps that folder's time: which copy is newer stays known.
  function copy(graphic, { active = () => {} } = {}) {
    const work = chain.then(async () => {
      const { sha256: sha, folder, ...record } = graphic, before = await find(sha); if (before) return before;
      const temp = place('.new-' + crypto.randomBytes(8).toString('hex'));
      try {
        for (const file of record.files) {
          active();
          const data = await fs.readFile(path.join(folder, ...file.path.split('/'))), full = path.join(temp, FILES, ...file.path.split('/'));
          if (sha256(data) !== file.sha256) throw bad('checksums_mismatch');
          await fs.mkdir(path.dirname(full), { recursive: true }); await fs.writeFile(full, data, { flag: 'wx' });
        }
        await fs.writeFile(path.join(temp, RECORD), JSON.stringify({ format: FORMAT, sha256: sha, graphic: record }), { flag: 'wx' });
        active();
        await fs.rm(place(sha), { recursive: true, force: true });
        const at = (await fs.stat(path.join(folder, '..', RECORD))).mtime; await fs.utimes(path.join(temp, RECORD), at, at);
        await fs.rename(temp, place(sha));
        await replaceOthers(graphic, sha);
      } catch (error) { await fs.rm(temp, { recursive: true, force: true }).catch(() => {}); throw error; }
      return find(sha);
    });
    chain = work.catch(() => {});
    return work;
  }
  // Since when a graphic is kept, in milliseconds.
  const since = async graphic => (await fs.stat(path.join(graphic.folder, '..', RECORD))).mtimeMs;
  // What an earlier run left half made goes, and those of `gone` (SHA-256). Every other graphic stays.
  function tidy(gone = new Set()) {
    const work = chain.then(async () => {
      let names; try { names = await fs.readdir(root); } catch { return; }
      for (const name of names) if (name.startsWith('.new-')) await fs.rm(place(name), { recursive: true, force: true }).catch(() => {}); else if (gone.has(name)) await drop(name);
    });
    chain = work.catch(() => {});
    return work;
  }
  // Removes what is not in `keep`, and what an earlier run left half made.
  function prune(keep) {
    const work = chain.then(async () => {
      let names; try { names = await fs.readdir(root); } catch { return; }
      for (const name of names) if (name.startsWith('.new-') || (SHA.test(name) && !keep.has(name))) { known.delete(name); await fs.rm(place(name), { recursive: true, force: true }).catch(() => {}); }
    });
    chain = work.catch(() => {});
    return work;
  }
  return Object.freeze({ root, find, list, put, copy, since, tidy, prune, remove });
}

// The package's own preview picture, or null.
async function previewOf(graphic) {
  const file = graphic.files.find(value => value.path === graphic.preview); if (!file) return null;
  const bytes = await fs.readFile(path.join(graphic.folder, ...file.path.split('/')));
  return sha256(bytes) === file.sha256 ? { bytes, name: file.path } : null;
}

module.exports = { createGraphicsStore, previewOf, refusal, tagOf };
