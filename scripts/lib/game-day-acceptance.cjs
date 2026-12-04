'use strict';
// Q-095 (Q-085 part 2): Game Day accepts by itself, never in its game. Pure
// rules: from the catalog's listed events, this machine's saved confirmations
// and the time, which confirmations to write and which to revoke. No reads,
// no writes, no paths. The paired, signed exchange is the approval: there is
// no operator review and no Approve press.
//
// - A selection of a listed, eligible event whose catalog broadcast window is
//   defined is confirmed with that window (the Engine's 15-minute warm-up on
//   top, as the schema says). One already confirmed with that window under
//   this machine's policy is left as it is. When only the window changes,
//   the new confirmation keeps the saved offline pin (the pin names a
//   verified snapshot of the playback, not a window); under another machine
//   policy it starts without one (the setup command pins again).
// - A selection the Scheduler removes, or whose event is cancelled
//   (ineligible) or finished (now at or after the window's end), is revoked.
//   So is a confirmation the catalog no longer lists at all (event removed,
//   removed-only, or not this machine's), except one whose event the receipt
//   set aside for a problem: that one waits for the catalog to be good again.
// - Media that is not complete waits for the Scheduler; a selection with no
//   defined window is not accepted (WINDOW_NOT_DEFINED). Neither revokes an
//   earlier confirmation.
// - Never in its game: from the warm-up before a game's start until it ends
//   (its catalog window, or any saved window of that event) no confirmation of
//   that event is written or revoked. The change is made by the first refresh
//   after it ends. The plan names each event's windows (`windowsByEvent`), so
//   the writer checks the hold again on its own clock before every write.
const {normalizeWindow} = require('./production-window.cjs');
const {canonicalExchangeJSON} = require('./exchange-fingerprints.cjs');
const {selectionWaiting} = require('./game-day-listing.cjs');

const PREWARM_MINUTES = 15;
const CODES = Object.freeze({accepted: 'ACCEPTED', held: 'HELD_IN_GAME', windowNotDefined: 'WINDOW_NOT_DEFINED',
  ineligible: 'EVENT_INELIGIBLE', finished: 'EVENT_FINISHED'});

function key(tuple) { try { return canonicalExchangeJSON(tuple); } catch { return null; } }

// The catalog's broadcast window as a confirmation window, or null when it is
// not defined (either end missing, unreadable, not positive or over 24 hours).
function catalogWindow(timing) {
  const w = timing && typeof timing === 'object' ? timing.broadcastWindow : null;
  if (!w || typeof w !== 'object' || typeof w.startsAt !== 'string' || typeof w.endsAt !== 'string') return null;
  try {
    const n = normalizeWindow({start: w.startsAt, end: w.endsAt, prewarmMinutes: PREWARM_MINUTES});
    return Object.freeze({start: new Date(n.startMs).toISOString(), end: new Date(n.endMs).toISOString(), prewarmMinutes: PREWARM_MINUTES});
  } catch { return null; }
}

// From the warm-up before the start until the end.
function inGame(window, nowMs) {
  if (!window) return false;
  try {
    const n = normalizeWindow(window);
    return nowMs >= n.startMs - n.prewarmMs && nowMs < n.endMs;
  } catch { return false; }
}
function ended(window, nowMs) {
  try { return nowMs >= normalizeWindow(window).endMs; } catch { return false; }
}
function sameWindow(a, b) {
  return !!a && !!b && a.start === b.start && a.end === b.end && a.prewarmMinutes === b.prewarmMinutes;
}

// events: the catalog's listed events, each {eventKey, eligibility,
//   timingProposal, selections: [{selectionId, identityTuple, manifestState}]}.
// records: this machine's saved confirmations (same provider and binding),
//   each {identityTuple, productionWindow, machinePolicyFingerprint, offline}.
// setAside: event keys the receipt set aside. nowMs: the injected clock.
// Answers {confirm: [{selectionId, eventKey, identityTuple, productionWindow, offline}],
//   revoke: [{selectionId|null, eventKey, identityTuple}],
//   selections: [{selectionId, eventKey, code}], heldRevocations,
//   windowsByEvent: Map(eventKey -> [window])}.
// Whether any of an event's windows is in its game at nowMs.
function heldAt(windows, nowMs) { return Array.isArray(windows) && windows.some(window => inGame(window, nowMs)); }

function planAcceptance({events, records, policyFingerprint, nowMs, setAside = []}) {
  if (!Array.isArray(events) || !Array.isArray(records) || typeof policyFingerprint !== 'string' || !Number.isFinite(nowMs) ||
      !Array.isArray(setAside)) throw Object.assign(Error('ACCEPTANCE_INPUT_INVALID'), {code: 'ACCEPTANCE_INPUT_INVALID'});
  const saved = new Map();
  for (const record of records) {
    const k = record && key(record.identityTuple);
    if (k) saved.set(k, record);
  }
  // Every window of each event (its catalog window and its saved windows),
  // and the events in their game now.
  const windowsByEvent = new Map();
  const addWindow = (eventKey, window) => {
    if (!window) return;
    if (!windowsByEvent.has(eventKey)) windowsByEvent.set(eventKey, []);
    windowsByEvent.get(eventKey).push(window);
  };
  for (const event of events) addWindow(event.eventKey, catalogWindow(event.timingProposal));
  for (const record of saved.values()) addWindow(record.identityTuple[1], record.productionWindow);
  const held = new Set();
  for (const [eventKey, windows] of windowsByEvent) if (windows.some(window => inGame(window, nowMs))) held.add(eventKey);

  const confirm = [], revoke = [], selections = [], seen = new Set();
  let heldRevocations = 0;
  for (const event of events) {
    const window = catalogWindow(event.timingProposal);
    const eligible = !!event.eligibility && event.eligibility.eligible === true;
    for (const selection of event.selections) {
      const k = key(selection.identityTuple);
      if (!k) continue;
      seen.add(k);
      const record = saved.get(k) || null;
      const media = selectionWaiting(selection);
      let want, code;
      if (!eligible) { want = 'revoke'; code = CODES.ineligible; }
      else if (media === 'MEDIA_REMOVED') { want = 'revoke'; code = media; }
      else if (media) { want = 'keep'; code = media; }
      else if (!window) { want = 'keep'; code = CODES.windowNotDefined; }
      else if (ended(window, nowMs)) { want = 'revoke'; code = CODES.finished; }
      else { want = 'confirm'; code = CODES.accepted; }
      const change = want === 'revoke' ? !!record :
        want === 'confirm' ? !record || record.machinePolicyFingerprint !== policyFingerprint || !sameWindow(record.productionWindow, window) : false;
      if (change && held.has(event.eventKey)) code = CODES.held;
      else if (change && want === 'revoke') revoke.push({selectionId: selection.selectionId, eventKey: event.eventKey, identityTuple: [...selection.identityTuple]});
      else if (change) confirm.push({selectionId: selection.selectionId, eventKey: event.eventKey, identityTuple: [...selection.identityTuple], productionWindow: {...window},
        offline: record && record.machinePolicyFingerprint === policyFingerprint && record.offline ? {...record.offline} : null});
      selections.push({selectionId: selection.selectionId, eventKey: event.eventKey, code});
    }
  }
  const asideKeys = new Set(setAside);
  for (const [k, record] of saved) {
    if (seen.has(k) || asideKeys.has(record.identityTuple[1])) continue;
    if (held.has(record.identityTuple[1])) { heldRevocations++; continue; }
    revoke.push({selectionId: null, eventKey: record.identityTuple[1], identityTuple: [...record.identityTuple]});
  }
  return {confirm, revoke, selections, heldRevocations, windowsByEvent};
}

module.exports = {planAcceptance, catalogWindow, inGame, heldAt, GAME_DAY_ACCEPTANCE_CODES: CODES, GAME_DAY_PREWARM_MINUTES: PREWARM_MINUTES};
