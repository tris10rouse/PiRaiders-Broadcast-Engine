'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createExchangeSchemaGate} = require('../scripts/lib/exchange-schema-gate.cjs');
const {createExchangeCatalogReceiptGate} = require('../scripts/lib/exchange-catalog-receipt.cjs');
const {selectionId} = require('../scripts/lib/exchange-fingerprints.cjs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const {createExchangeCatalogReader, CATALOG_VERSIONS} = require('../scripts/lib/exchange-metadata-reader.cjs');
const {createExchangeCatalogView} = require('../scripts/lib/exchange-catalog-view.cjs');
const {createExchangeReportHooks} = require('../scripts/lib/exchange-report-hooks.cjs');
const {createExchangeSourceProvider, admitExchangeCandidate} = require('../scripts/lib/exchange-source-provider.cjs');
const {fixture, source, profileFor} = require('./exchange-provider-fixtures.cjs');

const load = (dir, name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', dir, name), 'utf8'));
const three = () => load('event-catalog-3', 'three-outputs.json');
const schemas = createExchangeSchemaGate();

test('the version 3 schema is pinned and loaded beside versions 1 and 2, and each refuses the others', () => {
  const v3 = three(), v2 = load('event-catalog-2', 'two-systems.json'), v1 = load('event-catalog-2', 'version-1.json');
  assert.equal(schemas.validate('catalog-3', v3).ok, true);
  assert.equal(schemas.validate('catalog-2', v3).ok, false);
  assert.equal(schemas.validate('catalog', v3).ok, false);
  assert.equal(schemas.validate('catalog-3', v2).ok, false);
  assert.equal(schemas.validate('catalog-3', v1).ok, false);
  assert.equal(schemas.snapshot().rewrittenContains, 3);
});

test('every version 3 entry names its output, the integer 1, 2 or 3; a version 2 entry carrying one is refused', () => {
  for (const value of [undefined, 0, 4, '2', 1.5, null]) {
    const doc = three();
    if (value === undefined) delete doc.events[0].selections[0].output; else doc.events[0].selections[0].output = value;
    assert.equal(schemas.validate('catalog-3', doc).ok, false, String(value));
  }
  for (const value of [1, 2, 3]) {
    const doc = three(); doc.events[1].selections[0].output = value;
    assert.equal(schemas.validate('catalog-3', doc).ok, true, String(value));
  }
  const v2 = load('event-catalog-2', 'two-systems.json'); v2.events[0].selections[0].output = 1;
  assert.equal(schemas.validate('catalog-2', v2).ok, false);
});

test('the output is not part of identity: the same entry on another output keeps its selectionId', () => {
  const v3 = three(), v2 = load('event-catalog-2', 'two-systems.json');
  for (const [n, entry] of v3.events[0].selections.entries()) {
    assert.equal(entry.selectionId, v2.events[0].selections[n].selectionId);
    assert.equal(selectionId(entry.identityTuple), entry.selectionId);
  }
});

const FEED = load('event-catalog-2', 'feed.json');
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const gate = createExchangeCatalogReceiptGate();
function validate(catalog) {
  return gate.validate({feedBytes: Buffer.from(JSON.stringify(FEED)), catalogBytes: Buffer.from(JSON.stringify(catalog)),
    expectedBinding: {feedId: FEED.feedId, epoch: FEED.epoch}});
}
function admitted(catalog) {
  const result = validate(catalog);
  assert.equal(result.ok, true, result.code);
  return result.receipt;
}
function outputs(catalog, installationId) {
  const view = createExchangeCatalogView(admitted(catalog), installationId === undefined ? {} : {installationId});
  const summary = view.summary(), out = {};
  for (const event of view.eventsPage({revision: summary.revision, limit: 64}).events)
    out[event.eventKey] = view.selectionsPage({revision: summary.revision, eventKey: event.eventKey, limit: 64}).selections.map(entry => entry.output);
  return out;
}

test('the receipt admits a version 3 catalog whole, each entry with its output, under version 2\'s rules', () => {
  const receipt = admitted(three());
  assert.equal(receipt.catalog.contractVersion, 'piraiders-event-catalog/3');
  assert.deepEqual(receipt.setAside, []);
  assert.deepEqual(receipt.catalog.events.map(event => event.selections.map(entry => entry.output)), [[2, 1, 3], [1], []]);
  const outside = three(); outside.events[1].selections[0].targetBoardKey = 'BD-9001';
  outside.events[1].selections[0].identityTuple[2] = 'BD-9001';
  outside.events[1].selections[0].selectionId = selectionId(outside.events[1].selections[0].identityTuple);
  assert.deepEqual(admitted(outside).setAside, [{eventKey: 'EV-9002', code: 'EVENT_BOARD_MISMATCH'}]);
  const twice = three(); twice.systems.push({...twice.systems[0]});
  assert.equal(validate(twice).code, 'CATALOG_RECEIPT_CONTEXT_INVALID');
  const missing = three(); delete missing.events[0].selections[0].output;
  assert.equal(validate(missing).code, 'CATALOG_RECEIPT_SCHEMA_INVALID');
  const four = three(); four.events[0].selections[0].output = 4;
  assert.equal(validate(four).code, 'CATALOG_RECEIPT_SCHEMA_INVALID');
});

test('the receipt refuses a version 3 output that is not the integer 1, 2 or 3, and an output in a version 1 or 2 catalog', () => {
  for (const value of [0, '2', null]) {
    const doc = three(); doc.events[0].selections[0].output = value;
    assert.equal(validate(doc).code, 'CATALOG_RECEIPT_SCHEMA_INVALID', String(value));
  }
  // Exchange JSON refuses any number that is not a safe non-negative integer before the schema runs.
  const half = three(); half.events[0].selections[0].output = 1.5;
  assert.equal(validate(half).code, 'CATALOG_RECEIPT_INPUT_INVALID');
  for (const name of ['version-1.json', 'two-systems.json']) {
    const plain = load('event-catalog-2', name);
    assert.equal(validate(plain).ok, true, name);
    plain.events[0].selections[0].output = 1;
    assert.equal(validate(plain).code, 'CATALOG_RECEIPT_SCHEMA_INVALID', name);
  }
});

test('every entry the Engine keeps carries its output: version 3\'s own, Output 1 in versions 1 and 2', () => {
  assert.deepEqual(outputs(three(), A), {'EV-9001': [2]});
  assert.deepEqual(outputs(three(), B), {'EV-9001': [1, 3]});
  assert.deepEqual(outputs(three(), null), {'EV-9001': [2, 1, 3], 'EV-9002': [1], 'EV-9003': []});
  const v2 = load('event-catalog-2', 'two-systems.json');
  for (const list of Object.values(outputs(v2))) assert.ok(list.every(n => n === 1), 'version 2: Output 1');
  assert.ok(Object.values(outputs(v2)).flat().length > 0);
  const v1 = load('event-catalog-2', 'version-1.json');
  for (const list of Object.values(outputs(v1))) assert.ok(list.every(n => n === 1), 'version 1: Output 1');
  assert.ok(Object.values(outputs(v1)).flat().length > 0);
});

test('the output is never inferred: the same entry with another label, file kind or event name keeps its output', () => {
  const doc = three(), entry = doc.events[0].selections[2];
  entry.displayLabel = 'Synthetic Output 1 board graphics';
  doc.events[0].displayName = 'Synthetic Output 2 game';
  assert.deepEqual(outputs(doc, B), {'EV-9001': [1, 3]});
});

test('the same entry with only a new output prepares nothing again and offers no reload', async () => {
  const before = three(), after = three();
  after.catalogSequence++;
  after.events[0].selections[1].output = 3;
  const rows = catalog => {
    const view = createExchangeCatalogView(admitted(catalog), {installationId: B}), summary = view.summary();
    return view.selectionsPage({revision: summary.revision, eventKey: 'EV-9001', limit: 64}).selections;
  };
  const [old, now] = [rows(before), rows(after)];
  assert.deepEqual(now.map(row => row.output), [3, 3]);
  const strip = ({output, ...rest}) => rest;
  assert.deepEqual(now.map(strip), old.map(strip), 'identity, generation and fingerprints unchanged');
  const calls = [];
  const writer = {heartbeat() {}, prepared() {}, preparationFailed: () => calls.push('failed'), updateAvailable: () => calls.push('update'),
    idle: async () => {}, close: async () => {}};
  const hooks = createExchangeReportHooks(writer, {nowMs: () => Date.UTC(2026, 11, 1, 18), setTimeout: () => ({}), clearTimeout() {}, installationId: B});
  const entry = before.events[0].selections[1];
  hooks.observe({type: 'prepared', descriptor: {selectionId: entry.selectionId, generation: entry.generation,
    generationSequence: entry.generationSequence, manifestSha256: entry.manifestSha256, playbackFingerprint: entry.playbackFingerprint}});
  hooks.observe({type: 'catalog', receipt: admitted(after)});
  await hooks.idle();
  assert.deepEqual(calls, []);
  await hooks.close();
});

test('a prepared game stays admitted when the catalog moves its media to another output', async t => {
  const f = await fixture(t), m = source();
  await f.publish(m);
  const staged = await f.coordinator.prepareSelection(m.identityTuple), profile = profileFor(f, m);
  profile.media.startup = {mode: 'cached', snapshotId: path.basename(staged.prepared.snapshotDir), playbackFingerprint: m.playbackFingerprint};
  const p = createExchangeSourceProvider({providerId: 'approved-feed', ...f.config, installationId: B}, {createCoordinator: () => f.coordinator});
  t.after(() => p.close());
  const driver = p.createPreparedMedia(profile, {authorizeOffline: () => true});
  await driver.initial();
  assert.equal(admitExchangeCandidate(driver.admissionToken(), profile), true);
  const catalog = JSON.parse(await fsp.readFile(path.join(f.config.sourceRoot, 'catalog.json')));
  catalog.contractVersion = 'piraiders-event-catalog/3';
  catalog.catalogSequence++;
  catalog.systems = [{systemKey: m.board.boardKey, displayName: 'Synthetic Engine B', installationIds: [B]}];
  const {selections, eventBoard, ...rest} = catalog.events[0];
  catalog.events = [{...rest, playbackSystems: [{boardKey: m.board.boardKey, displayName: 'Synthetic Engine B'}], eventBoard,
    selections: selections.map(({targetBoardKey, ...entry}) => ({...entry, targetBoardKey, output: 2}))}];
  const ordered = catalog.events[0].selections.map(entry => Object.keys(entry));
  for (const keys of ordered) assert.equal(keys[keys.indexOf('targetBoardKey') + 1], 'output');
  await f.write('catalog.json', catalog);
  const refreshed = await p.refreshCatalog();
  assert.equal(refreshed.ok, true, refreshed.code);
  assert.equal(p.catalogState().catalog.eventCount, 1);
  assert.equal(admitExchangeCandidate(driver.admissionToken(), profile), true);
});

test('the catalog reader captures a version 3 catalog from disk, and the capabilities list version 3', async t => {
  assert.deepEqual(CATALOG_VERSIONS, ['piraiders-event-catalog/1', 'piraiders-event-catalog/2', 'piraiders-event-catalog/3']);
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'PiRaiders catalog 3 '));
  t.after(() => fsp.rm(root, {recursive: true, force: true}));
  await fsp.writeFile(path.join(root, 'feed.json'), JSON.stringify(FEED));
  await fsp.writeFile(path.join(root, 'catalog.json'), JSON.stringify(three()));
  const reader = createExchangeCatalogReader({root, binding: {feedId: FEED.feedId, epoch: FEED.epoch}});
  t.after(() => reader.close());
  const result = await reader.capture();
  assert.equal(result.code, 'CATALOG_CAPTURED');
  assert.equal(result.receipt.catalog.contractVersion, 'piraiders-event-catalog/3');
});
