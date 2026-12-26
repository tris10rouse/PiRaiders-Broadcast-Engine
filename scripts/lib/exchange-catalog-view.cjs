'use strict';
// Metadata-only projection for the PC selector. No persistence or admission.
const {createHash} = require('node:crypto');
const {isExchangeCatalogReceipt, exchangeCatalogSetAsideEvents} = require('./exchange-catalog-receipt.cjs');
const {canonicalExchangeJSON} = require('./exchange-fingerprints.cjs');
const {catalogScope, keepsSelection, servesEvent, selectionWaiting, liveSelectionCount, removedOnly, listedOnGameDay, entryOutput} = require('./game-day-listing.cjs');
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PAGE_LIMIT = 64;
function fail(code) { throw Object.assign(Error(code), {code}); }
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
function fields(raw, allowed, required) {
  if (!raw || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) fail('CATALOG_QUERY_INVALID');
  const descriptors = Object.getOwnPropertyDescriptors(raw), keys = Reflect.ownKeys(descriptors);
  if (required.some(key => !Object.hasOwn(descriptors, key)) || keys.some(key => typeof key !== 'string' ||
      !allowed.includes(key) || !descriptors[key].enumerable || !Object.hasOwn(descriptors[key], 'value'))) fail('CATALOG_QUERY_INVALID');
}
// options.installationId: this machine's installation id (its report folder's
// name), or null when it has none. Q-109: a version 2 catalog's `systems` say
// which entries this machine keeps (game-day-listing.cjs); entries it does not
// keep are not in the view at all, so nothing here accepts, prepares, reports
// or counts them. A version 1 catalog keeps everything, as before.
function createExchangeCatalogView(receipt, options = {}) {
  if (!isExchangeCatalogReceipt(receipt)) fail('CATALOG_VIEW_RECEIPT_INVALID');
  if (!options || typeof options !== 'object' || Reflect.ownKeys(options).some(key => !['installationId', 'hasGraphics'].includes(key))) fail('CATALOG_VIEW_OPTIONS_INVALID');
  const installationId = options.installationId ?? null;
  if (installationId !== null && (typeof installationId !== 'string' || !UUID_V4.test(installationId))) fail('CATALOG_VIEW_OPTIONS_INVALID');
  // hasGraphics(eventKey): the event has graphics lined up for this machine (game-day-listing.cjs).
  const hasGraphics = options.hasGraphics ?? (() => false);
  if (typeof hasGraphics !== 'function') fail('CATALOG_VIEW_OPTIONS_INVALID');
  const catalog = receipt.catalog, scope = catalogScope(catalog, installationId);
  const events = [], byKey = new Map();
  for (const event of catalog.events) {
    const {selections, ...metadata} = event;
    const key = canonicalExchangeJSON(metadata);
    let item = byKey.get(event.eventKey);
    if (item && item.metadataKey !== key) fail('CATALOG_VIEW_AMBIGUOUS');
    if (!item) {
      item = {metadataKey: key, selections: [], byId: new Map(), event: {
        eventKey: event.eventKey, displayName: event.displayName, eventDate: event.eventDate,
        eventType: event.eventType, homeSchool: event.homeSchool, venue: event.venue,
        playbackArea: event.playbackArea, boardOnly: event.boardOnly, eventBoard: event.eventBoard,
        eligibility: event.eligibility, timingProposal: event.timing
      }};
      // Version 2 only: the systems the game plays on, for the keep rule (kept out of the rows).
      Object.defineProperty(item, 'playbackSystems', {value: Array.isArray(event.playbackSystems) ? event.playbackSystems : null});
      byKey.set(event.eventKey, item); events.push(item.event);
    }
    for (const entry of selections) {
      if (!keepsSelection(entry, scope)) continue;
      const identity = canonicalExchangeJSON(entry);
      if (item.byId.has(entry.selectionId)) {
        if (item.byId.get(entry.selectionId) !== identity) fail('CATALOG_VIEW_AMBIGUOUS');
        continue;
      }
      if (item.selections.length >= 100) fail('CATALOG_VIEW_CAPACITY');
      item.byId.set(entry.selectionId, identity);
      item.selections.push({selectionId: entry.selectionId, identityTuple: entry.identityTuple,
        origin: entry.origin, targetBoardKey: entry.targetBoardKey, output: entryOutput(catalog, entry), displayLabel: entry.displayLabel,
        templateButtonKey: entry.templateButtonKey, labelShared: entry.labelShared,
        generation: entry.generation, generationSequence: entry.generationSequence,
        playbackFingerprint: entry.playbackFingerprint, metadataFingerprint: entry.metadataFingerprint,
        manifestState: entry.manifestState, occurrenceCount: entry.occurrenceCount,
        // Q-099: null when the media is complete, else the fixed code it waits for the Scheduler with.
        waiting: selectionWaiting(entry)});
    }
    item.event.selectionCount = item.selections.length;
    item.event.liveSelectionCount = liveSelectionCount(item.selections);
  }
  // Q-099: Game Day lists an event unless every one of its entries is removed
  // (game-day-listing.cjs). A dropped event stays in byKey: only the list
  // hides it, and its selections still answer by event key.
  // Q-109: an event this machine does not serve is not its business: not
  // listed, not counted, and its key answers CATALOG_EVENT_MISSING.
  const all = events.splice(0);
  let removedOnlyCount = 0;
  const byGraphics = [];
  for (const event of all) {
    const item = byKey.get(event.eventKey), selections = item.selections;
    const scoped = {eventBoard: event.eventBoard, playbackSystems: item.playbackSystems};
    if (!servesEvent(scoped, scope)) { byKey.delete(event.eventKey); continue; }
    const graphics = hasGraphics(event.eventKey) === true;
    if (removedOnly(selections)) { if (graphics) byGraphics.push(event.eventKey); else removedOnlyCount++; }
    if (listedOnGameDay(scoped, selections, scope, graphics)) events.push(event);
  }
  // The rows are read again when only the graphics changed which events are listed.
  const revision = createHash('sha256').update(JSON.stringify([receipt.feedId, receipt.epoch,
    receipt.catalogSequence, receipt.documentDigests.feed, receipt.documentDigests.catalog, ...(byGraphics.length ? [byGraphics] : [])])).digest('hex');
  freeze(events);
  for (const item of byKey.values()) freeze(item.selections);
  // Q-082: the events the receipt set aside, by event key and fixed code only
  // (never a path, board key or label), so status and Diagnose can count them.
  const setAside = receipt.setAside.map(item => ({eventKey: item.eventKey, code: item.code}));
  const asideHeaders = exchangeCatalogSetAsideEvents(receipt), setAsideEvents = [];
  for (const {eventKey} of setAside) {
    const raws = asideHeaders.filter(event => event.eventKey === eventKey);
    const kept = raws.flatMap(event => event.selections).filter(entry => keepsSelection(entry, scope));
    const served = raws.some(event => servesEvent({eventBoard: event.eventBoard,
      playbackSystems: Array.isArray(event.playbackSystems) ? event.playbackSystems : null}, scope));
    if (!served || removedOnly(kept) && hasGraphics(eventKey) !== true) continue;
    const names = new Set(raws.map(event => event.displayName));
    setAsideEvents.push({eventKey, displayName: names.size === 1 ? [...names][0] : null});
  }
  const summary = freeze({scope: 'source-catalog-metadata', ready: false, revision,
    feedId: receipt.feedId, epoch: receipt.epoch, schoolYear: catalog.schoolYear,
    catalogSequence: receipt.catalogSequence, eventCount: events.length, removedOnlyCount, setAside, setAsideEvents,
    // What the Scheduler calls this PC (Settings › This PC); none before a version 2 catalog names it.
    playbackSystems: scope && scope.named ? catalog.systems.filter(system => scope.keys.has(system.systemKey)).map(system => system.displayName) : []});
  function page(raw, selected) {
    try {
      fields(raw, selected ? ['revision','eventKey','offset','limit'] : ['revision','offset','limit'],
        selected ? ['revision','eventKey'] : ['revision']);
      if (typeof raw.revision !== 'string' || !/^[a-f0-9]{64}$/.test(raw.revision)) fail('CATALOG_QUERY_INVALID');
      if (raw.revision !== revision) fail('CATALOG_REVISION_STALE');
      const offset = raw.offset === undefined ? 0 : raw.offset, limit = raw.limit === undefined ? 50 : raw.limit;
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_LIMIT) fail('CATALOG_QUERY_INVALID');
      if (selected && (typeof raw.eventKey !== 'string' || !raw.eventKey || Array.from(raw.eventKey).length > 64 || /[\x00-\x1f\x7f]/.test(raw.eventKey))) fail('CATALOG_QUERY_INVALID');
      const rows = selected ? byKey.get(raw.eventKey)?.selections : events;
      if (!rows) fail('CATALOG_EVENT_MISSING');
      if (offset > rows.length) fail('CATALOG_QUERY_INVALID');
      return freeze({ok: true, ...summary, offset, limit, total: rows.length,
        nextOffset: offset + limit < rows.length ? offset + limit : null,
        ...(selected ? {eventKey: raw.eventKey, selections: rows.slice(offset, offset + limit)} : {events: rows.slice(offset, offset + limit)})});
    } catch (error) {
      return Object.freeze({ok: false, ready: false, code: ['CATALOG_QUERY_INVALID','CATALOG_REVISION_STALE','CATALOG_EVENT_MISSING'].includes(error.code) ? error.code : 'CATALOG_QUERY_INVALID'});
    }
  }
  return Object.freeze({summary: () => summary, eventsPage: raw => page(raw, false), selectionsPage: raw => page(raw, true)});
}
module.exports = {createExchangeCatalogView, EXCHANGE_CATALOG_PAGE_LIMIT: PAGE_LIMIT};
