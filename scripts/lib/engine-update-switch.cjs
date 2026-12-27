'use strict';
// ADR: docs/adr/engine-switch.md
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const { parseExchangeJSON } = require('./exchange-json.cjs');
const parts = require('./release-parts.cjs');
const unpack = require('./engine-update-unpack.cjs');
const timing = require('./engine-update-timing.cjs');

const RECORD_FILE = unpack.SWITCH_DIR + '/record.json';
const BACK_FILE = unpack.SWITCH_DIR + '/went-back.json';
const BACK_FORMAT = 'piraiders-engine-went-back';
const BACK_STEPS = Object.freeze(['carrying', 'carried']);
const FORMAT = 'piraiders-engine-switch';
const RECORD_BYTES_MAX = 4096;
const TRIAL_MS = 5 * 60 * 1000;
const QUIET_MS = 30 * 60 * 1000;
const PROBE_EVERY_MS = 3000;
const STOP_WAIT_MS = 20000;
const DISCARD_MAX = 8;
const HOME_ENV = 'PIRAIDERS_ENGINE_HOME';
const STATES = Object.freeze(['settled', 'pending', 'trial']);
const WENT_BACK = Object.freeze(['UPDATE_DID_NOT_START', 'UPDATE_SWITCH_FAILED']);
const CODES = Object.freeze(['SWITCH_NONE', 'SWITCH_SETTLED', 'SWITCH_TRIAL', 'SWITCH_REQUESTED', 'SWITCH_BUSY',
  'SWITCH_TARGET_INVALID', 'SWITCH_RECORD_INVALID', 'SWITCH_WRITE_FAILED', 'SWITCH_CURRENT_MISSING', 'SWITCH_CLEANED',
  'SWITCH_REQUEST_EXPIRED', 'SWITCH_TRIAL_KEPT', 'SWITCH_CANCELLED', ...timing.CODES.filter(code => code !== 'UPDATE_INSTALL'),
  'UPDATE_SWITCHED', 'UPDATE_BACK_NOT_CARRIED', ...WENT_BACK]);
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const RECORD_KEYS = ['format', 'formatVersion', 'state', 'current', 'previous', 'target', 'since', 'quietUntil', 'discard', 'wentBack'];

function fault(code) { return Object.assign(Error(code), { code }); }
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keysAre = (value, keys) => plain(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const validName = value => typeof value === 'string' && NAME.test(value) && !value.endsWith('.');
const slot = value => value === null || validName(value);
const sameName = (a, b) => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
const validTime = value => typeof value === 'string' && ISO.test(value) && new Date(Date.parse(value)).toISOString() === value;
const validVersion = value => value === null || (typeof value === 'string' && parts.VERSION.test(value));
const iso = now => new Date(now).toISOString();
function quietly(work) { try { work(); } catch { return false; } return true; }

function validWentBack(value) {
  return value === null || (keysAre(value, ['from', 'to', 'code', 'at']) && validVersion(value.from) && validVersion(value.to) &&
    WENT_BACK.includes(value.code) && validTime(value.at));
}

function validRecord(record) {
  if (!keysAre(record, RECORD_KEYS) || record.format !== FORMAT || record.formatVersion !== 1 || !STATES.includes(record.state)) return false;
  if (!slot(record.current) || !slot(record.previous) || !slot(record.target) || !validWentBack(record.wentBack)) return false;
  if (!Array.isArray(record.discard) || record.discard.length > DISCARD_MAX || !record.discard.every(validName)) return false;
  if (sameName(record.current, record.previous) || sameName(record.current, record.target) || sameName(record.previous, record.target)) return false;
  if ((record.state === 'pending') !== (record.target !== null)) return false;
  if (record.state === 'trial' && record.current === null) return false;
  if (record.state === 'settled') return record.since === null && record.quietUntil === null;
  if (!validTime(record.since) || !validTime(record.quietUntil)) return false;
  const span = Date.parse(record.quietUntil) - Date.parse(record.since);
  return span > 0 && span <= QUIET_MS;
}

function emptyRecord() {
  return { format: FORMAT, formatVersion: 1, state: 'settled', current: null, previous: null, target: null, since: null, quietUntil: null, discard: [], wentBack: null };
}

function checkHome(home) {
  if (typeof home !== 'string' || !path.isAbsolute(home) || path.resolve(home) !== home || path.dirname(home) === home) throw fault('SWITCH_OPTIONS_INVALID');
  return home;
}

const recordPath = home => path.join(home, ...RECORD_FILE.split('/'));
function rootOf(home, name) {
  if (name === null) return home;
  if (!validName(name) || sameName(name, path.basename(home))) throw fault('SWITCH_TARGET_INVALID');
  return path.join(path.dirname(home), name);
}

async function readRecord(home) {
  const file = recordPath(checkHome(home));
  let stat;
  try { stat = await fs.promises.lstat(file); } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw fault('SWITCH_RECORD_INVALID');
  }
  if (!stat.isFile() || stat.size > RECORD_BYTES_MAX) throw fault('SWITCH_RECORD_INVALID');
  let record;
  try { record = parseExchangeJSON(await fs.promises.readFile(file)); } catch { throw fault('SWITCH_RECORD_INVALID'); }
  if (!validRecord(record) || sameName(record.current, path.basename(home)) || sameName(record.previous, path.basename(home)) ||
    sameName(record.target, path.basename(home))) throw fault('SWITCH_RECORD_INVALID');
  return record;
}

async function writeRecord(home, record) {
  if (!validRecord(record)) throw fault('SWITCH_RECORD_INVALID');
  await writeWhole(recordPath(home), record);
}

const RENAME_WAITS_MS = Object.freeze([50, 100, 200, 400]);
const HELD = Object.freeze(['EPERM', 'EACCES', 'EBUSY']);
async function renameHeld(from, to) {
  for (let i = 0; ; i++) {
    try { await fs.promises.rename(from, to); return; } catch (error) {
      if (i >= RENAME_WAITS_MS.length || !error || !HELD.includes(error.code)) throw error;
    }
    await new Promise(resolve => { setTimeout(resolve, RENAME_WAITS_MS[i]); });
  }
}

async function writeWhole(file, value) {
  const temporary = file + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  let handle;
  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    handle = await fs.promises.open(temporary, 'wx');
    await handle.writeFile(JSON.stringify(value) + '\n');
    await handle.sync();
    await handle.close();
    handle = null;
    await renameHeld(temporary, file);
  } catch {
    if (handle) await handle.close().catch(() => {});
    await fs.promises.rm(temporary, { force: true }).catch(() => {});
    throw fault('SWITCH_WRITE_FAILED');
  }
}

async function realFolder(dir) {
  try { return (await fs.promises.lstat(dir)).isDirectory(); } catch { return false; }
}

async function versionOf(root) {
  const installed = await unpack.readInstalled(root).catch(() => null);
  return installed ? installed.version : null;
}

async function usable(home, name) { return name === null || realFolder(rootOf(home, name)); }
const quiet = (record, now) => now >= Date.parse(record.since) && now < Date.parse(record.quietUntil);

function quietEnd(input, decision) {
  if (decision.action !== 'install') return null;
  const starts = [...input.engineGames, ...input.courierGames].map(game => Date.parse(game.start)).filter(start => start > input.nowMs);
  return Math.min(input.nowMs + QUIET_MS, ...starts);
}

const withDiscard = (list, name) => (name === null || list.some(item => sameName(item, name)) ? list : [...list, name]).slice(-DISCARD_MAX);

async function requestSwitch({ home, to, timing: input } = {}) {
  checkHome(home);
  if (!validName(to) || sameName(to, path.basename(home))) return Object.freeze({ code: 'SWITCH_TARGET_INVALID' });
  const record = (await readRecord(home)) || emptyRecord();
  if (record.state !== 'settled') return Object.freeze({ code: 'SWITCH_BUSY' });
  if (sameName(to, record.current) || sameName(to, record.previous)) return Object.freeze({ code: 'SWITCH_TARGET_INVALID' });
  const root = rootOf(home, to);
  if (!(await realFolder(root))) return Object.freeze({ code: 'SWITCH_TARGET_INVALID' });
  const version = await versionOf(root);
  if (!version) return Object.freeze({ code: 'SWITCH_TARGET_INVALID' });
  const decision = timing.decideInstall(plain(input) ? input : {});
  const until = quietEnd(input, decision);
  if (until === null || until <= input.nowMs) return Object.freeze({ code: decision.action === 'install' ? 'UPDATE_WAIT_GAME_SOON' : decision.code });
  await writeRecord(home, { ...record, state: 'pending', target: to, since: iso(input.nowMs), quietUntil: iso(until),
    discard: record.discard.filter(item => !sameName(item, to)), wentBack: null });
  return Object.freeze({ code: 'SWITCH_REQUESTED', version });
}

async function cancelSwitch({ home, to, wentBack = null } = {}) {
  checkHome(home);
  if (!validWentBack(wentBack)) throw fault('SWITCH_RECORD_INVALID');
  const record = await readRecord(home);
  if (!record || record.state !== 'pending' || !sameName(record.target, to)) return Object.freeze({ code: 'SWITCH_BUSY' });
  await writeRecord(home, { ...record, state: 'settled', target: null, since: null, quietUntil: null, wentBack });
  return Object.freeze({ code: 'SWITCH_CANCELLED' });
}

const backPath = root => path.join(root, ...BACK_FILE.split('/'));
async function backStep(from, record) {
  try {
    const stat = await fs.promises.lstat(backPath(from));
    if (!stat.isFile() || stat.size > RECORD_BYTES_MAX) return null;
    const mark = parseExchangeJSON(await fs.promises.readFile(backPath(from)));
    return keysAre(mark, ['format', 'formatVersion', 'current', 'since', 'step']) && mark.format === BACK_FORMAT && mark.formatVersion === 1 &&
      sameName(mark.current, record.current) && mark.since === record.since && BACK_STEPS.includes(mark.step) ? mark.step : null;
  } catch { return null; }
}
async function markBack(from, record, step) {
  if (!(await realFolder(path.join(from, 'app')))) return false;
  try {
    await writeWhole(backPath(from), { format: BACK_FORMAT, formatVersion: 1, current: record.current, since: record.since, step });
  } catch { return false; }
  return true;
}

async function goBack(home, record, now, code) {
  const from = rootOf(home, record.current);
  const back = (await usable(home, record.previous)) ? record.previous : null;
  const to = rootOf(home, back);
  const step = await backStep(from, record);
  let carried = step === 'carried';
  if (step === null && await markBack(from, record, 'carrying')) {
    try { await unpack.carryState(from, to); carried = true; } catch { carried = false; }
    if (carried) await markBack(from, record, 'carried');
  }
  const wentBack = { from: await versionOf(from), to: await versionOf(to), code, at: iso(now) };
  try {
    await writeRecord(home, { ...record, state: 'settled', current: back, previous: null, since: null, quietUntil: null,
      discard: withDiscard(withDiscard(record.discard, carried ? record.current : null), back === record.previous ? null : record.previous), wentBack });
  } catch { return Object.freeze({ root: to, trial: false, code: 'SWITCH_WRITE_FAILED', carried }); }
  return Object.freeze({ root: to, trial: false, code, carried, wentBack: Object.freeze(wentBack) });
}

async function prepareStart({ home, now } = {}) {
  checkHome(home);
  if (!Number.isFinite(now)) throw fault('SWITCH_OPTIONS_INVALID');
  let record;
  try { record = await readRecord(home); } catch { return Object.freeze({ root: home, trial: false, code: 'SWITCH_RECORD_INVALID' }); }
  if (!record) return Object.freeze({ root: home, trial: false, code: 'SWITCH_NONE' });
  if (record.state === 'pending') {
    const stay = (await usable(home, record.current)) ? record.current : null;
    const from = rootOf(home, stay);
    const settled = { ...record, state: 'settled', current: stay, target: null, since: null, quietUntil: null,
      discard: withDiscard(withDiscard(record.discard, record.target), stay === record.current ? null : record.current) };
    if (!quiet(record, now)) {
      try { await writeRecord(home, { ...settled, wentBack: null }); } catch { return Object.freeze({ root: from, trial: false, code: 'SWITCH_WRITE_FAILED' }); }
      return Object.freeze({ root: from, trial: false, code: 'SWITCH_REQUEST_EXPIRED' });
    }
    const to = rootOf(home, record.target);
    try {
      if (!(await realFolder(to)) || !(await versionOf(to))) throw fault('SWITCH_TARGET_INVALID');
      await unpack.carryState(from, to);
    } catch {
      const wentBack = { from: await versionOf(to), to: await versionOf(from), code: 'UPDATE_SWITCH_FAILED', at: iso(now) };
      try { await writeRecord(home, { ...settled, wentBack }); } catch { return Object.freeze({ root: from, trial: false, code: 'SWITCH_WRITE_FAILED' }); }
      return Object.freeze({ root: from, trial: false, code: 'UPDATE_SWITCH_FAILED', wentBack: Object.freeze(wentBack) });
    }
    const since = iso(now);
    try {
      await writeRecord(home, { ...record, state: 'trial', current: record.target, previous: stay, target: null, since });
    } catch { return Object.freeze({ root: from, trial: false, code: 'SWITCH_WRITE_FAILED' }); }
    return Object.freeze({ root: to, trial: true, since: Date.parse(since), quietUntil: Date.parse(record.quietUntil), code: 'SWITCH_TRIAL' });
  }
  if (record.state === 'trial') {
    const since = Date.parse(record.since);
    const root = rootOf(home, record.current);
    if (!(await realFolder(root)) || (await backStep(root, record)) !== null || (quiet(record, now) && now - since >= TRIAL_MS)) {
      return goBack(home, record, now, 'UPDATE_DID_NOT_START');
    }
    return Object.freeze({ root, trial: true, since, quietUntil: Date.parse(record.quietUntil), code: quiet(record, now) ? 'SWITCH_TRIAL' : 'SWITCH_TRIAL_KEPT' });
  }
  const root = rootOf(home, record.current);
  if (record.current !== null && !(await realFolder(root))) return Object.freeze({ root: home, trial: false, code: 'SWITCH_CURRENT_MISSING' });
  return Object.freeze({ root, trial: false, code: 'SWITCH_SETTLED', wentBack: record.wentBack });
}

async function settle({ home, current } = {}) {
  const record = await readRecord(home);
  if (!record || record.state !== 'trial' || !sameName(record.current, current)) return Object.freeze({ code: 'SWITCH_BUSY' });
  await writeRecord(home, { ...record, state: 'settled', since: null, quietUntil: null });
  return Object.freeze({ code: 'UPDATE_SWITCHED' });
}

async function expire({ home, current, now } = {}) {
  const record = await readRecord(home);
  if (!record || record.state !== 'trial' || !sameName(record.current, current)) return Object.freeze({ code: 'SWITCH_BUSY' });
  return goBack(home, record, now, 'UPDATE_DID_NOT_START');
}

async function removeOld({ home } = {}) {
  checkHome(home);
  const record = await readRecord(home);
  if (!record) return Object.freeze({ code: 'SWITCH_CLEANED', removed: 0 });
  if (record.state !== 'settled') return Object.freeze({ code: 'SWITCH_BUSY' });
  const keep = [];
  let removed = 0;
  for (const name of withDiscard(record.discard, record.previous)) {
    if (sameName(name, record.current)) continue;
    const root = rootOf(home, name);
    let stat;
    try { stat = await fs.promises.lstat(root); } catch { continue; }
    if (!stat.isDirectory()) continue;
    try {
      // An empty folder is what is left when only the folder itself was still in use.
      const left = await fs.promises.readdir(root);
      if (left.length && !(await fs.promises.lstat(path.join(root, 'BUILD-MANIFEST.json'))).isFile()) continue;
    } catch { continue; }
    try {
      // The manifest goes last: a folder Windows let go of only in part is still known as an Engine and tried again.
      for (const entry of await fs.promises.readdir(root)) if (entry !== 'BUILD-MANIFEST.json') await fs.promises.rm(path.join(root, entry), { recursive: true });
      await fs.promises.rm(root, { recursive: true });
      removed++;
    } catch { keep.push(name); }
  }
  await writeRecord(home, { ...record, previous: null, discard: keep });
  return Object.freeze({ code: 'SWITCH_CLEANED', removed });
}

/** Once the running version is settled, the others hold its videos as second names, not copies. ADR: docs/adr/engine-switch.md */
async function shareVideos({ home, root } = {}) {
  checkHome(home);
  const record = await readRecord(home);
  if (!record || record.state !== 'settled') return 0;
  const running = rootOf(home, record.current);
  // The first folder runs by itself when the record or the current folder could not be read at the start.
  if (typeof root !== 'string' || !sameName(path.resolve(root), path.resolve(running))) return 0;
  let changed = 0;
  for (const other of new Set([home, rootOf(home, record.previous)])) {
    if (other !== running && await realFolder(other)) changed += await unpack.shareVideos(running, other);
  }
  return changed;
}

function childArguments(home, root, argv) {
  return [path.join(root, 'app', 'scripts', 'piraiders-app.cjs'), ...argv.map(arg => {
    if (arg.startsWith('--')) return arg;
    const resolved = path.resolve(arg);
    const relative = path.relative(home, resolved);
    return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) ? path.join(root, relative) : resolved;
  })];
}

const defaultNode = root => path.join(root, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');

function probeAlive(url, { timeoutMs = 2500 } = {}) {
  return new Promise(resolve => {
    let address;
    try { address = new URL(url); } catch { resolve(false); return; }
    const request = http.get({ host: '127.0.0.1', port: address.port, path: '/game-day/internal/alive', agent: false,
      headers: { host: '127.0.0.1:' + address.port, accept: 'application/json' }, timeout: timeoutMs }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => { size += chunk.length; if (size <= 4096) chunks.push(chunk); });
      response.on('end', () => {
        if (response.statusCode !== 200 || size > 4096) { resolve(false); return; }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')).ok === true); } catch { resolve(false); }
      });
      response.on('error', () => resolve(false));
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
  });
}

const AVAILABLE_URL = /^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/game-day$/;
function availableUrl(line) {
  try {
    const value = JSON.parse(line);
    return plain(value) && value.event === 'controller-available' && typeof value.url === 'string' && AVAILABLE_URL.test(value.url) ? value.url : null;
  } catch { return null; }
}

function runVersion({ home, plan, argv = [], proc = process, spawnImpl = spawn, nodeFor = defaultNode, probe = probeAlive,
  now = () => Date.now(), trialMs = TRIAL_MS, probeEveryMs = PROBE_EVERY_MS, stopWaitMs = STOP_WAIT_MS, log = () => {} } = {}) {
  checkHome(home);
  const current = path.basename(plan.root);
  const withTray = argv.includes('--with-tray');
  return new Promise(resolve => {
    let child;
    let trial = !!plan.trial, finished = false, expired = false, stopping = false, probing = null, deadline = null, killer = null, unsettled = false, failed = false;
    const timers = () => { clearTimeout(deadline); clearTimeout(killer); clearTimeout(probing); };
    const finish = async code => {
      if (finished) return;
      finished = true;
      timers();
      if (unsettled) await settleOnce();
      if (expired || (trial && !stopping)) {
        try {
          const back = await expire({ home, current, now: now() });
          if (back.code === 'UPDATE_DID_NOT_START') {
            log('UPDATE_DID_NOT_START');
            if (!back.carried) log('UPDATE_BACK_NOT_CARRIED');
          }
          if (back.code === 'SWITCH_WRITE_FAILED') log('SWITCH_WRITE_FAILED');
        } catch { log('SWITCH_WRITE_FAILED'); }
      }
      if (withTray && proc.stdin && typeof proc.stdin.pause === 'function') quietly(() => { proc.stdin.pause(); if (typeof proc.stdin.unref === 'function') proc.stdin.unref(); });
      resolve(Number.isInteger(code) ? code : 1);
    };
    try {
      child = spawnImpl(nodeFor(plan.root), childArguments(home, plan.root, argv), { cwd: path.join(plan.root, 'app'),
        env: { ...proc.env, [HOME_ENV]: home }, stdio: [withTray ? 'pipe' : 'inherit', 'pipe', 'pipe'], windowsHide: true });
    } catch { void finish(1); return; }
    child.once('error', () => { void finish(1); });
    child.once('exit', code => { void finish(expired ? 1 : code); });
    child.stderr.on('data', chunk => proc.stderr.write(chunk));
    const lookAt = url => {
      if (!trial || finished || expired) return;
      probing = setTimeout(async () => {
        const ok = await probe(url).catch(() => false);
        if (!trial || finished || expired) return;
        if (!ok) { lookAt(url); return; }
        trial = false;
        unsettled = true;
        clearTimeout(deadline);
        await settleUntilDone();
      }, probing === null ? 0 : probeEveryMs);
    };
    const settleOnce = async () => {
      try {
        if ((await settle({ home, current })).code === 'UPDATE_SWITCHED') log('UPDATE_SWITCHED');
        unsettled = false;
      } catch {
        if (!failed) log('SWITCH_WRITE_FAILED');
        failed = true;
      }
    };
    const settleUntilDone = async () => {
      if (finished || !unsettled) return;
      await settleOnce();
      if (unsettled && !finished) probing = setTimeout(settleUntilDone, probeEveryMs);
    };
    readline.createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', line => {
      proc.stdout.write(line + '\n');
      const url = trial ? availableUrl(line) : null;
      if (url && probing === null) lookAt(url);
    });
    if (withTray && child.stdin) {
      child.stdin.on('error', () => {});
      const end = () => { stopping = true; quietly(() => child.stdin.end()); };
      if (proc.stdin && typeof proc.stdin.on === 'function') {
        proc.stdin.on('data', () => {});
        for (const name of ['end', 'close', 'error']) proc.stdin.on(name, end);
        proc.stdin.resume();
      }
    }
    if (trial) {
      deadline = setTimeout(() => {
        if (!trial || finished) return;
        const at = now();
        if (!Number.isFinite(plan.quietUntil) || !Number.isFinite(plan.since) || at < plan.since || at + stopWaitMs >= plan.quietUntil) { log('SWITCH_TRIAL_KEPT'); return; }
        expired = true;
        if (child.stdin) quietly(() => child.stdin.end());
        killer = setTimeout(() => quietly(() => child.kill()), stopWaitMs);
      }, Math.max(0, trialMs - (now() - plan.since)));
    }
  });
}

module.exports = { CODES, WENT_BACK, FORMAT, RECORD_FILE, TRIAL_MS, HOME_ENV, readRecord, requestSwitch, cancelSwitch, prepareStart, settle, expire,
  removeOld, shareVideos, runVersion, childArguments, probeAlive, availableUrl, QUIET_MS };
