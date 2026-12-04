'use strict';
// Q-096 (Q-085 part 3): media loaded by itself, Ready or Loading. Pure rules:
// from what the acceptance pass decided for a selection and what the load
// pass found in this PC's cache, the selection's state; from a game's
// selections, the game's state. No reads, no writes, no paths, no labels.
//
// A selection is one of:
// - waiting: the Scheduler has not finished it here (MEDIA_INCOMPLETE,
//   MEDIA_EMPTY, MEDIA_REMOVED, WINDOW_NOT_DEFINED, or the event marked not
//   eligible: EVENT_INELIGIBLE). Never a failed load.
// - ended: the game is over (EVENT_FINISHED).
// - ready / loading / failed: an accepted selection (or one confirmed earlier
//   whose change is held in its game), by what the load pass found. Not
//   loaded before its own game began: failed with HELD_IN_GAME (nothing is
//   loaded from a game's warm-up to its end).
// - failed with the acceptance code: a confirmation that could not be
//   written (a full approval store, a source that could not be read).
//
// A game is: none (no media assigned), loading (any selection loading),
// failed (any failed), ready (at least one ready, the rest waiting or ended),
// ended (every selection ended) or waiting (the rest). Its counts say what is
// ready beside what waits, so media that cannot play here never hides the
// rest. Its code is the first failed (or, waiting, the first waiting) code.
const STATES = Object.freeze({ready: 'ready', loading: 'loading', waiting: 'waiting', failed: 'failed', ended: 'ended', none: 'none'});
const WAITING = new Set(['MEDIA_INCOMPLETE', 'MEDIA_EMPTY', 'MEDIA_REMOVED', 'WINDOW_NOT_DEFINED', 'EVENT_INELIGIBLE']);

// Whether the load pass loads this selection: accepted now, or confirmed
// earlier while a change to it is held in its game.
function loadable(acceptCode, confirmed) {
  return acceptCode === 'ACCEPTED' || (acceptCode === 'HELD_IN_GAME' && confirmed === true);
}

// load: what the load pass last found, {state: ready|loading|failed, code}, or
// null (not tried yet: loading).
function selectionLoadState(acceptCode, confirmed, load) {
  if (WAITING.has(acceptCode)) return Object.freeze({state: STATES.waiting, code: acceptCode});
  if (acceptCode === 'EVENT_FINISHED') return Object.freeze({state: STATES.ended, code: acceptCode});
  if (loadable(acceptCode, confirmed)) {
    if (load && [STATES.ready, STATES.loading, STATES.failed].includes(load.state)) return Object.freeze({state: load.state, code: load.state === STATES.ready ? null : load.code || null});
    return Object.freeze({state: STATES.loading, code: null});
  }
  return Object.freeze({state: STATES.failed, code: typeof acceptCode === 'string' ? acceptCode : 'LOAD_FAILED'});
}

function gameLoadState(selections) {
  const counts = {ready: 0, loading: 0, waiting: 0, failed: 0, ended: 0};
  for (const item of selections) counts[item.state]++;
  const first = state => (selections.find(item => item.state === state) || {}).code || null;
  let state, code = null;
  if (!selections.length) state = STATES.none;
  else if (counts.loading) state = STATES.loading;
  else if (counts.failed) { state = STATES.failed; code = first(STATES.failed); }
  else if (counts.ready) state = STATES.ready;
  else if (counts.ended === selections.length) state = STATES.ended;
  else { state = STATES.waiting; code = first(STATES.waiting); }
  return Object.freeze({state, code, counts: Object.freeze(counts)});
}

module.exports = {loadable, selectionLoadState, gameLoadState, GAME_DAY_LOAD_STATES: STATES};
