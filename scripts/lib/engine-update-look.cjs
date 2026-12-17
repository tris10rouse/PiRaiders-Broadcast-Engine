'use strict';
// ADR: docs/adr/engine-look.md
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const parts = require('./release-parts.cjs');
const checkModule = require('./engine-update-check.cjs');
const unpackModule = require('./engine-update-unpack.cjs');
const switchModule = require('./engine-update-switch.cjs');
const timing = require('./engine-update-timing.cjs');

const LOOK_MS = 60 * 1000;
const PREFIX = 'PiRaiders-Engine-';
const FILES_MAX = 256;
const CODES = Object.freeze(['UPDATE_RESTARTING', 'UPDATE_WAIT_WENT_BACK', 'UPDATE_LOOK_FAILED', 'UPDATE_RESTART_FAILED',
  'UPDATE_LOOK_CLOSED', 'UPDATE_NOT_LOOKED']);
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/;

function fault(code) { return Object.assign(Error(code), { code }); }
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const codeOf = (error, fallback) => (error && typeof error.code === 'string' && CODE.test(error.code) ? error.code : fallback);
const absolute = value => typeof value === 'string' && path.isAbsolute(value) && path.resolve(value) === value && path.dirname(value) !== value;

async function lstatOrNull(file) {
  try { return await fs.promises.lstat(file); } catch { return null; }
}

async function folderSignature(exchangeFolder) {
  const root = path.join(exchangeFolder, checkModule.UPDATES_FOLDER);
  const top = await lstatOrNull(root);
  if (!top || !top.isDirectory()) return 'none';
  const lines = [];
  let entries;
  try { entries = await fs.promises.readdir(root, { withFileTypes: true }); } catch { return null; }
  const versions = entries.filter(entry => parts.VERSION.test(entry.name)).map(entry => entry.name)
    .sort((a, b) => checkModule.compareVersions(b, a)).slice(0, checkModule.FOLDERS_MAX);
  for (const version of versions) {
    const dir = path.join(root, version);
    const stat = await lstatOrNull(dir);
    lines.push([version, stat ? stat.isDirectory() : 'gone', stat ? stat.mtimeMs : 0].join(':'));
    if (!stat || !stat.isDirectory()) continue;
    let files;
    try { files = await fs.promises.readdir(dir); } catch { return null; }
    if (files.length > FILES_MAX) return null;
    for (const name of files.sort()) {
      const file = await lstatOrNull(path.join(dir, name));
      lines.push([version, name, file ? file.isFile() : 'gone', file ? file.size : 0, file ? file.mtimeMs : 0, file ? file.ino : 0].join(':'));
    }
  }
  return lines.join('\n');
}

async function installedAt(root) {
  const stat = await lstatOrNull(path.join(root, ...unpackModule.INSTALLED_FILE.split('/')));
  return stat && stat.isFile() ? Math.floor(stat.mtimeMs) : null;
}

function createUpdateLook(options = {}) {
  const { home, root, context, timingInput, restart, courier = null, now = () => Date.now(), everyMs = LOOK_MS, log = () => {},
    setTimer = setTimeout, clearTimer = clearTimeout, check = checkModule.checkEngineUpdates, unpack = unpackModule,
    switching = switchModule } = options;
  if (!absolute(home) || !absolute(root) || typeof context !== 'function' || typeof timingInput !== 'function' ||
    typeof restart !== 'function' || (courier !== null && !(plain(courier) && typeof courier.close === 'function')) || typeof now !== 'function' || !Number.isSafeInteger(everyMs) || everyMs < 1000 ||
    typeof log !== 'function' || typeof setTimer !== 'function' || typeof clearTimer !== 'function' || typeof check !== 'function') {
    throw fault('UPDATE_OPTIONS_INVALID');
  }
  if (path.dirname(root) !== path.dirname(home) && root !== home) throw fault('UPDATE_OPTIONS_INVALID');
  let closed = false, restarting = false, timer = null, queue = Promise.resolve(), cache = null, lastCode = null;
  let state = Object.freeze({ code: 'UPDATE_NOT_LOOKED', installed: null, offered: null, mode: null, at: null, refused: Object.freeze([]), wentBack: null });

  const say = code => { if (code !== lastCode) { lastCode = code; try { log(code); } catch { lastCode = null; } } };
  function keep(code, more = {}) {
    state = Object.freeze({ ...state, ...more, code, at: new Date(now()).toISOString() });
    say(code);
    return state;
  }

  async function gather(extra) {
    let input;
    try { input = await timingInput(); } catch { input = null; }
    const nowMs = now();
    return { utcOffsetMinutes: Number.isFinite(nowMs) ? -new Date(nowMs).getTimezoneOffset() : NaN, ...(plain(input) ? input : {}), nowMs, ...extra };
  }

  async function offer(installed) {
    const pairing = await context();
    if (!plain(pairing)) throw fault('UPDATE_NOT_PAIRED');
    const { exchangeFolder, installationId, key } = pairing;
    const signature = typeof exchangeFolder === 'string' && path.isAbsolute(exchangeFolder) ? await folderSignature(exchangeFolder) : null;
    const tag = crypto.createHash('sha256').update([signature, installationId, key && key.keyId, key && Buffer.isBuffer(key.secret) ? key.secret.toString('hex') : null,
      installed && installed.version, installed && installed.buildSha256].join('|')).digest('hex');
    if (cache && signature !== null && cache.tag === tag) return { answer: cache.answer, exchangeFolder };
    const answer = await check({ exchangeFolder, installationId, key: key || null, installed });
    cache = signature === null ? null : { tag, answer };
    return { answer, exchangeFolder };
  }

  async function once({ asked = false, confirmed = false } = {}) {
    if (closed) return restarting ? state : keep('UPDATE_LOOK_CLOSED');
    const installed = await unpack.readInstalled(root).catch(() => null);
    const base = { installed: installed ? installed.version : null };
    let found;
    try { found = await offer(installed); } catch (error) { return keep(codeOf(error, 'UPDATE_LOOK_FAILED'), { ...base, offered: null }); }
    const { answer, exchangeFolder } = found;
    const refused = Object.freeze((answer.refused || []).map(item => Object.freeze({ version: item.version, code: item.code })));
    if (answer.code !== 'UPDATE_READY') return keep(answer.code, { ...base, offered: null, refused });
    const update = answer.update;
    const seen = { ...base, offered: update.version, mode: update.mode, refused };
    let record;
    try { record = await switching.readRecord(home); } catch (error) { return keep(codeOf(error, 'SWITCH_RECORD_INVALID'), seen); }
    const wentBack = record ? record.wentBack : null;
    seen.wentBack = wentBack ? Object.freeze({ ...wentBack }) : null;
    if (record && record.state !== 'settled') return keep('SWITCH_BUSY', seen);
    if (wentBack && wentBack.from === update.version && !asked) return keep('UPDATE_WAIT_WENT_BACK', seen);
    const extra = { mode: update.mode, now: asked === true, confirmed: confirmed === true, lastInstallMs: await installedAt(root) };
    const decision = timing.decideInstall(await gather(extra));
    if (decision.action !== 'install') return keep(decision.code, seen);
    if (closed) return keep('UPDATE_LOOK_CLOSED', seen);
    try {
      const cleaned = await switching.removeOld({ home });
      if (cleaned.code !== 'SWITCH_CLEANED') return keep(cleaned.code, seen);
    } catch (error) { return keep(codeOf(error, 'UPDATE_LOOK_FAILED'), seen); }
    const name = PREFIX + update.version;
    const outDir = path.join(path.dirname(home), name);
    let unpacked;
    try { unpacked = await unpack.unpackBeside({ exchangeFolder, update, installedRoot: root, outDir, installed }); }
    catch (error) { return keep(codeOf(error, 'UPDATE_UNPACK_FAILED'), seen); }
    if (unpacked.code !== 'UPDATE_UNPACKED') return keep(unpacked.code, seen);
    let asking;
    try {
      asking = closed ? { code: 'UPDATE_LOOK_CLOSED' } : await switching.requestSwitch({ home, to: name, timing: await gather(extra) });
    } catch (error) { asking = { code: codeOf(error, 'UPDATE_LOOK_FAILED') }; }
    if (asking.code !== 'SWITCH_REQUESTED') {
      await fs.promises.rm(outDir, { recursive: true, force: true }).catch(() => {});
      return keep(asking.code, seen);
    }
    closed = true;
    restarting = true;
    if (timer !== null) { clearTimer(timer); timer = null; }
    keep('UPDATE_RESTARTING', seen);
    try {
      if (courier) await courier.close();
      await restart();
    } catch { return keep('UPDATE_RESTART_FAILED', seen); }
    return state;
  }

  function schedule() {
    if (closed) return;
    timer = setTimer(() => { timer = null; void look(); }, everyMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function look(request = {}) {
    const run = queue.then(() => once(plain(request) ? request : {})).catch(() => keep('UPDATE_LOOK_FAILED'));
    queue = run.then(() => {}, () => {});
    return run.finally(() => { if (timer === null) schedule(); });
  }

  return Object.freeze({
    start: () => look(),
    look,
    status: () => state,
    close() { closed = true; if (timer !== null) { clearTimer(timer); timer = null; } return queue; },
  });
}

module.exports = { createUpdateLook, folderSignature, CODES, LOOK_MS, PREFIX };
