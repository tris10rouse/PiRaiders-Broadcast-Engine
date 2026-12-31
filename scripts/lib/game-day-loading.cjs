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
//   while playback is prepared on this PC; Q-133: media sent now in its game
//   is not held and waits only as MEDIA_ON_OUTPUT while its own playback is
//   open). A load that failed: FAILED with its fixed code.
// - Media the Scheduler has not finished (part 1's codes), a game with no
//   window, or a cancelled game: WAITING with that code. Never a failed load.
// - A removed entry is not counted (part 1 does not list a removed-only game).
// - A game with no media to play has its graphics' states instead: it plays
//   with graphics alone.
// - A game: NO_MEDIA (nothing assigned, no graphics either), LOADING (any selection still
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
    if (acceptance === 'HELD_IN_GAME') return Object.freeze({state: STATES.loading, code: 'HELD_IN_GAME'});
    // Its game plays without it, so it says so all game long.
    if (typeof failure === 'string' && CODE.test(failure)) return Object.freeze({state: STATES.failed, code: failure});
    if (held) return Object.freeze({state: STATES.loading, code: 'HELD_IN_GAME'});
    return Object.freeze({state: STATES.loading, code: typeof paused === 'string' && CODE.test(paused) ? paused : null});
  }
  // Anything else is the pass's own failure (an approval write, an unreadable source).
  return Object.freeze({state: STATES.failed, code: typeof acceptance === 'string' && CODE.test(acceptance) ? acceptance : 'LOAD_FAILED'});
}

// One graphic or video of a game that has no other media, as a selection is. item:
// its row on Game Day. window: when the game is on for this PC, or null.
function graphicLoadState({state, code}, {window, over, eligible, paused = null}) {
  if (over) return Object.freeze({state: STATES.finished, code: 'EVENT_FINISHED'});
  if (!window) return Object.freeze({state: STATES.waiting, code: eligible ? 'WINDOW_NOT_DEFINED' : 'EVENT_INELIGIBLE'});
  if (code === 'GRAPHIC_ARRIVING' || code === 'VIDEO_ARRIVING') return Object.freeze({state: STATES.loading, code: paused});
  return Object.freeze({state, code});
}

// Its media decides for a game that has any to play; the graphics only for one that has none.
function gameStates(media, graphics) {
  return media.some(item => item && [STATES.ready, STATES.loading, STATES.failed].includes(item.state)) ? media : [...media, ...graphics];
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

// Q-098 (Q-085 part 5): why a load failed, as one fixed reason the page puts
// in plain words and Diagnose prints beside the code. Never free text.
// file-missing: a picture is not in the exchange folder on this PC yet (Drive
// still copying it). storage-full: this PC's disk is full. file-changed: a
// picture changed while it was copied or does not match what the Scheduler
// sent. picture-unreadable: a picture is damaged or not a PNG or JPEG.
// video-unplayable: a video of a kind this PC does not play.
// too-large: more pictures or bytes than this PC loads. too-slow: the load
// ran out of time. checks-failed: the Scheduler's files did not pass this
// PC's checks. other: any other code (the code says which).
const LOAD_REASONS = Object.freeze(['file-missing', 'storage-full', 'file-changed', 'picture-unreadable', 'video-unplayable', 'too-large', 'too-slow', 'checks-failed', 'other']);
const REASON_OF = new Map(Object.entries({
  'file-missing': ['MEDIA_FILE_MISSING', 'VIDEO_MISSING'],
  'storage-full': ['STORAGE_FULL', 'VIDEO_NO_ROOM'],
  'video-unplayable': ['VIDEO_DAMAGED', 'VIDEO_KIND', 'VIDEO_HDR', 'VIDEO_NO_PICTURE', 'VIDEO_TURNED', 'VIDEO_TOO_LARGE', 'VIDEO_TOO_FAST', 'VIDEO_TOO_LONG'],
  'file-changed': ['SOURCE_CHANGED', 'HASH_MISMATCH', 'LENGTH_MISMATCH', 'CACHE_CHANGED'],
  'picture-unreadable': ['IMAGE_DECODE_FAILED', 'INVALID_IMAGE', 'UNSUPPORTED_IMAGE', 'IMAGE_FORMAT_MISMATCH', 'IMAGE_METADATA_MISMATCH'],
  'too-large': ['TOTAL_LIMIT', 'FILE_LIMIT', 'FILE_COUNT_LIMIT', 'IMAGE_DIMENSION_LIMIT', 'IMAGE_TOO_LARGE', 'ASSET_PLAN_LIMIT'],
  'too-slow': ['IMAGE_TIMEOUT', 'COORDINATOR_TIMEOUT', 'CAPTURE_TIMEOUT', 'PROVIDER_TIMEOUT'],
  'checks-failed': ['METADATA_INVALID', 'METADATA_SCHEMA_INVALID', 'METADATA_CONFLICT', 'METADATA_STALE', 'GRAPHIC_MISSING', 'GRAPHIC_REFUSED', 'GRAPHIC_FIELD_UNKNOWN', 'GRAPHIC_SAME_VERSION', 'DESCRIPTOR_CONTEXT_INVALID', 'INVALID_SOURCE_MANIFEST', 'INVALID_MANIFEST']
}).flatMap(([reason, codes]) => codes.map(code => [code, reason])));
function loadReason(code) {
  if (typeof code !== 'string' || !CODE.test(code)) return 'other';
  if (REASON_OF.has(code)) return REASON_OF.get(code);
  return /^(TIMING|PROBLEM)_[A-Z0-9_]+$/.test(code) ? 'checks-failed' : 'other';
}

module.exports = {selectionLoadState, graphicLoadState, gameStates, gameLoadState, loadQueue, loadReason, GAME_DAY_LOAD_STATES: STATES, GAME_DAY_GAME_STATES: GAME_STATES, GAME_DAY_LOAD_REASONS: LOAD_REASONS};
