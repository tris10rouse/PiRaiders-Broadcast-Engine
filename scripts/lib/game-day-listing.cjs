'use strict';
// Q-099 (Q-085 part 1): which catalog events Game Day lists, and which
// selections wait for the Scheduler. Pure rules over the catalog view's own
// metadata rows; no paths, no reads, no admission.
//
// - An event whose entries are all `removed` is not listed. Only the list
//   hides it: the view keeps its selections and answers them by event key.
//   (Dec 3, catalog 46: 16 gym games stayed on the stadium PC for 14 days
//   because each still carried one removed entry.)
// - An event with at least one live entry, or with no entries at all, is
//   listed (no entries: "No media assigned").
// - A selection whose media is not complete waits for the Scheduler with a
//   fixed code; it is never a failed load.
const WAITING = Object.freeze({incomplete: 'MEDIA_INCOMPLETE', empty: 'MEDIA_EMPTY', removed: 'MEDIA_REMOVED'});

// "Only this machine's games." The one place that decides whether this
// machine serves an event. Until Q-087's contract version names each paired
// machine's playback systems in the catalog, the Engine is not told what it
// serves, so every event the catalog sends is served (the Scheduler sends
// only the served playback systems' events). Q-087 fills this in from the
// catalog's own field. Never guess from venue, sport or event names.
function servesEvent(event) {
  return !!event && typeof event === 'object';
}

// The fixed code a selection waits with, or null when its media is complete.
// An unknown state waits too (never a load).
function selectionWaiting(selection) {
  const state = selection && selection.manifestState;
  if (state === 'complete') return null;
  return Object.hasOwn(WAITING, state) ? WAITING[state] : 'MEDIA_INCOMPLETE';
}

// Entries that are not removed.
function liveSelectionCount(selections) {
  return selections.filter(entry => !entry || entry.manifestState !== 'removed').length;
}

// At least one entry, and every entry removed.
function removedOnly(selections) {
  return selections.length > 0 && liveSelectionCount(selections) === 0;
}

// Listed when this machine serves it and it is not removed-only.
function listedOnGameDay(event, selections) {
  return servesEvent(event) && !removedOnly(selections);
}

module.exports = {servesEvent, selectionWaiting, liveSelectionCount, removedOnly, listedOnGameDay, GAME_DAY_WAITING_CODES: WAITING};
