'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const packs = require('../scripts/lib/release-pack.cjs');
const { createManifest } = require('../scripts/lib/windows-bundle.cjs');
const unpack = require('../scripts/lib/engine-update-unpack.cjs');
const sw = require('../scripts/lib/engine-update-switch.cjs');
const timing = require('../scripts/lib/engine-update-timing.cjs');
const { createUpdateLook } = require('../scripts/lib/engine-update-look.cjs');
const running = require('../scripts/lib/engine-update-running.cjs');

const DAY = Date.parse('2026-12-17T20:00:00.000Z');
const ID = '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b';
const SECRET = '07'.repeat(32);
const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const scratch = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-running-')); made.push(dir); return dir; };

function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, ...relative.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}
function version(root, commit, release) {
  writeTree(root, { 'runtime/node.exe': 'node', 'app/server.js': 'server ' + commit, 'Launch-PiRaiders.cmd': 'launch' });
  const manifest = createManifest(root, { commitSHA: commit, spxVersion: '1.3.0', node: { version: 'v22.0.0', platform: 'win32', arch: 'x64' } });
  fs.writeFileSync(path.join(root, packs.BUILD_MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  writeTree(root, { [unpack.INSTALLED_FILE]: JSON.stringify({ format: unpack.INSTALLED_FORMAT, formatVersion: 1, version: release, commit, buildSha256: 'a'.repeat(64) }) });
  return root;
}
function machineIn(parent, { pair = true } = {}) {
  const exchange = path.join(parent, 'Drive', 'Exchange');
  const stateDirectory = path.join(parent, 'private', 'reports');
  if (pair) writeTree(stateDirectory, { 'pairing.json': JSON.stringify({ keyId: 'k2', secret: SECRET }) });
  return { exchange, machine: { source: { reports: { folder: path.join(exchange, 'From Engine', ID), stateDirectory } } } };
}
const clearState = () => ({ loading: false, selections: [] });
function sourceStandIn({ windows = [], lists = [], loading = clearState, passing = () => false, close = async () => {}, reopen = async () => {} } = {}) {
  const calls = { closed: 0, reopened: 0 };
  const courier = { lists: () => lists, passing };
  return { calls, courier, gameWindows: () => windows, loadingState: loading,
    courierControl: { close: async () => { calls.closed++; await close(); }, reopen: async () => { calls.reopened++; await reopen(); } } };
}
const idle = { snapshot: () => ({ active: null, operation: null, preparing: false }) };
const decide = async (source, manager = idle, at = DAY) => timing.decideInstall({ ...(await running.timingInputOf({ source, manager })),
  nowMs: at, utcOffsetMinutes: -360, mode: 'fast' }).code;

test('the running app\'s timing input: each thing under way holds the update, and a state it cannot read holds too', async () => {
  assert.equal(await decide(sourceStandIn()), 'UPDATE_INSTALL');
  assert.equal(await decide(sourceStandIn({ passing: () => true })), 'UPDATE_WAIT_COURIER_PASS', 'a courier pass under way');
  assert.equal(await decide(sourceStandIn({ loading: () => ({ loading: true, selections: [] }) })), 'UPDATE_WAIT_LOADING');
  assert.equal(await decide(sourceStandIn({ loading: () => ({ loading: false, selections: [{ loadingNow: true }] }) })), 'UPDATE_WAIT_COPYING', 'a file being copied');
  assert.equal(await decide(sourceStandIn(), { snapshot: () => ({ active: { cleanup: 'open' }, operation: null, preparing: false }) }), 'UPDATE_WAIT_ON_OUTPUT');
  assert.equal(await decide(sourceStandIn(), { snapshot: () => ({ active: null, operation: null, preparing: true }) }), 'UPDATE_WAIT_ON_OUTPUT');
  assert.equal(await decide(sourceStandIn(), { snapshot: () => { throw Error('gone'); } }), 'UPDATE_WAIT_ON_OUTPUT', 'not known holds');
  assert.equal(await decide(sourceStandIn({ windows: null })), 'UPDATE_WAIT_GAMES_UNKNOWN', 'the Engine\'s games not read yet');
  const game = { start: '2026-12-17T21:00:00.000Z', end: '2026-12-18T00:00:00.000Z' };
  assert.equal(await decide(sourceStandIn({ windows: [game] })), 'UPDATE_WAIT_GAME_SOON', 'a game the Engine lists');
  assert.equal(await decide(sourceStandIn({ lists: [{ windows: [{ eventKey: 'EV0001', ...game }] }] })), 'UPDATE_WAIT_GAME_SOON', 'a game only on a courier list');
  assert.equal(await decide(sourceStandIn({ lists: [{ windows: [{ eventKey: 'EV0001', ...game }] }] }), idle, Date.parse('2026-12-17T22:00:00.000Z')), 'UPDATE_WAIT_GAME_ON');
  assert.equal(await decide(sourceStandIn({ passing: () => { throw Error('x'); } })), 'UPDATE_WAIT_COURIER_PASS');
  const none = await running.timingInputOf({});
  assert.deepEqual(none, { engineGames: [], courierGames: [], onOutput: false, loading: false, copying: false, courierPass: false });
});

test('the pairing: the exchange folder and this PC\'s id from the report folder, the key from the writer\'s own file', async () => {
  const parent = scratch();
  const { exchange, machine } = machineIn(parent);
  const context = await running.pairingContext(machine)();
  assert.equal(context.exchangeFolder, exchange);
  assert.equal(context.installationId, ID);
  assert.equal(context.key.keyId, 'k2');
  assert.equal(context.key.secret.toString('hex'), SECRET);
  assert.equal((await running.pairingContext(machineIn(scratch(), { pair: false }).machine)()).key, null, 'not paired yet: no key');
  const other = { source: { reports: { ...machine.source.reports, folder: path.join(exchange, 'Elsewhere', ID) } } };
  assert.equal(await running.pairingContext(other)(), null, 'a report folder not under From Engine names no exchange folder');
  for (const bad of ['{"keyId":"k2"}', '{"keyId":"x","secret":"' + SECRET + '"}', 'not json', JSON.stringify({ keyId: 'k2', secret: SECRET, more: 1 })]) {
    fs.writeFileSync(path.join(machine.source.reports.stateDirectory, 'pairing.json'), bad);
    assert.equal((await running.pairingContext(machine)()).key, null, bad);
  }
});

test('the look runs only inside an extracted build, with home beside it', () => {
  const parent = scratch();
  const home = version(path.join(parent, 'PiRaiders-Development'), '1'.repeat(40), '1.4.2');
  const next = version(path.join(parent, 'PiRaiders-Engine-1.4.3'), '2'.repeat(40), '1.4.3');
  assert.deepEqual({ ...running.runningFolders(path.join(home, 'app'), {}) }, { home, root: home });
  assert.deepEqual({ ...running.runningFolders(path.join(next, 'app'), { [sw.HOME_ENV]: home }) }, { home, root: next });
  assert.equal(running.runningFolders(path.join(next, 'app'), { [sw.HOME_ENV]: path.join(scratch(), 'x') }), null, 'a home elsewhere');
  assert.equal(running.runningFolders(path.join(scratch(), 'app'), {}), null, 'a checkout, not a build');
  assert.equal(running.startRunningLook({ appRoot: path.join(scratch(), 'app'), machine: { source: {} }, source: sourceStandIn() }), null);
});

function offerOf(v = '1.4.3') {
  return { code: 'UPDATE_READY', refused: [], update: { version: v, commit: '2'.repeat(40), kind: 'full', appliesTo: null, buildSha256: 'b'.repeat(64),
    manifestSha256: 'c'.repeat(64), mode: 'fast', now: false, completedAt: '2026-12-17T19:00:00Z' } };
}

test('an update asked for mid-copy waits for the pass; then the courier closes after its pass and the app ends with 75 (Q-156)', async () => {
  const parent = scratch();
  const home = version(path.join(parent, 'PiRaiders-Development'), '1'.repeat(40), '1.4.2');
  const { machine } = machineIn(parent);
  let passing = true, endPass;
  const order = [];
  const source = sourceStandIn({ passing: () => passing,
    close: () => new Promise(resolve => { order.push('closing'); endPass = () => { passing = false; order.push('pass ended'); resolve(); }; if (!passing) resolve(); }) });
  const exits = [], timers = [], checks = [];
  const look = running.startRunningLook({ appRoot: path.join(home, 'app'), machine, source, manager: idle, env: {},
    beforeExit: async () => { order.push('closed the app'); }, exit: code => { order.push('exit'); exits.push(code); },
    make: options => createUpdateLook({ ...options, now: () => DAY, setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: () => {},
      check: async context => { checks.push(context); return offerOf(); },
      unpack: { ...unpack, unpackBeside: async ({ outDir }) => { version(outDir, '2'.repeat(40), '1.4.3'); return { code: 'UPDATE_UNPACKED' }; } } }) });
  assert.ok(look);
  await new Promise(resolve => setImmediate(resolve));
  await look.look();
  assert.equal(look.status().code, 'UPDATE_WAIT_COURIER_PASS', 'a pass copying files holds it');
  assert.equal(fs.existsSync(path.join(parent, 'PiRaiders-Engine-1.4.3')), false, 'nothing unpacked meanwhile');
  assert.equal(checks[0].installationId, ID);
  assert.equal(checks[0].key.keyId, 'k2');
  passing = false;
  const asked = look.look();
  await asked;
  assert.deepEqual(exits, [running.UPDATE_RESTART_EXIT]);
  assert.deepEqual(order, ['closing', 'closed the app', 'exit']);
  assert.equal(source.calls.closed, 1);
  assert.equal(source.calls.reopened, 0);
  const record = await sw.readRecord(home);
  assert.equal(record.state, 'pending');
  assert.equal(record.target, 'PiRaiders-Engine-1.4.3');
  assert.equal(typeof endPass, 'function');
});

test('a courier pass that starts while the switch is asked: the restart waits for its end', async () => {
  const parent = scratch();
  const home = version(path.join(parent, 'PiRaiders-Development'), '1'.repeat(40), '1.4.2');
  const { machine } = machineIn(parent);
  let endPass, closeAsked, exited;
  const asked = new Promise(resolve => { closeAsked = resolve; });
  const ended = new Promise(resolve => { exited = resolve; });
  const order = [];
  const source = sourceStandIn({ close: () => new Promise(resolve => { endPass = () => { order.push('pass ended'); resolve(); }; closeAsked(); }) });
  const exits = [];
  const look = running.startRunningLook({ appRoot: path.join(home, 'app'), machine, source, manager: idle, env: {},
    exit: code => { order.push('exit'); exits.push(code); exited(); }, setTimer: () => ({}), clearTimer: () => {},
    make: options => createUpdateLook({ ...options, now: () => DAY, setTimer: () => ({}), clearTimer: () => {}, check: async () => offerOf(),
      unpack: { ...unpack, unpackBeside: async ({ outDir }) => { version(outDir, '2'.repeat(40), '1.4.3'); return { code: 'UPDATE_UNPACKED' }; } } }) });
  await asked;
  assert.equal(typeof endPass, 'function', 'the courier asked to close');
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(exits, [], 'no restart while the pass runs');
  endPass();
  await ended;
  assert.deepEqual(order, ['pass ended', 'exit']);
  assert.deepEqual(exits, [75]);
  await look.close();
});

async function keptTrial() {
  const parent = scratch();
  const home = version(path.join(parent, 'PiRaiders-Development'), '1'.repeat(40), '1.4.2');
  const fresh = version(path.join(parent, 'PiRaiders-Engine-1.4.3'), '2'.repeat(40), '1.4.3');
  const clear = { nowMs: DAY, utcOffsetMinutes: -360, engineGames: [], courierGames: [], onOutput: false, loading: false, copying: false, courierPass: false, now: true };
  assert.equal((await sw.requestSwitch({ home, to: 'PiRaiders-Engine-1.4.3', timing: clear })).code, 'SWITCH_REQUESTED');
  assert.equal((await sw.prepareStart({ home, now: DAY + 1000 })).code, 'SWITCH_TRIAL');
  return { parent, home, fresh };
}
function trialLook({ home, fresh, at, input, restart = async () => {} }) {
  const calls = { restart: 0, closed: 0, reopened: 0, check: 0 };
  const clock = { now: at };
  const look = createUpdateLook({ home, root: fresh, now: () => clock.now, context: async () => null,
    timingInput: async () => input(), restart: async () => { calls.restart++; await restart(); },
    courier: { close: async () => { calls.closed++; }, reopen: async () => { calls.reopened++; } },
    check: async () => { calls.check++; return { code: 'UPDATE_NONE', refused: [] }; }, setTimer: () => ({}), clearTimer: () => {} });
  return { look, calls, clock };
}
const quiet = (more = {}) => ({ engineGames: [], courierGames: [], onOutput: false, loading: false, copying: false, courierPass: false, ...more });

test('a version kept on trial after its quiet time goes back at a safe look, never near a game (Q-156)', async () => {
  const { home, fresh } = await keptTrial();
  const record = await sw.readRecord(home);
  const after = Date.parse(record.quietUntil) + 60 * 1000;
  const game = { start: new Date(after + 30 * 60 * 1000).toISOString(), end: new Date(after + 4 * 3600e3).toISOString() };
  const inside = trialLook({ home, fresh, at: DAY + 2 * 60 * 1000, input: () => quiet() });
  await inside.look.look();
  assert.equal(inside.calls.restart, 0, 'inside its 5 minutes the entry decides');
  assert.equal(inside.look.status().code, 'UPDATE_NOT_PAIRED', 'the look goes on as usual');
  const near = trialLook({ home, fresh, at: after, input: () => quiet({ engineGames: [game] }) });
  await near.look.look();
  assert.equal(near.calls.restart, 0, 'a game soon: kept');
  assert.equal(near.look.status().code, 'UPDATE_WAIT_GAME_SOON');
  assert.equal(near.look.status().failed, 'SWITCH_TRIAL_KEPT');
  const playing = trialLook({ home, fresh, at: after, input: () => quiet({ onOutput: true }) });
  await playing.look.look();
  assert.equal(playing.calls.restart, 0);
  const safe = trialLook({ home, fresh, at: after, input: () => quiet() });
  await safe.look.look();
  assert.equal(safe.calls.closed, 1, 'the courier closed first');
  assert.equal(safe.calls.restart, 1, 'the app ends; the entry sees the trial and goes back');
  assert.equal(safe.calls.check, 0, 'no update looked for meanwhile');
  assert.equal(safe.look.status().code, 'UPDATE_GOING_BACK');
  const back = await sw.expire({ home, current: 'PiRaiders-Engine-1.4.3', now: after });
  assert.equal(back.code, 'UPDATE_DID_NOT_START');
  assert.equal((await sw.readRecord(home)).current, null, 'home runs again');
});

test('a going back whose restart fails opens the courier again and waits before the next try', async () => {
  const { home, fresh } = await keptTrial();
  const after = Date.parse((await sw.readRecord(home)).quietUntil) + 60 * 1000;
  const t = trialLook({ home, fresh, at: after, input: () => quiet(), restart: async () => { throw Error('no'); } });
  await t.look.look();
  assert.equal(t.calls.reopened, 1);
  assert.equal(t.look.status().failed, 'UPDATE_RESTART_FAILED');
  await t.look.look();
  assert.equal(t.calls.restart, 1);
  assert.equal(t.look.status().code, 'UPDATE_WAIT_RETRY');
  t.clock.now += 5 * 60 * 1000;
  await t.look.look();
  assert.equal(t.calls.restart, 2);
});

test('a trial past its 5 minutes but still inside its quiet time is left to the entry: no going back yet', async () => {
  const { home, fresh } = await keptTrial();
  const record = await sw.readRecord(home);
  const at = Date.parse(record.since) + 6 * 60 * 1000;
  assert.ok(at < Date.parse(record.quietUntil), 'the quiet time is still running');
  const t = trialLook({ home, fresh, at, input: () => quiet() });
  await t.look.look();
  assert.equal(t.calls.restart, 0);
  assert.equal(t.calls.closed, 0);
  assert.equal(t.look.status().code, 'UPDATE_NOT_PAIRED', 'the look goes on as usual');
  assert.equal((await sw.readRecord(home)).state, 'trial');
});

test('a trial record naming another version than the one running: this one never goes back', async () => {
  const { parent, home } = await keptTrial();
  const other = version(path.join(parent, 'PiRaiders-Engine-1.4.4'), '3'.repeat(40), '1.4.4');
  const after = Date.parse((await sw.readRecord(home)).quietUntil) + 60 * 1000;
  const t = trialLook({ home, fresh: other, at: after, input: () => quiet() });
  await t.look.look();
  assert.equal(t.calls.restart, 0);
  assert.equal(t.calls.closed, 0);
  assert.equal(t.look.status().code, 'UPDATE_NOT_PAIRED');
  assert.equal((await sw.readRecord(home)).current, 'PiRaiders-Engine-1.4.3', 'the record is left as it is');
});

test('a close that never ends: the restart goes on after 15 seconds and the app ends with 75', async () => {
  const parent = scratch();
  const home = version(path.join(parent, 'PiRaiders-Development'), '1'.repeat(40), '1.4.2');
  const { machine } = machineIn(parent);
  const timers = [], cleared = [], exits = [];
  let restart = null;
  const look = running.startRunningLook({ appRoot: path.join(home, 'app'), machine, source: sourceStandIn(), manager: idle, env: {},
    beforeExit: () => new Promise(() => {}), exit: code => { exits.push(code); },
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: t => { cleared.push(t); },
    make: options => { restart = options.restart; return { start: async () => {}, close: async () => {}, status: () => null }; } });
  assert.ok(look);
  void restart();
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(exits, [], 'still waiting for the close');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, running.CLOSE_WAIT_MS);
  assert.equal(running.CLOSE_WAIT_MS, 15000);
  timers[0].fn();
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(exits, [running.UPDATE_RESTART_EXIT]);
  assert.deepEqual(cleared, [timers[0]]);
});

test('Update now goes back at once after a going back that failed, without its wait', async () => {
  const { home, fresh } = await keptTrial();
  const after = Date.parse((await sw.readRecord(home)).quietUntil) + 60 * 1000;
  let fails = 1;
  const t = trialLook({ home, fresh, at: after, input: () => quiet(), restart: async () => { if (fails-- > 0) throw Error('no'); } });
  await t.look.look();
  assert.equal(t.look.status().failed, 'UPDATE_RESTART_FAILED');
  await t.look.look();
  assert.equal(t.look.status().code, 'UPDATE_WAIT_RETRY', 'an ordinary look waits');
  assert.equal(t.calls.restart, 1);
  assert.equal((await t.look.updateNow()).code, 'UPDATE_GOING_BACK');
  assert.equal(t.calls.restart, 2, 'the press goes back now');
  assert.equal(t.calls.check, 0, 'no update looked for meanwhile');
});
