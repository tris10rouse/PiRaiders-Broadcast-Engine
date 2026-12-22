'use strict';
// Q-108 (Q-087 part 1): catalog version 2 (docs/design/EVENT_CATALOG_2.md). A game's
// media may target any playback system its event lists; the catalog names which paired
// installations serve each Engine playback system. Version 1 is admitted exactly as before.
// Fixtures in tests/fixtures/event-catalog-2/ are made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createExchangeSchemaGate} = require('../scripts/lib/exchange-schema-gate.cjs');
const {createExchangeCatalogReceiptGate} = require('../scripts/lib/exchange-catalog-receipt.cjs');
const {createExchangeCatalogReader} = require('../scripts/lib/exchange-metadata-reader.cjs');
const {selectionId} = require('../scripts/lib/exchange-fingerprints.cjs');

const DIR = path.join(__dirname, 'fixtures', 'event-catalog-2');
const load = name => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
const FEED = load('feed.json');
const schemas = createExchangeSchemaGate();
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
const keys = receipt => receipt.catalog.events.map(event => event.eventKey);

test('the version 2 schema is pinned and loaded beside version 1, and each refuses the other', () => {
  const two = load('two-systems.json'), one = load('version-1.json');
  assert.equal(schemas.validate('catalog-2', two).ok, true);
  assert.equal(schemas.validate('catalog', one).ok, true);
  assert.equal(schemas.validate('catalog', two).ok, false);
  assert.equal(schemas.validate('catalog-2', one).ok, false);
  assert.equal(schemas.snapshot().rewrittenContains, 3);
});

test('version 2 needs its systems list and each event its playback systems, installation ids lowercase UUID v4 only', () => {
  const bad = [];
  let doc = load('two-systems.json'); delete doc.systems; bad.push(doc);
  doc = load('two-systems.json'); delete doc.events[0].playbackSystems; bad.push(doc);
  doc = load('two-systems.json'); doc.systems[0].installationIds = ['ABCDEF12-1111-4111-8111-111111111111']; bad.push(doc);
  doc = load('two-systems.json'); doc.systems[0].installationIds = ['11111111-1111-1111-8111-111111111111']; bad.push(doc);
  doc = load('two-systems.json'); doc.systems[0].installationIds.push(doc.systems[0].installationIds[0]); bad.push(doc);
  doc = load('two-systems.json'); doc.systems[0].note = 'free text'; bad.push(doc);
  doc = load('two-systems.json'); doc.events[0].playbackSystems[0].boardKey = ''; bad.push(doc);
  doc = load('two-systems.json'); doc.systems = Array.from({length: 33}, (_, n) => ({systemKey: 'BD-' + n, displayName: 'S', installationIds: []})); bad.push(doc);
  doc = load('two-systems.json'); doc.events[0].playbackSystems = Array.from({length: 17}, (_, n) => ({boardKey: 'BD-' + n, displayName: 'S'})); bad.push(doc);
  doc = load('two-systems.json'); doc.systems[0].installationIds = Array.from({length: 9}, (_, n) => '0000000' + n + '-0000-4000-8000-000000000000'); bad.push(doc);
  for (const [n, value] of bad.entries()) {
    assert.equal(schemas.validate('catalog-2', value).ok, false, 'case ' + n);
    assert.equal(validate(value).code, 'CATALOG_RECEIPT_SCHEMA_INVALID', 'case ' + n);
  }
  doc = load('version-1.json'); doc.systems = []; assert.equal(validate(doc).code, 'CATALOG_RECEIPT_SCHEMA_INVALID');
  doc = load('version-1.json'); doc.events[0].playbackSystems = []; assert.equal(validate(doc).code, 'CATALOG_RECEIPT_SCHEMA_INVALID');
});

test('one game with media on two playback systems at its venue is admitted whole, one selection per system', () => {
  const catalog = load('two-systems.json'), receipt = admitted(catalog);
  assert.deepEqual(receipt.setAside, []);
  assert.deepEqual(keys(receipt), ['EV-9001', 'EV-9002', 'EV-9003']);
  const game = receipt.catalog.events[0];
  assert.deepEqual(game.selections.map(entry => entry.targetBoardKey), ['BD-9001', 'BD-9002', 'BD-9002']);
  assert.notEqual(game.selections[0].selectionId, game.selections[1].selectionId);
  assert.equal(game.selections[0].identityTuple[4], game.selections[1].identityTuple[4]);
  assert.deepEqual(receipt.catalog.systems.map(system => system.systemKey), ['BD-9001', 'BD-9002', 'BD-9003']);
});

test('an entry naming a playback system outside its event list sets that event aside, never the catalog', () => {
  const receipt = admitted(load('outside-list.json'));
  assert.deepEqual(receipt.setAside, [{eventKey: 'EV-9002', code: 'EVENT_BOARD_MISMATCH'}]);
  assert.deepEqual(keys(receipt), ['EV-9001', 'EV-9003']);
});

test('the event board must be one of its playback systems, each listed once; an unresolved board stays as version 1', () => {
  let doc = load('two-systems.json');
  doc.events[1].eventBoard = {boardKey: 'BD-9001', displayName: 'Synthetic Engine A'};
  assert.deepEqual(admitted(doc).setAside, [{eventKey: 'EV-9002', code: 'EVENT_BOARD_MISMATCH'}]);
  doc = load('two-systems.json');
  doc.events[0].playbackSystems.push({...doc.events[0].playbackSystems[1]});
  assert.deepEqual(admitted(doc).setAside, [{eventKey: 'EV-9001', code: 'EVENT_BOARD_MISMATCH'}]);
  // An event with no playback system yet: its own entries carry a null board, as in version 1.
  const unresolved = (target, board) => {
    const value = load('two-systems.json'), tuple = ['2026-2027', 'EV-9003', target === null ? '' : target, 'event', 'unresolved'];
    const entry = {...value.events[0].selections[0], identityTuple: tuple, selectionId: selectionId(tuple), targetBoardKey: target};
    entry.manifestPath = 'selections/' + entry.selectionId + '/generations/' + entry.generation + '/manifest.json';
    value.events[2].selections = [entry];
    if (board) { value.events[2].eventBoard = {boardKey: board, displayName: 'Synthetic Engine A'}; value.events[2].playbackSystems = [{boardKey: board, displayName: 'Synthetic Engine A'}]; }
    return value;
  };
  assert.deepEqual(admitted(unresolved(null, null)).setAside, []);
  assert.deepEqual(admitted(unresolved(null, 'BD-9001')).setAside, [{eventKey: 'EV-9003', code: 'EVENT_BOARD_MISMATCH'}]);
  assert.deepEqual(admitted(unresolved('BD-9001', null)).setAside, [{eventKey: 'EV-9003', code: 'EVENT_BOARD_MISMATCH'}]);
});

// Review of #223, finding 1: the null form is only for an event with no playback system at all.
test('a null target with no event board is refused while the event lists playback systems', () => {
  const doc = load('two-systems.json'), game = doc.events[1], entry = game.selections[0];
  game.eventBoard = {boardKey: null, displayName: null};
  entry.targetBoardKey = null;
  entry.identityTuple = [...entry.identityTuple.slice(0, 2), '', ...entry.identityTuple.slice(3)];
  entry.selectionId = selectionId(entry.identityTuple);
  entry.manifestPath = 'selections/' + entry.selectionId + '/generations/' + entry.generation + '/manifest.json';
  assert.deepEqual(admitted(doc).setAside, [{eventKey: 'EV-9002', code: 'EVENT_BOARD_MISMATCH'}]);
  // The same game with its own entry on a listed system and no own board is fine.
  const fine = load('two-systems.json'); fine.events[1].eventBoard = {boardKey: null, displayName: null};
  assert.deepEqual(admitted(fine).setAside, []);
});

// Review of #223, finding 2: the receipt does not check targets against `systems`;
// which machine keeps such an entry is Q-109's keep rule (EVENT_CATALOG_2.md section 3).
test('an entry on a venue playback system that is not an Engine system is admitted by the receipt', () => {
  const doc = load('two-systems.json'), base = doc.events[0].selections[0];
  const tuple = ['2026-2027', 'EV-9001', 'BD-9101', 'event', 'scoreboard-still'];
  const entry = {...base, identityTuple: tuple, selectionId: selectionId(tuple), targetBoardKey: 'BD-9101'};
  entry.manifestPath = 'selections/' + entry.selectionId + '/generations/' + entry.generation + '/manifest.json';
  doc.events[0].selections.push(entry);
  const receipt = admitted(doc);
  assert.deepEqual(receipt.setAside, []);
  assert.ok(receipt.catalog.events[0].selections.some(item => item.targetBoardKey === 'BD-9101'));
  assert.equal(receipt.catalog.systems.some(system => system.systemKey === 'BD-9101'), false);
});

// Review of #223, finding 3: the written limits of section 2.2.
test('systemKey is at most 64 characters and a system displayName at most 200', () => {
  const withSystem = (key, name) => { const doc = load('two-systems.json'); doc.systems[2].systemKey = key; doc.systems[2].displayName = name; return doc; };
  assert.equal(validate(withSystem('K'.repeat(64), 'N'.repeat(200))).ok, true);
  assert.equal(validate(withSystem('K'.repeat(65), 'N')).code, 'CATALOG_RECEIPT_SCHEMA_INVALID');
  assert.equal(validate(withSystem('K', 'N'.repeat(201))).code, 'CATALOG_RECEIPT_SCHEMA_INVALID');
  const withBoard = (key, name) => { const doc = load('two-systems.json'); doc.events[2].playbackSystems = [{boardKey: key, displayName: name}]; return doc; };
  assert.equal(validate(withBoard('K'.repeat(64), 'N'.repeat(200))).ok, true);
  assert.equal(validate(withBoard('K'.repeat(65), 'N')).code, 'CATALOG_RECEIPT_SCHEMA_INVALID');
  assert.equal(validate(withBoard('K', 'N'.repeat(201))).code, 'CATALOG_RECEIPT_SCHEMA_INVALID');
});

// Review of #223, finding 4: keys are compared exactly; names are never compared.
test('keys differing only in case are two systems, and equal display names are never a conflict', () => {
  const doc = load('two-systems.json');
  doc.systems[2].systemKey = doc.systems[0].systemKey.toLowerCase();
  doc.systems[2].displayName = doc.systems[0].displayName;
  doc.events[0].playbackSystems[2].displayName = doc.events[0].playbackSystems[0].displayName;
  assert.deepEqual(admitted(doc).setAside, []);
});

test('season entries keep their own playback system in version 2', () => {
  const doc = load('two-systems.json'), tuple = ['2026-2027', 'EV-9001', 'BD-9003', 'season', 'BB-9001'];
  const entry = {...doc.events[0].selections[0], identityTuple: tuple, selectionId: selectionId(tuple), origin: 'season',
    targetBoardKey: 'BD-9003', templateButtonKey: 'BB-9001'};
  entry.manifestPath = 'selections/' + entry.selectionId + '/generations/' + entry.generation + '/manifest.json';
  doc.events[0].selections.push(entry);
  assert.deepEqual(admitted(doc).setAside, []);
});

test('one playback system listed twice in systems fails the whole catalog', () => {
  const doc = load('two-systems.json');
  doc.systems.push({...doc.systems[2], installationIds: []});
  assert.equal(validate(doc).code, 'CATALOG_RECEIPT_CONTEXT_INVALID');
  doc.systems.pop(); doc.systems[2].installationIds = [...doc.systems[0].installationIds];
  assert.equal(validate(doc).ok, true, 'one machine may serve two playback systems');
});

test('version 1 is admitted as before, with its own one-board rule', () => {
  const one = load('version-1.json'), receipt = admitted(one);
  assert.deepEqual(receipt.setAside, []);
  assert.deepEqual(keys(receipt), ['EV-9001', 'EV-9002']);
  // In version 1 an event entry on another board than the event's still sets the event aside.
  const moved = load('version-1.json'), entry = load('two-systems.json').events[0].selections[1];
  moved.events[0].selections.push(entry);
  assert.deepEqual(admitted(moved).setAside, [{eventKey: 'EV-9001', code: 'EVENT_BOARD_MISMATCH'}]);
});

test('a playback system key that does not change keeps the same selection in both versions', () => {
  const one = load('version-1.json').events[0].selections[0], two = load('two-systems.json').events[0].selections[0];
  assert.deepEqual(one.identityTuple, two.identityTuple);
  assert.equal(one.selectionId, two.selectionId);
  assert.equal(selectionId(two.identityTuple), two.selectionId);
});

test('the catalog reader captures a version 2 catalog from disk', async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'PiRaiders catalog 2 '));
  t.after(() => fsp.rm(root, {recursive: true, force: true}));
  await fsp.writeFile(path.join(root, 'feed.json'), JSON.stringify(FEED));
  await fsp.writeFile(path.join(root, 'catalog.json'), JSON.stringify(load('two-systems.json')));
  const reader = createExchangeCatalogReader({root, binding: {feedId: FEED.feedId, epoch: FEED.epoch}});
  t.after(() => reader.close());
  const result = await reader.capture();
  assert.equal(result.code, 'CATALOG_CAPTURED');
  assert.equal(result.receipt.catalog.contractVersion, 'piraiders-event-catalog/2');
  assert.deepEqual(result.receipt.catalog.events.map(event => event.eventKey), ['EV-9001', 'EV-9002', 'EV-9003']);
});

// Settings › This PC: what the Scheduler calls this PC.
test('the view names the playback systems this PC serves, by name only', () => {
  const {createExchangeCatalogView} = require('../scripts/lib/exchange-catalog-view.cjs');
  const names = installationId => createExchangeCatalogView(admitted(load('two-systems.json')), {installationId}).summary().playbackSystems;
  assert.deepEqual(names('11111111-1111-4111-8111-111111111111'), ['Synthetic Engine A']);
  assert.deepEqual(names('33333333-3333-4333-8333-333333333333'), [], 'a PC no system names');
  assert.deepEqual(names(null), []);
});
