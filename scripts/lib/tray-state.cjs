'use strict';
// Q-122 (part 2 of Q-086): the icon by the clock shows one of three states,
// ready, working or needs you, with one fixed reason code. Pure rules over
// what the app already knows: its own state (the SPX process the app
// supervises), the Diagnostics model (game-day-diagnostics.cjs, with the
// route's `caspar` line), this PC's media loading (Q-096) and the catalog.
// No reads, no writes, no clock, never a path, name or id.
//
// Order: the first rule that says "needs you" wins, then the first that says
// "working", else ready. A value the rules do not know is "needs you"
// (STATE_UNKNOWN): the icon never says ready for something it cannot read.
// Waiting for the Scheduler (media not finished, no window) is ready here:
// nothing on this PC can be done about it, and the Game Day page says so.
const TRAY_STATES = Object.freeze({ready: 'ready', working: 'working', needsYou: 'needs-you'});
const NEEDS_YOU = Object.freeze(['APP_STOPPED', 'APP_STATE_UNKNOWN', 'DIAGNOSTICS_UNAVAILABLE', 'STATE_UNKNOWN',
  'EXCHANGE_FOLDER_UNREACHABLE', 'EXCHANGE_FOLDER_MISMATCH', 'CATALOG_UNAVAILABLE', 'CATALOG_EVENTS_SET_ASIDE',
  'APPROVALS_UNREADABLE', 'SOFTWARE_RENDERER_FAILED', 'RENDERER_STOPPED', 'OUTPUT_STOPPED', 'CLEANUP_FAILED', 'GAME_TO_CHOOSE', 'GAME_NOT_STARTED', 'PREPARATION_REFUSED',
  'MEDIA_COULD_NOT_LOAD', 'LOADING_FAILED']);
const WORKING = Object.freeze(['APP_STARTING', 'APP_RESTARTING', 'APP_CLOSING', 'CATALOG_NOT_READ', 'APPROVALS_NOT_READ', 'PREPARING',
  'CLEANING_UP', 'NDI_SENDER_STARTING', 'RENDERER_WAITING', 'MEDIA_LOADING']);
const READY = 'READY';
const TRAY_CODES = Object.freeze([...NEEDS_YOU, ...WORKING, READY]);
const APP = Object.freeze({idle: 'APP_STARTING', starting: 'APP_STARTING', restarting: 'APP_RESTARTING',
  closing: 'APP_CLOSING', closed: 'APP_CLOSING', faulted: 'APP_STOPPED'});
// What the loading answer's own code means; null and absent mean the last pass loaded all it could.
const LOADING_FINE = new Set(['LOADING_OFF', 'LOAD_PAUSED']);

function answer(state, code, gameOn) { return Object.freeze({state, code, gameOn}); }
function plain(value) { return !!value && typeof value === 'object'; }

// Each Diagnostics state to a needs-you code, a working code or null (fine).
// Every value the Diagnostics model answers is named; any other is unknown.
const DIAGNOSTICS = Object.freeze({
  exchangeFolder: e => ({'not-used': null, reachable: null, unreachable: ['n', 'EXCHANGE_FOLDER_UNREACHABLE'],
    mismatch: ['n', 'EXCHANGE_FOLDER_MISMATCH']})[e.state],
  catalogSequence: e => e.state === 'read' ? (Number.isSafeInteger(e.setAside) && e.setAside > 0 ? ['n', 'CATALOG_EVENTS_SET_ASIDE'] : null) :
    ({'not-used': null, unavailable: e.code === 'CATALOG_NOT_READ' ? ['w', 'CATALOG_NOT_READ'] : ['n', 'CATALOG_UNAVAILABLE']})[e.state],
  approvals: e => ({'not-used': null, readable: null, 'not-read': ['w', 'APPROVALS_NOT_READ'],
    unreadable: ['n', 'APPROVALS_UNREADABLE']})[e.state],
  // Nothing prepared after a refusal carries the refusal's code; without one it is fine.
  prepared: e => e.state === 'none' ? (e.code ? ['n', 'PREPARATION_REFUSED'] : null) :
    e.state === 'cleanup' ? (e.code ? ['n', 'CLEANUP_FAILED'] : ['w', 'CLEANING_UP']) :
    ({prepared: null, preparing: ['w', 'PREPARING']})[e.state],
  renderer: e => ({'not-active': null, acknowledged: null, waiting: ['w', 'RENDERER_WAITING']})[e.state],
  ndiSender: e => ({'not-running': null, 'not-configured': null, running: null, starting: ['w', 'NDI_SENDER_STARTING']})[e.state]
});
const UNKNOWN = ['n', 'STATE_UNKNOWN'];

function diagnosticsVerdicts(diagnostics) {
  const states = diagnostics.states, out = [];
  for (const name of Object.keys(DIAGNOSTICS)) {
    const e = states[name];
    if (!plain(e) || typeof e.state !== 'string') { out.push(UNKNOWN); continue; }
    const verdict = DIAGNOSTICS[name](e);
    out.push(verdict === undefined ? UNKNOWN : verdict);
  }
  const caspar = diagnostics.caspar;
  if (caspar !== undefined && caspar !== null) {
    if (!plain(caspar)) out.push(UNKNOWN);
    else if (caspar.layout === 'failed') out.push(['n', 'SOFTWARE_RENDERER_FAILED']);
    else if (!['ready', 'not-needed'].includes(caspar.layout)) out.push(UNKNOWN);
  }
  return out;
}

// The active event's renderer past its restart limit: the manager's dead event (Q-009).
function playbackVerdicts(playback) {
  if (playback === undefined || playback === null) return [];
  if (!plain(playback)) return [UNKNOWN];
  const active = playback.active, runtime = plain(active) && active.cleanup === 'open' ? active.runtime : null;
  if (plain(runtime) && runtime.restartsExhausted === true && runtime.ready !== true && runtime.preparing === false) return [['n', 'RENDERER_STOPPED']];
  // One output of several that can't start by itself: the others play on, but his board is not what he thinks.
  if (plain(runtime) && Array.isArray(runtime.outputs) && runtime.outputs.some(row => plain(row) && row.empty !== true && row.gaveUp === true)) return [['n', 'OUTPUT_STOPPED']];
  return [];
}

// A game's outputs that should be on by now and are not: he has to choose between
// games, or turning one on failed (it is tried again). Off by his own choice is fine.
const OUTPUTS_FINE = new Set(['ON', 'REHEARSAL', 'WAITING', 'MANUAL', 'LEFT_TO_OPERATOR', 'BUSY', 'CLOSED', 'LINEUP_EMPTY', 'CATALOG_UNREADABLE']);
function outputsVerdicts(outputs, playback, inWindow) {
  if (outputs === undefined || outputs === null) return [];
  if (!plain(outputs) || typeof outputs.code !== 'string') return [UNKNOWN];
  if (OUTPUTS_FINE.has(outputs.code) || playback?.active?.runtime?.windowAllowed === true) return [];
  if (outputs.code === 'SEVERAL_TO_CHOOSE') return [['n', 'GAME_TO_CHOOSE']];
  // A PC with its own events knows no window; the games the outputs wait for say it there.
  return inWindow === true || (Array.isArray(outputs.left) && outputs.left.length > 0) ? [['n', 'GAME_NOT_STARTED']] : [];
}

function loadingVerdicts(loading) {
  if (loading === undefined || loading === null) return [];
  if (!plain(loading) || !Array.isArray(loading.games)) return [UNKNOWN];
  const out = [];
  if (loading.code === 'LOADING_NOT_RUN') out.push(['w', 'MEDIA_LOADING']);
  else if (loading.code !== null && loading.code !== undefined && !LOADING_FINE.has(loading.code)) out.push(['n', 'LOADING_FAILED']);
  for (const game of loading.games) {
    const state = plain(game) ? game.state : null;
    if (state === 'COULD_NOT_LOAD') out.push(['n', 'MEDIA_COULD_NOT_LOAD']);
    // Loads wait while a game is on, by design, another game's and a change to its own: not "working" all game long.
    else if (state === 'LOADING') { if (game.code !== 'LOAD_PAUSED' && game.code !== 'HELD_IN_GAME') out.push(['w', 'MEDIA_LOADING']); }
    else if (!['READY', 'WAITING', 'NO_MEDIA', 'FINISHED'].includes(state)) out.push(UNKNOWN);
  }
  if (loading.loading === true) out.push(['w', 'MEDIA_LOADING']);
  return out;
}

// A game is on from its warm-up to its end (the source service's windows), or
// while an event is active on this PC. Quit asks first while one is (Q-124).
function gameIsOn({inWindow = false, playback = null} = {}) {
  if (inWindow === true) return true;
  const active = plain(playback) ? playback.active : null;
  return plain(active) && active.cleanup === 'open';
}

// app: the app's own state ('idle', 'starting', 'restarting', 'ready',
//   'faulted', 'closing', 'closed'); the route passes 'ready' (it answers).
// diagnostics: diagnose()'s answer with `caspar`, or null when unreadable.
// loading: the source service's loadingState(), or null on a local machine.
// playback: the manager's snapshot, or null. inWindow: a game in its window.
// outputs: how the outputs turn on (output-opener.cjs state()), or null.
function trayState({app, diagnostics, loading = null, playback = null, inWindow = false, outputs = null} = {}) {
  const gameOn = gameIsOn({inWindow, playback});
  if (app !== 'ready') {
    const code = Object.prototype.hasOwnProperty.call(APP, app) ? APP[app] : 'APP_STATE_UNKNOWN';
    return answer(NEEDS_YOU.includes(code) ? TRAY_STATES.needsYou : TRAY_STATES.working, code, gameOn);
  }
  if (!plain(diagnostics) || !plain(diagnostics.states)) return answer(TRAY_STATES.needsYou, 'DIAGNOSTICS_UNAVAILABLE', gameOn);
  const verdicts = [...diagnosticsVerdicts(diagnostics), ...playbackVerdicts(playback), ...outputsVerdicts(outputs, playback, inWindow), ...loadingVerdicts(loading)].filter(Boolean);
  const first = kind => {
    const codes = verdicts.filter(v => v[0] === kind).map(v => v[1]);
    return (kind === 'n' ? NEEDS_YOU : WORKING).find(code => codes.includes(code)) || null;
  };
  const needs = first('n');
  if (needs) return answer(TRAY_STATES.needsYou, needs, gameOn);
  const working = first('w');
  if (working) return answer(TRAY_STATES.working, working, gameOn);
  return answer(TRAY_STATES.ready, READY, gameOn);
}

module.exports = {trayState, gameIsOn, TRAY_STATES, TRAY_CODES, TRAY_NEEDS_YOU_CODES: NEEDS_YOU, TRAY_WORKING_CODES: WORKING};
