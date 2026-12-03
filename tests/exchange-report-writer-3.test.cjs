'use strict';
// Q-073: the writer writes version 3 (the courier's report-3.md, contract 1.1) through its one queue, counter and
// leaf: buttonCheck(), one board's check, written when it differs from the last written for that board or that one
// is old enough (B3), kept per board in courier.json (E-b), nothing before the module's first board list. Every file
// it writes is read back by the 1.1 fixtures' rules (the shared context.json: the Engine installation, its feed and
// its board). Made-up data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const report = require('../scripts/lib/exchange-report.cjs');
const {canonicalExchangeJSON} = require('../scripts/lib/exchange-fingerprints.cjs');
const {createExchangeReportWriter, RESEND_MS} = require('../scripts/lib/exchange-report-writer.cjs');

const CONTEXT = JSON.parse(fsSync.readFileSync(path.join(__dirname, 'fixtures', 'courier-report-2', 'reports', 'context.json'), 'utf8'));
const SECRET = Buffer.from(CONTEXT.keys.secretHex, 'hex');
const ENGINE_ID = Object.keys(CONTEXT.installations).find(id => CONTEXT.installations[id].kind === 'engine');
const INSTALL = CONTEXT.installations[ENGINE_ID];
const BOARD = INSTALL.boards[0];
const OTHER = 'BD0009';
const CHECK = (over = {}) => ({boardKey: BOARD, buttonCount: 3, missingCount: 1, uncheckedCount: 0, missing: ['BB0012'], ...over});
const HEART = {paused: false, boards: [{boardKey: BOARD, listSequence: 4}], jobs: [{job: 'school_colours', state: 'ok', waitingCount: 0, folderFreeBytes: 500000000}]};
const ENGINE = {catalogSequence: 4, rebindRequired: false, waitingCount: 0};
const START = Date.UTC(2026, 11, 4, 22, 0, 0);
const HOUR = 3600000;

function base32Of(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, value = 0, out = '';
  for (const byte of bytes) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { bits -= 5; out += alphabet[(value >> bits) & 31]; value &= (1 << bits) - 1; } }
  if (bits) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}
const CODE = base32Of(SECRET);

// The 1.1 fixtures' rules (report-3.md R1, B1, B2; versions 1 and 2 by their schemas): 'applied' or the refusal.
function readBack(leafName, bytes) {
  const message = JSON.parse(bytes.toString('utf8'));
  const version = message.contractVersion;
  if (version === report.REPORT_CONTRACT_3) {
    if (bytes.length > report.MAX_REPORT_3_BYTES) return 'UNREADABLE';
    if (!report.validateReport3(message)) return 'SCHEMA_INVALID';
    const c = message.buttonCheck;
    if (c.missingCount + c.uncheckedCount > c.buttonCount || c.missing.length > c.missingCount) return 'SCHEMA_INVALID';
    if (c.missing.some((key, i) => i > 0 && !(c.missing[i - 1] < key))) return 'NOT_SORTED';
  } else if (version === report.REPORT_CONTRACT_2) { if (!report.validateReport2(message)) return 'SCHEMA_INVALID'; }
  else if (version === report.REPORT_CONTRACT) { if (!report.validateReport(message)) return 'SCHEMA_INVALID'; }
  else return 'UNKNOWN_VERSION';
  const {auth, ...unsigned} = message;
  if (auth.keyId !== CONTEXT.keys.current || auth.mac !== crypto.createHmac('sha256', SECRET).update(canonicalExchangeJSON(unsigned), 'utf8').digest('hex')) return 'NOT_AUTHORIZED';
  if (message.installationId !== leafName) return 'NAME_MISMATCH';
  if (message.feedId !== INSTALL.feedId || message.epoch !== INSTALL.epoch) return 'FEED_MISMATCH';
  if (message.buttonCheck && !INSTALL.boards.includes(message.buttonCheck.boardKey)) return 'NOT_PUBLISHED';
  return 'applied';
}

async function fixture(t, {parent} = {}) {
  if (!parent) {
    parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders report writer 3 ')));
    t.after(() => fs.rm(parent, {recursive: true, force: true, maxRetries: 10, retryDelay: 50}));
  }
  const folder = path.join(parent, 'Drive', 'From Engine', ENGINE_ID), stateDirectory = path.join(parent, 'private', 'reports');
  await fs.mkdir(folder, {recursive: true});
  const clock = {now: START};
  const writer = createExchangeReportWriter({folder, stateDirectory, feedId: INSTALL.feedId, epoch: INSTALL.epoch, engineVersion: '1.4.1'}, {
    nowMs: () => clock.now, offsetMinutes: () => -360,
    setTimeout: () => ({}), clearTimeout: () => {},
  });
  t.after(() => writer.close());
  const reportsDir = path.join(folder, 'reports');
  const files = async () => { try { return (await fs.readdir(reportsDir)).sort(); } catch { return []; } };
  const bytesOf = name => fs.readFile(path.join(reportsDir, name));
  const state = async name => JSON.parse(await fs.readFile(path.join(stateDirectory, name), 'utf8'));
  // Every file in the leaf read back by the 1.1 rules; the messages in counter order.
  const messages = async () => {
    const out = [];
    for (const name of await files()) {
      const bytes = await bytesOf(name), message = JSON.parse(bytes.toString('utf8'));
      // A board the installation does not serve is the reader's NOT_PUBLISHED (B2), never anything else.
      const served = !message.buttonCheck || INSTALL.boards.includes(message.buttonCheck.boardKey);
      assert.equal(readBack(ENGINE_ID, bytes), served ? 'applied' : 'NOT_PUBLISHED', name);
      out.push(message);
    }
    return out;
  };
  const checks = async () => (await messages()).filter(m => m.kind === 'button_check').map(m => m.buttonCheck);
  return {parent, folder, stateDirectory, reportsDir, writer, clock, files, state, messages, checks};
}
async function ready(f) {
  assert.equal((await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE})).ok, true);
  assert.deepEqual(await f.writer.boardListReceived(), {ok: true});
}

test('a button check is version 3 through the one queue, counter and leaf, beside versions 1 and 2, and reads back as applied', async t => {
  const f = await fixture(t);
  await ready(f);
  assert.equal((await f.writer.heartbeat(ENGINE)).ok, true);
  const answer = await f.writer.buttonCheck(CHECK());
  assert.equal(answer.ok, true);
  assert.equal(answer.kind, 'button_check');
  assert.equal((await f.writer.courierHeartbeat(HEART)).ok, true);
  const messages = await f.messages();
  assert.deepEqual(messages.map(m => [m.contractVersion, m.kind]), [
    [report.REPORT_CONTRACT, 'heartbeat'], [report.REPORT_CONTRACT_3, 'button_check'], [report.REPORT_CONTRACT_2, 'courier_heartbeat']]);
  const epoch = messages[0].reportEpoch;
  assert.deepEqual(messages.map(m => [m.reportEpoch, m.reportSequence]), [[epoch, 1], [epoch, 2], [epoch, 3]]);
  assert.deepEqual(messages[1].buttonCheck, CHECK());
  // The Engine keeps its feed on version 3 too, and the file is printed as the Engine prints, well under 16,384 bytes.
  assert.deepEqual([messages[1].feedId, messages[1].epoch], [INSTALL.feedId, INSTALL.epoch]);
  const bytes = await fs.readFile(path.join(f.reportsDir, answer.fileName));
  assert.ok(bytes.equals(Buffer.from(JSON.stringify(messages[1], null, 2) + '\n')));
  // The check is kept per board in courier.json: its shape and when; no name, no path.
  const saved = (await f.state('courier.json')).state.checks;
  assert.deepEqual(saved, {[BOARD]: {shape: canonicalExchangeJSON(CHECK()), atMs: START}});
});

test('nothing before the module\'s first board list: REPORT_NO_BOARD_LIST, no counter, nothing remembered', async t => {
  const f = await fixture(t);
  await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  assert.deepEqual(await f.writer.buttonCheck(CHECK()), {ok: false, code: 'REPORT_NO_BOARD_LIST'});
  assert.deepEqual(await f.files(), []);
  assert.deepEqual((await fs.readdir(f.stateDirectory)).sort(), ['pairing.json']);
  await f.writer.boardListReceived();
  assert.equal((await f.writer.buttonCheck(CHECK())).ok, true);
  assert.deepEqual(await f.checks(), [CHECK()]);
});

test('B3: again only when one of the four values changes, per board, or when the last is 23 hours old', async t => {
  const f = await fixture(t);
  await ready(f);
  assert.equal((await f.writer.buttonCheck(CHECK())).ok, true);
  assert.deepEqual(await f.writer.buttonCheck(CHECK()), {ok: true, unchanged: true});
  // The same keys in another order are the same check (the writer sorts).
  const two = CHECK({missingCount: 2, missing: ['BB0013', 'BB0012']});
  assert.equal((await f.writer.buttonCheck(two)).ok, true);
  assert.deepEqual(await f.writer.buttonCheck(CHECK({missingCount: 2, missing: ['BB0012', 'BB0013']})), {ok: true, unchanged: true});
  // Each of the four values on its own is a change.
  f.clock.now += HOUR;
  for (const changed of [CHECK({missingCount: 2, missing: ['BB0012', 'BB0014']}), CHECK({missingCount: 2, missing: ['BB0012', 'BB0014'], buttonCount: 4}),
    CHECK({missingCount: 1, missing: ['BB0012'], buttonCount: 4}), CHECK({missingCount: 1, missing: ['BB0012'], buttonCount: 4, uncheckedCount: 1})])
    assert.equal((await f.writer.buttonCheck(changed)).ok, true, JSON.stringify(changed));
  // Another board is its own (the writer does not know which boards are served; the reader's B2 does).
  assert.equal((await f.writer.buttonCheck(CHECK({boardKey: OTHER}))).ok, true);
  const last = CHECK({missingCount: 1, missing: ['BB0012'], buttonCount: 4, uncheckedCount: 1});
  const count = (await f.files()).length;
  // Unchanged: nothing until 23 hours after it was written, then again (at least once every 24 hours).
  f.clock.now += RESEND_MS - 1;
  assert.deepEqual(await f.writer.buttonCheck(last), {ok: true, unchanged: true});
  f.clock.now += 1;
  assert.equal((await f.writer.buttonCheck(last)).ok, true);
  assert.deepEqual(await f.writer.buttonCheck(last), {ok: true, unchanged: true});
  assert.equal((await f.files()).length, count + 1);
  assert.equal(RESEND_MS, 23 * HOUR);
  const sent = await f.messages();
  assert.ok(sent.every(m => m.kind === 'button_check'));
  assert.deepEqual(sent.at(-1).buttonCheck, last);
  assert.deepEqual(sent[1].buttonCheck.missing, ['BB0012', 'BB0013']);
});

test('B3 at start: after a restart each board\'s first check is written even when unchanged, then the change and 23-hour rules', async t => {
  const f = await fixture(t);
  await ready(f);
  assert.equal((await f.writer.buttonCheck(CHECK())).ok, true);
  assert.equal((await f.writer.buttonCheck(CHECK({boardKey: OTHER}))).ok, true);
  await f.writer.close();
  // An hour later, a new process: each board's first check is written (B3 "at start"), the second is not.
  const again = await fixture(t, {parent: f.parent});
  again.clock.now = START + HOUR;
  assert.equal((await again.writer.buttonCheck(CHECK())).ok, true);
  assert.deepEqual(await again.writer.buttonCheck(CHECK()), {ok: true, unchanged: true});
  assert.equal((await again.writer.buttonCheck(CHECK({boardKey: OTHER}))).ok, true);
  assert.deepEqual(await again.writer.buttonCheck(CHECK({boardKey: OTHER})), {ok: true, unchanged: true});
  // Nothing before the first list still holds at start: a fresh state folder with no list writes nothing.
  const fresh = await fixture(t);
  await fresh.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  assert.deepEqual(await fresh.writer.buttonCheck(CHECK()), {ok: false, code: 'REPORT_NO_BOARD_LIST'});
  assert.deepEqual(await fresh.files(), []);
  // Then a change is written, the same is not, and a clock set back before the last one written resends.
  assert.equal((await again.writer.buttonCheck(CHECK({uncheckedCount: 2}))).ok, true);
  assert.deepEqual(await again.writer.buttonCheck(CHECK({uncheckedCount: 2})), {ok: true, unchanged: true});
  again.clock.now = START;
  assert.equal((await again.writer.buttonCheck(CHECK({uncheckedCount: 2}))).ok, true);
  // The saved time is the last write's, so the 23-hour rule counts from it in the next process too.
  assert.equal((await again.state('courier.json')).state.checks[BOARD].atMs, START);
  assert.deepEqual((await again.checks()).map(c => [c.boardKey, c.uncheckedCount]),
    [[BOARD, 0], [OTHER, 0], [BOARD, 0], [OTHER, 0], [BOARD, 2], [BOARD, 2]]);
});

test('a time that is not a whole number of milliseconds: the check is written, its time is not remembered', async t => {
  const f = await fixture(t);
  await ready(f);
  f.clock.now = START + 0.5;
  assert.equal((await f.writer.buttonCheck(CHECK())).ok, true);
  assert.deepEqual((await f.state('courier.json')).state.checks, {});
  // Asked again with a good clock: nothing remembered, so it is written and remembered now.
  f.clock.now = START + 1;
  assert.equal((await f.writer.buttonCheck(CHECK())).ok, true);
  assert.deepEqual((await f.state('courier.json')).state.checks, {[BOARD]: {shape: canonicalExchangeJSON(CHECK()), atMs: START + 1}});
  assert.deepEqual(await f.writer.buttonCheck(CHECK()), {ok: true, unchanged: true});
  // A clock that is not a number at all writes nothing: its observedAt cannot be made.
  f.clock.now = NaN;
  assert.deepEqual(await f.writer.buttonCheck(CHECK({uncheckedCount: 1})), {ok: false, code: 'REPORT_TIME_INVALID'});
  assert.equal((await f.checks()).length, 2);
});

test('a check that was not written is not remembered: it is written once it can be', async t => {
  const f = await fixture(t);
  await f.writer.boardListReceived();
  // Not paired yet: nothing written, nothing remembered.
  assert.deepEqual(await f.writer.buttonCheck(CHECK()), {ok: false, code: 'REPORT_NOT_PAIRED'});
  assert.deepEqual((await f.state('courier.json')).state.checks, {});
  await f.writer.pair({keyId: CONTEXT.keys.current, code: CODE});
  // The leaf is gone: the write fails and is tried again in full next time.
  await fs.rm(f.folder, {recursive: true});
  assert.deepEqual(await f.writer.buttonCheck(CHECK()), {ok: false, code: 'REPORT_FOLDER_UNAVAILABLE'});
  await fs.mkdir(f.folder, {recursive: true});
  assert.equal((await f.writer.buttonCheck(CHECK())).ok, true);
  assert.deepEqual(await f.checks(), [CHECK()]);
});

test('a part that breaks B1 or holds a field more is refused before the queue: no counter, no memory', async t => {
  const f = await fixture(t);
  await ready(f);
  for (const bad of [CHECK({missingCount: 2, uncheckedCount: 2}), CHECK({missing: ['BB0012', 'BB0013']}), {...CHECK(), buttonName: 'Opening hype'},
    CHECK({missing: ['Opening hype']}), CHECK({boardKey: 'C:\\clips'}), null, 'BD0002'])
    assert.deepEqual(await f.writer.buttonCheck(bad), {ok: false, code: 'REPORT_INVALID'}, JSON.stringify(bad));
  assert.deepEqual(await f.files(), []);
  assert.deepEqual((await fs.readdir(f.stateDirectory)).sort(), ['courier.json', 'pairing.json']);
  assert.deepEqual((await f.state('courier.json')).state.checks, {});
});

test('a saved check memory is read only as far as it is valid; an old courier.json without checks still reads', async t => {
  const f = await fixture(t);
  await ready(f);
  await f.writer.close();
  const file = path.join(f.stateDirectory, 'courier.json');
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  const good = {shape: canonicalExchangeJSON(CHECK()), atMs: START};
  // Q-070's file had no checks: its list flag and outcomes still read.
  delete saved.state.checks;
  await fs.writeFile(file, JSON.stringify(saved));
  let again = await fixture(t, {parent: f.parent});
  assert.equal((await again.writer.buttonCheck(CHECK())).ok, true);
  await again.writer.close();
  // Tampered entries are dropped, a valid one is kept.
  saved.state.checks = {[BOARD]: good, Stadium: good, [OTHER]: {shape: good.shape, atMs: 'soon'}, BD0010: {...good, note: 'x'}, BD0011: {shape: 'x'.repeat(5000), atMs: START}};
  await fs.writeFile(file, JSON.stringify(saved));
  again = await fixture(t, {parent: f.parent});
  again.clock.now = START + HOUR;
  assert.equal((await again.writer.buttonCheck(CHECK({boardKey: OTHER}))).ok, true);
  // Only OTHER was written: BOARD's valid entry was read and kept as it was, the tampered ones dropped.
  const kept = (await again.state('courier.json')).state.checks;
  assert.deepEqual(Object.keys(kept).sort(), [BOARD, OTHER]);
  assert.deepEqual(kept[BOARD], good);
  await again.writer.close();
  // A checks record that is not a plain object is ignored whole.
  saved.state.checks = [good];
  await fs.writeFile(file, JSON.stringify(saved));
  again = await fixture(t, {parent: f.parent});
  assert.equal((await again.writer.buttonCheck(CHECK())).ok, true);
});

test('the check memory keeps its newest 64 boards', async t => {
  const f = await fixture(t);
  await ready(f);
  const boards = Array.from({length: 66}, (_, i) => 'BD' + String(1000 + i));
  for (const boardKey of boards) assert.equal((await f.writer.buttonCheck(CHECK({boardKey}))).ok, true);
  const kept = Object.keys((await f.state('courier.json')).state.checks);
  assert.deepEqual(kept, boards.slice(-64));
  // The first board, forgotten, is written again.
  assert.equal((await f.writer.buttonCheck(CHECK({boardKey: boards[0]}))).ok, true);
  assert.deepEqual(await f.writer.buttonCheck(CHECK({boardKey: boards[65]})), {ok: true, unchanged: true});
});
