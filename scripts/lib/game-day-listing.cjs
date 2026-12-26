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
// - An event with graphics lined up for this machine is listed whatever its
//   entries are: it plays with graphics alone.
// - A selection whose media is not complete waits for the Scheduler with a
//   fixed code; it is never a failed load.
const WAITING = Object.freeze({incomplete: 'MEDIA_INCOMPLETE', empty: 'MEDIA_EMPTY', removed: 'MEDIA_REMOVED'});

// "Only this machine's games" (Q-109, EVENT_CATALOG_2.md section 4). The one
// place that decides which events and entries this machine keeps, from the
// catalog's own `systems` list and this machine's installation id (the name
// of its `From Engine/<installationId>` folder). Never by venue, sport or
// event names; keys compare exactly, names are never compared.
//
// catalogScope(catalog, installationId) answers null for a version 1 catalog
// (everything sent is kept, as before), else {named, keys, engine}:
// - named: this machine's id is in some systems[].installationIds; it keeps
//   only entries on those systems (`keys`).
// - not named (not paired yet, not heard yet, or no id known): it keeps every
//   entry on any Engine system (`engine`) and every null target (an event
//   with no playback system), as today.
// An entry on a system that is in no `systems` entry is kept by no machine.
const WITH_SYSTEMS = new Set(['piraiders-event-catalog/2', 'piraiders-event-catalog/3']);
function catalogScope(catalog, installationId) {
  if (!catalog || !WITH_SYSTEMS.has(catalog.contractVersion) || !Array.isArray(catalog.systems)) return null;
  const engine = new Set(), own = new Set();
  for (const system of catalog.systems) {
    engine.add(system.systemKey);
    if (typeof installationId === 'string' && Array.isArray(system.installationIds) && system.installationIds.includes(installationId)) own.add(system.systemKey);
  }
  return Object.freeze({named: own.size > 0, keys: own, engine});
}

// Whether this machine keeps one catalog entry.
function keepsSelection(entry, scope = null) {
  if (!entry || typeof entry !== 'object') return false;
  if (scope === null) return true;
  const target = entry.targetBoardKey;
  if (scope.named) return typeof target === 'string' && scope.keys.has(target);
  return target === null || (typeof target === 'string' && scope.engine.has(target));
}

// Whether this machine serves an event (Game Day lists it). A named machine
// serves an event whose `eventBoard` or `playbackSystems` name one of its
// systems (a game at its venue with no media is still listed: "No media
// assigned"). A game elsewhere is not its game, even when a season entry in it
// names one of its systems. Without a scope, or on a machine named nowhere,
// every event the catalog sends.
function servesEvent(event, scope = null) {
  if (!event || typeof event !== 'object') return false;
  if (scope === null || !scope.named) return true;
  const board = event.eventBoard && typeof event.eventBoard === 'object' ? event.eventBoard.boardKey : null;
  if (typeof board === 'string' && scope.keys.has(board)) return true;
  return Array.isArray(event.playbackSystems) && event.playbackSystems.some(system => !!system && scope.keys.has(system.boardKey));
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

// Listed when this machine serves it and it is not removed-only. `selections`
// are the entries this machine keeps.
// `graphics`: it has graphics lined up, so it plays without any media.
function listedOnGameDay(event, selections, scope = null, graphics = false) {
  return servesEvent(event, scope) && (graphics || !removedOnly(selections));
}

function entryOutput(catalog, entry) {
  return catalog && catalog.contractVersion === 'piraiders-event-catalog/3' ? entry.output : 1;
}

module.exports = {catalogScope, keepsSelection, servesEvent, selectionWaiting, liveSelectionCount, removedOnly, listedOnGameDay, entryOutput, GAME_DAY_WAITING_CODES: WAITING};
