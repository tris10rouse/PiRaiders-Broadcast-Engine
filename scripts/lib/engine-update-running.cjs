'use strict';
// ADR: docs/adr/engine-running-look.md
const fs = require('node:fs');
const path = require('node:path');
const timing = require('./engine-update-timing.cjs');
const { createUpdateLook } = require('./engine-update-look.cjs');
const { BUILD_MANIFEST } = require('./release-pack.cjs');
const { HOME_ENV } = require('./engine-update-switch.cjs');
const { followMachine } = require('./exchange-follow.cjs');

const UPDATE_RESTART_EXIT = 75;
const FROM_ENGINE = 'From Engine';
const PAIRING_FILE = 'pairing.json';
const PAIRING_MAX = 4096;
const KEY_ID = /^k[0-9]{1,4}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CLOSE_WAIT_MS = 15000;

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const flag = value => (value === true ? true : value === false ? false : null);

function exchangeOf(machine) {
  const reports = machine && machine.source && machine.source.reports;
  if (!plain(reports) || typeof reports.folder !== 'string' || typeof reports.stateDirectory !== 'string') return null;
  if (!path.isAbsolute(reports.folder) || !path.isAbsolute(reports.stateDirectory)) return null;
  const installationId = path.basename(reports.folder);
  const from = path.dirname(reports.folder);
  if (!UUID.test(installationId) || path.basename(from) !== FROM_ENGINE) return null;
  return Object.freeze({ exchangeFolder: path.dirname(from), installationId, stateDirectory: reports.stateDirectory });
}

async function readPairingKey(stateDirectory, { fsp = fs.promises } = {}) {
  const file = path.join(stateDirectory, PAIRING_FILE);
  let stat;
  try { stat = await fsp.lstat(file); } catch { return null; }
  if (!stat.isFile() || stat.size > PAIRING_MAX) return null;
  let value;
  try { value = JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return null; }
  if (!plain(value) || Object.keys(value).length !== 2 || typeof value.keyId !== 'string' || !KEY_ID.test(value.keyId) ||
    typeof value.secret !== 'string' || !HEX64.test(value.secret)) return null;
  return { keyId: value.keyId, secret: Buffer.from(value.secret, 'hex') };
}

function pairingContext(machine, options = {}) {
  return async () => {
    const exchange = exchangeOf(await followMachine(machine).catch(() => machine));
    if (!exchange) return null;
    const key = await readPairingKey(exchange.stateDirectory, options);
    return { exchangeFolder: exchange.exchangeFolder, installationId: exchange.installationId, key };
  };
}

function attempt(read, fallback = null) {
  try { return read(); } catch { return fallback; }
}

async function timingInputOf({ source = null, manager = null } = {}) {
  const courier = source ? attempt(() => source.courier) : null;
  const engineGames = source && typeof source.gameWindows === 'function' ? attempt(() => source.gameWindows()) : [];
  const courierGames = courier ? attempt(() => timing.courierWindows(courier.lists())) : [];
  let loading = false, copying = false;
  if (source && typeof source.loadingState === 'function') {
    const state = attempt(() => source.loadingState());
    loading = plain(state) ? flag(state.loading) : null;
    copying = plain(state) && Array.isArray(state.selections) ? state.selections.some(item => item && item.loadingNow === true) : null;
  }
  let onOutput = false;
  if (manager) {
    const snapshot = attempt(() => manager.snapshot());
    onOutput = plain(snapshot) ? snapshot.active !== null || snapshot.operation !== null || snapshot.preparing !== false : null;
  }
  const courierPass = courier ? flag(attempt(() => courier.passing())) : false;
  return { engineGames, courierGames, onOutput, loading, copying, courierPass };
}

function runningFolders(appRoot, env = process.env) {
  if (typeof appRoot !== 'string' || !path.isAbsolute(appRoot)) return null;
  const root = path.dirname(path.resolve(appRoot));
  try { if (!fs.lstatSync(path.join(root, BUILD_MANIFEST)).isFile()) return null; } catch { return null; }
  const named = env && typeof env[HOME_ENV] === 'string' && env[HOME_ENV] ? path.resolve(env[HOME_ENV]) : root;
  if (named !== root && path.dirname(named) !== path.dirname(root)) return null;
  return Object.freeze({ home: named, root });
}

function startRunningLook({ appRoot, machine, source, manager = null, beforeExit = async () => {}, exit = code => process.exit(code),
  env = process.env, log = () => {}, closeWaitMs = CLOSE_WAIT_MS, make = createUpdateLook, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if (!machine || !machine.source || !source || typeof source.courierControl !== 'object') return null;
  const folders = runningFolders(appRoot, env);
  if (!folders) return null;
  const courier = source.courier ? source.courierControl : null;
  const restart = async () => {
    let timer;
    const closing = Promise.resolve().then(beforeExit).catch(() => {});
    await Promise.race([closing, new Promise(resolve => { timer = setTimer(resolve, closeWaitMs); })]);
    clearTimer(timer);
    exit(UPDATE_RESTART_EXIT);
  };
  const look = make({ home: folders.home, root: folders.root, context: pairingContext(machine),
    timingInput: () => timingInputOf({ source, manager }), restart, courier, log });
  void look.start();
  return look;
}

module.exports = { UPDATE_RESTART_EXIT, CLOSE_WAIT_MS, exchangeOf, readPairingKey, pairingContext, timingInputOf, runningFolders, startRunningLook };
