'use strict';
// Q-096 (Q-085 part 3): media loaded by itself, Ready or Loading. Pure rules:
// from what the newest acceptance pass decided per selection (Q-095) and
// what this PC's cache holds, each selection's load state and each game's
// one state. No reads, no writes, no paths.
//
// - A selection accepted for this PC loads into the cache by itself (the
//   service does it, one at a time). Its media in the cache, verified, with
//   the catalog's playback fingerprint: READY. Not yet: LOADING (with a
//   reason while it is held: HELD_IN_GAME for its own game from its warm-up
//   to its end, LOAD_PAUSED while another game is in its window, PLAYBACK_OPEN
//   while playback is prepared on this PC). A load that failed: FAILED with
//   its fixed code.
// - Media the Scheduler has not finished (part 1's codes), a game with no
//   window, or a cancelled game: WAITING with that code. Never a failed load.
// - A removed entry is not counted (part 1 does not list a removed-only game).
// - A game: NO_MEDIA (nothing assigned), LOADING (any selection still
//   loading), COULD_NOT_LOAD (any failed, with the first one's code), READY
//   (every accepted selection's media in the cache; media still waiting is
//   counted beside it), FINISHED (every entry's game is over), else WAITING
//   (with the first code). A selection that waits or fails never stops the
//   game's other media from loading: the counts say what is ready.
const STATES = Object.freeze({ready: 'READY', loading: 'LOADING', waiting: 'WAITING', failed: 'FAILED', finished: 'FINISHED'});
const GAME_STATES = Object.freeze({ready: 'READY', loading: 'LOADING', waiting: 'WAITING', couldNotLoad: 'COULD_NOT_LOAD', noMedia: 'NO_MEDIA', finished: 'FINISHED'});
const WAITING_CODES = new Set(['MEDIA_INCOMPLETE', 'MEDIA_EMPTY', 'WINDOW_NOT_DEFINED', 'EVENT_INELIGIBLE']);
const CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

// One selection. acceptance: the acceptance pass's code for it. ready: its
// current media is verified in the cache. failure: the code its last load
// failed with (for this media), or null. held: its own game is in its window.
// paused: why loads wait now (LOAD_PAUSED, PLAYBACK_OPEN), or null.
// Answers {state, code}, or null for a removed entry.
function selectionLoadState({acceptance, ready = false, failure = null, held = false, paused = null}) {
  if (acceptance === 'MEDIA_REMOVED') return null;
  if (WAITING_CODES.has(acceptance)) return Object.freeze({state: STATES.waiting, code: acceptance});
  if (acceptance === 'EVENT_FINISHED') return Object.freeze({state: STATES.finished, code: acceptance});
  if (acceptance === 'ACCEPTED' || acceptance === 'HELD_IN_GAME') {
    if (ready) return Object.freeze({state: STATES.ready, code: null});
    // A change the acceptance pass holds in its game is not accepted yet.
    if (acceptance === 'HELD_IN_GAME' || held) return Object.freeze({state: STATES.loading, code: 'HELD_IN_GAME'});
    if (typeof failure === 'string' && CODE.test(failure)) return Object.freeze({state: STATES.failed, code: failure});
    return Object.freeze({state: STATES.loading, code: typeof paused === 'string' && CODE.test(paused) ? paused : null});
  }
  // Anything else is the pass's own failure (an approval write, an unreadable source).
  return Object.freeze({state: STATES.failed, code: typeof acceptance === 'string' && CODE.test(acceptance) ? acceptance : 'LOAD_FAILED'});
}

// One game from its selections' load states (nulls are removed entries).
function gameLoadState(states) {
  const list = states.filter(Boolean);
  const counts = {ready: 0, loading: 0, waiting: 0, failed: 0, finished: 0};
  for (const item of list) counts[Object.keys(STATES).find(k => STATES[k] === item.state)]++;
  const first = state => { const item = list.find(x => x.state === state); return item ? item.code : null; };
  let state, code = null;
  if (!list.length) state = GAME_STATES.noMedia;
  else if (counts.loading) { state = GAME_STATES.loading; code = first(STATES.loading); }
  else if (counts.failed) { state = GAME_STATES.couldNotLoad; code = first(STATES.failed); }
  else if (counts.ready) state = GAME_STATES.ready;
  else if (counts.finished === list.length) { state = GAME_STATES.finished; code = 'EVENT_FINISHED'; }
  else { state = GAME_STATES.waiting; code = first(STATES.waiting); }
  return Object.freeze({state, code, counts: Object.freeze(counts)});
}

// The selections a load pass prepares, in catalog order: accepted, not in
// the cache, their game not held; ones that failed for this media go last.
function loadQueue(selections) {
  const fresh = [], failed = [];
  for (const item of selections) {
    if (item.acceptance !== 'ACCEPTED' || item.ready || item.held) continue;
    (item.failure ? failed : fresh).push(item);
  }
  return [...fresh, ...failed];
}

module.exports = {selectionLoadState, gameLoadState, loadQueue, GAME_DAY_LOAD_STATES: STATES, GAME_DAY_GAME_STATES: GAME_STATES};
