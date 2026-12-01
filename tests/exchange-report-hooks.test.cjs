'use strict';
// Q-055: the source coordinator and the prepare path call the report writer (Q-054).
// Real coordinator, real writer, a synthetic exchange folder; made-up keys and ids only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const report = require('../scripts/lib/exchange-report.cjs');
const {canonicalExchangeJSON} = require('../scripts/lib/exchange-fingerprints.cjs');
const {createExchangeReportWriter} = require('../scripts/lib/exchange-report-writer.cjs');
const {createExchangeReportHooks, conditionFor} = require('../scripts/lib/exchange-report-hooks.cjs');
const {createExchangeSourceService} = require('../scripts/lib/exchange-source-service.cjs');
const {loadGameDayMachineConfig} = require('../scripts/lib/game-day-catalog.cjs');
const {fixture, source, seal, image, copy} = require('./exchange-provider-fixtures.cjs');

// The 8.7 pack README's code for k2 (made up).
const CODE = 'R45J YHJO JNPW A4MC SOSL LRWX 5D4Q UGZM HVHF 6YDR QKJ2 JNOG 27UA';
const SECRET = report.decodePairingCode(CODE);
const INSTALLATION = '0f1e2d3c-4b5a-4968-a7b6-c5d4e3f2a1b0';
const START = Date.UTC(2026, 11, 1, 18, 0, 0);
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const five = d => ({selectionId: d.selectionId, generation: d.generation, generationSequence: d.generationSequence, manifestSha256: d.manifestSha256, playbackFingerprint: d.playbackFingerprint});

function fakeTimers() {
  const timers = [];
  return {
    timers,
    setTimeout: (fn, ms) => { const timer = {fn, ms, cleared: false}; timers.push(timer); return timer; },
    clearTimeout: timer => { if (timer) timer.cleared = true; },
    live: ms => timers.filter(timer => !timer.cleared && timer.ms === ms),
  };
}

// A coordinator whose reports go through real hooks into a real, paired writer.
async function reporting(t, options = {}) {
  // Separate timers: the writer's heartbeat and the wait clock are both 15 minutes.
  const clock = {now: START}, timers = fakeTimers(), writerTimers = fakeTimers();
  let hooks = null;
  const f = await fixture(t, {reports: event => hooks && hooks.observe(event)}, options);
  const folder = path.join(f.parent, 'Drive', 'From Engine', INSTALLATION), stateDirectory = path.join(f.parent, 'private', 'reports');
  await fs.mkdir(folder, {recursive: true});
  const writer = createExchangeReportWriter({folder, stateDirectory, feedId: f.config.binding.feedId, epoch: f.config.binding.epoch, engineVersion: '1.4.1'},
    {nowMs: () => clock.now, offsetMinutes: () => -360, setTimeout: writerTimers.setTimeout, clearTimeout: writerTimers.clearTimeout});
  hooks = createExchangeReportHooks(writer, {nowMs: () => clock.now, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout});
  t.after(() => hooks.close());
  assert.equal((await writer.pair({keyId: 'k2', code: CODE})).ok, true);
  await hooks.idle();
  const reportsDir = path.join(folder, 'reports');
  let seen = 0;
  // The messages written since the last call, each checked: schema-valid and signed.
  async function fresh() {
    await hooks.idle();
    let names = [];
    try { names = (await fs.readdir(reportsDir)).sort(); } catch {}
    const out = [];
    for (const name of names.slice(seen)) {
      const message = JSON.parse(await fs.readFile(path.join(reportsDir, name), 'utf8'));
      assert.equal(report.validateReport(message), true, 'schema-valid');
      const {auth, ...unsigned} = message;
      assert.equal(auth.mac, crypto.createHmac('sha256', SECRET).update(canonicalExchangeJSON(unsigned), 'utf8').digest('hex'), 'signed');
      out.push(message);
    }
    seen = names.length;
    return out;
  }
  return {f, clock, timers, hooks, writer, fresh};
}
const kinds = messages => messages.map(m => m.kind);

test('a verified preparation writes prepared once; a newer accepted generation writes update_available', async t => {
  const r = await reporting(t), m = source();
  const first = await r.fresh();
  assert.deepEqual(kinds(first), ['heartbeat'], 'pairing writes a heartbeat');
  assert.deepEqual(first[0].engine, {catalogSequence: null, rebindRequired: false, waitingCount: 0});
  const {entry} = await r.f.publish(m);
  assert.equal((await r.f.coordinator.prepareSelection(m.identityTuple)).code, 'CONTENT_PREPARED');
  const after = await r.fresh();
  assert.deepEqual(kinds(after), ['heartbeat', 'prepared']);
  assert.equal(after[0].engine.catalogSequence, 1);
  assert.deepEqual(after[1].subject, five(entry));
  // The same descriptor prepared again (reuse) is not reported twice.
  assert.equal((await r.f.coordinator.prepareSelection(m.identityTuple)).code, 'CONTENT_PREPARED');
  assert.deepEqual(kinds(await r.fresh()), []);
  // A newer generation in an accepted catalog, not prepared: update_available, once.
  const next = copy(m); next.generationSequence++; next.sourceTicks.onBoardAll = true; seal(next);
  const newer = await r.f.publish(next, {sequence: 2});
  assert.equal((await r.f.coordinator.refreshCatalog()).code, 'CATALOG_ACCEPTED');
  const offered = await r.fresh();
  assert.deepEqual(kinds(offered), ['heartbeat', 'update_available']);
  assert.equal(offered[0].engine.catalogSequence, 2);
  assert.deepEqual(offered[1].subject, five(entry));
  assert.deepEqual(offered[1].available, five(newer.entry));
  assert.equal((await r.f.coordinator.refreshCatalog()).code, 'CATALOG_ACCEPTED');
  assert.deepEqual(kinds(await r.fresh()), [], 'offered once');
  // Preparing the newer one reports it prepared.
  assert.equal((await r.f.coordinator.prepareSelection(next.identityTuple)).code, 'CONTENT_PREPARED');
  const prepared = await r.fresh();
  assert.deepEqual(kinds(prepared), ['prepared']);
  assert.deepEqual(prepared[0].subject, five(newer.entry));
});

test('a manifest still syncing is a wait: waitingCount, then one TIMEOUT after 15 minutes, then prepared', async t => {
  const r = await reporting(t), m = source();
  await r.fresh();
  const {entry} = await r.f.publish(m, {manifest: false, assets: false});
  assert.equal((await r.f.coordinator.prepareSelection(m.identityTuple)).code, 'INPUT_UNAVAILABLE');
  const waiting = await r.fresh();
  assert.deepEqual(kinds(waiting), ['heartbeat', 'heartbeat'], 'no failure while waiting');
  assert.deepEqual(waiting.map(x => x.engine), [{catalogSequence: 1, rebindRequired: false, waitingCount: 0}, {catalogSequence: 1, rebindRequired: false, waitingCount: 1}]);
  const timer = r.timers.live(report.WAIT_TIMEOUT_MS);
  assert.equal(timer.length, 1, 'one wait timer per descriptor');
  r.clock.now += report.WAIT_TIMEOUT_MS;
  timer[0].cleared = true; // fired
  timer[0].fn();
  const timedOut = await r.fresh();
  assert.deepEqual(kinds(timedOut), ['preparation_failed']);
  assert.deepEqual(timedOut[0].subject, five(entry));
  assert.deepEqual(timedOut[0].failure, {code: 'TIMEOUT', detail: null, willRetry: true});
  // Still waiting: another refusal writes no second TIMEOUT.
  r.clock.now += 60000;
  assert.equal((await r.f.coordinator.prepareSelection(m.identityTuple)).code, 'INPUT_UNAVAILABLE');
  assert.deepEqual(kinds(await r.fresh()), []);
  await r.f.publish(m);
  assert.equal((await r.f.coordinator.prepareSelection(m.identityTuple)).code, 'CONTENT_PREPARED');
  const done = await r.fresh();
  assert.deepEqual(kinds(done), ['prepared', 'heartbeat']);
  assert.equal(done[1].engine.waitingCount, 0);
  assert.equal(r.timers.live(report.WAIT_TIMEOUT_MS).length, 0, 'the wait timer is cleared');
});

test('a picture not there yet is a wait; changed bytes are ASSET_MISMATCH with the picture SHA-256', async t => {
  const r = await reporting(t), m = source();
  await r.fresh();
  const {entry} = await r.f.publish(m, {assets: false});
  assert.equal((await r.f.coordinator.prepareSelection(m.identityTuple)).code, 'SNAPSHOT_IO');
  const waiting = await r.fresh();
  assert.deepEqual(kinds(waiting), ['heartbeat', 'heartbeat']);
  assert.equal(waiting[1].engine.waitingCount, 1);
  // The first picture staged is assets[1]'s delivery (deliveries in asset order); give it other bytes of the same length.
  for (const a of m.assets) {
    const other = a.mimeType === 'image/png' ? image('png', 7) : image('jpeg', 7);
    const bytes = other.length === a.byteLength ? other : Buffer.alloc(a.byteLength, 1);
    await r.f.write(a.deliveryPath, bytes);
  }
  assert.equal((await r.f.coordinator.prepareSelection(m.identityTuple)).code, 'HASH_MISMATCH');
  const failed = await r.fresh();
  assert.deepEqual(kinds(failed), ['preparation_failed', 'heartbeat']);
  assert.deepEqual(failed[0].subject, five(entry));
  assert.equal(failed[0].failure.code, 'ASSET_MISMATCH');
  assert.ok(m.assets.some(a => a.sha256 === failed[0].failure.detail), 'detail names one of the pictures');
  assert.equal(failed[0].failure.willRetry, false);
  assert.equal(failed[1].engine.waitingCount, 0);
  assert.equal((await r.f.coordinator.prepareSelection(m.identityTuple)).code, 'HASH_MISMATCH');
  assert.deepEqual(kinds(await r.fresh()), [], 'the same failure is written once');
});

test('a plan bound names its bound (LIMIT_EXCEEDED pixels); a refused binding sets rebindRequired', async t => {
  const r = await reporting(t), bad = source();
  await r.fresh();
  bad.assets[0].width = 8192; bad.assets[0].height = 8192; seal(bad);
  const {entry} = await r.f.publish(bad, {assets: false});
  assert.equal((await r.f.coordinator.prepareSelection(bad.identityTuple)).code, 'ASSET_PLAN_LIMIT');
  const failed = await r.fresh();
  assert.deepEqual(kinds(failed), ['heartbeat', 'preparation_failed']);
  assert.deepEqual(failed[1].subject, five(entry));
  assert.deepEqual(failed[1].failure, {code: 'LIMIT_EXCEEDED', detail: 'pixels', willRetry: false});

  const other = await reporting(t, {binding: {feedId: crypto.randomUUID(), epoch: 1}});
  await other.fresh();
  assert.equal((await other.f.coordinator.refreshCatalog()).code, 'JOURNAL_BINDING_MISMATCH');
  const rebind = await other.fresh();
  assert.deepEqual(kinds(rebind), ['heartbeat']);
  assert.equal(rebind[0].engine.rebindRequired, true);
});

test('the 8.4a map: codes and what staging knew, never free text', () => {
  const sha = 'c'.repeat(64);
  const failure = fault => { const c = conditionFor(fault); return c === null || typeof c === 'string' ? c : report.reportFailure(c); };
  assert.equal(failure({code: 'INPUT_UNAVAILABLE'}), 'wait');
  assert.equal(failure({code: 'SNAPSHOT_IO', assetMissing: true, assetSha256: sha}), 'wait');
  assert.equal(failure({code: 'REBIND_REQUIRED'}), 'rebind');
  for (const code of ['COORDINATOR_ABORTED', 'COORDINATOR_CLOSED', 'METADATA_ACCEPTED', 'CONTENT_PREPARED']) assert.equal(failure({code}), null, code);
  assert.deepEqual(failure({code: 'SNAPSHOT_IO', storageFull: true}), {code: 'STORAGE_FULL', detail: null, willRetry: false});
  assert.deepEqual(failure({code: 'LENGTH_MISMATCH', assetSha256: sha}), {code: 'ASSET_MISMATCH', detail: sha, willRetry: false});
  assert.deepEqual(failure({code: 'IMAGE_DECODE_FAILED', assetSha256: sha}), {code: 'DECODE_FAILED', detail: sha, willRetry: false});
  assert.deepEqual(failure({code: 'IMAGE_DECODE_FAILED'}), {code: 'INTERNAL_ERROR', detail: null, willRetry: false});
  assert.deepEqual(failure({code: 'IMAGE_TIMEOUT', assetSha256: sha}), {code: 'LIMIT_EXCEEDED', detail: 'decode_time', willRetry: false});
  assert.deepEqual(failure({code: 'COORDINATOR_TIMEOUT'}), {code: 'LIMIT_EXCEEDED', detail: 'prepare_time', willRetry: false});
  assert.deepEqual(failure({code: 'TOTAL_LIMIT'}), {code: 'LIMIT_EXCEEDED', detail: 'total_bytes', willRetry: false});
  assert.deepEqual(failure({code: 'METADATA_SCHEMA_INVALID'}), {code: 'VALIDATION_FAILED', detail: null, willRetry: false});
  assert.deepEqual(failure({code: 'TIMING_WINDOW_INVALID'}), {code: 'VALIDATION_FAILED', detail: null, willRetry: false});
  assert.deepEqual(failure({code: 'SOMETHING_ELSE', assetSha256: 'not a hash'}), {code: 'INTERNAL_ERROR', detail: null, willRetry: false});
});

async function machineFor(f, reports) {
  const raw = {schemaVersion: 1, spxConfigFile: 'config/spx.json', catalogDirectory: path.join(f.parent, 'catalog'),
    mediaRoot: f.config.sourceRoot, cacheRoot: f.config.cacheDir, runtimeRoot: path.join(f.parent, 'runtime'),
    caspar: {executable: path.join(f.parent, 'components', 'casparcg.exe'), cwd: path.join(f.parent, 'components')}, output: {type: 'none'},
    rossTalk: {host: '127.0.0.1', port: 7788, allowedSenders: ['127.0.0.1'], commandMap: {1: 'launch', 8: 'stop'}},
    source: {providerId: 'approved-feed', journalDirectory: f.config.journalDir, journalStoreId: f.config.storeId,
      approvalDirectory: path.join(f.parent, 'private', 'approvals'), approvalStoreId: crypto.randomUUID(),
      expectedCanonicalRoot: f.config.sourceRoot, binding: copy(f.config.binding), ...(reports ? {reports} : {})}};
  const file = path.join(f.parent, 'machine-' + crypto.randomUUID() + '.json');
  await fs.writeFile(file, JSON.stringify(raw));
  return loadGameDayMachineConfig(file, {appRoot: f.parent, nodeExecutable: process.execPath});
}

test('the source service starts the writer with a reports machine and closes it; none without one or for setup', async t => {
  const f = await fixture(t), m = source();
  const folder = path.join(f.parent, 'Drive', 'From Engine', INSTALLATION);
  await fs.mkdir(folder, {recursive: true});
  const machine = await machineFor(f, {folder, stateDirectory: 'private/reports'});
  const timers = fakeTimers();
  assert.throws(() => createExchangeSourceService(machine, {reports: {other: 1}}), {code: 'SOURCE_SERVICE_OPTIONS_INVALID'});
  const off = createExchangeSourceService(machine, {reports: false});
  assert.equal(off.reports, null, 'the setup command writes no reports');
  off.close();
  const service = createExchangeSourceService(machine, {reports: {nowMs: () => START, offsetMinutes: () => -360, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout}});
  t.after(() => service.close());
  assert.ok(service.reports, 'started with the service');
  assert.deepEqual(service.reports.engine(), {catalogSequence: null, rebindRequired: false, waitingCount: 0});
  assert.equal((await service.reports.writer.pair({keyId: 'k2', code: CODE})).ok, true);
  await f.publish(m);
  const refreshed = await service.refreshCatalog();
  assert.equal(refreshed.ok, true, refreshed.code);
  await service.reports.idle();
  const names = (await fs.readdir(path.join(folder, 'reports'))).sort();
  const messages = await Promise.all(names.map(async name => JSON.parse(await fs.readFile(path.join(folder, 'reports', name), 'utf8'))));
  assert.deepEqual(messages.map(x => [x.kind, x.engine.catalogSequence]), [['heartbeat', null], ['heartbeat', 1]]);
  assert.equal(messages[0].installationId, INSTALLATION);
  assert.equal(messages[0].engineVersion, require('../package.json').version);
  const writer = service.reports.writer;
  service.close();
  assert.equal((await writer.pair({keyId: 'k3', code: CODE})).code, 'REPORT_WRITER_CLOSED', 'closed with the service');
  const plain = await fixture(t);
  const none = createExchangeSourceService(await machineFor(plain));
  t.after(() => none.close());
  assert.equal(none.reports, null);
});

test('a wait ends only when the catalog drops its selection or names a newer generation', async () => {
  const calls = [], timers = fakeTimers();
  const writer = {heartbeat: e => { calls.push(['heartbeat', e]); }, prepared() {}, preparationFailed: (d, c) => { calls.push(['failed', c]); },
    updateAvailable() {}, idle: async () => {}, close: async () => {}};
  const hooks = createExchangeReportHooks(writer, {nowMs: () => START, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout});
  const d = {selectionId: 'sel_' + 'b'.repeat(32), generation: 'e1-g0000000017-' + 'a'.repeat(12), generationSequence: 17, manifestSha256: '1'.repeat(64), playbackFingerprint: 'e'.repeat(64)};
  const receipt = (sequence, entry) => ({catalogSequence: sequence, catalog: {events: [{selections: entry ? [entry] : []}]}});
  hooks.observe({type: 'refused', descriptor: d, fault: {code: 'SNAPSHOT_IO', assetMissing: true, assetSha256: 'c'.repeat(64)}});
  assert.equal(hooks.engine().waitingCount, 1);
  hooks.observe({type: 'catalog', receipt: receipt(1, {...d, generationSequence: 16, generation: 'e1-g0000000016-' + 'a'.repeat(12)})});
  assert.equal(hooks.engine().waitingCount, 1, 'a current.json ahead of the catalog keeps its wait');
  hooks.observe({type: 'catalog', receipt: receipt(2, {...d, generationSequence: 18, generation: 'e1-g0000000018-' + 'a'.repeat(12)})});
  assert.equal(hooks.engine().waitingCount, 0, 'superseded');
  hooks.observe({type: 'refused', descriptor: d, fault: {code: 'INPUT_UNAVAILABLE'}});
  hooks.observe({type: 'catalog', receipt: receipt(3, null)});
  assert.equal(hooks.engine().waitingCount, 0, 'dropped');
  assert.equal(calls.filter(c => c[0] === 'failed').length, 0, 'a wait is never a failure');
  assert.equal(timers.live(report.WAIT_TIMEOUT_MS).length, 0);
  hooks.observe({type: 'refused', descriptor: d, fault: {code: 'INPUT_UNAVAILABLE'}});
  await hooks.close();
  assert.equal(timers.live(report.WAIT_TIMEOUT_MS).length, 0, 'close clears the wait timers');
});
