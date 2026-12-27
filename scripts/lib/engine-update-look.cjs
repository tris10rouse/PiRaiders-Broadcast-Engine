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
const { recordInstalled } = require('./engine-update-record.cjs');
const { PREFIX, SLOTS } = require('./windows-firewall.cjs');

const LOOK_MS = 60 * 1000;
const SOON_MS = 5 * 1000;
const SOON_MAX = 24;
const RETRY_MS = 5 * 60 * 1000;
const RETRY_MAX_MS = 6 * 60 * 60 * 1000;
const FILES_MAX = 256;
const BUILD_MANIFEST_BYTES_MAX = 16 * 1024 * 1024;
const COMMIT = /^[0-9a-f]{40}$/;
const CODES = Object.freeze(['UPDATE_RESTARTING', 'UPDATE_WAIT_WENT_BACK', 'UPDATE_LOOK_FAILED', 'UPDATE_RESTART_FAILED',
  'UPDATE_LOOK_CLOSED', 'UPDATE_NOT_LOOKED', 'UPDATE_INSTALLED_UNREADABLE', 'UPDATE_WAIT_RETRY', 'UPDATE_QUIET_PASSED',
  'UPDATE_GOING_BACK', 'UPDATE_OWN_VERSION_UNKNOWN']);
const CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const UNSURE = Object.freeze(['UPDATE_NOTE_MISSING', 'UPDATE_NOTE_INVALID', 'UPDATE_MANIFEST_INVALID', 'UPDATE_PART_MISSING',
  'UPDATE_PACK_MISSING', 'UPDATE_FOLDER_UNREADABLE']);
const BLANK = Object.freeze({ installed: null, offered: null, mode: null, refused: Object.freeze([]), wentBack: null, failed: null });

function fault(code) { return Object.assign(Error(code), { code }); }
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const codeOf = (error, fallback) => (error && typeof error.code === 'string' && CODE.test(error.code) ? error.code : fallback);
const absolute = value => typeof value === 'string' && path.isAbsolute(value) && path.resolve(value) === value && path.dirname(value) !== value;

const noFolder = pairing => !plain(pairing) || typeof pairing.exchangeFolder !== 'string';
const keepable = answer => answer.code === 'UPDATE_READY' || answer.code === 'UPDATE_NONE';
const unsureOf = answer => (answer.refused || []).filter(item => UNSURE.includes(item.code)).map(item => item.version);
const sameName = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

function merged(kept, again) {
  const codes = new Map((again.refused || []).map(item => [item.version, item.code]));
  const own = again.own === undefined ? {} : { own: again.own };
  const fresh = item => Object.freeze({ version: item.version, code: codes.has(item.version) ? codes.get(item.version) : item.code });
  if (again.code === 'UPDATE_READY') {
    const newer = (kept.refused || []).filter(item => checkModule.compareVersions(item.version, again.update.version) > 0).map(fresh);
    return Object.freeze({ ...kept, ...own, code: 'UPDATE_READY', update: again.update, refused: Object.freeze(newer) });
  }
  return Object.freeze({ ...kept, ...own, refused: Object.freeze((kept.refused || []).map(fresh)) });
}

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

async function freeFolder(home, version, record) {
  for (const name of SLOTS) {
    if ([path.basename(home), record && record.current].some(taken => sameName(name, taken))) continue;
    try { await fs.promises.lstat(path.join(path.dirname(home), name)); } catch (error) { if (error && error.code === 'ENOENT') return name; }
  }
  return PREFIX + version;
}

async function installedAt(root) {
  const stat = await lstatOrNull(path.join(root, ...unpackModule.INSTALLED_FILE.split('/')));
  return stat && stat.isFile() ? Math.floor(stat.mtimeMs) : null;
}

async function buildCommitOf(root) {
  try {
    const file = path.join(root, 'BUILD-MANIFEST.json');
    const stat = await fs.promises.lstat(file);
    if (!stat.isFile() || stat.size > BUILD_MANIFEST_BYTES_MAX) return null;
    const commit = JSON.parse(await fs.promises.readFile(file, 'utf8')).commitSHA;
    return typeof commit === 'string' && COMMIT.test(commit) ? commit : null;
  } catch { return null; }
}

async function installedOf(root, unpack) {
  try { await fs.promises.lstat(path.join(root, ...unpackModule.INSTALLED_FILE.split('/'))); } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw fault('UPDATE_INSTALLED_UNREADABLE');
  }
  let installed;
  try { installed = await unpack.readInstalled(root); } catch { installed = null; }
  if (!installed && await unpackModule.recordOutdated(root).catch(() => false)) return null;
  if (!installed) throw fault('UPDATE_INSTALLED_UNREADABLE');
  return installed;
}

function createUpdateLook(options = {}) {
  const { home, root, context, timingInput, restart, courier = null, now = () => Date.now(), everyMs = LOOK_MS, log = () => {},
    setTimer = setTimeout, clearTimer = clearTimeout, check = checkModule.checkEngineUpdates, unpack = unpackModule,
    switching = switchModule, told = checkModule.noteMode, record: recordOwn = recordInstalled } = options;
  if (!absolute(home) || !absolute(root) || typeof context !== 'function' || typeof timingInput !== 'function' ||
    typeof restart !== 'function' || (courier !== null && !(plain(courier) && typeof courier.close === 'function' && typeof courier.reopen === 'function')) ||
    typeof now !== 'function' || !Number.isSafeInteger(everyMs) || everyMs < 1000 ||
    typeof log !== 'function' || typeof setTimer !== 'function' || typeof clearTimer !== 'function' || typeof check !== 'function' || typeof told !== 'function' || typeof recordOwn !== 'function') {
    throw fault('UPDATE_OPTIONS_INVALID');
  }
  if (path.dirname(root) !== path.dirname(home) && root !== home) throw fault('UPDATE_OPTIONS_INVALID');
  let stopped = false, restarting = false, timer = null, queue = Promise.resolve(), cache = null, lastCode = null, retry = null;
  let shut = false, leftover = null, mendWait = null, buildCommit = null, buildTried, recordWait = null, gamesUnknown = false, soon = 0;
  let state = Object.freeze({ ...BLANK, code: 'UPDATE_NOT_LOOKED', at: null });

  const say = code => { if (code !== lastCode) { lastCode = code; try { log(code); } catch { lastCode = null; } } };
  function keep(code, more = {}) {
    state = Object.freeze({ ...BLANK, ...more, code, at: new Date(now()).toISOString() });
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
    if (installed) { buildCommit = null; buildTried = undefined; }
    const pairing = await context();
    if (!plain(pairing)) throw fault('UPDATE_NOT_PAIRED');
    const { exchangeFolder, installationId, key } = pairing;
    const signature = typeof exchangeFolder === 'string' && path.isAbsolute(exchangeFolder) ? await folderSignature(exchangeFolder) : null;
    if (!installed && buildCommit === null && buildTried !== signature) { buildTried = signature; buildCommit = await buildCommitOf(root); }
    const ownCommit = installed ? null : buildCommit;
    const tag = crypto.createHash('sha256').update([signature, installationId, key && key.keyId, key && Buffer.isBuffer(key.secret) ? key.secret.toString('hex') : null,
      installed && installed.version, installed && installed.buildSha256, ownCommit].join('|')).digest('hex');
    const ask = only => check({ exchangeFolder, installationId, key: key || null, installed, ...(ownCommit ? { ownCommit } : {}), ...(only ? { only } : {}) });
    if (cache && signature !== null && cache.tag === tag) {
      if (cache.unsure.length === 0) return { answer: cache.answer, exchangeFolder, tag, pairing };
      const again = await ask(cache.unsure);
      if (!keepable(again)) return { answer: again, exchangeFolder, tag, pairing };
      const answer = merged(cache.answer, again);
      cache = { tag, answer, unsure: unsureOf(answer) };
      return { answer, exchangeFolder, tag, pairing };
    }
    const answer = await ask(null);
    cache = signature !== null && keepable(answer) ? { tag, answer, unsure: unsureOf(answer) } : null;
    return { answer, exchangeFolder, tag, pairing };
  }

  function decide(input) {
    const decision = timing.decideInstall(input);
    if (decision.code === 'UPDATE_WAIT_GAMES_UNKNOWN') gamesUnknown = true;
    return decision;
  }

  async function recordByHand({ pairing, tag }, version, asked) {
    if (stopped || noFolder(pairing) || !pairing.key) return null;
    if (recordWait && recordWait.tag === tag && now() < recordWait.until && !asked) return recordWait.code;
    if (decide(await gather({ mode: 'fast', now: asked, confirmed: asked, lastInstallMs: null })).action !== 'install') return null;
    let code;
    try {
      ({ code } = await recordOwn({ exchangeFolder: pairing.exchangeFolder, installationId: pairing.installationId, key: pairing.key, root, version,
        halted: () => stopped }));
    } catch (error) { code = codeOf(error, 'UPDATE_RECORD_FAILED'); }
    try { log(code); } catch { /* the look goes on without the log */ }
    if (code === 'UPDATE_INSTALLED_RECORDED') { recordWait = null; return code; }
    const count = recordWait && recordWait.tag === tag ? recordWait.count + 1 : 1;
    recordWait = { tag, code, count, until: now() + Math.min(RETRY_MS * 2 ** (count - 1), RETRY_MAX_MS) };
    return code;
  }

  async function toldMode(pairing, installed) {
    if (!installed || noFolder(pairing)) return null;
    try { return await told({ exchangeFolder: pairing.exchangeFolder, installationId: pairing.installationId, key: pairing.key || null, installed }); } catch { return null; }
  }

  async function wentBackNow() {
    try { const record = await switching.readRecord(home); return record && record.wentBack ? Object.freeze({ ...record.wentBack }) : null; } catch { return null; }
  }

  function failed(key, code) {
    const count = retry && retry.key === key ? retry.count + 1 : 1;
    retry = { key, count, code, until: now() + Math.min(RETRY_MS * 2 ** (count - 1), RETRY_MAX_MS) };
  }

  async function drop(job) {
    let dropped;
    try { dropped = await switching.cancelSwitch({ home, to: job.name, wentBack: job.wentBack }); } catch (error) { dropped = { code: codeOf(error, 'SWITCH_WRITE_FAILED') }; }
    if (dropped.code !== 'SWITCH_CANCELLED') { leftover = job; return dropped.code; }
    await sweep({ ...job, cancelled: true }, null);
    return null;
  }

  async function sweep(job, record) {
    leftover = null;
    if (record && [record.current, record.previous, record.target].some(name => sameName(name, job.name))) return;
    if (sameName(job.name, path.basename(home)) || sameName(job.name, path.basename(root)) || job.outDir !== path.join(path.dirname(home), job.name)) return;
    try { await fs.promises.rm(job.outDir, { recursive: true, force: true }); } catch { leftover = { ...job, cancelled: true }; }
  }

  function mendFailed(code) {
    const count = mendWait ? mendWait.count + 1 : 1;
    mendWait = { count, code, until: now() + Math.min(everyMs * 2 ** (count - 1), shut ? RETRY_MS : RETRY_MAX_MS) };
    return code;
  }

  async function giveUp(job) {
    const left = await drop(job);
    restarting = false;
    if (courier && !stopped) { try { await courier.reopen(); } catch { shut = true; return 'UPDATE_RESTART_FAILED'; } }
    return left;
  }

  async function mend(asked) {
    if (mendWait && !asked && now() < mendWait.until) return mendWait.code;
    if (shut) {
      try { await courier.reopen(); shut = false; } catch { return mendFailed('UPDATE_RESTART_FAILED'); }
    }
    if (leftover) {
      let record;
      try { record = await switching.readRecord(home); } catch (error) { return mendFailed(codeOf(error, 'SWITCH_RECORD_INVALID')); }
      if (leftover.cancelled || !record || record.state !== 'pending' || !sameName(record.target, leftover.name)) await sweep(leftover, record);
      else { const left = await drop(leftover); if (left !== null) return mendFailed(left); }
    }
    mendWait = null;
    return null;
  }

  async function closeAndRestart(extra, still) {
    restarting = true;
    if (timer !== null) { clearTimer(timer); timer = null; }
    let late = stopped ? 'UPDATE_LOOK_CLOSED' : null;
    if (late === null && courier) { try { await courier.close(); } catch (error) { late = codeOf(error, 'UPDATE_RESTART_FAILED'); } }
    if (late === null) {
      const after = await gather(extra);
      const again = timing.decideInstall(after);
      late = again.action !== 'install' ? again.code : await still(after);
    }
    if (late === null && stopped) late = 'UPDATE_LOOK_CLOSED';
    if (late === null) {
      try { await restart(); return null; } catch { late = 'UPDATE_RESTART_FAILED'; }
    }
    return late;
  }

  async function trialBack(asked) {
    let record;
    try { record = await switching.readRecord(home); } catch { return null; }
    if (!record || record.state !== 'trial' || !sameName(record.current, path.basename(root))) return null;
    const nowMs = now();
    if (!(nowMs >= Date.parse(record.since) + switching.TRIAL_MS) || !(nowMs >= Date.parse(record.quietUntil))) return null;
    const seen = { wentBack: null };
    const key = ['trial', record.current, record.since].join('|');
    if (retry && retry.key === key && nowMs < retry.until && !asked) return keep('UPDATE_WAIT_RETRY', { ...seen, failed: retry.code });
    const extra = { mode: 'fast', now: false, confirmed: false, lastInstallMs: null };
    const decision = timing.decideInstall(await gather(extra));
    if (decision.action !== 'install') return keep(decision.code, { ...seen, failed: 'SWITCH_TRIAL_KEPT' });
    keep('UPDATE_GOING_BACK', seen);
    const late = await closeAndRestart(extra, async () => {
      let again = null;
      try { again = await switching.readRecord(home); } catch { again = null; }
      return again && again.state === 'trial' && again.since === record.since && sameName(again.current, record.current) ? null : 'SWITCH_BUSY';
    });
    if (late === null) return state;
    restarting = false;
    if (courier && !stopped) { try { await courier.reopen(); } catch { shut = true; } }
    if (late !== 'UPDATE_LOOK_CLOSED') failed(key, late);
    return keep(shut ? 'UPDATE_RESTART_FAILED' : late, { ...seen, failed: late });
  }

  async function once({ asked = false, confirmed = false, started = null } = {}) {
    if (restarting) return state;
    if (stopped) return keep('UPDATE_LOOK_CLOSED');
    gamesUnknown = false;
    const mended = await mend(asked === true);
    if (mended !== null) return keep(mended);
    const back = await trialBack(asked === true);
    if (back !== null) return back;
    try { await switching.shareVideos({ home, root }); } catch { /* only room on the disk; the next look tries again */ }
    let installed;
    try { installed = await installedOf(root, unpack); } catch (error) { return keep(codeOf(error, 'UPDATE_INSTALLED_UNREADABLE')); }
    const base = { installed: installed ? installed.version : null };
    let found;
    try { found = await offer(installed); } catch (error) { return keep(codeOf(error, 'UPDATE_LOOK_FAILED'), base); }
    if (!installed) base.installed = parts.VERSION.test(found.answer.own || '') ? found.answer.own : null;
    let unproven = null;
    if (!installed && base.installed !== null) {
      const recorded = await recordByHand(found, base.installed, asked === true);
      if (recorded === 'UPDATE_INSTALLED_RECORDED') {
        try {
          installed = await installedOf(root, unpack);
          found = await offer(installed);
        } catch (error) { return keep(codeOf(error, 'UPDATE_LOOK_FAILED'), base); }
      } else unproven = recorded;
    }
    const { answer, exchangeFolder, tag } = found;
    const refused = Object.freeze((answer.refused || []).map(item => Object.freeze({ version: item.version,
      code: unproven && item.code === 'UPDATE_PACK_NOT_FOR_THIS' ? unproven : item.code })));
    if (!installed && base.installed === null && keepable(answer)) return keep('UPDATE_OWN_VERSION_UNKNOWN', { ...base, refused });
    if (answer.code !== 'UPDATE_READY') return keep(answer.code, { ...base, refused, mode: await toldMode(found.pairing, installed), wentBack: await wentBackNow() });
    const update = answer.update;
    const seen = { ...base, offered: update.version, mode: update.mode, refused };
    let record;
    try { record = await switching.readRecord(home); } catch (error) { return keep(codeOf(error, 'SWITCH_RECORD_INVALID'), seen); }
    const wentBack = record ? record.wentBack : null;
    seen.wentBack = wentBack ? Object.freeze({ ...wentBack }) : null;
    if (record && record.state !== 'settled') return keep('SWITCH_BUSY', seen);
    if (wentBack && wentBack.from === update.version && !asked) return keep('UPDATE_WAIT_WENT_BACK', seen);
    const extra = { mode: update.mode, now: asked === true, confirmed: confirmed === true, lastInstallMs: await installedAt(root) };
    const decision = decide(await gather(extra));
    if (decision.action !== 'install') return keep(decision.code, seen);
    const key = [update.version, update.buildSha256, tag].join('|');
    if (retry && retry.key === key && now() < retry.until && !asked) return keep('UPDATE_WAIT_RETRY', { ...seen, failed: retry.code });
    if (stopped) return keep('UPDATE_LOOK_CLOSED', seen);
    if (typeof started === 'function') started(Object.freeze({ code: 'UPDATE_INSTALLING', offered: update.version, mode: update.mode }));
    try {
      const cleaned = await switching.removeOld({ home });
      if (cleaned.code !== 'SWITCH_CLEANED') return keep(cleaned.code, seen);
    } catch (error) { return keep(codeOf(error, 'UPDATE_LOOK_FAILED'), seen); }
    const name = await freeFolder(home, update.version, record);
    const outDir = path.join(path.dirname(home), name);
    let unpacked;
    try { unpacked = await unpack.unpackBeside({ exchangeFolder, update, installedRoot: root, outDir, installed }); }
    catch (error) { unpacked = { code: codeOf(error, 'UPDATE_UNPACK_FAILED') }; }
    if (unpacked.code !== 'UPDATE_UNPACKED') { failed(key, unpacked.code); return keep(unpacked.code, seen); }
    let asking;
    try {
      asking = stopped ? { code: 'UPDATE_LOOK_CLOSED' } : await switching.requestSwitch({ home, to: name, timing: await gather(extra) });
    } catch (error) { asking = { code: codeOf(error, 'UPDATE_LOOK_FAILED') }; }
    if (asking.code !== 'SWITCH_REQUESTED') {
      await sweep({ name, outDir, wentBack: record ? record.wentBack : null, cancelled: true }, null);
      if (asking.code !== 'UPDATE_LOOK_CLOSED') failed(key, asking.code);
      return keep(asking.code, seen);
    }
    keep('UPDATE_RESTARTING', seen);
    const late = await closeAndRestart(extra, async after => {
      let pending = null;
      try { pending = await switching.readRecord(home); } catch { pending = null; }
      return !pending || pending.state !== 'pending' || pending.target !== name || !(after.nowMs < Date.parse(pending.quietUntil)) ? 'UPDATE_QUIET_PASSED' : null;
    });
    if (late === null) return state;
    const left = await giveUp({ name, outDir, wentBack });
    if (late === 'UPDATE_LOOK_CLOSED') return keep(left || late, seen);
    failed(key, late);
    return keep(left || late, { ...seen, failed: late });
  }

  function schedule() {
    if (stopped || restarting) return;
    soon = gamesUnknown && cache !== null ? soon + 1 : 0;
    timer = setTimer(() => { timer = null; void look(); }, soon > 0 && soon <= SOON_MAX ? Math.min(SOON_MS, everyMs) : everyMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  function look(request = {}) {
    const run = queue.then(() => once(plain(request) ? request : {})).catch(() => keep('UPDATE_LOOK_FAILED'));
    queue = run.then(() => {}, () => {});
    return run.finally(() => { if (timer === null) schedule(); });
  }

  function updateNow({ confirmed = false } = {}) {
    let installing;
    const begun = new Promise(resolve => { installing = resolve; });
    return Promise.race([look({ asked: true, confirmed: confirmed === true, started: installing }), begun]);
  }

  return Object.freeze({
    start: () => look(),
    look,
    updateNow,
    status: () => state,
    close() { stopped = true; if (timer !== null) { clearTimer(timer); timer = null; } return queue; },
  });
}

module.exports = { createUpdateLook, folderSignature, CODES, LOOK_MS, SOON_MS, SOON_MAX, RETRY_MS, RETRY_MAX_MS, PREFIX };
