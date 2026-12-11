'use strict';
// Q-131 (Q-111 part 1): the Send now marks file, `To Engine/send-now.json`
// (`piraiders-send-now/1`, docs/design/SEND_NOW.md). Pure rules: the file's
// bytes, the feed and the received catalog in; the marks that may lift a
// game's hold out. No reads, no writes, no paths, no clock of its own.
//
// - The whole file is ignored (no marks, one fixed code) when it is too large,
//   not JSON, not version 1, for another feed or epoch, for another catalog
//   sequence, or lists one (eventKey, selectionId) twice. Absent is no marks
//   and never an error or a wait.
// - A mark is kept only when its selection is listed under its eventKey in
//   that catalog with the same generationSequence. Otherwise it is ignored
//   with a fixed code (never a name or a path).
// - Whether a kept mark counts now is `markCounts`: inside its own game's
//   window (warm-up to end), pressed inside that same window, before `until`.
//   A mark never lifts anything for another game: it names one event.
const {parseExchangeJSON} = require('./exchange-json.cjs');
const {createExchangeSchemaGate} = require('./exchange-schema-gate.cjs');
const {normalizeWindow} = require('./production-window.cjs');

const VERSION = 'piraiders-send-now/1';
const MAX_BYTES = 262144;
const CODES = Object.freeze({
  read: 'SEND_NOW_READ', absent: 'SEND_NOW_ABSENT', tooLarge: 'SEND_NOW_TOO_LARGE', malformed: 'SEND_NOW_MALFORMED',
  schema: 'SEND_NOW_SCHEMA_INVALID', binding: 'SEND_NOW_BINDING_MISMATCH', sequence: 'SEND_NOW_SEQUENCE_MISMATCH',
  duplicate: 'SEND_NOW_DUPLICATE_MARK', input: 'SEND_NOW_INPUT_INVALID',
  notListed: 'SEND_NOW_NOT_LISTED', generation: 'SEND_NOW_GENERATION_OTHER',
  // Q-132: the service could not read the file safely (a link, a file that changed while read, a timeout).
  unreadable: 'SEND_NOW_UNREADABLE',
  expired: 'SEND_NOW_EXPIRED', notInGame: 'SEND_NOW_NOT_IN_GAME', otherGame: 'SEND_NOW_PRESSED_OUTSIDE_GAME'
});

let schemas = null;
function gate() { return schemas || (schemas = createExchangeSchemaGate()); }
function none(code) { return Object.freeze({ok: false, code, marks: Object.freeze([]), ignored: Object.freeze([])}); }
function pairKey(eventKey, selectionId) { return JSON.stringify([eventKey, selectionId]); }

// bytes: the file's bytes (a Buffer), or null when there is no file.
// feed: {feedId, epoch} of feed.json. catalog: the received catalog
// ({catalogSequence, events: [{eventKey, selections: [{selectionId, generationSequence}]}]}).
// Answers {ok, code, marks: [{eventKey, selectionId, generationSequence, sendNowMs, untilMs}],
//   ignored: [{eventKey, selectionId, code}]}.
function readSendNow({bytes = null, feed, catalog} = {}) {
  if (!feed || typeof feed !== 'object' || !catalog || typeof catalog !== 'object' || !Array.isArray(catalog.events))
    return none(CODES.input);
  if (bytes === null || bytes === undefined) return Object.freeze({ok: true, code: CODES.absent, marks: Object.freeze([]), ignored: Object.freeze([])});
  if (!Buffer.isBuffer(bytes)) return none(CODES.input);
  if (bytes.length > MAX_BYTES) return none(CODES.tooLarge);
  let doc;
  try { doc = parseExchangeJSON(Buffer.from(bytes)); } catch { return none(CODES.malformed); }
  if (!gate().validate('send-now', doc).ok) return none(CODES.schema);
  if (doc.feedId !== feed.feedId || doc.epoch !== feed.epoch) return none(CODES.binding);
  if (doc.catalogSequence !== catalog.catalogSequence) return none(CODES.sequence);
  const pairs = new Set();
  for (const mark of doc.marks) {
    const k = pairKey(mark.eventKey, mark.selectionId);
    if (pairs.has(k)) return none(CODES.duplicate);
    pairs.add(k);
  }
  const listed = new Map();
  for (const event of catalog.events) {
    if (!event || !Array.isArray(event.selections)) continue;
    for (const entry of event.selections) if (entry) listed.set(pairKey(event.eventKey, entry.selectionId), entry.generationSequence);
  }
  const marks = [], ignored = [];
  for (const mark of doc.marks) {
    const k = pairKey(mark.eventKey, mark.selectionId);
    const ignore = code => ignored.push(Object.freeze({eventKey: mark.eventKey, selectionId: mark.selectionId, code}));
    if (!listed.has(k)) { ignore(CODES.notListed); continue; }
    if (listed.get(k) !== mark.generationSequence) { ignore(CODES.generation); continue; }
    marks.push(Object.freeze({eventKey: mark.eventKey, selectionId: mark.selectionId, generationSequence: mark.generationSequence,
      sendNowMs: Date.parse(mark.sendNow), untilMs: Date.parse(mark.until)}));
  }
  return Object.freeze({ok: true, code: CODES.read, marks: Object.freeze(marks), ignored: Object.freeze(ignored)});
}

// Whether a kept mark lifts its game's hold at nowMs. windows: that mark's
// event's windows ({start, end, prewarmMinutes}, as acceptance saves them).
// Answers null when it counts, else the fixed code why not.
function markCounts({mark, windows, nowMs}) {
  if (!mark || !Number.isFinite(mark.sendNowMs) || !Number.isFinite(mark.untilMs) || !Array.isArray(windows) || !Number.isFinite(nowMs))
    return CODES.input;
  if (nowMs >= mark.untilMs) return CODES.expired;
  let inAny = false;
  for (const window of windows) {
    let n;
    try { n = normalizeWindow(window); } catch { continue; }
    const begin = n.startMs - n.prewarmMs;
    if (nowMs < begin || nowMs >= n.endMs) continue;
    inAny = true;
    if (mark.sendNowMs >= begin && mark.sendNowMs < n.endMs) return null;
  }
  return inAny ? CODES.otherGame : CODES.notInGame;
}

module.exports = {readSendNow, markCounts, SEND_NOW_CODES: CODES, SEND_NOW_VERSION: VERSION, SEND_NOW_MAX_BYTES: MAX_BYTES};
