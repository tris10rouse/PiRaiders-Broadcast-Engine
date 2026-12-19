'use strict';
// Detached raw catalog admission only. No source/media/network I/O or actions.
const crypto = require('node:crypto');
const {parseExchangeJSON} = require('./exchange-json.cjs');
const {createExchangeSchemaGate, catalogSchemaKind} = require('./exchange-schema-gate.cjs');
const {selectionId, canonicalExchangeJSON} = require('./exchange-fingerprints.cjs');
const receipts = new WeakSet(), asideEvents = new WeakMap();
const LIMITS = Object.freeze({feedBytes: 65536, catalogBytes: 5242880});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const INPUT = 'CATALOG_RECEIPT_INPUT_INVALID';
const CODES = new Set([INPUT, 'CATALOG_RECEIPT_SCHEMA_INVALID',
  'CATALOG_RECEIPT_BINDING_MISMATCH', 'CATALOG_RECEIPT_CONTEXT_INVALID']);
const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const byteLength = Object.getOwnPropertyDescriptor(typedArray, 'byteLength').get;
const byteOffset = Object.getOwnPropertyDescriptor(typedArray, 'byteOffset').get;
const backingBuffer = Object.getOwnPropertyDescriptor(typedArray, 'buffer').get;
function fail(code) { throw Error(code); }
function shape(value, keys) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(INPUT);
  const fields = Object.getOwnPropertyDescriptors(value);
  const own = Reflect.ownKeys(fields);
  if (own.length !== keys.length || keys.some(key => !Object.hasOwn(fields, key)) ||
      own.some(key => typeof key !== 'string' || !keys.includes(key) ||
        !fields[key].enumerable || !Object.hasOwn(fields[key], 'value'))) fail(INPUT);
  return fields;
}
function copyBytes(raw, maximum) {
  if (!Buffer.isBuffer(raw)) fail(INPUT);
  // Read actual TypedArray slots, never caller length/buffer/byteOffset getters,
  // copy/toJSON methods or enumerable properties. Ordinary Buffers are the API
  // boundary; this is not a sandbox for hostile proxies/compromised globals.
  const length = byteLength.call(raw);
  if (length > maximum) fail(INPUT);
  const owned = Buffer.alloc(length);
  Uint8Array.prototype.set.call(owned,
    new Uint8Array(backingBuffer.call(raw), byteOffset.call(raw), length));
  return owned;
}
function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function digest(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
// Q-081 (Q-080): one bad event is set aside; the rest of the catalog stays usable.
// Event-level (the event is set aside with a fixed code): its repeated headers
// disagree, a selection's tuple, hash, board, origin or template does not fit
// the event, a generation name part or manifest path is wrong, or it has over
// 100 selections. Whole-document (the catalog fails): schema, feed id or epoch,
// size bounds, and one selectionId carrying two different descriptors.
const SET_ASIDE = Object.freeze({header: 'EVENT_HEADER_CONFLICT', selection: 'EVENT_SELECTION_CONTEXT',
  board: 'EVENT_BOARD_MISMATCH', generation: 'EVENT_GENERATION_INVALID', capacity: 'EVENT_OVER_SELECTION_LIMIT'});
// Q-108 (catalog version 2, docs/design/EVENT_CATALOG_2.md): an event lists its
// playback systems, and an event-origin entry may target any of them (version 1:
// only the event's board). The event's own board, when set, is one of them, and
// each is listed once; otherwise the event is set aside (EVENT_BOARD_MISMATCH).
// Targets are not checked against `systems` here: keeping only a machine's own
// systems is Q-109's keep rule. Keys compare exactly; names are never compared.
// A playback system listed twice in `systems` makes the catalog ambiguous.
const WITH_SYSTEMS = new Set(['piraiders-event-catalog/2', 'piraiders-event-catalog/3']);
function systemsOf(catalog, event) {
  if (!WITH_SYSTEMS.has(catalog.contractVersion)) return null;
  const keys = new Set(event.playbackSystems.map(system => system.boardKey));
  const board = event.eventBoard.boardKey;
  return {keys, fits: keys.size === event.playbackSystems.length && (board === null || keys.has(board))};
}
function eventTargetFits(event, systems, target) {
  if (!systems) return target === event.eventBoard.boardKey;
  // Version 2: a null target only while the event has no playback system at all.
  return target === null ? systems.keys.size === 0 : systems.keys.has(target);
}
function context(catalog) {
  const seen = new Map(), eventHeaders = new Map(), eventSelections = new Map(), setAside = new Map();
  const aside = (eventKey, code) => { if (!setAside.has(eventKey)) setAside.set(eventKey, code); };
  if (WITH_SYSTEMS.has(catalog.contractVersion) &&
      new Set(catalog.systems.map(system => system.systemKey)).size !== catalog.systems.length) fail('CATALOG_RECEIPT_CONTEXT_INVALID');
  for (const event of catalog.events) {
    const systems = systemsOf(catalog, event);
    if (systems && !systems.fits) aside(event.eventKey, SET_ASIDE.board);
    const {selections, ...header} = event;
    const headerJSON = canonicalExchangeJSON(header);
    if (eventHeaders.has(event.eventKey) && eventHeaders.get(event.eventKey) !== headerJSON) aside(event.eventKey, SET_ASIDE.header);
    if (!eventHeaders.has(event.eventKey)) eventHeaders.set(event.eventKey, headerJSON);
    if (!eventSelections.has(event.eventKey)) eventSelections.set(event.eventKey, new Set());
    const selectedIds = eventSelections.get(event.eventKey);
    for (const entry of event.selections) {
      // Repeated identical data is unambiguous. Conflicting descriptors for one
      // identity are not, and make the whole document untrustworthy; canonicalize
      // only this small schema-bounded entry.
      const entryJSON = canonicalExchangeJSON(entry);
      if (seen.has(entry.selectionId) && seen.get(entry.selectionId) !== entryJSON) fail('CATALOG_RECEIPT_CONTEXT_INVALID');
      seen.set(entry.selectionId, entryJSON);
      const tuple = entry.identityTuple;
      if (entry.selectionId !== selectionId(tuple) ||
          tuple[0] !== catalog.schoolYear || tuple[1] !== event.eventKey ||
          tuple[2] !== (entry.targetBoardKey === null ? '' : entry.targetBoardKey) ||
          tuple[3] !== entry.origin) aside(event.eventKey, SET_ASIDE.selection);
      selectedIds.add(entry.selectionId);
      if (selectedIds.size > 100) aside(event.eventKey, SET_ASIDE.capacity);
      if (entry.origin === 'event') {
        // displayLabel is not normalizedLabel. Its spelling is not an identity
        // check; tuple[4] stays opaque until the selected manifest is verified.
        if (!eventTargetFits(event, systems, entry.targetBoardKey)) aside(event.eventKey, SET_ASIDE.board);
      } else if (tuple[4] !== entry.templateButtonKey || !tuple[2]) aside(event.eventKey, SET_ASIDE.selection);
      const generation = /^e([1-9][0-9]{0,5})-g([0-9]{10})-([0-9a-f]{12})$/.exec(entry.generation);
      if (!generation || Number(generation[1]) !== catalog.epoch ||
          Number(generation[2]) !== entry.generationSequence ||
          generation[3] !== entry.metadataFingerprint.slice(0, 12) ||
          entry.manifestPath !== 'selections/' + entry.selectionId + '/generations/' + entry.generation + '/manifest.json') {
        aside(event.eventKey, SET_ASIDE.generation);
      }
    }
  }
  return setAside;
}
function createExchangeCatalogReceiptGate() {
  let schemas;
  try { schemas = createExchangeSchemaGate(); }
  catch { throw Error('CATALOG_RECEIPT_BACKEND_UNAVAILABLE'); }
  return Object.freeze({validate(raw) {
    try {
      const fields = shape(raw, ['feedBytes', 'catalogBytes', 'expectedBinding']);
      const bindingFields = shape(fields.expectedBinding.value, ['feedId', 'epoch']);
      const expected = {feedId: bindingFields.feedId.value, epoch: bindingFields.epoch.value};
      if (typeof expected.feedId !== 'string' || !UUID.test(expected.feedId) ||
          !Number.isSafeInteger(expected.epoch) || expected.epoch < 1 || expected.epoch > 999999) fail(INPUT);
      // Own both raw documents synchronously before parsing/backend calls.
      const feedBytes = copyBytes(fields.feedBytes.value, LIMITS.feedBytes);
      const catalogBytes = copyBytes(fields.catalogBytes.value, LIMITS.catalogBytes);
      const feed = parseExchangeJSON(feedBytes), catalog = parseExchangeJSON(catalogBytes);
      const catalogKind = catalogSchemaKind(catalog);
      if (!schemas.validate('feed', feed).ok || !schemas.validate(catalogKind, catalog).ok) fail('CATALOG_RECEIPT_SCHEMA_INVALID');
      if (feed.feedId !== expected.feedId || feed.epoch !== expected.epoch ||
          catalog.feedId !== expected.feedId || catalog.epoch !== expected.epoch) fail('CATALOG_RECEIPT_BINDING_MISMATCH');
      const setAside = context(catalog);
      // The receipt's catalog leaves set-aside events out, so every reader of it
      // (catalog view, coordinator, reports) sees them as missing events. The
      // digests stay those of the delivered bytes.
      const kept = !setAside.size ? catalog : Object.assign(Object.create(null), catalog,
        {events: catalog.events.filter(event => !setAside.has(event.eventKey))});
      const result = freeze({ok: true, code: 'CATALOG_RECEIPT_VALID', scope: 'catalog-receipt',
        ready: false, semanticValidation: 'pending', receipt: {
          scope: 'validated-catalog-metadata', ready: false,
          feedId: expected.feedId, epoch: expected.epoch, catalogSequence: catalog.catalogSequence,
          documentDigests: {feed: digest(feedBytes), catalog: digest(catalogBytes)}, feed, catalog: kept,
          setAside: Array.from(setAside, ([eventKey, code]) => ({eventKey, code}))
        }});
      receipts.add(result.receipt);
      asideEvents.set(result.receipt, freeze(catalog.events.filter(event => setAside.has(event.eventKey))));
      return result;
    } catch (error) {
      return Object.freeze({ok: false, code: CODES.has(error?.message) ? error.message : INPUT,
        scope: 'catalog-receipt', ready: false, semanticValidation: 'pending'});
    }
  }});
}
function isExchangeCatalogReceipt(value) { return receipts.has(value); }
function exchangeCatalogSetAsideEvents(receipt) { return asideEvents.get(receipt) || freeze([]); }
module.exports = {createExchangeCatalogReceiptGate, isExchangeCatalogReceipt, exchangeCatalogSetAsideEvents, EXCHANGE_CATALOG_RECEIPT_LIMITS: LIMITS,
  EXCHANGE_CATALOG_SET_ASIDE_CODES: SET_ASIDE};
