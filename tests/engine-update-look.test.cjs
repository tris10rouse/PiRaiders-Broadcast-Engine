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
const { createUpdateLook, folderSignature, LOOK_MS, RETRY_MS, RETRY_MAX_MS } = require('../scripts/lib/engine-update-look.cjs');

const DAY = Date.parse('2026-12-17T20:00:00.000Z');
const NIGHT = Date.parse('2026-12-18T08:00:00.000Z');
const ID = '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b';
const KEY = { keyId: 'k2', secret: Buffer.alloc(32, 7) };
const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const scratch = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-look-')); made.push(dir); return dir; };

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
const offerOf = (mode = 'fast', v = '1.4.3') => ({ code: 'UPDATE_READY', refused: [{ version: '1.5.0', code: 'UPDATE_NOTE_MAC' }],
  update: { version: v, commit: '2'.repeat(40), kind: 'full', appliesTo: null, buildSha256: 'b'.repeat(64), manifestSha256: 'c'.repeat(64),
    mode, now: false, completedAt: '2026-12-17T19:00:00Z' } });
const clear = (more = {}) => ({ utcOffsetMinutes: -360, engineGames: [], courierGames: [], onOutput: false, loading: false, copying: false, courierPass: false, ...more });

function setup({ mode = 'fast', at = DAY, inputs = [clear()], offer = null, restart = null, unpackBeside = null, close = null, reopen = null, readInstalled = null, switching = sw, told = undefined } = {}) {
  const parent = scratch();
  const home = version(path.join(parent, 'PiRaiders-Development'), '1'.repeat(40), '1.4.2');
  const installedLongAgo = new Date(DAY - 30 * 86400000);
  fs.utimesSync(path.join(home, ...unpack.INSTALLED_FILE.split('/')), installedLongAgo, installedLongAgo);
  const exchange = path.join(parent, 'exchange');
  writeTree(exchange, { 'Engine updates/1.4.3/release-manifest.json': '{}', 'Engine updates/1.4.3/complete-x.json': '{}' });
  const calls = { check: 0, unpack: 0, restart: 0, closed: 0, reopened: 0, order: [], inputs: 0, timers: [] };
  const clock = { now: at };
  const unpackStandIn = { ...unpack, unpackBeside: async options => {
    calls.unpack++;
    assert.equal(options.installedRoot, home);
    if (unpackBeside) return unpackBeside(options, calls);
    if (fs.existsSync(options.outDir)) return { code: 'UPDATE_OUTPUT_EXISTS' };
    version(options.outDir, '2'.repeat(40), '1.4.3');
    return { code: 'UPDATE_UNPACKED' };
  } };
  if (readInstalled) unpackStandIn.readInstalled = readInstalled;
  const look = createUpdateLook({
    home, root: home, now: () => clock.now,
    context: async () => ({ exchangeFolder: exchange, installationId: ID, key: KEY }),
    timingInput: async () => { const i = Math.min(calls.inputs++, inputs.length - 1); return inputs[i]; },
    check: async options => {
      calls.check++;
      if (offer) return offer(options, calls);
      assert.equal(options.installed.version, '1.4.2');
      return offerOf(mode);
    },
    unpack: unpackStandIn, switching, ...(told ? { told } : {}),
    courier: {
      close: async () => { calls.closed++; calls.order.push('courier'); if (close) await close(clock, calls); },
      reopen: async () => { calls.reopened++; calls.order.push('reopen'); if (reopen) await reopen(calls); },
    },
    restart: async () => { calls.restart++; calls.order.push('restart'); if (restart) await restart(calls); },
    setTimer: (fn, ms) => { const t = { fn, ms }; calls.timers.push(t); return t; },
    clearTimer: t => { t.cleared = true; },
  });
  return { parent, home, exchange, calls, clock, look, fresh: path.join(parent, 'PiRaiders-Engine-A') };
}
const recordOf = home => JSON.parse(fs.readFileSync(path.join(home, ...sw.RECORD_FILE.split('/')), 'utf8'));
const hasRecord = home => fs.existsSync(path.join(home, ...sw.RECORD_FILE.split('/')));

test('Fast installs at the next look: unpacked beside, the switch asked, the courier closed, then the restart', async () => {
  const s = setup();
  const answer = await s.look.start();
  assert.equal(answer.code, 'UPDATE_RESTARTING');
  assert.equal(answer.offered, '1.4.3');
  assert.equal(answer.installed, '1.4.2');
  assert.equal(answer.mode, 'fast');
  assert.deepEqual(s.calls.order, ['courier', 'restart']);
  const record = recordOf(s.home);
  assert.equal(record.state, 'pending');
  assert.equal(record.target, 'PiRaiders-Engine-A');
  assert.ok(fs.existsSync(s.fresh));
  assert.equal(s.calls.timers.length, 0, 'no further look once the restart was asked');
  assert.equal((await s.look.look()).code, 'UPDATE_RESTARTING');
  assert.equal(s.calls.check, 1);
});

test('an update asked for mid-copy waits, nothing unpacked, and installs at the look after the copy', async () => {
  const s = setup({ inputs: [clear({ copying: true }), clear()] });
  const first = await s.look.start();
  assert.equal(first.code, 'UPDATE_WAIT_COPYING');
  assert.equal(s.calls.unpack, 0);
  assert.equal(hasRecord(s.home), false);
  assert.equal(s.calls.restart, 0);
  assert.equal(s.calls.timers.length, 1);
  assert.equal(s.calls.timers[0].ms, LOOK_MS);
  assert.equal((await s.look.look()).code, 'UPDATE_RESTARTING');
  assert.equal(s.calls.unpack, 1);
});

test('a courier pass under way holds it; the restart waits for the courier to close', async () => {
  const s = setup({ inputs: [clear({ courierPass: true }), clear()] });
  assert.equal((await s.look.start()).code, 'UPDATE_WAIT_COURIER_PASS');
  assert.equal(s.calls.unpack, 0);
  let finish, started;
  const closing = new Promise(resolve => { started = resolve; });
  const order = [];
  const slow = createUpdateLook({
    home: s.home, root: s.home, now: () => DAY,
    context: async () => ({ exchangeFolder: s.exchange, installationId: ID, key: KEY }),
    timingInput: async () => clear(), check: async () => offerOf('fast'),
    unpack: { ...unpack, unpackBeside: async ({ outDir }) => { version(outDir, '2'.repeat(40), '1.4.3'); return { code: 'UPDATE_UNPACKED' }; } },
    courier: { close: () => new Promise(resolve => { order.push('closing'); started(); finish = () => { order.push('closed'); resolve(); }; }), reopen: async () => {} },
    restart: async () => { order.push('restart'); },
    setTimer: () => ({}), clearTimer: () => {},
  });
  const pending = slow.look();
  await closing;
  assert.deepEqual(order, ['closing']);
  assert.equal(slow.status().code, 'UPDATE_RESTARTING');
  finish();
  await pending;
  assert.deepEqual(order, ['closing', 'closed', 'restart']);
});

test('a game known only from a courier list holds it, before and while it is on', async () => {
  const soon = { start: '2026-12-17T21:30:00Z', end: '2026-12-18T00:30:00Z' };
  const on = { start: '2026-12-17T19:30:00Z', end: '2026-12-17T22:30:00Z' };
  const a = setup({ inputs: [clear({ courierGames: [soon] })] });
  assert.equal((await a.look.start()).code, 'UPDATE_WAIT_GAME_SOON');
  const b = setup({ inputs: [clear({ courierGames: [on] })] });
  assert.equal((await b.look.start()).code, 'UPDATE_WAIT_GAME_ON');
  for (const s of [a, b]) { assert.equal(s.calls.unpack, 0); assert.equal(hasRecord(s.home), false); }
});

test('Safe waits for the night, then installs; lists that cannot be read hold', async () => {
  const day = setup({ mode: 'safe' });
  assert.equal((await day.look.start()).code, 'UPDATE_WAIT_NIGHT');
  const night = setup({ mode: 'safe', at: NIGHT });
  assert.equal((await night.look.start()).code, 'UPDATE_RESTARTING');
  const unknown = setup({ inputs: [{ onOutput: false }] });
  assert.equal((await unknown.look.start()).code, 'UPDATE_WAIT_GAMES_UNKNOWN');
  const thrown = setup();
  const failing = createUpdateLook({ home: thrown.home, root: thrown.home, now: () => DAY,
    context: async () => ({ exchangeFolder: thrown.exchange, installationId: ID, key: KEY }),
    timingInput: async () => { throw Error('no lists'); }, check: async () => offerOf('fast'), restart: async () => {},
    setTimer: () => ({}), clearTimer: () => {} });
  assert.equal((await failing.look()).code, 'UPDATE_WAIT_GAMES_UNKNOWN');
});

test('Safe installs once a night: an install already made tonight holds the next', async () => {
  const s = setup({ mode: 'safe', at: NIGHT });
  const file = path.join(s.home, ...unpack.INSTALLED_FILE.split('/'));
  const tonight = new Date(NIGHT - 30 * 60000);
  fs.utimesSync(file, tonight, tonight);
  assert.equal((await s.look.start()).code, 'UPDATE_WAIT_INSTALLED_TONIGHT');
});

test('a version that went back is not tried again by itself; Update now tries it', async () => {
  const s = setup();
  writeTree(s.home, { [sw.RECORD_FILE]: JSON.stringify({ format: sw.FORMAT, formatVersion: 1, state: 'settled', current: null, previous: null,
    target: null, since: null, quietUntil: null, discard: [], wentBack: { from: '1.4.3', to: '1.4.2', code: 'UPDATE_DID_NOT_START', at: '2026-12-17T19:00:00.000Z' } }) });
  const held = await s.look.start();
  assert.equal(held.code, 'UPDATE_WAIT_WENT_BACK');
  assert.deepEqual(held.wentBack, { from: '1.4.3', to: '1.4.2', code: 'UPDATE_DID_NOT_START', at: '2026-12-17T19:00:00.000Z' });
  assert.equal(s.calls.unpack, 0);
  assert.equal((await s.look.look({ asked: true })).code, 'UPDATE_RESTARTING');
  assert.equal(recordOf(s.home).wentBack, null);
});

test('a switch refused after the unpack (a game came in) removes the folder it made, and nothing restarts', async () => {
  const soon = { start: '2026-12-17T21:00:00Z', end: '2026-12-18T00:00:00Z' };
  const s = setup({ inputs: [clear(), clear({ engineGames: [soon] })] });
  const answer = await s.look.start();
  assert.equal(answer.code, 'UPDATE_WAIT_GAME_SOON');
  assert.equal(s.calls.unpack, 1);
  assert.equal(fs.existsSync(s.fresh), false);
  assert.equal(hasRecord(s.home), false);
  assert.equal(s.calls.restart, 0);
  assert.equal(s.calls.closed, 0);
});

test('a trial or pending switch already in the record is left alone', async () => {
  const s = setup();
  version(path.join(s.parent, 'PiRaiders-Other'), '3'.repeat(40), '1.4.4');
  writeTree(s.home, { [sw.RECORD_FILE]: JSON.stringify({ format: sw.FORMAT, formatVersion: 1, state: 'pending', current: null, previous: null,
    target: 'PiRaiders-Other', since: '2026-12-17T19:50:00.000Z', quietUntil: '2026-12-17T20:10:00.000Z', discard: [], wentBack: null }) });
  assert.equal((await s.look.start()).code, 'SWITCH_BUSY');
  assert.equal(s.calls.unpack, 0);
});

test('one look at a time, and the build is checked again only when something changed', async () => {
  const s = setup({ inputs: [clear({ onOutput: true })] });
  let inside = 0, most = 0;
  const gate = [];
  const look = createUpdateLook({ home: s.home, root: s.home, now: () => DAY,
    context: async () => ({ exchangeFolder: s.exchange, installationId: ID, key: KEY }), timingInput: async () => clear({ onOutput: true }),
    check: async () => { inside++; most = Math.max(most, inside); await new Promise(resolve => gate.push(resolve)); inside--; return offerOf('fast'); },
    restart: async () => {}, setTimer: () => ({}), clearTimer: () => {} });
  const first = look.look(), second = look.look();
  while (gate.length < 1) await new Promise(resolve => setImmediate(resolve));
  gate.shift()();
  assert.equal((await first).code, 'UPDATE_WAIT_ON_OUTPUT');
  assert.equal((await second).code, 'UPDATE_WAIT_ON_OUTPUT');
  assert.equal(most, 1);
  assert.equal(gate.length, 0, 'the second look used the first answer: nothing in the folder changed');

  assert.equal((await s.look.start()).code, 'UPDATE_WAIT_ON_OUTPUT');
  assert.equal((await s.look.look()).code, 'UPDATE_WAIT_ON_OUTPUT');
  assert.equal(s.calls.check, 1);
  writeTree(s.exchange, { 'Engine updates/1.4.3/part-001.bin': 'part' });
  assert.equal((await s.look.look()).code, 'UPDATE_WAIT_ON_OUTPUT');
  assert.equal(s.calls.check, 2);
  const before = await folderSignature(s.exchange);
  const part = path.join(s.exchange, 'Engine updates', '1.4.3', 'part-001.bin');
  const later = new Date(fs.statSync(part).mtimeMs + 60000);
  fs.writeFileSync(part, 'PART');
  fs.utimesSync(part, later, later);
  assert.notEqual(await folderSignature(s.exchange), before);
});

test('every minute: the next look is set after each one, and close stops it', async () => {
  const s = setup({ inputs: [clear({ loading: true })] });
  await s.look.start();
  assert.equal(s.calls.timers.length, 1);
  s.calls.timers[0].fn();
  assert.equal((await s.look.look()).code, 'UPDATE_WAIT_LOADING');
  assert.equal(s.calls.timers.length, 2, 'the timed look set the next one; a look asked meanwhile adds none');
  assert.equal(s.calls.timers[1].cleared, undefined);
  await s.look.close();
  assert.equal(s.calls.timers[1].cleared, true);
  assert.equal((await s.look.look()).code, 'UPDATE_LOOK_CLOSED');
  assert.equal(s.calls.timers.length, 2);
});

test('the status is codes, versions and the mode only: never a path or a key; not paired is a code', async () => {
  const s = setup({ inputs: [clear({ onOutput: true })] });
  const answer = await s.look.start();
  const text = JSON.stringify(answer);
  assert.ok(!text.includes(s.parent));
  assert.ok(!text.includes(KEY.secret.toString('hex')));
  assert.deepEqual(answer.refused, [{ version: '1.5.0', code: 'UPDATE_NOTE_MAC' }]);
  const unpaired = createUpdateLook({ home: s.home, root: s.home, now: () => DAY,
    context: async () => ({ exchangeFolder: s.exchange, installationId: ID, key: null }), timingInput: async () => clear(),
    restart: async () => {}, setTimer: () => ({}), clearTimer: () => {} });
  assert.equal((await unpaired.look()).code, 'UPDATE_NOT_PAIRED');
  assert.throws(() => createUpdateLook({ home: 'relative', root: s.home }), { code: 'UPDATE_OPTIONS_INVALID' });
});

const fault = code => Object.assign(Error(code), { code });
const settledOrNone = home => !hasRecord(home) || (recordOf(home).state === 'settled' && recordOf(home).target === null);

test('the quiet time ends while the courier finishes its pass: no restart, the switch dropped, the folder removed, the courier back', async () => {
  const s = setup({ close: async clock => { clock.now = DAY + sw.QUIET_MS + 60000; } });
  const answer = await s.look.start();
  assert.equal(answer.code, 'UPDATE_QUIET_PASSED');
  assert.equal(s.calls.restart, 0);
  assert.deepEqual(s.calls.order, ['courier', 'reopen']);
  assert.ok(settledOrNone(s.home));
  assert.equal(fs.existsSync(s.fresh), false);
  assert.equal(s.calls.timers.length, 1, 'the looks go on');
  assert.equal(s.look.status().failed, 'UPDATE_QUIET_PASSED');
});

test('a game that comes on while the courier finishes its pass stops the switch before the restart', async () => {
  const on = { start: '2026-12-17T19:30:00Z', end: '2026-12-17T22:30:00Z' };
  const s = setup({ inputs: [clear(), clear(), clear({ engineGames: [on] })] });
  const answer = await s.look.start();
  assert.equal(answer.code, 'UPDATE_WAIT_GAME_ON');
  assert.equal(s.calls.restart, 0);
  assert.equal(s.calls.reopened, 1);
  assert.ok(settledOrNone(s.home));
  assert.equal(fs.existsSync(s.fresh), false);
});

test('a went-back note survives a switch that was dropped', async () => {
  const wentBack = { from: '1.4.1', to: '1.4.2', code: 'UPDATE_DID_NOT_START', at: '2026-12-17T19:00:00.000Z' };
  const s = setup({ close: async clock => { clock.now = DAY + sw.QUIET_MS + 60000; } });
  writeTree(s.home, { [sw.RECORD_FILE]: JSON.stringify({ format: sw.FORMAT, formatVersion: 1, state: 'settled', current: null, previous: null,
    target: null, since: null, quietUntil: null, discard: [], wentBack }) });
  assert.equal((await s.look.start()).code, 'UPDATE_QUIET_PASSED');
  assert.deepEqual(recordOf(s.home).wentBack, wentBack);
  assert.equal(recordOf(s.home).state, 'settled');
});

test('a restart that fails reopens the courier, drops the switch, and the looks go on after a wait', async () => {
  const s = setup({ restart: async calls => { if (calls.restart === 1) throw Error('no restart'); } });
  const answer = await s.look.start();
  assert.equal(answer.code, 'UPDATE_RESTART_FAILED');
  assert.deepEqual(s.calls.order, ['courier', 'restart', 'reopen']);
  assert.ok(settledOrNone(s.home));
  assert.equal(fs.existsSync(s.fresh), false);
  assert.equal(s.calls.timers.length, 1);
  const waiting = await s.look.look();
  assert.equal(waiting.code, 'UPDATE_WAIT_RETRY');
  assert.equal(waiting.failed, 'UPDATE_RESTART_FAILED');
  assert.equal(s.calls.unpack, 1);
  s.clock.now += RETRY_MS;
  assert.equal((await s.look.look()).code, 'UPDATE_RESTARTING');
  assert.equal(s.calls.restart, 2);
  assert.equal(recordOf(s.home).state, 'pending');
});

test('an unpack that fails is not tried again every minute: it waits longer each time, until the folder changes', async () => {
  const s = setup({ unpackBeside: async () => { throw fault('UPDATE_BUILD_MISMATCH'); } });
  assert.equal((await s.look.start()).code, 'UPDATE_BUILD_MISMATCH');
  assert.equal((await s.look.look()).code, 'UPDATE_WAIT_RETRY');
  s.clock.now += LOOK_MS;
  assert.equal((await s.look.look()).code, 'UPDATE_WAIT_RETRY');
  assert.equal(s.calls.unpack, 1);
  s.clock.now += RETRY_MS;
  assert.equal((await s.look.look()).code, 'UPDATE_BUILD_MISMATCH');
  assert.equal(s.calls.unpack, 2);
  s.clock.now += RETRY_MS;
  assert.equal((await s.look.look()).code, 'UPDATE_WAIT_RETRY', 'the second wait is longer');
  s.clock.now += RETRY_MS;
  assert.equal((await s.look.look()).code, 'UPDATE_BUILD_MISMATCH');
  assert.equal(s.calls.unpack, 3);
  writeTree(s.exchange, { 'Engine updates/1.4.3/part-001.bin': 'part' });
  assert.equal((await s.look.look()).code, 'UPDATE_BUILD_MISMATCH', 'a changed folder is tried at once');
  assert.equal(s.calls.unpack, 4);
  assert.equal((await s.look.look({ asked: true })).code, 'UPDATE_BUILD_MISMATCH', 'Update now tries at once');
  assert.equal(s.calls.unpack, 5);
});

test('a switch refused after every unpack is not unpacked again every minute', async () => {
  const s = setup({ unpackBeside: async ({ outDir }) => { fs.mkdirSync(outDir, { recursive: true }); return { code: 'UPDATE_UNPACKED' }; } });
  assert.equal((await s.look.start()).code, 'SWITCH_TARGET_INVALID');
  assert.equal(fs.existsSync(s.fresh), false);
  assert.equal((await s.look.look()).code, 'UPDATE_WAIT_RETRY');
  assert.equal(s.calls.unpack, 1);
});

test('each look says only what it found: nothing kept from the look before', async () => {
  let ready = true;
  const s = setup({ offer: () => (ready ? offerOf('fast') : { code: 'UPDATE_NONE', refused: [] }), inputs: [clear({ onOutput: true })] });
  writeTree(s.home, { [sw.RECORD_FILE]: JSON.stringify({ format: sw.FORMAT, formatVersion: 1, state: 'settled', current: null, previous: null,
    target: null, since: null, quietUntil: null, discard: [], wentBack: { from: '1.4.1', to: '1.4.2', code: 'UPDATE_DID_NOT_START', at: '2026-12-17T19:00:00.000Z' } }) });
  const first = await s.look.start();
  assert.equal(first.mode, 'fast');
  assert.ok(first.wentBack);
  ready = false;
  writeTree(s.exchange, { 'Engine updates/1.4.3/part-001.bin': 'part' });
  writeTree(s.home, { [sw.RECORD_FILE]: JSON.stringify({ ...recordOf(s.home), wentBack: null }) });
  const second = await s.look.look();
  assert.equal(second.code, 'UPDATE_NONE');
  assert.equal(second.offered, null);
  assert.equal(second.mode, null);
  assert.equal(second.wentBack, null);
  assert.deepEqual(second.refused, []);
  assert.equal(second.installed, '1.4.2');
});

test('an installed version that cannot be read now skips the look; none at all is a build put there by hand', async () => {
  let reads = 0;
  const s = setup({ readInstalled: async root => (++reads === 1 ? null : unpack.readInstalled(root)) });
  const skipped = await s.look.start();
  assert.equal(skipped.code, 'UPDATE_INSTALLED_UNREADABLE');
  assert.equal(skipped.installed, null);
  assert.equal(s.calls.check, 0);
  assert.equal(s.calls.unpack, 0);
  assert.equal((await s.look.look()).code, 'UPDATE_RESTARTING');

  const seen = [];
  const hand = setup({ offer: options => { seen.push(options.installed); return { code: 'UPDATE_NONE', refused: [], own: '1.4.2' }; } });
  fs.rmSync(path.join(hand.home, ...unpack.INSTALLED_FILE.split('/')));
  assert.equal((await hand.look.start()).code, 'UPDATE_NONE');
  assert.deepEqual(seen, [null]);
});

const byHand = (more = {}) => {
  const seen = [];
  const s = setup({ ...more, offer: (options, calls) => { seen.push({ ...options }); return more.answer(options, calls); } });
  fs.rmSync(path.join(s.home, ...unpack.INSTALLED_FILE.split('/')));
  return { ...s, seen };
};

test('Q-159: a build installed by hand asks with its own commit; above its own version it installs, and says that version', async () => {
  const s = byHand({ answer: () => ({ ...offerOf('fast'), own: '1.4.2' }) });
  const done = await s.look.start();
  assert.equal(done.code, 'UPDATE_RESTARTING');
  assert.equal(done.installed, '1.4.2');
  assert.equal(s.seen[0].installed, null);
  assert.equal(s.seen[0].ownCommit, '1'.repeat(40));
  assert.equal(s.calls.unpack, 1);
});

test('Q-159: a build installed by hand whose version no note names installs nothing, not even on Update now', async () => {
  const s = byHand({ answer: () => ({ ...offerOf('fast'), own: null }) });
  const held = await s.look.start();
  assert.equal(held.code, 'UPDATE_OWN_VERSION_UNKNOWN');
  assert.equal(held.installed, null);
  assert.equal(held.offered, null);
  assert.equal(s.calls.unpack, 0);
  assert.equal((await s.look.look()).code, 'UPDATE_OWN_VERSION_UNKNOWN');
  assert.equal((await s.look.updateNow()).code, 'UPDATE_OWN_VERSION_UNKNOWN');
  assert.equal((await s.look.updateNow({ confirmed: true })).code, 'UPDATE_OWN_VERSION_UNKNOWN');
  assert.equal(s.calls.unpack, 0);
  assert.equal(hasRecord(s.home), false);

  const bare = byHand({ answer: () => ({ code: 'UPDATE_NONE', refused: [] }) });
  fs.rmSync(path.join(bare.home, packs.BUILD_MANIFEST));
  assert.equal((await bare.look.start()).code, 'UPDATE_OWN_VERSION_UNKNOWN');
  assert.equal(Object.hasOwn(bare.seen[0], 'ownCommit'), false);

  const unpaired = byHand({ answer: () => ({ code: 'UPDATE_NOT_PAIRED', refused: [] }) });
  assert.equal((await unpaired.look.start()).code, 'UPDATE_NOT_PAIRED');
});

test('Q-159: a kept answer read again for one version still knows the build\'s own version', async () => {
  const s = byHand({ answer: (options, calls) => (calls.check === 1
    ? { code: 'UPDATE_NONE', refused: [{ version: '1.4.3', code: 'UPDATE_NOTE_MISSING' }], own: '1.4.2' }
    : { ...offerOf('fast'), refused: [], own: '1.4.2' }) });
  assert.equal((await s.look.start()).code, 'UPDATE_NONE');
  const again = await s.look.look();
  assert.deepEqual(s.seen[1].only, ['1.4.3']);
  assert.equal(again.code, 'UPDATE_RESTARTING');
  assert.equal(again.installed, '1.4.2');
});

test('Q-159: a version read again that now names the build\'s own version replaces the unknown one kept', async () => {
  const s = byHand({ answer: (options, calls) => (calls.check === 1
    ? { code: 'UPDATE_NONE', refused: [{ version: '1.4.2', code: 'UPDATE_NOTE_MISSING' }], own: null }
    : { code: 'UPDATE_NONE', refused: [], own: '1.4.2' }) });
  assert.equal((await s.look.start()).code, 'UPDATE_OWN_VERSION_UNKNOWN');
  const again = await s.look.look();
  assert.deepEqual(s.seen[1].only, ['1.4.2']);
  assert.equal(again.code, 'UPDATE_NONE');
  assert.equal(again.installed, '1.4.2');
});

test('Q-159: a build manifest that cannot be read is read again only once the updates folder changes', async () => {
  const s = byHand({ answer: () => ({ code: 'UPDATE_NONE', refused: [] }) });
  const manifest = path.join(s.home, packs.BUILD_MANIFEST);
  const bytes = fs.readFileSync(manifest);
  fs.rmSync(manifest);
  assert.equal((await s.look.start()).code, 'UPDATE_OWN_VERSION_UNKNOWN');
  fs.writeFileSync(manifest, bytes);
  await s.look.look();
  assert.equal(Object.hasOwn(s.seen.at(-1), 'ownCommit'), false);
  writeTree(s.exchange, { 'Engine updates/1.4.4/release-manifest.json': '{}' });
  await s.look.look();
  assert.equal(s.seen.at(-1).ownCommit, '1'.repeat(40));
});

test('Q-159: an installed version on file is asked without the build\'s commit', async () => {
  const s = setup({ offer: options => { assert.equal(Object.hasOwn(options, 'ownCommit'), false); return { code: 'UPDATE_NONE', refused: [] }; } });
  assert.equal((await s.look.start()).code, 'UPDATE_NONE');
});

test('a courier without a way back is refused', () => {
  const s = setup();
  assert.throws(() => createUpdateLook({ home: s.home, root: s.home, context: async () => ({}), timingInput: async () => clear(),
    restart: async () => {}, courier: { close: async () => {} } }), { code: 'UPDATE_OPTIONS_INVALID' });
});

const pendingTo = (home, name) => hasRecord(home) && recordOf(home).state === 'pending' && recordOf(home).target === name;

test('a close during the courier pass: no restart after it; the switch dropped, the folder removed, the courier left shut', async () => {
  let closed;
  const s = setup({ close: async (clock, calls) => { closed = s.look.close(); } });
  const answer = await s.look.start();
  await closed;
  assert.equal(answer.code, 'UPDATE_LOOK_CLOSED');
  assert.equal(s.calls.restart, 0);
  assert.equal(s.calls.reopened, 0);
  assert.ok(settledOrNone(s.home));
  assert.equal(fs.existsSync(s.fresh), false);
  assert.equal(answer.failed, null);
  assert.equal(s.calls.timers.length, 0);
  assert.equal((await s.look.look()).code, 'UPDATE_LOOK_CLOSED');
});

test('a close while the timing is asked again after the pass: no restart', async () => {
  let s, closed;
  s = setup({ inputs: [clear()] });
  let reads = 0;
  const look = createUpdateLook({ home: s.home, root: s.home, now: () => DAY,
    context: async () => ({ exchangeFolder: s.exchange, installationId: ID, key: KEY }),
    timingInput: async () => { if (++reads === 3) closed = look.close(); return clear(); },
    check: async () => offerOf('fast'),
    unpack: { ...unpack, unpackBeside: async ({ outDir }) => { version(outDir, '2'.repeat(40), '1.4.3'); return { code: 'UPDATE_UNPACKED' }; } },
    courier: { close: async () => {}, reopen: async () => { s.calls.reopened++; } },
    restart: async () => { s.calls.restart++; }, setTimer: () => ({}), clearTimer: () => {} });
  assert.equal((await look.look()).code, 'UPDATE_LOOK_CLOSED');
  await closed;
  assert.equal(s.calls.restart, 0);
  assert.ok(settledOrNone(s.home));
  assert.equal(fs.existsSync(s.fresh), false);
});

test('a courier that does not close: no restart, the switch dropped, the folder removed, the courier reopened, then a wait', async () => {
  const s = setup({ close: async () => { throw Error('busy'); } });
  const answer = await s.look.start();
  assert.equal(answer.code, 'UPDATE_RESTART_FAILED');
  assert.equal(answer.failed, 'UPDATE_RESTART_FAILED');
  assert.equal(s.calls.restart, 0);
  assert.deepEqual(s.calls.order, ['courier', 'reopen']);
  assert.ok(settledOrNone(s.home));
  assert.equal(fs.existsSync(s.fresh), false);
  assert.equal((await s.look.look()).code, 'UPDATE_WAIT_RETRY');
});

test('a courier that does not reopen is tried again at each look before anything else, until it does', async () => {
  const s = setup({ restart: async () => { throw Error('no restart'); }, reopen: async calls => { if (calls.reopened <= 2) throw Error('shut'); } });
  const answer = await s.look.start();
  assert.equal(answer.code, 'UPDATE_RESTART_FAILED');
  assert.ok(settledOrNone(s.home), 'the switch is dropped even so');
  assert.equal(fs.existsSync(s.fresh), false);
  assert.equal(s.calls.reopened, 1);
  const checks = s.calls.check;
  assert.equal((await s.look.look()).code, 'UPDATE_RESTART_FAILED');
  assert.equal(s.calls.reopened, 2);
  assert.equal(s.calls.check, checks, 'nothing else is done while the courier is shut');
  s.clock.now += LOOK_MS;
  assert.equal((await s.look.look()).code, 'UPDATE_WAIT_RETRY');
  assert.equal(s.calls.reopened, 3);
  assert.equal((await s.look.look()).code, 'UPDATE_WAIT_RETRY');
  assert.equal(s.calls.reopened, 3, 'reopened once it worked');
});

for (const [name, cancel] of [
  ['throws', async () => { throw fault('SWITCH_WRITE_FAILED'); }],
  ['answers busy', async () => ({ code: 'SWITCH_BUSY' })],
]) {
  test('a switch that cannot be dropped (' + name + '): the folder kept, the code shown, and dropped at the next look', async () => {
    let fails = 1;
    const switching = { ...sw, cancelSwitch: async options => (fails-- > 0 ? cancel(options) : sw.cancelSwitch(options)) };
    const s = setup({ switching, restart: async () => { throw Error('no restart'); } });
    const answer = await s.look.start();
    const code = name === 'throws' ? 'SWITCH_WRITE_FAILED' : 'SWITCH_BUSY';
    assert.equal(answer.code, code);
    assert.equal(answer.failed, 'UPDATE_RESTART_FAILED');
    assert.ok(pendingTo(s.home, 'PiRaiders-Engine-A'));
    assert.ok(fs.existsSync(s.fresh), 'a folder the record still names is kept');
    assert.equal(s.calls.reopened, 1);
    const next = await s.look.look();
    assert.equal(next.code, 'UPDATE_WAIT_RETRY');
    assert.ok(settledOrNone(s.home));
    assert.equal(fs.existsSync(s.fresh), false);
  });
}

test('a switch that still cannot be dropped keeps being tried; one the record no longer names is let go', async () => {
  let fails = 2;
  const switching = { ...sw, cancelSwitch: async options => (fails-- > 0 ? { code: 'SWITCH_BUSY' } : sw.cancelSwitch(options)) };
  const s = setup({ switching, restart: async () => { throw Error('no restart'); } });
  assert.equal((await s.look.start()).code, 'SWITCH_BUSY');
  assert.equal((await s.look.look()).code, 'SWITCH_BUSY');
  assert.equal(s.calls.check, 1, 'nothing else is done while it is pending');
  assert.ok(fs.existsSync(s.fresh));
  s.clock.now += LOOK_MS;
  assert.equal((await s.look.look()).code, 'UPDATE_WAIT_RETRY');
  assert.equal(fs.existsSync(s.fresh), false);

  let left = 1;
  const other = { ...sw, cancelSwitch: async options => (left-- > 0 ? { code: 'SWITCH_BUSY' } : sw.cancelSwitch(options)) };
  const t = setup({ switching: other, restart: async () => { throw Error('no restart'); } });
  assert.equal((await t.look.start()).code, 'SWITCH_BUSY');
  await sw.cancelSwitch({ home: t.home, to: 'PiRaiders-Engine-A' });
  assert.equal((await t.look.look()).code, 'UPDATE_WAIT_RETRY');
  assert.equal(fs.existsSync(t.fresh), false, 'a folder the record no longer names is removed');
  t.clock.now += RETRY_MS;
  assert.equal((await t.look.look()).code, 'UPDATE_RESTART_FAILED', 'the same version unpacked and asked again later');
  assert.equal(t.calls.unpack, 2);
});

test('an update takes the first free of the three fixed folders, and never one in use or one that is not an old Engine', async () => {
  const settled = (home, more) => { const file = path.join(home, ...sw.RECORD_FILE.split('/')); fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ format: sw.FORMAT, formatVersion: 1, state: 'settled', current: null, previous: null, target: null, since: null, quietUntil: null, discard: [], wentBack: null, ...more })); };
  for (const [taken, record, expected] of [
    [['A'], null, 'PiRaiders-Engine-B'],
    [['A', 'B'], null, 'PiRaiders-Engine-C'],
    [['A', 'B', 'C'], null, 'PiRaiders-Engine-1.4.3'],
    [[], { current: 'PiRaiders-Engine-A' }, 'PiRaiders-Engine-B'],
  ]) {
    const s = setup();
    for (const letter of taken) writeTree(path.join(s.parent, 'PiRaiders-Engine-' + letter), { 'keep.txt': 'made by hand' });
    if (record) settled(s.home, record);
    assert.equal((await s.look.start()).code, 'UPDATE_RESTARTING', expected);
    assert.equal(recordOf(s.home).target, expected);
    for (const letter of taken) assert.ok(fs.existsSync(path.join(s.parent, 'PiRaiders-Engine-' + letter, 'keep.txt')));
  }
});

test('a folder the record names after all is left to removeOld', async () => {
  const switching = { ...sw, cancelSwitch: async () => ({ code: 'SWITCH_BUSY' }) };
  const s = setup({ switching, restart: async () => { throw Error('no restart'); } });
  assert.equal((await s.look.start()).code, 'SWITCH_BUSY');
  const record = recordOf(s.home);
  fs.writeFileSync(path.join(s.home, ...sw.RECORD_FILE.split('/')), JSON.stringify({ ...record, state: 'settled', target: null, since: null,
    quietUntil: null, previous: 'PiRaiders-Engine-A' }));
  await s.look.look();
  assert.ok(fs.existsSync(s.fresh), 'the record still names it: the look does not remove it');
  await sw.removeOld({ home: s.home });
  assert.equal(fs.existsSync(s.fresh), false, 'removeOld does');
});

test('a look shares the kept videos for the version that runs, and an answer that fails stops nothing', async () => {
  const asked = [], switching = { ...sw, shareVideos: async at => { asked.push(at); throw Error('disk'); } }, s = setup({ switching });
  assert.equal((await s.look.start()).code, 'UPDATE_RESTARTING');
  assert.deepEqual(asked[0], { home: s.home, root: s.home });
});

test('a mend that keeps failing waits longer each time; the courier is tried at least every 5 minutes; Update now tries at once', async () => {
  let reads = 0, broken = false;
  const switching = { ...sw, cancelSwitch: async () => ({ code: 'SWITCH_BUSY' }),
    readRecord: async home => { reads++; if (broken) throw fault('SWITCH_RECORD_INVALID'); return sw.readRecord(home); } };
  const s = setup({ switching, restart: async () => { throw Error('no restart'); } });
  assert.equal((await s.look.start()).code, 'SWITCH_BUSY');
  broken = true;
  const tries = () => reads;
  const before = tries();
  assert.equal((await s.look.look()).code, 'SWITCH_RECORD_INVALID');
  assert.equal(tries(), before + 1);
  for (let count = 1; count <= 12; count++) {
    const wait = Math.min(LOOK_MS * 2 ** (count - 1), RETRY_MAX_MS);
    s.clock.now += wait - 1;
    assert.equal((await s.look.look()).code, 'SWITCH_RECORD_INVALID');
    assert.equal(tries(), before + count, 'nothing tried inside the wait (' + count + ')');
    s.clock.now += 1;
    assert.equal((await s.look.look()).code, 'SWITCH_RECORD_INVALID');
    assert.equal(tries(), before + count + 1);
  }
  assert.equal((await s.look.look({ asked: true })).code, 'SWITCH_RECORD_INVALID');
  assert.equal(tries(), before + 14, 'Update now tries at once');

  const t = setup({ restart: async () => { throw Error('no restart'); }, reopen: async () => { throw Error('shut'); } });
  await t.look.start();
  let gap = 0;
  for (let minute = 1; minute <= 60; minute++) {
    const reopened = t.calls.reopened;
    t.clock.now += LOOK_MS;
    await t.look.look();
    gap = t.calls.reopened > reopened ? 0 : gap + 1;
    assert.ok(gap < 5, 'the courier is tried again within 5 minutes');
  }
  assert.ok(t.calls.reopened < 30, 'but not every minute');
});

test('an answer from a read that may fail only now is not kept: the next look reads again', async () => {
  for (const first of [{ code: 'UPDATE_NONE', refused: [{ version: '1.4.3', code: 'UPDATE_NOTE_MISSING' }] },
    { code: 'UPDATE_READY', refused: [{ version: '1.5.0', code: 'UPDATE_MANIFEST_INVALID' }], update: offerOf().update },
    { code: 'UPDATE_FOLDER_UNREADABLE', refused: [] }]) {
    const s = setup({ inputs: [clear({ onOutput: true })], offer: (options, calls) => (calls.check === 1 ? first : offerOf('fast')) });
    await s.look.start();
    await s.look.look();
    assert.equal(s.calls.check, 2, first.code);
    await s.look.look();
    assert.equal(s.calls.check, 2, 'a sure answer is kept');
  }
  const none = setup({ inputs: [clear({ onOutput: true })], offer: () => ({ code: 'UPDATE_NONE', refused: [{ version: '1.4.3', code: 'UPDATE_NOTE_MAC' }] }) });
  await none.look.start();
  await none.look.look();
  assert.equal(none.calls.check, 1, 'a refusal the files themselves decide is kept');
});

test('a kept answer is not read again because a newer version cannot be read now: only that version is', async () => {
  const ready = { code: 'UPDATE_READY', refused: [{ version: '1.5.0', code: 'UPDATE_NOTE_MAC' }, { version: '1.4.4', code: 'UPDATE_NOTE_MISSING' }],
    update: offerOf().update };
  const seen = [];
  let fourOk = false;
  const s = setup({ inputs: [clear({ onOutput: true })], offer: options => {
    seen.push(options.only ? options.only.join() : 'all');
    if (!options.only) return ready;
    return fourOk ? { code: 'UPDATE_READY', refused: [], update: { ...offerOf().update, version: '1.4.4' } }
      : { code: 'UPDATE_NONE', refused: [{ version: '1.4.4', code: 'UPDATE_NOTE_MISSING' }] };
  } });
  const first = await s.look.start();
  assert.equal(first.offered, '1.4.3');
  for (let i = 0; i < 3; i++) {
    const next = await s.look.look();
    assert.equal(next.offered, '1.4.3');
    assert.deepEqual(next.refused.map(r => r.version + ' ' + r.code), ['1.5.0 UPDATE_NOTE_MAC', '1.4.4 UPDATE_NOTE_MISSING']);
  }
  assert.deepEqual(seen, ['all', '1.4.4', '1.4.4', '1.4.4'], 'the build offered is read once; only the version that may fail only now again');
  fourOk = true;
  const now = await s.look.look();
  assert.equal(now.offered, '1.4.4');
  assert.deepEqual(now.refused.map(r => r.version + ' ' + r.code), ['1.5.0 UPDATE_NOTE_MAC']);
  await s.look.look();
  assert.deepEqual(seen.slice(4), ['1.4.4'], 'once nothing is unsure the answer is kept whole');

  const old = [];
  const none = setup({ inputs: [clear({ onOutput: true })], offer: options => {
    old.push(options.only ? options.only.join() : 'all');
    return options.only ? { code: 'UPDATE_NONE', refused: [{ version: '1.4.4', code: 'UPDATE_NOTE_MISSING' }] }
      : { code: 'UPDATE_NONE', refused: [{ version: '1.4.4', code: 'UPDATE_NOTE_MISSING' }, { version: '1.4.3', code: 'UPDATE_BUILD_MISMATCH' }] };
  } });
  await none.look.start();
  const again = await none.look.look();
  assert.equal(again.code, 'UPDATE_NONE');
  assert.deepEqual(again.refused.map(r => r.version), ['1.4.4', '1.4.3']);
  assert.deepEqual(old, ['all', '1.4.4'], 'the older build that did not match is not hashed again');
});

test('the wait after failures stops growing at 6 hours', async () => {
  const s = setup({ unpackBeside: async () => { throw fault('UPDATE_BUILD_MISMATCH'); } });
  for (let count = 1; count <= 10; count++) {
    assert.equal((await s.look.look()).code, 'UPDATE_BUILD_MISMATCH', String(count));
    s.clock.now += Math.min(RETRY_MS * 2 ** (count - 1), RETRY_MAX_MS) - 1;
    assert.equal((await s.look.look()).code, 'UPDATE_WAIT_RETRY', String(count));
    s.clock.now += 1;
  }
  assert.equal(RETRY_MAX_MS, 6 * 60 * 60 * 1000);
});

test('Update now installs in Safe mode by day: it answers as soon as the install starts, then restarts', async () => {
  const s = setup({ mode: 'safe' });
  assert.equal((await s.look.start()).code, 'UPDATE_WAIT_NIGHT');
  let gate;
  const held = new Promise(resolve => { gate = resolve; });
  const slow = setup({ mode: 'safe', unpackBeside: async options => { await held; version(options.outDir, '2'.repeat(40), '1.4.3'); return { code: 'UPDATE_UNPACKED' }; } });
  const answer = await slow.look.updateNow();
  assert.deepEqual({ ...answer }, { code: 'UPDATE_INSTALLING', offered: '1.4.3', mode: 'safe' });
  assert.ok(Object.isFrozen(answer));
  assert.equal(slow.calls.restart, 0, 'the answer comes before the unpack ends');
  gate();
  assert.equal((await slow.look.look()).code, 'UPDATE_RESTARTING');
  assert.deepEqual(slow.calls.order, ['courier', 'restart']);
  assert.equal((await slow.look.updateNow()).code, 'UPDATE_RESTARTING', 'a press after the restart was asked starts nothing');
  assert.equal(slow.calls.unpack, 1);
  assert.equal(recordOf(slow.home).target, 'PiRaiders-Engine-A');
});

test('Update now asks first when a game starts within 2 hours; nothing is unpacked until a yes, and a yes installs', async () => {
  const soon = { start: '2026-12-17T21:30:00Z', end: '2026-12-18T00:30:00Z' };
  for (const mode of ['safe', 'fast']) {
    const s = setup({ mode, inputs: [clear({ engineGames: [soon] })] });
    const asked = await s.look.updateNow();
    assert.equal(asked.code, 'UPDATE_ASK_GAME_SOON', mode);
    assert.equal(s.look.status().code, 'UPDATE_ASK_GAME_SOON');
    assert.equal(s.calls.unpack, 0);
    assert.equal(hasRecord(s.home), false);
    assert.equal((await s.look.updateNow({ confirmed: 'yes' })).code, 'UPDATE_ASK_GAME_SOON', 'only a plain true is a yes');
    assert.equal((await s.look.updateNow({ confirmed: true })).code, 'UPDATE_INSTALLING', mode);
    assert.equal((await s.look.look()).code, 'UPDATE_RESTARTING');
    assert.equal(s.calls.restart, 1);
  }
});

test('Update now is refused while a game is on, also with a yes; and while anything is on the output', async () => {
  const on = { start: '2026-12-17T19:30:00Z', end: '2026-12-17T22:30:00Z' };
  const s = setup({ inputs: [clear({ courierGames: [on] })] });
  assert.equal((await s.look.updateNow()).code, 'UPDATE_WAIT_GAME_ON');
  assert.equal((await s.look.updateNow({ confirmed: true })).code, 'UPDATE_WAIT_GAME_ON');
  const busy = setup({ inputs: [clear({ onOutput: true })] });
  assert.equal((await busy.look.updateNow({ confirmed: true })).code, 'UPDATE_WAIT_ON_OUTPUT');
  for (const x of [s, busy]) { assert.equal(x.calls.unpack, 0); assert.equal(hasRecord(x.home), false); assert.equal(x.calls.restart, 0); }
  assert.equal((await busy.look.updateNow({ confirmed: true })).offered, '1.4.3', 'the answer names the version it holds');
});

test('Update now waits its turn behind a look under way, and after a close says closed', async () => {
  const s = setup({ inputs: [clear({ onOutput: true })] });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const look = createUpdateLook({ home: s.home, root: s.home, now: () => DAY,
    context: async () => ({ exchangeFolder: s.exchange, installationId: ID, key: KEY }), timingInput: async () => clear({ onOutput: true }),
    check: async () => { await gate; return offerOf('fast'); }, restart: async () => {}, setTimer: () => ({}), clearTimer: () => {} });
  const first = look.look();
  let done = false;
  const pressed = look.updateNow().then(value => { done = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  release();
  await first;
  assert.equal((await pressed).code, 'UPDATE_WAIT_ON_OUTPUT');
  await look.close();
  assert.equal((await look.updateNow()).code, 'UPDATE_LOOK_CLOSED');
});

test('Update now does not wait out the pause after a failed install: it installs at once', async () => {
  let fails = 1;
  const s = setup({ unpackBeside: async options => {
    if (fails-- > 0) throw fault('UPDATE_BUILD_MISMATCH');
    version(options.outDir, '2'.repeat(40), '1.4.3');
    return { code: 'UPDATE_UNPACKED' };
  } });
  assert.equal((await s.look.start()).code, 'UPDATE_BUILD_MISMATCH');
  assert.equal((await s.look.look()).code, 'UPDATE_WAIT_RETRY', 'an ordinary look waits');
  assert.equal((await s.look.updateNow()).code, 'UPDATE_INSTALLING');
  assert.equal((await s.look.look()).code, 'UPDATE_RESTARTING');
  assert.equal(s.calls.unpack, 2);
  assert.equal(s.calls.restart, 1);
});

test('Q-158: with nothing to offer, the look still says the mode it was told and a version that went back', async () => {
  const seen = [];
  const s = setup({ offer: () => ({ code: 'UPDATE_NONE', refused: [] }), told: async options => { seen.push(options); return 'fast'; } });
  const plainLook = await s.look.start();
  assert.equal(plainLook.mode, 'fast');
  assert.equal(plainLook.wentBack, null);
  assert.equal(seen[0].installed.version, '1.4.2');
  assert.equal(seen[0].installationId, ID);
  writeTree(s.home, { [sw.RECORD_FILE]: JSON.stringify({ format: sw.FORMAT, formatVersion: 1, state: 'settled', current: null, previous: null,
    target: null, since: null, quietUntil: null, discard: [], wentBack: { from: '1.4.3', to: '1.4.2', code: 'UPDATE_DID_NOT_START', at: '2026-12-17T19:00:00.000Z' } }) });
  const back = await s.look.look();
  assert.deepEqual({ ...back.wentBack }, { from: '1.4.3', to: '1.4.2', code: 'UPDATE_DID_NOT_START', at: '2026-12-17T19:00:00.000Z' });
  const failing = setup({ offer: () => ({ code: 'UPDATE_NONE', refused: [] }), told: async () => { throw Error('x'); } });
  assert.equal((await failing.look.start()).mode, null, 'a mode it cannot read is not said');
  assert.equal((await setup({ offer: () => ({ code: 'UPDATE_NONE', refused: [] }) }).look.start()).mode, null, 'the real reader, with no note there');
});
