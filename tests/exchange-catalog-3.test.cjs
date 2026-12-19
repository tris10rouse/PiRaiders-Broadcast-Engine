'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createExchangeSchemaGate} = require('../scripts/lib/exchange-schema-gate.cjs');
const {createExchangeCatalogReceiptGate} = require('../scripts/lib/exchange-catalog-receipt.cjs');
const {selectionId} = require('../scripts/lib/exchange-fingerprints.cjs');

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

test('until the Engine reads version 3, its receipt refuses a version 3 catalog and keeps the last good one', () => {
  const feed = load('event-catalog-2', 'feed.json');
  const result = createExchangeCatalogReceiptGate().validate({feedBytes: Buffer.from(JSON.stringify(feed)),
    catalogBytes: Buffer.from(JSON.stringify(three())), expectedBinding: {feedId: feed.feedId, epoch: feed.epoch}});
  assert.equal(result.code, 'CATALOG_RECEIPT_SCHEMA_INVALID');
});
