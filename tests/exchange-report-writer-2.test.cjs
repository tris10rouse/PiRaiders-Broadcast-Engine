'use strict';
// Q-070: the writer writes version 2 (the courier's report-2.md, contract 1.0) through its one queue, counter and
// leaf (E1, E-c), with the courier module's memory kept in its own file (E-b) and nothing version 2 but the
// courier heartbeat before a first board list (E-f). Every file it writes is read back by the shared fixtures'
// rules (their context.json: the Engine installation, its feed, its board and what was published). Made up only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const report = require('../scripts/lib/exchange-report.cjs');
const {canonicalExchangeJSON} = require('../scripts/lib/exchange-fingerprints.cjs');
const {createExchangeReportWriter, HEARTBEAT_MS} = require('../scripts/lib/exchange-report-writer.cjs');

const CONTEXT = JSON.parse(fsSync.readFileSync(path.join(__dirname, 'fixtures', 'courier-report-2', 'reports', 'context.json'), 'utf8'));
const SECRET = Buffer.from(CONTEXT.keys.secretHex, 'hex');
const ENGINE_ID = Object.keys(CONTEXT.installations).find(id => CONTEXT.installations[id].kind === 'engine');
const INSTALL = CONTEXT.installations[ENGINE_ID];
const BOARD = INSTALL.boards[0];
const [[LIST, [PUBLISHED]]] = Object.entries(CONTEXT.published[BOARD]);
const DELIVERY = {boardKey: BOARD, listSequence: Number(LIST), fileKey: PUBLISHED.fileKey, version: PUBLISHED.version, job: 'logos'};
const DELIVERED = {...DELIVERY, size: PUBLISHED.size, md5: PUBLISHED.md5};
const HEART = (over = {}) => ({paused: false, boards: [{boardKey: BOARD, listSequence: Number(LIST)}],
  jobs: [{job: 'logos', state: 'ok', waitingCount: 0, folderFreeBytes: 500000000, ...over}]});
const ENGINE = {catalogSequence: 4, rebindRequired: false, waitingCount: 0};
const START = Date.UTC(2026, 11, 4, 22, 0, 0);

function base32Of(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, value = 0, out = '';
  for (const byte of bytes) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { bits -= 5; out += alphabet[(value >> bits) & 31]; value &= (1 << bits) - 1; } }
  if (bits) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}
const CODE = base32Of(SECRET);

// The shared fixtures' rules for the cases this writer can produce (report-2.md R1-R4 and D1, D5, D6; version 1 by
// its own schema): 'applied' or the refusal's code.
function readBack(leafName, message) {
  const {auth, ...unsigned} = message;
  const v2 = message.contractVersion === report.REPORT_CONTRACT_2;
  if (!v2 && message.contractVersion !== report.REPORT_CONTRACT) return 'UNKNOWN_VERSION';
  if (!(v2 ? report.validateReport2(message) : report.validateReport(message))) return 'SCHEMA_INVALID';
  if (auth.keyId !== CONTEXT.keys.current || auth.mac !== crypto.createHmac('sha256', SECRET).update(canonicalExchangeJSON(unsigned), 'utf8').digest('hex')) return 'BAD_SIGNATURE';
  if (message.installationId !== leafName) return 'WRONG_LEAF';
  const install = CONTEXT.installations[message.installationId];
  if (!install) return 'NOT_PAIRED';
  if (message.feedId !== install.feedId || message.epoch !== install.epoch) return 'FEED_MISMATCH';
  if (!v2) return 'applied';
  const board = message.delivery ? message.delivery.boardKey : message.buttonMap ? message.buttonMap.boardKey : null;
  if (board !== null && !install.boards.includes(board)) return 'NOT_PUBLISHED';
  if (message.courier && !message.courier.boards.every(item => install.boards.includes(item.boardKey))) return 'NOT_PUBLISHED';
  if (message.delivery) {
    const d = message.delivery, lists = CONTEXT.published[d.boardKey] || {};
    const hit = Object.entries(lists).some(([sequence, entries]) => Number(sequence) <= d.listSequence && Array.isArray(entries) &&
      entries.some(e => e.fileKey === d.fileKey && e.version === d.version && (message.kind !== 'delivered' || (e.size === d.size && e.md5 === d.md5))));
    if (!hit) return 'NOT_PUBLISHED';
  }
  return 'applied';
}

async function fixture(t, {parent, feedId = INSTALL.feedId, epoch = INSTALL.epoch} = {}) {
  if (!parent) {
    parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders report writer 2 ')));
    t.after(() => fs.rm(parent, {recursive: true, force: true, maxRetries: 10, retryDelay: 50}));
  }
  const folder = path.join(parent, 'Drive', 'From Engine', ENGINE_ID), stateDirectory = path.join(parent, 'private', 'reports');
  await fs.mkdir(folder, {recursive: true});
  const clock = {now: START}, timers = [];
  const writer = createExchangeReportWriter({folder, stateDirectory, feedId, epoch, engineVersion: '1.4.1'}, {
    nowMs: () => clock.now, offsetMinutes: () => -360,
    setTimeout: (fn, ms) => { const timer = {fn, ms, cleared: false}; timers.push(timer); return timer; },
    clearTimeout: timer => { timer.cleared = true; },
  });
  t.after(() => writer.close());
  const reportsDir = path.join(folder, 'reports');
  const files = async () => { try { return (await fs.readdir(reportsDir)).sort(); } catch { return []; } };
  const read = async name => JSON.parse(await fs.readFile(path.join(reportsDir, name), 'utf8'));
  const state = async name => JSON.parse(await fs.readFile(path.join(stateDirectory, name), 'utf8'));
  // Every file in the leaf read back by the fixtures' rules; returns the kinds in counter order.
  const kinds = async () => {
    const out = [];
    for (const name of await files()) { const message = await read(name); assert.equal(readBack(ENGINE_ID, message), 'applied', name + ' ' + message.kind); out.push(message.kind); }
    return out;
  };
  return {parent, folder, stateDirectory, reportsDir, writer, clock, timers, files, read, state, kinds};
}

test('one writer, one counter and one leaf for versions 1 and 2, and every file reads back as applied', async t => {
  const f = await fixture(t);
  assert.equal((await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE})).ok, true);
  assert.equal((await f.writer.heartbeat(ENGINE)).ok, true);
  assert.equal((await f.writer.boardListReceived()).ok, true);
  const delivered = await f.writer.delivered(DELIVERED);
  assert.equal(delivered.ok, true);
  assert.equal(delivered.kind, 'delivered');
  assert.equal((await f.writer.courierHeartbeat(HEART())).ok, true);
  assert.equal((await f.writer.deliveryFailed(DELIVERY, 'FILE_IN_USE')).ok, true);
  assert.equal((await f.writer.noSpace({job: 'logos', neededBytes: 99000, freeBytes: 1000})).ok, true);
  const map = {boardKey: BOARD, buttons: [{buttonKey: 'BB0001', buttonName: 'Rowlett 10/15 hype', fileName: 'Rowlett hype.mp4'}, {buttonKey: null, buttonName: 'Made here', fileName: 'Logo.png'}]};
  assert.equal((await f.writer.buttonMap(map)).ok, true);
  assert.equal((await f.writer.prepared({selectionId: 'sel_' + 'b'.repeat(32), generation: 'e1-g0000000017-' + 'a'.repeat(12), generationSequence: 17, manifestSha256: '1'.repeat(64), playbackFingerprint: 'e'.repeat(64)})).ok, true);
  assert.deepEqual(await f.kinds(), ['heartbeat', 'delivered', 'courier_heartbeat', 'delivery_failed', 'no_space', 'button_map', 'prepared']);
  const names = await f.files(), epoch = report.parseReportFileName(names[0]).reportEpoch;
  assert.deepEqual(names, [1, 2, 3, 4, 5, 6, 7].map(n => report.reportFileName(epoch, n)));
  const messages = await Promise.all(names.map(f.read));
  assert.deepEqual(messages.map(m => m.contractVersion.slice(-1)), ['1', '2', '2', '2', '2', '2', '1']);
  // The Engine keeps its feed on version 2 too (E3); the failure is the closed table's.
  for (const message of messages) assert.deepEqual([message.feedId, message.epoch], [INSTALL.feedId, INSTALL.epoch]);
  assert.deepEqual(messages[1].delivery, DELIVERED);
  assert.deepEqual(messages[3].deliveryFailure, {code: 'FILE_IN_USE', willRetry: true});
  assert.deepEqual(messages[5].buttonMap, map);
  assert.deepEqual((await fs.readdir(f.stateDirectory)).sort(), ['counter.json', 'courier.json', 'pairing.json']);
});

test('E-f: nothing version 2 but the courier heartbeat before a first board list, and the flag survives a restart', async t => {
  const f = await fixture(t);
  await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  const space = {job: 'logos', neededBytes: 99000, freeBytes: 1000};
  const map = {boardKey: BOARD, buttons: []};
  for (const answer of [await f.writer.delivered(DELIVERED), await f.writer.deliveryFailed(DELIVERY, 'NO_SPACE'), await f.writer.noSpace(space), await f.writer.buttonMap(map)])
    assert.deepEqual(answer, {ok: false, code: 'REPORT_NO_BOARD_LIST'});
  // Nothing written, no counter used, nothing remembered.
  assert.deepEqual(await f.files(), []);
  assert.deepEqual((await fs.readdir(f.stateDirectory)).sort(), ['pairing.json']);
  // The courier heartbeat is exempt, with no boards yet (a new machine is seen).
  assert.equal((await f.writer.courierHeartbeat({paused: false, boards: [], jobs: []})).ok, true);
  assert.deepEqual(await f.kinds(), ['courier_heartbeat']);
  assert.equal((await f.state('courier.json')).state.listReceived, false);
  assert.deepEqual(await f.writer.boardListReceived(), {ok: true});
  assert.equal((await f.state('courier.json')).state.listReceived, true);
  // After the list, what was refused before is sent (the refusal remembered nothing).
  assert.equal((await f.writer.delivered(DELIVERED)).ok, true);
  await f.writer.close();
  // A restart over the same state folder still knows a list was received.
  const again = await fixture(t, {parent: f.parent});
  assert.equal((await again.writer.noSpace(space)).ok, true);
  assert.deepEqual(await again.kinds(), ['courier_heartbeat', 'delivered', 'no_space']);
});

test('D3: once per (board, file, version, outcome) until the outcome changes, across a restart', async t => {
  const f = await fixture(t);
  await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  await f.writer.boardListReceived();
  assert.equal((await f.writer.deliveryFailed(DELIVERY, 'FILE_IN_USE')).ok, true);
  assert.deepEqual(await f.writer.deliveryFailed(DELIVERY, 'FILE_IN_USE'), {ok: true, unchanged: true});
  // Another code is another outcome; an unknown one is INTERNAL_ERROR, once.
  assert.equal((await f.writer.deliveryFailed(DELIVERY, 'CHECKSUM_MISMATCH')).ok, true);
  assert.equal((await f.writer.deliveryFailed(DELIVERY, 'SOMETHING_ELSE')).ok, true);
  assert.deepEqual(await f.writer.deliveryFailed(DELIVERY, 'ANOTHER_THING'), {ok: true, unchanged: true});
  // Another version of the same file is its own key.
  assert.equal((await f.writer.deliveryFailed({...DELIVERY, version: DELIVERY.version + 1}, 'FILE_IN_USE')).ok, true);
  assert.equal((await f.writer.delivered(DELIVERED)).ok, true);
  assert.deepEqual(await f.writer.delivered(DELIVERED), {ok: true, unchanged: true});
  const before = await f.files();
  assert.equal(before.length, 5);
  await f.writer.close();
  const again = await fixture(t, {parent: f.parent});
  await again.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  assert.deepEqual(await again.writer.delivered(DELIVERED), {ok: true, unchanged: true});
  assert.deepEqual(await again.writer.deliveryFailed({...DELIVERY, version: DELIVERY.version + 1}, 'FILE_IN_USE'), {ok: true, unchanged: true});
  assert.deepEqual(await again.files(), before);
  // The outcome changes (delivered, then a failure): sent again, then delivered again.
  assert.equal((await again.writer.deliveryFailed(DELIVERY, 'FILE_IN_USE')).ok, true);
  assert.equal((await again.writer.delivered(DELIVERED)).ok, true);
  const messages = await Promise.all((await again.files()).map(again.read));
  assert.deepEqual(messages.slice(-2).map(m => m.kind), ['delivery_failed', 'delivered']);
  // Each reads back as applied, but the version never published (the writer does not know what was published).
  for (const m of messages) assert.equal(readBack(ENGINE_ID, m), m.delivery.version === DELIVERY.version ? 'applied' : 'NOT_PUBLISHED');
  const failures = messages.filter(m => m.kind === 'delivery_failed').map(m => m.deliveryFailure.code);
  assert.deepEqual(failures, ['FILE_IN_USE', 'CHECKSUM_MISMATCH', 'INTERNAL_ERROR', 'FILE_IN_USE', 'FILE_IN_USE']);
});

test('no_space again only when its job\'s neededBytes changes, across a restart, until the room comes back', async t => {
  const f = await fixture(t);
  await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  await f.writer.boardListReceived();
  const space = {job: 'logos', neededBytes: 99000, freeBytes: 1000};
  assert.equal((await f.writer.noSpace(space)).ok, true);
  assert.deepEqual(await f.writer.noSpace({...space, freeBytes: 2000}), {ok: true, unchanged: true});
  // Per job: another job's shortage of the same size is its own.
  assert.equal((await f.writer.noSpace({...space, job: 'hype_videos'})).ok, true);
  assert.equal((await f.writer.noSpace({...space, neededBytes: 120000})).ok, true);
  await f.writer.close();
  const again = await fixture(t, {parent: f.parent});
  await again.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  assert.deepEqual(await again.writer.noSpace({...space, neededBytes: 120000}), {ok: true, unchanged: true});
  assert.deepEqual(await again.writer.spaceRecovered('logos'), {ok: true});
  assert.deepEqual(await again.writer.spaceRecovered('not_a_job'), {ok: false, code: 'REPORT_INVALID'});
  assert.equal((await again.writer.noSpace({...space, neededBytes: 120000})).ok, true);
  const needed = (await Promise.all((await again.files()).map(again.read))).map(m => [m.space.job, m.space.neededBytes]);
  assert.deepEqual(needed, [['logos', 99000], ['hype_videos', 99000], ['logos', 120000], ['logos', 120000]]);
  await again.kinds();
});

test('the courier heartbeat: at start, on a change of anything but folderFreeBytes, otherwise every 15 minutes', async t => {
  const f = await fixture(t);
  await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  assert.equal((await f.writer.courierHeartbeat(HEART())).ok, true);
  assert.deepEqual(await f.writer.courierHeartbeat(HEART()), {ok: true, unchanged: true});
  assert.deepEqual(await f.writer.courierHeartbeat(HEART({folderFreeBytes: 400000000})), {ok: true, unchanged: true});
  assert.equal((await f.files()).length, 1);
  // The 15-minute timer sends the newest state, free space included.
  const pending = f.timers.filter(timer => !timer.cleared);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].ms, HEARTBEAT_MS);
  pending[0].cleared = true; pending[0].fn();
  await f.writer.idle();
  let messages = await Promise.all((await f.files()).map(f.read));
  assert.equal(messages.length, 2);
  assert.equal(messages[1].courier.jobs[0].folderFreeBytes, 400000000);
  // A change: sent at once, and the timer starts again.
  assert.equal((await f.writer.courierHeartbeat(HEART({waitingCount: 2}))).ok, true);
  assert.equal((await f.writer.courierHeartbeat({...HEART(), paused: true})).ok, true);
  assert.equal(f.timers.filter(timer => !timer.cleared).length, 1);
  messages = await Promise.all((await f.files()).map(f.read));
  assert.deepEqual(messages.map(m => [m.courier.paused, m.courier.jobs[0].waitingCount]), [[false, 0], [false, 0], [false, 2], [true, 0]]);
  // Its last state is kept by module; the hooks' engine heartbeat and its timer are separate.
  const saved = await f.state('courier.json');
  assert.equal(saved.module, 'courier');
  assert.equal(typeof saved.state.heartbeat, 'string');
  assert.equal((await f.writer.heartbeat(ENGINE)).ok, true);
  assert.equal(f.timers.filter(timer => !timer.cleared).length, 2);
  await f.writer.close();
  assert.equal(f.timers.filter(timer => !timer.cleared).length, 0);
  // At start: the same state is sent again after a restart.
  const again = await fixture(t, {parent: f.parent});
  await again.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  assert.equal((await again.writer.courierHeartbeat({...HEART(), paused: true})).ok, true);
  assert.deepEqual((await again.kinds()).slice(-1), ['courier_heartbeat']);
});

test('the courier\'s memory is keyed by module: the hooks\' reported.json is never touched, and a feed change keeps it', async t => {
  const f = await fixture(t);
  await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  f.writer.keep(() => ({hooks: 'state'}));
  assert.deepEqual(await f.writer.remember(), {ok: true});
  const hooks = await fs.readFile(path.join(f.stateDirectory, 'reported.json'));
  await f.writer.boardListReceived();
  assert.equal((await f.writer.delivered(DELIVERED)).ok, true);
  await f.writer.courierHeartbeat(HEART());
  await f.writer.noSpace({job: 'logos', neededBytes: 5, freeBytes: 1});
  assert.ok(hooks.equals(await fs.readFile(path.join(f.stateDirectory, 'reported.json'))));
  const saved = await f.state('courier.json');
  assert.deepEqual(Object.keys(saved).sort(), ['installationId', 'module', 'state']);
  assert.equal(saved.installationId, ENGINE_ID);
  // Keys, numbers and closed codes only: no path, no key, no feed.
  const text = JSON.stringify(saved);
  assert.ok(!text.includes(f.parent) && !text.includes(SECRET.toString('hex')) && !text.includes(INSTALL.feedId));
  await f.writer.close();
  // Another feed and epoch over the same state folder: the hooks' memory is not theirs, the courier's still is.
  const other = await fixture(t, {parent: f.parent, feedId: crypto.randomUUID(), epoch: 2});
  await other.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  assert.equal(await other.writer.memory(), null);
  assert.deepEqual(await other.writer.delivered(DELIVERED), {ok: true, unchanged: true});
  assert.deepEqual(await other.writer.noSpace({job: 'logos', neededBytes: 5, freeBytes: 1}), {ok: true, unchanged: true});
  // Another installation's courier.json is not this one's.
  await fs.writeFile(path.join(f.stateDirectory, 'courier.json'), JSON.stringify({...saved, installationId: crypto.randomUUID()}));
  const third = await fixture(t, {parent: f.parent});
  await third.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  assert.deepEqual(await third.writer.delivered(DELIVERED), {ok: false, code: 'REPORT_NO_BOARD_LIST'});
});

test('a part that cannot be built is refused before the queue: no counter, no memory, no getter run', async t => {
  const f = await fixture(t);
  await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  await f.writer.boardListReceived();
  let read = 0;
  const getter = {...DELIVERED}; Object.defineProperty(getter, 'md5', {enumerable: true, get() { read++; return PUBLISHED.md5; }});
  const bad = [
    () => f.writer.delivered({...DELIVERED, note: 'free text'}),
    () => f.writer.delivered(getter),
    () => f.writer.delivered({...DELIVERY}),
    () => f.writer.deliveryFailed({...DELIVERED}, 'FILE_IN_USE'),
    () => f.writer.deliveryFailed({...DELIVERY, job: 'logos'}, 'NOT_TAKEN'),
    () => f.writer.noSpace({job: 'logos', neededBytes: -1, freeBytes: 0}),
    () => f.writer.buttonMap({boardKey: BOARD, buttons: [{buttonKey: null, buttonName: 'x', fileName: 'C:\\x.mp4'}]}),
    () => f.writer.courierHeartbeat({paused: false, boards: [], jobs: [HEART().jobs[0], HEART().jobs[0]]}),
    () => f.writer.courierHeartbeat(null),
  ];
  for (const call of bad) assert.deepEqual(await call(), {ok: false, code: 'REPORT_INVALID'});
  assert.equal(read, 0);
  assert.deepEqual(await f.files(), []);
  assert.deepEqual((await fs.readdir(f.stateDirectory)).sort(), ['courier.json', 'pairing.json']);
  // Q-073: the memory also holds the button checks per board (none here).
  assert.deepEqual((await f.state('courier.json')).state, {listReceived: true, outcomes: {}, space: {}, heartbeat: null, checks: {}});
  // A refused heartbeat leaves no timer behind.
  assert.equal(f.timers.filter(timer => !timer.cleared).length, 0);
  // The caller's object changed after the call changes nothing that is written.
  const mine = {...DELIVERED};
  const pending = f.writer.delivered(mine);
  mine.version = 99;
  assert.equal((await pending).ok, true);
  assert.equal((await f.read((await f.files())[0])).delivery.version, DELIVERED.version);
  await f.kinds();
});

test('a report that was not written is not remembered: it is sent once it can be', async t => {
  const f = await fixture(t);
  await f.writer.boardListReceived();
  assert.deepEqual(await f.writer.delivered(DELIVERED), {ok: false, code: 'REPORT_NOT_PAIRED'});
  assert.deepEqual(await f.writer.noSpace({job: 'logos', neededBytes: 5, freeBytes: 1}), {ok: false, code: 'REPORT_NOT_PAIRED'});
  assert.deepEqual((await f.state('courier.json')).state.outcomes, {});
  await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  assert.equal((await f.writer.delivered(DELIVERED)).ok, true);
  assert.equal((await f.writer.noSpace({job: 'logos', neededBytes: 5, freeBytes: 1})).ok, true);
  assert.deepEqual(await f.kinds(), ['delivered', 'no_space']);
  assert.deepEqual((await f.writer.status()).code, null);
});

test('a saved courier memory is read only as far as it holds keys, closed tokens and byte counts', async t => {
  const f = await fixture(t);
  await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  await f.writer.boardListReceived();
  assert.equal((await f.writer.delivered(DELIVERED)).ok, true);
  await f.writer.close();
  const saved = await f.state('courier.json');
  const key = Object.keys(saved.state.outcomes)[0];
  assert.deepEqual(saved.state.outcomes, {[key]: 'd:logos'});
  // Hand-edited: a path-like key and a free-text token are dropped; the real outcome stays.
  saved.state.outcomes = {'C:\\Users\\x|AB0001|1': 'd:logos', [key]: 'd:logos', ['BD0009|SC0001|1']: 'f:not a code'};
  await fs.writeFile(path.join(f.stateDirectory, 'courier.json'), JSON.stringify(saved));
  const again = await fixture(t, {parent: f.parent});
  await again.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  assert.deepEqual(await again.writer.delivered(DELIVERED), {ok: true, unchanged: true});
  assert.equal((await again.writer.noSpace({job: 'logos', neededBytes: 5, freeBytes: 1})).ok, true);
  assert.deepEqual((await again.state('courier.json')).state.outcomes, {[key]: 'd:logos'});
});

// --- The review round's findings (orchestrator, 231a62a) ---
const paired = async f => assert.equal((await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE})).ok, true);
const restart = async (t, f) => { await f.writer.close(); const again = await fixture(t, {parent: f.parent}); await paired(again); return again; };

test('a courier heartbeat that could not be written is tried again with the same state', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.writer.courierHeartbeat(HEART()), {ok: false, code: 'REPORT_NOT_PAIRED'});
  await paired(f);
  const answer = await f.writer.courierHeartbeat(HEART());
  assert.equal(answer.ok, true);
  assert.equal(answer.kind, 'courier_heartbeat');
  assert.deepEqual(await f.kinds(), ['courier_heartbeat']);
  assert.deepEqual(await f.writer.courierHeartbeat(HEART()), {ok: true, unchanged: true});
});

test('delivered once per (board, file, version, job); a failure in between sends each again', async t => {
  const f = await fixture(t);
  await paired(f);
  await f.writer.boardListReceived();
  assert.equal((await f.writer.delivered(DELIVERED)).ok, true);
  assert.equal((await f.writer.delivered({...DELIVERED, job: 'hype_videos'})).ok, true);
  assert.deepEqual(await f.writer.delivered(DELIVERED), {ok: true, unchanged: true});
  const again = await restart(t, f);
  assert.deepEqual(await again.writer.delivered({...DELIVERED, job: 'hype_videos'}), {ok: true, unchanged: true});
  assert.deepEqual(await again.writer.delivered(DELIVERED), {ok: true, unchanged: true});
  assert.equal((await again.writer.deliveryFailed(DELIVERY, 'FILE_IN_USE')).ok, true);
  assert.equal((await again.writer.delivered(DELIVERED)).ok, true);
  const jobs = (await Promise.all((await again.files()).map(again.read))).map(m => m.kind === 'delivered' ? m.delivery.job : m.kind);
  assert.deepEqual(jobs, ['logos', 'hype_videos', 'delivery_failed', 'logos']);
});

test('the courier heartbeat is sent when only paused, or only a board\'s list, changes', async t => {
  const f = await fixture(t);
  await paired(f);
  assert.equal((await f.writer.courierHeartbeat(HEART())).ok, true);
  assert.equal((await f.writer.courierHeartbeat({...HEART(), paused: true})).ok, true);
  assert.equal((await f.writer.courierHeartbeat({...HEART(), paused: true, boards: [{boardKey: BOARD, listSequence: Number(LIST) + 1}]})).ok, true);
  assert.equal((await f.writer.courierHeartbeat({...HEART(), paused: true, boards: []})).ok, true);
  assert.equal((await f.files()).length, 4);
});

test('a failure that does not retry is written with willRetry false', async t => {
  const f = await fixture(t);
  await paired(f);
  await f.writer.boardListReceived();
  assert.equal((await f.writer.deliveryFailed({...DELIVERY, job: null}, 'SEVERAL_FILES')).ok, true);
  const [message] = await Promise.all((await f.files()).map(f.read));
  assert.deepEqual(message.deliveryFailure, {code: 'SEVERAL_FILES', willRetry: false});
  assert.equal(message.delivery.job, null);
  assert.equal(readBack(ENGINE_ID, message), 'applied');
});

test('the outcome memory keeps its newest 4,096, a resent key counting as newest, also when read from disk', async t => {
  const f = await fixture(t);
  await paired(f);
  await f.writer.boardListReceived();
  await f.writer.close();
  const saved = await f.state('courier.json');
  const keyOf = n => 'BD0001|EF' + String(n).padStart(4, '0') + '|1';
  const failed = n => ({boardKey: 'BD0001', listSequence: 1, fileKey: 'EF' + String(n).padStart(4, '0'), version: 1, job: 'logos'});
  saved.state.outcomes = Object.fromEntries(Array.from({length: 4100}, (_, n) => [keyOf(n), 'f:FILE_IN_USE']));
  await fs.writeFile(path.join(f.stateDirectory, 'courier.json'), JSON.stringify(saved));
  const again = await fixture(t, {parent: f.parent});
  await paired(again);
  // Read from disk: the oldest four are gone, so EF0000 is sent again; EF0004 is still known.
  assert.equal((await again.writer.deliveryFailed(failed(0), 'FILE_IN_USE')).ok, true);
  assert.deepEqual(await again.writer.deliveryFailed(failed(5), 'FILE_IN_USE'), {ok: true, unchanged: true});
  let keys = Object.keys((await again.state('courier.json')).state.outcomes);
  assert.equal(keys.length, 4096);
  assert.equal(keys[0], keyOf(5));
  assert.equal(keys.at(-1), keyOf(0));
  // EF0005 changes outcome: it moves to the newest, so the next new key drops EF0006, not EF0005.
  assert.equal((await again.writer.deliveryFailed(failed(5), 'CHECKSUM_MISMATCH')).ok, true);
  assert.equal((await again.writer.deliveryFailed(failed(9999), 'FILE_IN_USE')).ok, true);
  keys = Object.keys((await again.state('courier.json')).state.outcomes);
  assert.equal(keys.length, 4096);
  assert.ok(keys.includes(keyOf(5)) && !keys.includes(keyOf(6)) && keys.includes(keyOf(7)));
  assert.deepEqual(keys.slice(-2), [keyOf(5), keyOf(9999)]);
});

test('spaceRecovered is kept across a restart and writes nothing when there was no shortage', async t => {
  const f = await fixture(t);
  await paired(f);
  assert.deepEqual(await f.writer.spaceRecovered('logos'), {ok: true});
  await assert.rejects(fs.stat(path.join(f.stateDirectory, 'courier.json')), {code: 'ENOENT'});
  await f.writer.boardListReceived();
  const space = {job: 'logos', neededBytes: 99000, freeBytes: 1000};
  assert.equal((await f.writer.noSpace(space)).ok, true);
  assert.deepEqual(await f.writer.spaceRecovered('logos'), {ok: true});
  const again = await restart(t, f);
  assert.equal((await again.writer.noSpace(space)).ok, true);
  assert.equal((await again.files()).length, 2);
});

test('boardListReceived sets the flag once, in the process and on disk', async t => {
  const f = await fixture(t);
  await paired(f);
  assert.deepEqual(await f.writer.boardListReceived(), {ok: true});
  assert.equal((await f.writer.delivered(DELIVERED)).ok, true);
  await fs.rm(path.join(f.stateDirectory, 'courier.json'));
  // Already set: the second call does not write the file again.
  assert.deepEqual(await f.writer.boardListReceived(), {ok: true});
  await assert.rejects(fs.stat(path.join(f.stateDirectory, 'courier.json')), {code: 'ENOENT'});
  const again = await restart(t, f);
  assert.deepEqual(await again.writer.delivered(DELIVERED), {ok: false, code: 'REPORT_NO_BOARD_LIST'});
  assert.deepEqual(await again.writer.boardListReceived(), {ok: true});
  assert.equal((await again.state('courier.json')).state.listReceived, true);
});

test('a tampered or unreadable courier.json is read as far as it is valid, never trusted beyond it', async t => {
  const f = await fixture(t);
  await paired(f);
  await f.writer.boardListReceived();
  await f.writer.noSpace({job: 'logos', neededBytes: 5, freeBytes: 1});
  await f.writer.close();
  const good = await f.state('courier.json');
  const file = path.join(f.stateDirectory, 'courier.json');
  // Each: what is written, and whether the list flag survives it ('unchanged': the space entry survives too).
  const cases = [
    [{...good, module: 'hooks'}, false],
    [{...good, extra: 1}, false],
    [{...good, state: {...good.state, extra: 1}}, false],
    [{...good, state: {...good.state, listReceived: 'yes'}}, false],
    [{...good, state: {...good.state, space: {logos: 5, other: 1}}}, true],
    [{...good, state: {...good.state, space: {logos: -5}}}, true],
    [{...good, state: {...good.state, space: {logos: 5.5}}}, true],
    [{...good, state: {...good.state, outcomes: ['x']}}, 'unchanged'],
    [{...good, state: {...good.state, outcomes: null}}, 'unchanged'],
  ];
  for (const [value, kept] of cases) {
    await fs.writeFile(file, JSON.stringify(value));
    const w = await fixture(t, {parent: f.parent});
    await paired(w);
    const answer = await w.writer.noSpace({job: 'logos', neededBytes: 5, freeBytes: 1});
    // The bad space entry is dropped, so the shortage is reported again; a fresh memory refuses before a list.
    assert.deepEqual(answer.fileName ? 'written' : answer.unchanged ? 'unchanged' : answer.code, kept === 'unchanged' ? 'unchanged' : kept ? 'written' : 'REPORT_NO_BOARD_LIST', JSON.stringify(value).slice(0, 120));
    // Only valid entries are saved back.
    if (kept) assert.deepEqual((await w.state('courier.json')).state.space, {logos: 5});
    await w.writer.close();
  }
  // A negative or fractional byte count beside a good one: only the good one is kept and saved back.
  await fs.writeFile(file, JSON.stringify({...good, state: {...good.state, space: {logos: 5, hype_videos: -1, game_night_stills: 2.5}}}));
  let v = await fixture(t, {parent: f.parent});
  await paired(v);
  assert.deepEqual(await v.writer.noSpace({job: 'logos', neededBytes: 5, freeBytes: 1}), {ok: true, unchanged: true});
  assert.equal((await v.writer.noSpace({job: 'school_colours', neededBytes: 7, freeBytes: 1})).ok, true);
  assert.deepEqual((await v.state('courier.json')).state.space, {logos: 5, school_colours: 7});
  await v.writer.close();
  // The untampered file: the shortage is already known.
  await fs.writeFile(file, JSON.stringify(good));
  let w = await fixture(t, {parent: f.parent});
  await paired(w);
  assert.deepEqual(await w.writer.noSpace({job: 'logos', neededBytes: 5, freeBytes: 1}), {ok: true, unchanged: true});
  await w.writer.close();
  // A heartbeat string over 65,536 characters is not kept.
  await fs.writeFile(file, JSON.stringify({...good, state: {...good.state, heartbeat: 'x'.repeat(65537)}}));
  w = await fixture(t, {parent: f.parent});
  await paired(w);
  assert.equal((await w.writer.noSpace({job: 'logos', neededBytes: 6, freeBytes: 1})).ok, true);
  assert.equal((await w.state('courier.json')).state.heartbeat, null);
  await w.writer.close();
  // Not JSON, and not even a file: a fresh memory, no failure.
  for (const make of [() => fs.writeFile(file, '{not json'), async () => { await fs.rm(file); await fs.mkdir(file); }]) {
    await make();
    w = await fixture(t, {parent: f.parent});
    await paired(w);
    assert.deepEqual(await w.writer.delivered(DELIVERED), {ok: false, code: 'REPORT_NO_BOARD_LIST'});
    await w.writer.close();
  }
});
