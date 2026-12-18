'use strict';
// Q-109 (Q-087 part 2): each machine keeps its own playback systems
// (docs/design/EVENT_CATALOG_2.md section 4). Fixtures in
// tests/fixtures/event-catalog-2/ are made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const {createExchangeCatalogReceiptGate} = require('../scripts/lib/exchange-catalog-receipt.cjs');
const {createExchangeCatalogView} = require('../scripts/lib/exchange-catalog-view.cjs');
const {catalogScope, keepsSelection, servesEvent} = require('../scripts/lib/game-day-listing.cjs');
const {selectionId} = require('../scripts/lib/exchange-fingerprints.cjs');
const {planAcceptance} = require('../scripts/lib/game-day-acceptance.cjs');
const {createExchangeSourceProvider, admitExchangeCandidate} = require('../scripts/lib/exchange-source-provider.cjs');
const {fixture, source, profileFor} = require('./exchange-provider-fixtures.cjs');

const DIR = path.join(__dirname, 'fixtures', 'event-catalog-2');
const load = name => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
const FEED = load('feed.json');
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const NOBODY = '33333333-3333-4333-8333-333333333333';
const gate = createExchangeCatalogReceiptGate();
function receiptOf(catalog) {
  const result = gate.validate({feedBytes: Buffer.from(JSON.stringify(FEED)), catalogBytes: Buffer.from(JSON.stringify(catalog)),
    expectedBinding: {feedId: FEED.feedId, epoch: FEED.epoch}});
  assert.equal(result.ok, true, result.code);
  return result.receipt;
}
// What Game Day sees: every listed event with the entries this machine keeps.
function seen(catalog, installationId) {
  const view = createExchangeCatalogView(receiptOf(catalog), installationId === undefined ? {} : {installationId});
  const summary = view.summary(), out = {};
  for (const event of view.eventsPage({revision: summary.revision, limit: 64}).events)
    out[event.eventKey] = view.selectionsPage({revision: summary.revision, eventKey: event.eventKey, limit: 64}).selections.map(entry => entry.targetBoardKey);
  return {events: out, view, summary};
}

test('one game with media on two Engine systems: each machine keeps its own, and no other machine\'s games', () => {
  const catalog = load('own-systems.json');
  const a = seen(catalog, A), b = seen(catalog, B);
  assert.deepEqual(a.events, {'EV-9001': ['BD-9001']});
  assert.deepEqual(b.events, {'EV-9001': ['BD-9002', 'BD-9002']});
  assert.equal(a.summary.eventCount, 1);
  // The gym game is on a system this machine does not serve: not listed, not answered.
  assert.equal(a.view.selectionsPage({revision: a.summary.revision, eventKey: 'EV-9002'}).code, 'CATALOG_EVENT_MISSING');
  assert.equal(a.view.selectionsPage({revision: a.summary.revision, eventKey: 'EV-9003'}).code, 'CATALOG_EVENT_MISSING');
});

test('a machine named nowhere keeps every entry on an Engine system or with no system, never one on another system', () => {
  const catalog = load('own-systems.json');
  const expected = {'EV-9001': ['BD-9001', 'BD-9002', 'BD-9002'], 'EV-9002': ['BD-9003'], 'EV-9003': [null]};
  assert.deepEqual(seen(catalog, NOBODY).events, expected);
  assert.deepEqual(seen(catalog, null).events, expected);
  assert.deepEqual(seen(catalog).events, expected, 'no installation id known');
  // The Daktronics entry (BD-9101, in no systems entry) is kept by no machine, named or not.
  for (const id of [A, B, NOBODY, null]) assert.equal(Object.values(seen(catalog, id).events).flat().includes('BD-9101'), false);
  // The unresolved entry (null target, its game has no playback system): kept only by a machine named nowhere.
  for (const id of [A, B]) assert.equal(Object.values(seen(catalog, id).events).flat().includes(null), false);
  const unresolved = catalog.events[2].selections[0];
  assert.equal(unresolved.targetBoardKey, null);
  assert.equal(keepsSelection(unresolved, catalogScope(catalog, NOBODY)), true);
  assert.equal(keepsSelection(unresolved, catalogScope(catalog, A)), false);
});

test('a named machine still lists a game at its venue with no media (No media assigned)', () => {
  const catalog = load('own-systems.json'), game = catalog.events[2];
  game.playbackSystems = [{boardKey: 'BD-9001', displayName: 'Synthetic Engine A'}, {boardKey: 'BD-9101', displayName: 'Synthetic Daktronics'}];
  game.eventBoard = {boardKey: 'BD-9101', displayName: 'Synthetic Daktronics'};
  game.selections = [];
  assert.deepEqual(seen(catalog, A).events, {'EV-9001': ['BD-9001'], 'EV-9003': []});
  assert.deepEqual(seen(catalog, B).events, {'EV-9001': ['BD-9002', 'BD-9002']});
});

test('never by venue, sport or event names; keys compare exactly', () => {
  const catalog = load('own-systems.json');
  for (const event of catalog.events) { event.venue = 'Synthetic Stadium'; event.eventType = 'Football'; event.playbackArea = 'Stadium Playback'; }
  assert.deepEqual(seen(catalog, A).events, {'EV-9001': ['BD-9001']});
  const scope = catalogScope(catalog, A);
  assert.equal(keepsSelection({targetBoardKey: 'bd-9001'}, scope), false);
  assert.equal(keepsSelection({targetBoardKey: null}, scope), false, 'a named machine keeps only its own systems');
  assert.equal(servesEvent({eventBoard: {boardKey: 'bd-9001'}, playbackSystems: []}, scope), false);
});

test('a season entry naming a machine\'s system in a game elsewhere is not that machine\'s game', () => {
  const catalog = load('own-systems.json'), C = '44444444-4444-4444-8444-444444444444', base = catalog.events[0].selections[0];
  catalog.systems[2].installationIds = [C];
  const tuple = ['2026-2027', 'EV-9001', 'BD-9003', 'season', 'BB-9001'];
  const entry = {...base, identityTuple: tuple, selectionId: selectionId(tuple), origin: 'season', targetBoardKey: 'BD-9003', templateButtonKey: 'BB-9001'};
  entry.manifestPath = 'selections/' + entry.selectionId + '/generations/' + entry.generation + '/manifest.json';
  catalog.events[0].selections.push(entry);
  assert.deepEqual(seen(catalog, C).events, {'EV-9002': ['BD-9003']});
  assert.deepEqual(seen(catalog, A).events, {'EV-9001': ['BD-9001']});
});

test('every version 1 catalog keeps everything it sends, whatever the machine', () => {
  const catalog = load('version-1.json');
  const all = seen(catalog, undefined).events;
  assert.ok(Object.keys(all).length > 0);
  for (const id of [A, B, NOBODY]) assert.deepEqual(seen(catalog, id).events, all);
  assert.equal(catalogScope(catalog, A), null);
});

test('the view refuses an installation id that is not a lowercase UUID v4', () => {
  const receipt = receiptOf(load('own-systems.json'));
  for (const bad of ['ABCDEF12-1111-4111-8111-111111111111', 'x', 7, {}]) assert.throws(() => createExchangeCatalogView(receipt, {installationId: bad}), {code: 'CATALOG_VIEW_OPTIONS_INVALID'});
  assert.throws(() => createExchangeCatalogView(receipt, {other: 1}), {code: 'CATALOG_VIEW_OPTIONS_INVALID'});
});

test('entries this machine does not keep are never accepted: no confirmation, no failure', () => {
  const catalog = load('own-systems.json');
  const {view, summary} = seen(catalog, A);
  const events = view.eventsPage({revision: summary.revision, limit: 64}).events.map(event => ({eventKey: event.eventKey, eligibility: event.eligibility,
    timingProposal: event.timingProposal, selections: view.selectionsPage({revision: summary.revision, eventKey: event.eventKey, limit: 64}).selections}));
  const plan = planAcceptance({events, records: [], policyFingerprint: 'p', nowMs: Date.parse('2026-10-09T15:00:00Z')});
  const own = catalog.events[0].selections.filter(entry => entry.targetBoardKey === 'BD-9001').map(entry => entry.selectionId);
  assert.deepEqual(plan.confirm.map(item => item.selectionId), own);
  assert.deepEqual(plan.selections.map(item => item.selectionId), own);
});

test('a selection observed earlier is no longer admitted once the catalog says it is another machine\'s', async t => {
  for (const [who, id, admitted] of [['another machine', A, false], ['its own machine', B, true], ['a machine named nowhere', null, true]]) await t.test(who, async t => {
    const f = await fixture(t), m = source();
    await f.publish(m);
    const staged = await f.coordinator.prepareSelection(m.identityTuple), profile = profileFor(f, m);
    profile.media.startup = {mode: 'cached', snapshotId: path.basename(staged.prepared.snapshotDir), playbackFingerprint: m.playbackFingerprint};
    const p = createExchangeSourceProvider({providerId: 'approved-feed', ...f.config, ...(id ? {installationId: id} : {})}, {createCoordinator: () => f.coordinator});
    t.after(() => p.close());
    const driver = p.createPreparedMedia(profile, {authorizeOffline: () => true});
    await driver.initial();
    assert.equal(admitExchangeCandidate(driver.admissionToken(), profile), true);
    // The same selection, now in a version 2 catalog: its system is served by machine B.
    const catalog = JSON.parse(await fsp.readFile(path.join(f.config.sourceRoot, 'catalog.json')));
    catalog.contractVersion = 'piraiders-event-catalog/2';
    catalog.catalogSequence++;
    catalog.systems = [{systemKey: m.board.boardKey, displayName: 'Synthetic Engine B', installationIds: [B]},
      {systemKey: 'BD-9001', displayName: 'Synthetic Engine A', installationIds: [A]}];
    const {selections, eventBoard, ...rest} = catalog.events[0];
    catalog.events = [{...rest, playbackSystems: [{boardKey: m.board.boardKey, displayName: 'Synthetic Engine B'}], eventBoard, selections}];
    await f.write('catalog.json', catalog);
    await p.refreshCatalog();
    assert.equal(admitExchangeCandidate(driver.admissionToken(), profile), admitted);
    const summary = p.catalogState().catalog;
    assert.equal(summary.eventCount, admitted ? 1 : 0);
  });
});

test('the provider refuses an installation id that is not a lowercase UUID v4', async t => {
  const f = await fixture(t);
  assert.throws(() => createExchangeSourceProvider({providerId: 'approved-feed', ...f.config, installationId: 'ABCDEF12-1111-4111-8111-111111111111'}), {code: 'PROVIDER_OPTIONS_INVALID'});
});

// The source service names this machine by its report folder's own name (E7).
const crypto = require('node:crypto');
const {createExchangeSourceService} = require('../scripts/lib/exchange-source-service.cjs');
const {loadGameDayMachineConfig} = require('../scripts/lib/game-day-catalog.cjs');
async function machineFor(f, folder) {
  const raw = {schemaVersion: 1, spxConfigFile: 'config/spx.json', catalogDirectory: path.join(f.parent, 'catalog'),
    mediaRoot: f.config.sourceRoot, cacheRoot: f.config.cacheDir, runtimeRoot: path.join(f.parent, 'runtime'),
    caspar: {executable: path.join(f.parent, 'components', 'casparcg.exe'), cwd: path.join(f.parent, 'components')}, output: {type: 'none'},
    rossTalk: {host: '127.0.0.1', port: 7788, allowedSenders: ['127.0.0.1'], commandMap: {1: 'launch', 8: 'stop'}},
    source: {providerId: 'approved-feed', journalDirectory: f.config.journalDir, journalStoreId: f.config.storeId,
      approvalDirectory: path.join(f.parent, 'private', 'approvals'), approvalStoreId: crypto.randomUUID(),
      expectedCanonicalRoot: f.config.sourceRoot, binding: {...f.config.binding},
      ...(folder ? {reports: {folder, stateDirectory: 'private/reports'}} : {})}};
  const file = path.join(f.parent, 'machine-' + crypto.randomUUID() + '.json');
  await fsp.writeFile(file, JSON.stringify(raw));
  return loadGameDayMachineConfig(file, {appRoot: f.parent, nodeExecutable: process.execPath});
}

const C_ID = 'abcdef12-3456-4789-8abc-def123456789';
test('the source service keeps what the machine named by its report folder serves', async t => {
  for (const [who, leaf, count] of [['machine A', A, 0], ['machine B', B, 1], ['a folder that is no installation id', 'Synthetic folder', 1], ['no report folder', null, 1],
      ['machine C', C_ID, 0], ['machine C\'s id in capitals: named nowhere', C_ID.toUpperCase(), 1]]) await t.test(who, async t => {
    const f = await fixture(t), m = source();
    const {catalog} = await f.publish(m);
    const v2 = {...catalog, contractVersion: 'piraiders-event-catalog/2', catalogSequence: catalog.catalogSequence + 1,
      systems: [{systemKey: m.board.boardKey, displayName: 'Synthetic Engine B', installationIds: [B]}, {systemKey: 'BD-9001', displayName: 'Synthetic Engine A', installationIds: [A, C_ID]}],
      events: catalog.events.map(({selections, eventBoard, ...rest}) => ({...rest, playbackSystems: [{boardKey: m.board.boardKey, displayName: 'Synthetic Engine B'}], eventBoard, selections}))};
    await f.write('catalog.json', v2);
    let folder = null;
    if (leaf) { folder = path.join(f.parent, 'Drive', 'From Engine', leaf); await fsp.mkdir(folder, {recursive: true}); }
    const service = createExchangeSourceService(await machineFor(f, folder), {acceptance: false, reports: false});
    t.after(() => service.close());
    const refreshed = await service.refreshCatalog();
    assert.equal(refreshed.ok, true, refreshed.code);
    assert.equal(refreshed.catalog.eventCount, count);
  });
});

// Review of #225, finding 1: the report hooks keep only what this machine keeps.
const {createExchangeReportHooks} = require('../scripts/lib/exchange-report-hooks.cjs');
const report = require('../scripts/lib/exchange-report.cjs');
function hooksFor(installationId) {
  const calls = [], timers = [];
  const writer = {heartbeat() {}, prepared() {}, preparationFailed: (d, c) => { calls.push(['failed', c]); }, updateAvailable: (a, b) => { calls.push(['update', b.generationSequence]); },
    idle: async () => {}, close: async () => {}};
  const hooks = createExchangeReportHooks(writer, {nowMs: () => Date.UTC(2026, 11, 1, 18), setTimeout: (fn, ms) => { const t = {fn, ms}; timers.push(t); return t; },
    clearTimeout: t => { if (t) t.cleared = true; }, ...(installationId ? {installationId} : {})});
  return {calls, timers, hooks};
}
const D = {selectionId: 'sel_' + 'b'.repeat(32), generation: 'e1-g0000000017-' + 'a'.repeat(12), generationSequence: 17, manifestSha256: '1'.repeat(64), playbackFingerprint: 'e'.repeat(64)};
// A version 2 catalog that gives D's system (BD-9002) to machine B.
const toB = (sequence, generationSequence) => ({catalogSequence: sequence, catalog: {contractVersion: 'piraiders-event-catalog/2',
  systems: [{systemKey: 'BD-9001', installationIds: [A]}, {systemKey: 'BD-9002', installationIds: [B]}],
  events: [{playbackSystems: [{boardKey: 'BD-9002'}], eventBoard: {boardKey: 'BD-9002'},
    selections: [{...D, targetBoardKey: 'BD-9002', generationSequence, generation: 'e1-g00000000' + generationSequence + '-' + 'a'.repeat(12)}]}]}});

test('no update is offered for a prepared selection the catalog now gives to another machine', async () => {
  for (const [id, expected] of [[A, []], [B, [['update', 18]]], [null, [['update', 18]]]]) {
    const {calls, hooks} = hooksFor(id);
    hooks.observe({type: 'prepared', descriptor: D});
    hooks.observe({type: 'catalog', receipt: toB(1, 18)});
    await hooks.idle();
    assert.deepEqual(calls, expected, String(id));
    await hooks.close();
  }
});

test('a wait on a selection the catalog gives to another machine ends and never times out as a failure', async () => {
  for (const [id, waiting] of [[A, 0], [B, 1]]) {
    const {calls, timers, hooks} = hooksFor(id);
    hooks.observe({type: 'refused', descriptor: D, fault: {code: 'INPUT_UNAVAILABLE'}});
    assert.equal(hooks.engine().waitingCount, 1);
    hooks.observe({type: 'catalog', receipt: toB(1, 17)});
    assert.equal(hooks.engine().waitingCount, waiting, String(id));
    for (const t of timers.filter(t => !t.cleared && t.ms === report.WAIT_TIMEOUT_MS)) t.fn();
    await hooks.idle();
    assert.equal(calls.filter(c => c[0] === 'failed').length, 0, 'never before 15 minutes pass on the injected clock');
    await hooks.close();
  }
});

// Review of #225, finding 2: an online prepare of a selection this machine does not keep
// stages nothing, prepares nothing and reports nothing.
test('an online prepare of another machine\'s selection is refused before anything is staged or reported', async t => {
  for (const [who, id, refused] of [['another machine', A, true], ['its own machine', B, false]]) await t.test(who, async t => {
    const f = await fixture(t), m = source();
    const {catalog} = await f.publish(m);
    await f.write('catalog.json', {...catalog, contractVersion: 'piraiders-event-catalog/2', catalogSequence: catalog.catalogSequence + 1,
      systems: [{systemKey: m.board.boardKey, displayName: 'Synthetic Engine B', installationIds: [B]}, {systemKey: 'BD-9001', displayName: 'Synthetic Engine A', installationIds: [A]}],
      events: catalog.events.map(({selections, eventBoard, ...rest}) => ({...rest, playbackSystems: [{boardKey: m.board.boardKey, displayName: 'Synthetic Engine B'}], eventBoard, selections}))});
    const events = [];
    const p = createExchangeSourceProvider({providerId: 'approved-feed', ...f.config, installationId: id}, {reports: event => events.push(event.type)});
    t.after(() => p.close());
    const driver = p.createPreparedMedia(profileFor(f, m));
    if (refused) {
      await assert.rejects(driver.initial(), {code: 'SELECTION_NOT_KEPT'});
      assert.equal(admitExchangeCandidate(driver.admissionToken(), profileFor(f, m)), false);
      let cached = [];
      try { cached = await fsp.readdir(f.config.cacheDir); } catch {}
      assert.deepEqual(cached.filter(name => !name.startsWith('.')), [], 'nothing staged');
      assert.deepEqual(events.filter(type => type !== 'catalog'), [], 'nothing reported');
      await assert.rejects(p.inspectSelection(m.identityTuple), {code: 'SELECTION_NOT_KEPT'});
    } else {
      const prepared = await driver.initial();
      assert.equal(prepared.manifest.schemaVersion, 2);
      assert.ok(events.includes('prepared'));
    }
  });
});

test('Q-083: a set-aside game is named for Game Day only on a machine that would list it', () => {
  const catalog = load('own-systems.json');
  catalog.events[1].selections[0].identityTuple[3] = 'season';
  for (const [id, expected] of [[A, []], [B, []], [NOBODY, [{eventKey: 'EV-9002', displayName: 'Synthetic game at the gym'}]]]) {
    const {summary, events} = seen(catalog, id);
    assert.deepEqual(summary.setAside, [{eventKey: 'EV-9002', code: 'EVENT_SELECTION_CONTEXT'}]);
    assert.deepEqual(summary.setAsideEvents, expected);
    assert.equal(Object.hasOwn(events, 'EV-9002'), false);
  }
  const stadium = load('own-systems.json');
  stadium.events[0].selections[0].identityTuple[3] = 'season';
  assert.deepEqual(seen(stadium, A).summary.setAsideEvents, [{eventKey: 'EV-9001', displayName: 'Synthetic game at the stadium'}]);
  assert.deepEqual(Object.keys(seen(stadium, A).events), []);
});
