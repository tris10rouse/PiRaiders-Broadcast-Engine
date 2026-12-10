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
// - ready / loading / held / failed: an accepted selection (or one confirmed
//   earlier whose change is held in its game), by what the load pass found.
//   A hold is never a failure: nothing is loaded from any game's warm-up to
//   its end, so what is not loaded yet is held (HELD_IN_GAME), and new media
//   for a Ready selection stays Ready on the snapshot it has
//   (UPDATE_HELD_IN_GAME) until the games end.
// - held: a selection that first arrived during its game (HELD_IN_GAME).
// - failed with the acceptance code: a confirmation that could not be
//   written (a full approval store, a source that could not be read).
//
// A game is: none (no media assigned), loading (any selection loading),
// failed (any failed), held (any held for a game, never counted as Could not
// load), ready (at least one ready, the rest waiting or ended),
// ended (every selection ended) or waiting (the rest). Its counts say what is
// ready beside what waits, so media that cannot play here never hides the
// rest. Its code is the first failed (or, waiting, the first waiting) code.
const STATES = Object.freeze({ready: 'ready', loading: 'loading', held: 'held', waiting: 'waiting', failed: 'failed', ended: 'ended', none: 'none'});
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
    if (load && load.state === STATES.ready) return Object.freeze({state: STATES.ready, code: load.code === 'UPDATE_HELD_IN_GAME' ? load.code : null});
    if (load && [STATES.loading, STATES.held, STATES.failed].includes(load.state)) return Object.freeze({state: load.state, code: load.code || null});
    return Object.freeze({state: STATES.loading, code: null});
  }
  // Arrived during its game: held until it ends, never a failure.
  if (acceptCode === 'HELD_IN_GAME') return Object.freeze({state: STATES.held, code: acceptCode});
  return Object.freeze({state: STATES.failed, code: typeof acceptCode === 'string' ? acceptCode : 'LOAD_FAILED'});
}

function gameLoadState(selections) {
  const counts = {ready: 0, loading: 0, held: 0, waiting: 0, failed: 0, ended: 0};
  for (const item of selections) counts[item.state]++;
  const first = state => (selections.find(item => item.state === state) || {}).code || null;
  let state, code = null;
  if (!selections.length) state = STATES.none;
  else if (counts.loading) state = STATES.loading;
  else if (counts.failed) { state = STATES.failed; code = first(STATES.failed); }
  else if (counts.held) { state = STATES.held; code = first(STATES.held); }
  else if (counts.ready) state = STATES.ready;
  else if (counts.ended === selections.length) state = STATES.ended;
  else { state = STATES.waiting; code = first(STATES.waiting); }
  return Object.freeze({state, code, counts: Object.freeze(counts)});
}

module.exports = {loadable, selectionLoadState, gameLoadState, GAME_DAY_LOAD_STATES: STATES};
