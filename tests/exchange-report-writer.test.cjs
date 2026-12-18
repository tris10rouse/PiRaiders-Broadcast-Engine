'use strict';
// Q-054: the report writer (key, counters, the write into the leaf, clean-up, heartbeat
// timer) and the machine file's `source.reports`. Made-up keys and ids only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const report = require('../scripts/lib/exchange-report.cjs');
const {canonicalExchangeJSON} = require('../scripts/lib/exchange-fingerprints.cjs');
const {createExchangeReportWriter, HEARTBEAT_MS, KEEP_MS} = require('../scripts/lib/exchange-report-writer.cjs');
const {loadGameDayMachineConfig} = require('../scripts/lib/game-day-catalog.cjs');
const {compileMachinePolicyFingerprint} = require('../scripts/lib/exchange-approval-policy.cjs');

// The 8.7 pack README's code for k2 (made up).
const CODE = 'R45J YHJO JNPW A4MC SOSL LRWX 5D4Q UGZM HVHF 6YDR QKJ2 JNOG 27UA';
const SECRET = report.decodePairingCode(CODE);
const INSTALLATION = '0f1e2d3c-4b5a-4968-a7b6-c5d4e3f2a1b0';
const FEED = '123e4567-e89b-42d3-a456-426614174000';
const SUBJECT = {selectionId: 'sel_' + 'b'.repeat(32), generation: 'e1-g0000000017-' + 'a'.repeat(12), generationSequence: 17, manifestSha256: '1'.repeat(64), playbackFingerprint: 'e'.repeat(64)};
const NEWER = {...SUBJECT, generation: 'e1-g0000000018-' + 'd'.repeat(12), generationSequence: 18, manifestSha256: '2'.repeat(64), playbackFingerprint: '9'.repeat(64)};
const ENGINE = {catalogSequence: 4, rebindRequired: false, waitingCount: 0};
const START = Date.UTC(2026, 11, 1, 18, 0, 0);

async function fixture(t, {leafName = INSTALLATION, makeLeaf = true, fsOverride} = {}) {
  const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders report writer ')));
  t.after(() => fs.rm(parent, {recursive: true, force: true, maxRetries: 10, retryDelay: 50}));
  const folder = path.join(parent, 'Drive', 'From Engine', leafName), stateDirectory = path.join(parent, 'private', 'reports');
  if (makeLeaf) await fs.mkdir(folder, {recursive: true});
  const clock = {now: START}, timers = [];
  const writer = createExchangeReportWriter({folder, stateDirectory, feedId: FEED, epoch: 1, engineVersion: '1.4.1'}, {
    nowMs: () => clock.now, offsetMinutes: () => -360, ...(fsOverride ? {fs: fsOverride} : {}),
    setTimeout: (fn, ms) => { const timer = {fn, ms, cleared: false}; timers.push(timer); return timer; },
    clearTimeout: timer => { timer.cleared = true; },
  });
  t.after(() => writer.close());
  const reportsDir = path.join(folder, 'reports');
  const files = async () => { try { return (await fs.readdir(reportsDir)).sort(); } catch { return []; } };
  const read = async name => JSON.parse(await fs.readFile(path.join(reportsDir, name), 'utf8'));
  const pending = () => timers.filter(timer => !timer.cleared);
  return {parent, folder, stateDirectory, reportsDir, writer, clock, timers, pending, files, read};
}
function verifies(message, secret = SECRET) {
  const {auth, ...unsigned} = message;
  return auth.mac === crypto.createHmac('sha256', secret).update(canonicalExchangeJSON(unsigned), 'utf8').digest('hex');
}

test('a paired writer writes signed, schema-valid reports into <leaf>/reports with rising counters', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.writer.pair({keyId: 'k2', code: CODE}), {ok: true, keyId: 'k2'});
  const first = await f.writer.heartbeat(ENGINE);
  assert.equal(first.ok, true);
  const epoch = first.reportEpoch;
  // E6 on a first start with an empty leaf: whole hours since 2026-11-01T00:00Z.
  assert.equal(epoch, Math.floor((START - Date.UTC(2026, 10, 1)) / 3600000));
  assert.equal((await f.writer.prepared(SUBJECT)).ok, true);
  assert.equal((await f.writer.preparationFailed(SUBJECT, {condition: 'asset-missing', assetSha256: 'c'.repeat(64)})).ok, true);
  assert.equal((await f.writer.updateAvailable(SUBJECT, NEWER)).ok, true);
  const names = await f.files();
  assert.deepEqual(names, [1, 2, 3, 4].map(n => report.reportFileName(epoch, n)));
  const messages = await Promise.all(names.map(f.read));
  assert.deepEqual(messages.map(m => m.kind), ['heartbeat', 'prepared', 'preparation_failed', 'update_available']);
  for (const message of messages) {
    assert.equal(report.validateReport(message), true);
    assert.equal(verifies(message), true);
    assert.equal(message.installationId, INSTALLATION);
    assert.equal(message.auth.keyId, 'k2');
    assert.equal(message.observedAt, '2026-12-01T12:00:00.000-06:00');
  }
  assert.deepEqual(messages[2].failure, {code: 'ASSET_MISSING', detail: 'c'.repeat(64), willRetry: false});
  assert.equal(new Set(messages.map(m => m.messageId)).size, 4);
  // Only the report files and (Q-110) the capabilities file in the leaf; nothing but the key and counter left in the state directory.
  assert.deepEqual((await fs.readdir(f.folder)).sort(), ['capabilities.json', 'reports']);
  assert.deepEqual((await fs.readdir(f.stateDirectory)).sort(), ['counter.json', 'pairing.json']);
});

test('nothing is written without a key, with an invalid leaf name or with the leaf gone', async t => {
  const unpaired = await fixture(t);
  assert.deepEqual(await unpaired.writer.heartbeat(ENGINE), {ok: false, code: 'REPORT_NOT_PAIRED'});
  assert.deepEqual(await unpaired.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_NOT_PAIRED'});
  assert.deepEqual(await unpaired.files(), []);
  // No counter is used up while nothing can be written.
  await assert.rejects(fs.stat(path.join(unpaired.stateDirectory, 'counter.json')), {code: 'ENOENT'});
  for (const leafName of ['0F1E2D3C-4B5A-4968-A7B6-C5D4E3F2A1B0', '0f1e2d3c-4b5a-1968-a7b6-c5d4e3f2a1b0', 'From Engine']) {
    const f = await fixture(t, {leafName});
    assert.equal((await f.writer.pair({keyId: 'k1', code: CODE})).ok, true);
    assert.deepEqual(await f.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_INSTALLATION_INVALID'}, leafName);
    assert.deepEqual(await f.files(), []);
    assert.equal((await f.writer.status()).installationValid, false);
  }
  const gone = await fixture(t, {makeLeaf: false});
  assert.equal((await gone.writer.pair({keyId: 'k1', code: CODE})).ok, true);
  assert.deepEqual(await gone.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_FOLDER_UNAVAILABLE'});
  await assert.rejects(fs.stat(gone.folder), {code: 'ENOENT'});
});

test('pairing keeps the key only in the state directory and never answers with it', async t => {
  const f = await fixture(t);
  for (const bad of [{keyId: 'k2', code: CODE.slice(0, -1)}, {keyId: 'key2', code: CODE}, {keyId: 'k2'}, {keyId: 'k2', code: CODE, extra: 1}, null, 'k2'])
    assert.deepEqual(await f.writer.pair(bad), {ok: false, code: 'REPORT_PAIRING_CODE_INVALID'}, JSON.stringify(bad));
  assert.deepEqual(await f.writer.status(), {installationValid: true, paired: false, keyId: null, written: 0, code: null});
  const answer = await f.writer.pair({keyId: 'k1', code: CODE.toLowerCase().replace(/ /g, '-')});
  assert.deepEqual(answer, {ok: true, keyId: 'k1'});
  const hex = SECRET.toString('hex'), base32 = CODE.replace(/ /g, '');
  const status = await f.writer.status();
  assert.deepEqual(status, {installationValid: true, paired: true, keyId: 'k1', written: 0, code: null});
  for (const value of [answer, status]) { const text = JSON.stringify(value); assert.ok(!text.includes(hex) && !text.toLowerCase().includes(base32.toLowerCase())); }
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(f.stateDirectory, 'pairing.json'))).mode & 0o077, 0);
  // Re-pairing replaces the key: k2 signs from now on.
  const other = Buffer.alloc(32, 7), otherCode = base32Of(other);
  assert.deepEqual(await f.writer.pair({keyId: 'k2', code: otherCode}), {ok: true, keyId: 'k2'});
  assert.equal((await f.writer.prepared(SUBJECT)).ok, true);
  const [name] = await f.files(), message = await f.read(name);
  assert.equal(message.auth.keyId, 'k2');
  assert.equal(verifies(message, other), true);
  assert.equal(verifies(message, SECRET), false);
  // The leaf never holds the key in any form.
  const leafText = await fs.readFile(path.join(f.reportsDir, name), 'utf8');
  assert.ok(!leafText.includes(other.toString('hex')) && !leafText.includes(otherCode));
});
function base32Of(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, value = 0, out = '';
  for (const byte of bytes) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { bits -= 5; out += alphabet[(value >> bits) & 31]; value &= (1 << bits) - 1; } }
  if (bits) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

test('the counter is saved before each file and a lost counter restarts by E6, never reusing an epoch', async t => {
  const f = await fixture(t);
  await f.writer.pair({keyId: 'k1', code: CODE});
  // Some files already in the leaf from an earlier installation of this PC, with a high epoch.
  await fs.mkdir(f.reportsDir);
  const high = 900000;
  await fs.writeFile(path.join(f.reportsDir, report.reportFileName(high, 12)), '{}');
  const first = await f.writer.prepared(SUBJECT);
  assert.deepEqual([first.reportEpoch, first.reportSequence], [high + 1, 1]);
  const saved = JSON.parse(await fs.readFile(path.join(f.stateDirectory, 'counter.json'), 'utf8'));
  assert.deepEqual(saved, {installationId: INSTALLATION, reportEpoch: high + 1, reportSequence: 1});
  assert.equal((await f.writer.prepared(SUBJECT)).reportSequence, 2);
  // The counter is lost (a new disk): the next file starts a new epoch above every name in the leaf.
  await fs.rm(path.join(f.stateDirectory, 'counter.json'));
  const after = await f.writer.prepared(SUBJECT);
  assert.deepEqual([after.reportEpoch, after.reportSequence], [high + 2, 1]);
  // An unreadable counter is treated as lost, never as zero.
  await fs.writeFile(path.join(f.stateDirectory, 'counter.json'), 'not json');
  assert.deepEqual([(await f.writer.prepared(SUBJECT)).reportEpoch], [high + 3]);
  // A crash between saving the counter and writing the file leaves a gap, never a reused name.
  const failing = await fixture(t, {fsOverride: {...fs, copyFile: async () => { throw Object.assign(Error('x'), {code: 'EIO'}); }}});
  await failing.writer.pair({keyId: 'k1', code: CODE});
  assert.deepEqual(await failing.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_WRITE_FAILED'});
  assert.deepEqual(await failing.files(), []);
  const kept = JSON.parse(await fs.readFile(path.join(failing.stateDirectory, 'counter.json'), 'utf8'));
  assert.equal(kept.reportSequence, 1);
  assert.deepEqual((await fs.readdir(failing.stateDirectory)).sort(), ['counter.json', 'pairing.json']);
});

test('each file is written locally and copied into the leaf, never replacing a file there', async t => {
  const calls = [];
  const spy = {...fs, copyFile: async (from, to, mode) => { calls.push({from, to, mode}); return fs.copyFile(from, to, mode); },
    rename: async (from, to) => { calls.push({rename: to, renamedFrom: from}); return fs.rename(from, to); }};
  const f = await fixture(t, {fsOverride: spy});
  await f.writer.pair({keyId: 'k1', code: CODE});
  const first = await f.writer.prepared(SUBJECT);
  const copy = calls.find(call => call.to);
  assert.equal(path.dirname(copy.from), f.stateDirectory);
  assert.equal(copy.to, path.join(f.reportsDir, first.fileName));
  assert.equal(copy.mode, require('node:fs').constants.COPYFILE_EXCL);
  // Q-110: the one move into the leaf is capabilities.json itself, from the state directory; no temporary name in the leaf.
  assert.ok(calls.filter(call => call.rename).every(call => path.dirname(call.rename) === f.stateDirectory || call.rename === path.join(f.folder, 'capabilities.json')), 'nothing but capabilities.json is renamed into the leaf');
  assert.ok(calls.filter(call => call.rename).every(call => path.dirname(call.renamedFrom) === f.stateDirectory), 'every move starts from the state directory');
  // The next name is already taken (someone copied a file there): refused, the file stays as it was.
  const next = report.reportFileName(first.reportEpoch, first.reportSequence + 1);
  await fs.writeFile(path.join(f.reportsDir, next), 'theirs');
  assert.deepEqual(await f.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_NAME_TAKEN'});
  assert.equal(await fs.readFile(path.join(f.reportsDir, next), 'utf8'), 'theirs');
  // The next write moves on past the taken number.
  const third = await f.writer.prepared(SUBJECT);
  assert.equal(third.reportSequence, first.reportSequence + 2);
});

test('Q-071: a copy into the leaf that fails midway leaves no cut-off file under the report name', async t => {
  // The copy creates its file, writes part of the bytes, then the leaf's drive fills up or drops.
  let failWith = 'ENOSPC', share = 0.5, foreign = null;
  const partial = {...fs, copyFile: async (from, to, mode) => {
    if (!failWith) return fs.copyFile(from, to, mode);
    if (foreign !== null) await fs.writeFile(to, foreign, {flag: 'wx'});
    else { const bytes = await fs.readFile(from); await fs.writeFile(to, bytes.subarray(0, Math.floor(bytes.length * share)), {flag: 'wx'}); }
    throw Object.assign(Error('x'), {code: failWith});
  }};
  const f = await fixture(t, {fsOverride: partial});
  await f.writer.pair({keyId: 'k1', code: CODE});
  assert.deepEqual(await f.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_STORAGE_FULL'});
  assert.deepEqual(await f.files(), []);
  failWith = 'EIO'; share = 0;
  assert.deepEqual(await f.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_WRITE_FAILED'});
  assert.deepEqual(await f.files(), []);
  // A file under the name that this copy did not write is never removed, even on a failure other than EEXIST.
  failWith = 'EACCES'; foreign = '{"theirs":true}';
  assert.deepEqual(await f.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_WRITE_FAILED'});
  const theirs = await f.files();
  assert.equal(theirs.length, 1);
  assert.equal(await fs.readFile(path.join(f.reportsDir, theirs[0]), 'utf8'), foreign);
  await fs.rm(path.join(f.reportsDir, theirs[0]));
  // The room comes back: the next report is whole, on the next number (the counter never goes back).
  failWith = null;
  const next = await f.writer.prepared(SUBJECT);
  assert.equal(next.ok, true);
  assert.equal(next.reportSequence, 4);
  assert.deepEqual(await f.files(), [next.fileName]);
  assert.equal((await f.read(next.fileName)).kind, 'prepared');
  // Only temporary files in the state directory are removed, never anything else there.
  assert.deepEqual((await fs.readdir(f.stateDirectory)).filter(name => name.startsWith('.out-')), []);
});

test('Q-071: after a failed copy the answer agrees with the leaf, a file the copy did not write is kept, a cut-off it cannot remove is said', async t => {
  // `plan(to, bytes)` puts something under the name and answers the code the copy then fails with (null: copy as usual).
  let plan = null, unlinkFails = null;
  const stub = {...fs,
    copyFile: async (from, to, mode) => { if (!plan) return fs.copyFile(from, to, mode); const code = await plan(to, await fs.readFile(from)); throw Object.assign(Error('x'), {code}); },
    unlink: async file => { if (unlinkFails) throw Object.assign(Error('x'), {code: unlinkFails}); return fs.unlink(file); }};
  const f = await fixture(t, {fsOverride: stub});
  await f.writer.pair({keyId: 'k1', code: CODE});
  const only = async () => { const names = await f.files(); assert.equal(names.length, 1); return names[0]; };
  // Every byte written, then the close fails: the whole signed report is there, so the write is done.
  plan = async (to, bytes) => { await fs.writeFile(to, bytes, {flag: 'wx'}); return 'EIO'; };
  const whole = await f.writer.prepared(SUBJECT);
  assert.equal(whole.ok, true);
  assert.deepEqual(await f.files(), [whole.fileName]);
  assert.equal((await f.read(whole.fileName)).kind, 'prepared');
  await fs.rm(path.join(f.reportsDir, whole.fileName));
  // EEXIST: whatever is under the name is never touched, even a start of this report's own bytes.
  plan = async (to, bytes) => { await fs.writeFile(to, bytes.subarray(0, 10), {flag: 'wx'}); return 'EEXIST'; };
  assert.deepEqual(await f.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_NAME_TAKEN'});
  let name = await only();
  assert.equal((await fs.readFile(path.join(f.reportsDir, name))).length, 10);
  await fs.rm(path.join(f.reportsDir, name));
  // An empty file on a failure other than EEXIST: COPYFILE_EXCL means this copy created it, so it is removed.
  plan = async to => { await fs.writeFile(to, '', {flag: 'wx'}); return 'EIO'; };
  assert.deepEqual(await f.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_WRITE_FAILED'});
  assert.deepEqual(await f.files(), []);
  // A cut-off file that cannot be removed (Windows: the drive holds it): the failure's code stays, and the answer says so.
  plan = async (to, bytes) => { await fs.writeFile(to, bytes.subarray(0, 20), {flag: 'wx'}); return 'ENOSPC'; };
  unlinkFails = 'EBUSY';
  assert.deepEqual(await f.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_STORAGE_FULL', leftover: 'REPORT_CUT_OFF_LEFT'});
  name = await only();
  unlinkFails = null;
  await fs.rm(path.join(f.reportsDir, name));
  // A link under the name is not this copy's file: kept, even when what it points to starts like this report.
  let linked = true;
  plan = async (to, bytes) => {
    const outside = path.join(f.parent, 'outside.json');
    await fs.writeFile(outside, bytes.subarray(0, 30));
    try { await fs.symlink(outside, to); } catch { linked = false; }
    return 'EIO';
  };
  assert.deepEqual(await f.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_WRITE_FAILED'});
  if (linked) {
    name = await only();
    assert.ok((await fs.lstat(path.join(f.reportsDir, name))).isSymbolicLink());
  } else t.diagnostic('symbolic links cannot be made here: the link case was not run');
});

test('clean-up deletes report files older than 14 days and always keeps the newest', async t => {
  const f = await fixture(t);
  await f.writer.pair({keyId: 'k1', code: CODE});
  await fs.mkdir(f.reportsDir);
  const old = (START - KEEP_MS - 60000) / 1000, recent = (START - KEEP_MS + 3600000) / 1000;
  const put = async (name, seconds) => { const file = path.join(f.reportsDir, name); await fs.writeFile(file, '{}'); await fs.utimes(file, seconds, seconds); };
  await put('r3-s0000000001.json', old); await put('r3-s0000000002.json', old); await put('r4-s0000000001.json', recent);
  await put('notes.txt', old); await put('r3-s1.json', old);
  const written = await f.writer.prepared(SUBJECT);
  // E6: above every epoch in the leaf, and not below the hours since 2026-11-01.
  assert.equal(written.reportEpoch, Math.max(5, Math.floor((START - Date.UTC(2026, 10, 1)) / 3600000)));
  assert.deepEqual(await f.files(), ['notes.txt', 'r3-s1.json', 'r4-s0000000001.json', written.fileName].sort());
  // Every report file old: the newest stays, so the leaf remembers the last epoch (E6).
  // The file just written carries the real time; give it the test clock's, or it is
  // "recent" whenever the real date is within 14 days of the jump below (from Dec 15, 2026).
  await fs.utimes(path.join(f.reportsDir, written.fileName), START / 1000, START / 1000);
  f.clock.now = START + 2 * KEEP_MS;
  await fs.rm(path.join(f.stateDirectory, 'counter.json'));
  const later = await f.writer.prepared(SUBJECT);
  assert.deepEqual((await f.files()).filter(name => report.parseReportFileName(name)), [later.fileName]);
  assert.ok(later.reportEpoch > written.reportEpoch);
});

test('heartbeat at start, on any change of the engine fields, and every 15 minutes', async t => {
  const f = await fixture(t);
  await f.writer.pair({keyId: 'k1', code: CODE});
  assert.equal((await f.writer.heartbeat(ENGINE)).ok, true);
  assert.deepEqual(f.pending().map(timer => timer.ms), [HEARTBEAT_MS]);
  // The same fields again: no file.
  assert.deepEqual(await f.writer.heartbeat({...ENGINE}), {ok: true, unchanged: true});
  assert.equal((await f.files()).length, 1);
  let state = {...ENGINE};
  for (const change of [{catalogSequence: 5}, {rebindRequired: true}, {waitingCount: 2}]) {
    state = {...state, ...change};
    assert.equal((await f.writer.heartbeat(state)).ok, true);
    assert.deepEqual((await f.read((await f.files()).at(-1))).engine, state);
  }
  assert.equal((await f.files()).length, 4);
  assert.equal(f.pending().length, 1, 'one timer at a time');
  // Fifteen minutes pass with no change: the timer writes one.
  f.clock.now += HEARTBEAT_MS;
  const due = f.pending()[0]; due.cleared = true; due.fn();
  await f.writer.idle();
  const names = await f.files();
  assert.equal(names.length, 5);
  assert.deepEqual((await f.read(names.at(-1))).engine, state);
  assert.equal(f.pending().length, 1);
  for (const bad of [{...ENGINE, waitingCount: -1}, {...ENGINE, catalogSequence: 0}, {...ENGINE, extra: 1}, {catalogSequence: null, rebindRequired: 'no', waitingCount: 0}])
    assert.throws(() => f.writer.heartbeat(bad), {code: 'REPORT_INVALID'});
  await f.writer.close();
  assert.equal(f.pending().length, 0);
  assert.deepEqual(await f.writer.prepared(SUBJECT), {ok: false, code: 'REPORT_WRITER_CLOSED'});
});

test('a heartbeat follows pairing at once when the engine is already running', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.writer.heartbeat({catalogSequence: null, rebindRequired: false, waitingCount: 0}), {ok: false, code: 'REPORT_NOT_PAIRED'});
  await f.writer.pair({keyId: 'k1', code: CODE});
  await f.writer.idle();
  const names = await f.files();
  assert.equal(names.length, 1);
  assert.deepEqual((await f.read(names[0])).engine, {catalogSequence: null, rebindRequired: false, waitingCount: 0});
});

test('machine file: source.reports is optional, kept apart from the exchange and private folders, outside the policy fingerprint', async t => {
  const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders reports machine ')));
  t.after(() => fs.rm(parent, {recursive: true, force: true}));
  const file = path.join(parent, 'machine.json');
  const raw = {schemaVersion: 1, spxConfigFile: 'config/spx.json', catalogDirectory: path.join(parent, 'catalog'), mediaRoot: path.join(parent, 'Drive', 'To Engine'),
    cacheRoot: path.join(parent, 'cache'), runtimeRoot: path.join(parent, 'runtime'),
    caspar: {executable: path.join(parent, 'components', 'casparcg.exe'), cwd: path.join(parent, 'components')}, output: {type: 'none'},
    rossTalk: {host: '127.0.0.1', port: 7788, allowedSenders: ['127.0.0.1'], commandMap: {1: 'launch', 8: 'stop'}},
    source: {providerId: 'approved-feed', journalDirectory: 'private/journal', journalStoreId: crypto.randomUUID(), approvalDirectory: 'private/approvals',
      approvalStoreId: crypto.randomUUID(), expectedCanonicalRoot: path.join(parent, 'Drive', 'To Engine'), binding: {feedId: FEED, epoch: 1}}};
  const load = async value => { await fs.writeFile(file, JSON.stringify(value)); return loadGameDayMachineConfig(file, {appRoot: parent, nodeExecutable: process.execPath}); };
  const without = await load(raw);
  assert.equal(Object.hasOwn(without.source, 'reports'), false);
  const leaf = path.join(parent, 'Drive', 'From Engine', INSTALLATION);
  const withReports = await load({...raw, source: {...raw.source, reports: {folder: leaf, stateDirectory: 'private/reports'}}});
  assert.deepEqual(withReports.source.reports, {folder: leaf, stateDirectory: path.join(parent, 'private', 'reports')});
  assert.ok(Object.isFrozen(withReports.source.reports));
  assert.equal(compileMachinePolicyFingerprint(withReports), compileMachinePolicyFingerprint(without));
  // The leaf is never read at load: it may be absent (Drive not started yet).
  await assert.rejects(fs.stat(leaf), {code: 'ENOENT'});
  for (const reports of [null, {folder: leaf}, {folder: leaf, stateDirectory: 'private/reports', extra: 1}, {folder: 'Drive/From Engine/' + INSTALLATION, stateDirectory: 'private/reports'},
    {folder: path.join(raw.mediaRoot, 'From Engine', INSTALLATION), stateDirectory: 'private/reports'}, {folder: path.join(parent, 'Drive'), stateDirectory: 'private/reports'},
    {folder: path.join(parent, 'cache', INSTALLATION), stateDirectory: 'private/reports'}, {folder: leaf, stateDirectory: 'private/journal'},
    {folder: leaf, stateDirectory: path.join(leaf, 'state')}, {folder: leaf, stateDirectory: path.join(raw.mediaRoot, 'state')},
    {folder: leaf, stateDirectory: 'cache/reports'}, {folder: parent, stateDirectory: 'private/reports'}])
    await assert.rejects(load({...raw, source: {...raw.source, reports}}), {code: 'MACHINE_CONFIG_INVALID'}, JSON.stringify(reports));
});

// Q-060: the hooks' state is saved beside the counter, before the report file.
test('the hooks state is saved before its report file and read back only for the same leaf, feed and epoch', async t => {
  const order = [];
  const spy = {...fs,
    rename: async (from, to) => { order.push('state ' + path.basename(to)); return fs.rename(from, to); },
    copyFile: async (from, to, mode) => { order.push('report'); return fs.copyFile(from, to, mode); }};
  const f = await fixture(t, {fsOverride: spy});
  assert.equal(await f.writer.memory(), null, 'nothing saved yet');
  assert.equal((await f.writer.pair({keyId: 'k2', code: CODE})).ok, true);
  await f.writer.idle(); // Q-110: the capabilities file pairing writes
  let state = {outcomes: [['x', 'prepared']]};
  f.writer.keep(() => state);
  order.length = 0;
  assert.equal((await f.writer.prepared(SUBJECT)).ok, true);
  assert.deepEqual(order, ['state counter.json', 'state reported.json', 'report'], 'counter, then the state, then the file');
  assert.deepEqual(await f.writer.memory(), state);
  order.length = 0;
  assert.equal((await f.writer.updateAvailable(SUBJECT, NEWER)).ok, true);
  assert.deepEqual(order, ['state counter.json', 'report'], 'an unchanged state is not written again');
  state = {outcomes: []};
  assert.deepEqual(await f.writer.remember(), {ok: true});
  assert.deepEqual(await f.writer.memory(), state, 'remember() saves a change with no report');
  const saved = JSON.parse(await fs.readFile(path.join(f.stateDirectory, 'reported.json'), 'utf8'));
  assert.deepEqual(Object.keys(saved), ['installationId', 'feedId', 'epoch', 'state']);
  // Another binding or a broken file reads as nothing.
  await fs.writeFile(path.join(f.stateDirectory, 'reported.json'), JSON.stringify({...saved, epoch: 2}));
  assert.equal(await f.writer.memory(), null);
  await fs.writeFile(path.join(f.stateDirectory, 'reported.json'), '{not json');
  assert.equal(await f.writer.memory(), null);
  assert.throws(() => f.writer.keep('no'), {code: 'REPORT_WRITER_OPTIONS_INVALID'});
});

test('Q-088: a leaf moved away mid-run answers REPORT_FOLDER_UNAVAILABLE, makes nothing anywhere, and resumes when it is back', async t => {
  const f = await fixture(t);
  assert.equal((await f.writer.pair({keyId: 'k1', code: CODE})).ok, true);
  assert.equal((await f.writer.heartbeat(ENGINE)).ok, true);
  assert.equal((await f.writer.prepared(SUBJECT)).ok, true);
  await f.writer.idle();
  const before = await f.files(), fromEngine = path.dirname(f.folder);
  const moved = path.join(f.parent, 'Drive', 'Old exchange files', path.basename(f.folder));
  await fs.mkdir(path.dirname(moved));
  await fs.rename(f.folder, moved);
  const inMoved = async () => (await fs.readdir(path.join(moved, 'reports'))).sort();
  assert.deepEqual(await f.writer.prepared(NEWER), {ok: false, code: 'REPORT_FOLDER_UNAVAILABLE'});
  f.pending().at(-1).fn();
  await f.writer.idle();
  assert.deepEqual(await f.writer.status(), {installationValid: true, paired: true, keyId: 'k1', written: before.length, code: 'REPORT_FOLDER_UNAVAILABLE'});
  assert.deepEqual(await fs.readdir(fromEngine), []);
  assert.deepEqual(await inMoved(), before);
  await fs.rename(moved, f.folder);
  const back = await f.writer.prepared(NEWER);
  assert.equal(back.ok, true);
  assert.equal((await f.writer.status()).code, null);
  assert.deepEqual(await f.files(), [...before, back.fileName].sort());
  assert.equal(back.reportSequence > Math.max(...before.map(name => report.parseReportFileName(name).reportSequence)), true);
});
