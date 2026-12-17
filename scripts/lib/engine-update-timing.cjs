'use strict';
// Q-146 (part 2 of Q-090): when a version Q-145 offered is installed. Pure: no file system, no clock (the caller
// passes `nowMs` and this PC's UTC offset for that instant), no paths, no names.
//
// decideInstall(input) answers { action, code, mode }:
//   action 'install' (code UPDATE_INSTALL), 'wait' (one fixed UPDATE_WAIT_* reason) or 'ask'
//   (UPDATE_ASK_GAME_SOON: Update now was pressed and a game starts within 2 hours; a yes is `confirmed`).
//   mode   'fast' only when the note said exactly `fast`; anything else, or no mode, is 'safe' (Q-145).
//
// The order, the first that applies wins:
// 1. A clock or offset that cannot be used, or game lists that cannot be read (null, or a window that cannot be
//    timed): wait. The safe side, as the courier's hold.js holds an entry it cannot time.
// 2. A game on (from its start until its end, end not included) on the Engine's list or a courier list: wait, also
//    with Update now and a yes (never disturb a game).
// 3. Anything on the output, media loading, a file being copied, a courier pass under way: wait for it to finish.
//    Each is held unless it is exactly false (not known is held).
// 4. A game starting within 2 hours (start minus 2 hours included): wait; with Update now, ask first, and a yes
//    installs.
// 5. Update now: install in either mode. Fast: install at this look, however recently it last installed. Safe: only
//    in the night window, 01:00 to 05:00 local time (05:00 not included), and at most once a night (an install at or
//    after tonight's 01:00, or after now, holds it). Only the offset for now is known, and a change to or from
//    daylight time can fall between tonight's 01:00 and now, so tonight's 01:00 is only known to within an hour: an
//    install in the hour before it holds too (the safe side: on a night the clocks go back, an install at 01:30
//    daylight time still holds a second one at 01:10 standard time).
const HOLD_BEFORE_MS = 2 * 60 * 60 * 1000;
const NIGHT_START_MIN = 60;   // 01:00 local
const NIGHT_END_MIN = 300;    // 05:00 local, not included
const DAY_MS = 24 * 60 * 60 * 1000;
const OFFSET_MAX_MIN = 14 * 60;
const OFFSET_SHIFT_MAX_MS = 60 * 60 * 1000;  // the largest change to or from daylight time in use
const ISO = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.\d{1,3})?)?(?:Z|[+-](\d\d):(\d\d))$/;
const CODES = Object.freeze(['UPDATE_INSTALL', 'UPDATE_ASK_GAME_SOON', 'UPDATE_WAIT_CLOCK', 'UPDATE_WAIT_GAMES_UNKNOWN',
  'UPDATE_WAIT_GAME_ON', 'UPDATE_WAIT_ON_OUTPUT', 'UPDATE_WAIT_LOADING', 'UPDATE_WAIT_COPYING', 'UPDATE_WAIT_COURIER_PASS',
  'UPDATE_WAIT_GAME_SOON', 'UPDATE_WAIT_NIGHT', 'UPDATE_WAIT_INSTALLED_TONIGHT']);
const ACTIVITY = Object.freeze([['onOutput', 'UPDATE_WAIT_ON_OUTPUT'], ['loading', 'UPDATE_WAIT_LOADING'],
  ['copying', 'UPDATE_WAIT_COPYING'], ['courierPass', 'UPDATE_WAIT_COURIER_PASS']]);

/** An ISO time as ms, or NaN unless it names a real calendar date and time (Date.parse rolls 30 February on to
 *  2 March and takes 24:00; neither can be timed as written). */
function instant(text) {
  const m = typeof text === 'string' ? ISO.exec(text) : null;
  if (!m) return NaN;
  const [year, month, day, hour, minute, second, offH, offM] = m.slice(1).map(v => Number(v || 0));
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > days || hour > 23 || minute > 59 || second > 59) return NaN;
  if (offH * 60 + offM > OFFSET_MAX_MIN || offM > 59) return NaN;
  return Date.parse(text);
}

/** One game's window as { startMs, endMs }, or null when it cannot be timed. */
function span(game) {
  if (!game || typeof game !== 'object') return null;
  const startMs = instant(game.start), endMs = instant(game.end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  return { startMs, endMs };
}

/** Every game window in the courier module's applied lists (each `{ windows: [{ eventKey, start, end }] }`), as
 *  `{ start, end }`; null when the lists, or one list's windows, cannot be read. */
function courierWindows(lists) {
  if (!Array.isArray(lists)) return null;
  const out = [];
  for (const list of lists) {
    if (!list || typeof list !== 'object' || !Array.isArray(list.windows)) return null;
    for (const w of list.windows) out.push({ start: w && w.start, end: w && w.end });
  }
  return out;
}

function decideInstall(input = {}) {
  const mode = input.mode === 'fast' ? 'fast' : 'safe';
  const answer = (action, code) => Object.freeze({ action, code, mode });
  const wait = code => answer('wait', code);
  const { nowMs, utcOffsetMinutes } = input;
  if (!Number.isSafeInteger(nowMs) || !Number.isInteger(utcOffsetMinutes) || Math.abs(utcOffsetMinutes) > OFFSET_MAX_MIN) {
    return wait('UPDATE_WAIT_CLOCK');
  }
  if (!Array.isArray(input.engineGames) || !Array.isArray(input.courierGames)) return wait('UPDATE_WAIT_GAMES_UNKNOWN');
  const spans = [...input.engineGames, ...input.courierGames].map(span);
  if (spans.some(s => s === null)) return wait('UPDATE_WAIT_GAMES_UNKNOWN');
  if (spans.some(s => s.startMs <= nowMs && nowMs < s.endMs)) return wait('UPDATE_WAIT_GAME_ON');
  for (const [key, code] of ACTIVITY) if (input[key] !== false) return wait(code);
  const now = input.now === true;
  if (spans.some(s => nowMs < s.startMs && s.startMs - nowMs <= HOLD_BEFORE_MS)) {
    if (!now) return wait('UPDATE_WAIT_GAME_SOON');
    if (input.confirmed !== true) return answer('ask', 'UPDATE_ASK_GAME_SOON');
  }
  if (now || mode === 'fast') return answer('install', 'UPDATE_INSTALL');
  const offsetMs = utcOffsetMinutes * 60000;
  const local = nowMs + offsetMs;
  const midnight = Math.floor(local / DAY_MS) * DAY_MS;
  const minute = Math.floor((local - midnight) / 60000);
  if (minute < NIGHT_START_MIN || minute >= NIGHT_END_MIN) return wait('UPDATE_WAIT_NIGHT');
  const tonight = midnight + NIGHT_START_MIN * 60000 - offsetMs;
  const last = input.lastInstallMs;
  if (last !== null && last !== undefined && (!Number.isFinite(last) || last >= tonight - OFFSET_SHIFT_MAX_MS)) return wait('UPDATE_WAIT_INSTALLED_TONIGHT');
  return answer('install', 'UPDATE_INSTALL');
}

module.exports = { decideInstall, courierWindows, CODES, HOLD_BEFORE_MS, NIGHT_START_MIN, NIGHT_END_MIN };
