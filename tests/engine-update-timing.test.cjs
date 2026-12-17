'use strict';
// Q-146 (part 2 of Q-090): when an offered version is installed. Made-up games and times; the clock and the UTC
// offset are passed in, never read.
const test = require('node:test');
const assert = require('node:assert/strict');
const timing = require('../scripts/lib/engine-update-timing.cjs');

const CENTRAL = -360;  // minutes from UTC (standard time), as the caller passes it
const at = iso => Date.parse(iso);
// Wed 9 Dec 2026, Central: 15:00 is afternoon, 02:30 is the night window.
const AFTERNOON = at('2026-12-09T21:00:00Z');   // 15:00 local
const NIGHT = at('2026-12-10T08:30:00Z');       // 02:30 local
const quiet = Object.freeze({ engineGames: [], courierGames: [], onOutput: false, loading: false, copying: false, courierPass: false });
const ask = (o) => timing.decideInstall({ ...quiet, utcOffsetMinutes: CENTRAL, lastInstallMs: null, ...o });
const game = (startMs, hours = 3) => ({ start: new Date(startMs).toISOString(), end: new Date(startMs + hours * 3600e3).toISOString() });

test('Fast installs at the next look, as often as builds arrive', () => {
  assert.deepEqual(ask({ mode: 'fast', now: false, nowMs: AFTERNOON }), { action: 'install', code: 'UPDATE_INSTALL', mode: 'fast' });
  // An install ten minutes ago does not hold the next build in Fast.
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, lastInstallMs: AFTERNOON - 600e3 }).action, 'install');
});

test('Safe waits for the night, then installs at most once a night', () => {
  assert.deepEqual(ask({ mode: 'safe', now: false, nowMs: AFTERNOON }), { action: 'wait', code: 'UPDATE_WAIT_NIGHT', mode: 'safe' });
  assert.equal(ask({ mode: 'safe', now: false, nowMs: NIGHT }).code, 'UPDATE_INSTALL');
  // Installed at 01:10 tonight: a second build waits for tomorrow night.
  assert.equal(ask({ mode: 'safe', now: false, nowMs: NIGHT, lastInstallMs: at('2026-12-10T07:10:00Z') }).code, 'UPDATE_WAIT_INSTALLED_TONIGHT');
  // Installed last night: tonight installs again.
  assert.equal(ask({ mode: 'safe', now: false, nowMs: NIGHT, lastInstallMs: NIGHT - 24 * 3600e3 }).code, 'UPDATE_INSTALL');
  // The window's edges, local time: 01:00 is in, 05:00 is out, 00:59 is out.
  assert.equal(ask({ mode: 'safe', now: false, nowMs: at('2026-12-10T07:00:00Z') }).code, 'UPDATE_INSTALL');
  assert.equal(ask({ mode: 'safe', now: false, nowMs: at('2026-12-10T11:00:00Z') }).code, 'UPDATE_WAIT_NIGHT');
  assert.equal(ask({ mode: 'safe', now: false, nowMs: at('2026-12-10T06:59:00Z') }).code, 'UPDATE_WAIT_NIGHT');
  // The night is local: the same instant with UTC as the offset is 08:30, not night.
  assert.equal(ask({ mode: 'safe', now: false, nowMs: NIGHT, utcOffsetMinutes: 0 }).code, 'UPDATE_WAIT_NIGHT');
});

test('no mode, or anything but fast, is Safe', () => {
  for (const mode of [undefined, null, 'safe', 'FAST', 'quick', 7]) {
    assert.deepEqual(ask({ mode, now: false, nowMs: AFTERNOON }), { action: 'wait', code: 'UPDATE_WAIT_NIGHT', mode: 'safe' }, String(mode));
  }
});

test('a game within 2 hours holds it in both modes, until the game ends', () => {
  for (const mode of ['fast', 'safe']) {
    const nowMs = mode === 'fast' ? AFTERNOON : NIGHT;
    assert.equal(ask({ mode, now: false, nowMs, engineGames: [game(nowMs + 119 * 60e3)] }).code, 'UPDATE_WAIT_GAME_SOON', mode);
    assert.equal(ask({ mode, now: false, nowMs, engineGames: [game(nowMs + 120 * 60e3)] }).code, 'UPDATE_WAIT_GAME_SOON', mode);
    assert.equal(ask({ mode, now: false, nowMs, engineGames: [game(nowMs + 121 * 60e3)] }).code, 'UPDATE_INSTALL', mode);
    assert.equal(ask({ mode, now: false, nowMs, engineGames: [game(nowMs - 3600e3)] }).code, 'UPDATE_WAIT_GAME_ON', mode);
    // Ended a minute ago: nothing holds it.
    assert.equal(ask({ mode, now: false, nowMs, engineGames: [game(nowMs - 3 * 3600e3 - 60e3)] }).code, 'UPDATE_INSTALL', mode);
  }
});

test('a game holds it from its exact start, and its exact end lets it go, in both modes and with Update now', () => {
  for (const mode of ['fast', 'safe']) {
    const nowMs = mode === 'fast' ? AFTERNOON : NIGHT;
    const starts = [game(nowMs)];            // starts this instant
    const ended = [game(nowMs - 3 * 3600e3)]; // ended this instant
    assert.equal(ask({ mode, now: false, nowMs, engineGames: starts }).code, 'UPDATE_WAIT_GAME_ON', mode);
    assert.equal(ask({ mode, now: false, nowMs, courierGames: starts }).code, 'UPDATE_WAIT_GAME_ON', mode);
    assert.equal(ask({ mode, now: true, nowMs, engineGames: starts, confirmed: true }).code, 'UPDATE_WAIT_GAME_ON', mode);
    assert.equal(ask({ mode, now: false, nowMs, engineGames: ended }).code, 'UPDATE_INSTALL', mode);
    assert.equal(ask({ mode, now: false, nowMs, courierGames: ended }).code, 'UPDATE_INSTALL', mode);
    assert.equal(ask({ mode, now: true, nowMs, engineGames: ended, confirmed: true }).code, 'UPDATE_INSTALL', mode);
  }
});

test('Safe installs at most once a night also on the nights the clocks change (the safe side)', () => {
  const common = { mode: 'safe', now: false, engineGames: [], courierGames: [], onOutput: false, loading: false, copying: false, courierPass: false };
  // Sun 1 Nov 2026, Central: 02:00 daylight time goes back to 01:00 standard. Installed at 01:30 daylight time
  // (06:30Z); at 01:10 standard time (07:10Z, offset now -360) it is the same night: wait.
  assert.equal(timing.decideInstall({ ...common, nowMs: at('2026-11-01T07:10:00Z'), utcOffsetMinutes: -360,
    lastInstallMs: at('2026-11-01T06:30:00Z') }).code, 'UPDATE_WAIT_INSTALLED_TONIGHT');
  // The night before (01:30 daylight time on 31 Oct) does not hold it.
  assert.equal(timing.decideInstall({ ...common, nowMs: at('2026-11-01T07:10:00Z'), utcOffsetMinutes: -360,
    lastInstallMs: at('2026-10-31T06:30:00Z') }).code, 'UPDATE_INSTALL');
  // Sun 14 Mar 2027: 02:00 standard time goes on to 03:00 daylight. Installed at 01:30 standard (07:30Z); at 03:10
  // daylight time (08:10Z, offset now -300) it is the same night: wait. An install at 00:30 standard time (06:30Z),
  // which the hour's doubt cannot place, holds it too.
  assert.equal(timing.decideInstall({ ...common, nowMs: at('2027-03-14T08:10:00Z'), utcOffsetMinutes: -300,
    lastInstallMs: at('2027-03-14T07:30:00Z') }).code, 'UPDATE_WAIT_INSTALLED_TONIGHT');
  assert.equal(timing.decideInstall({ ...common, nowMs: at('2027-03-14T08:10:00Z'), utcOffsetMinutes: -300,
    lastInstallMs: at('2027-03-14T06:30:00Z') }).code, 'UPDATE_WAIT_INSTALLED_TONIGHT');
  assert.equal(timing.decideInstall({ ...common, nowMs: at('2027-03-14T08:10:00Z'), utcOffsetMinutes: -300,
    lastInstallMs: at('2027-03-13T07:30:00Z') }).code, 'UPDATE_INSTALL');
});

test('a game known only from a courier list holds it', () => {
  const lists = [{ windows: [{ eventKey: 'made-up-game', ...game(AFTERNOON + 30 * 60e3) }] }];
  const courierGames = timing.courierWindows(lists);
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, courierGames }).code, 'UPDATE_WAIT_GAME_SOON');
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON + 3600e3, courierGames }).code, 'UPDATE_WAIT_GAME_ON');
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, courierGames: timing.courierWindows([]) }).code, 'UPDATE_INSTALL');
});

test('on output, mid-load, mid-copy and mid courier pass each hold it, in both modes and with Update now', () => {
  const cases = [['onOutput', 'UPDATE_WAIT_ON_OUTPUT'], ['loading', 'UPDATE_WAIT_LOADING'], ['copying', 'UPDATE_WAIT_COPYING'],
    ['courierPass', 'UPDATE_WAIT_COURIER_PASS']];
  for (const [key, code] of cases) {
    assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, [key]: true }).code, code, key);
    assert.equal(ask({ mode: 'safe', now: false, nowMs: NIGHT, [key]: true }).code, code, key);
    assert.equal(ask({ mode: 'safe', now: true, nowMs: AFTERNOON, [key]: true, confirmed: true }).code, code, key);
    // Not a plain false (not known): held, the safe side.
    assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, [key]: undefined }).code, code, key);
  }
});

test('Update now installs at the next safe moment in either mode, and asks first near a game', () => {
  assert.equal(ask({ mode: 'safe', now: true, nowMs: AFTERNOON }).code, 'UPDATE_INSTALL');
  assert.equal(ask({ mode: 'safe', now: true, nowMs: NIGHT, lastInstallMs: NIGHT - 600e3 }).code, 'UPDATE_INSTALL');
  const soon = [game(AFTERNOON + 90 * 60e3)];
  assert.deepEqual(ask({ mode: 'fast', now: true, nowMs: AFTERNOON, engineGames: soon }), { action: 'ask', code: 'UPDATE_ASK_GAME_SOON', mode: 'fast' });
  assert.equal(ask({ mode: 'safe', now: true, nowMs: AFTERNOON, courierGames: soon }).code, 'UPDATE_ASK_GAME_SOON');
  assert.equal(ask({ mode: 'safe', now: true, nowMs: AFTERNOON, engineGames: soon, confirmed: true }).code, 'UPDATE_INSTALL');
  // A yes without Update now changes nothing; a game that is on is never asked about: it waits.
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, engineGames: soon, confirmed: true }).code, 'UPDATE_WAIT_GAME_SOON');
  assert.equal(ask({ mode: 'fast', now: true, nowMs: AFTERNOON, engineGames: [game(AFTERNOON - 60e3)], confirmed: true }).code, 'UPDATE_WAIT_GAME_ON');
});

test('what cannot be read holds it (fail closed)', () => {
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, engineGames: null }).code, 'UPDATE_WAIT_GAMES_UNKNOWN');
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, courierGames: undefined }).code, 'UPDATE_WAIT_GAMES_UNKNOWN');
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, engineGames: [{ start: 'soon', end: 'later' }] }).code, 'UPDATE_WAIT_GAMES_UNKNOWN');
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, engineGames: [{ start: game(AFTERNOON).end, end: game(AFTERNOON).start }] }).code, 'UPDATE_WAIT_GAMES_UNKNOWN');
  // A date that is not on the calendar, or a time past 23:59, cannot be timed (Date.parse would roll it on).
  for (const bad of ['2026-02-30T10:00:00Z', '2026-04-31T10:00Z', '2027-02-29T10:00:00Z', '2026-12-09T24:00:00Z',
    '2026-12-09T10:00:00+14:30', '2026-00-10T10:00:00Z']) {
    assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, engineGames: [{ start: bad, end: '2026-12-31T10:00:00Z' }] }).code, 'UPDATE_WAIT_GAMES_UNKNOWN', bad);
    assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, courierGames: [{ start: '2026-01-01T10:00:00Z', end: bad }] }).code, 'UPDATE_WAIT_GAMES_UNKNOWN', bad);
  }
  // Real dates still time: 29 February of a leap year, an offset, seconds and milliseconds.
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, engineGames: [{ start: '2028-02-29T18:00:00.250-06:00', end: '2028-02-29T21:00-06:00' }] }).code, 'UPDATE_INSTALL');
  assert.equal(ask({ mode: 'fast', now: false, nowMs: NaN }).code, 'UPDATE_WAIT_CLOCK');
  assert.equal(ask({ mode: 'safe', now: false, nowMs: NIGHT, utcOffsetMinutes: 'x' }).code, 'UPDATE_WAIT_CLOCK');
  // A last install after now (the clock went back): Safe waits; Fast does not count installs.
  assert.equal(ask({ mode: 'safe', now: false, nowMs: NIGHT, lastInstallMs: NIGHT + 3600e3 }).code, 'UPDATE_WAIT_INSTALLED_TONIGHT');
  // A courier list window that cannot be timed is a game that cannot be timed.
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, courierGames: timing.courierWindows([{ windows: [{ eventKey: 'x', start: 'bad', end: 'bad' }] }]) }).code, 'UPDATE_WAIT_GAMES_UNKNOWN');
  assert.equal(timing.courierWindows(null), null);
  assert.equal(timing.courierWindows([{}]), null);
});

test('every answer is one of the fixed codes and carries no game, time or path', () => {
  const answer = ask({ mode: 'fast', now: true, nowMs: AFTERNOON, engineGames: [game(AFTERNOON + 60e3)] });
  assert.deepEqual(Object.keys(answer).sort(), ['action', 'code', 'mode']);
  assert.ok(timing.CODES.includes(answer.code));
});

test('only a plain true is Update now: anything else waits for the night in Safe', () => {
  for (const now of [undefined, 1, 'true', 'yes', {}]) {
    assert.equal(ask({ mode: 'safe', now, nowMs: AFTERNOON }).code, 'UPDATE_WAIT_NIGHT', String(now));
  }
});

test('a last install that cannot be read holds Safe; none at all does not', () => {
  for (const lastInstallMs of [NaN, Infinity, 'abc', '1']) {
    assert.equal(ask({ mode: 'safe', now: false, nowMs: NIGHT, lastInstallMs }).code, 'UPDATE_WAIT_INSTALLED_TONIGHT', String(lastInstallMs));
  }
  assert.equal(ask({ mode: 'safe', now: false, nowMs: NIGHT, lastInstallMs: undefined }).code, 'UPDATE_INSTALL');
});

test('tonight\'s 01:00 is local time, west and east of UTC', () => {
  // Central (-360): 02:30 tonight; installed at 15:00 local yesterday: installs.
  assert.equal(ask({ mode: 'safe', now: false, nowMs: NIGHT, lastInstallMs: at('2026-12-09T21:00:00Z') }).code, 'UPDATE_INSTALL');
  // +60: 02:30 local is 01:30Z. Installed at 15:00 local yesterday (14:00Z): installs; at 01:30 local tonight
  // (00:30Z): waits.
  const east = { mode: 'safe', now: false, nowMs: at('2026-12-10T01:30:00Z'), utcOffsetMinutes: 60 };
  assert.equal(ask({ ...east, lastInstallMs: at('2026-12-09T14:00:00Z') }).code, 'UPDATE_INSTALL');
  assert.equal(ask({ ...east, lastInstallMs: at('2026-12-10T00:30:00Z') }).code, 'UPDATE_WAIT_INSTALLED_TONIGHT');
});

test('the hour of doubt before tonight\'s 01:00: 59 minutes before holds, 61 minutes before does not', () => {
  const tonight = at('2026-12-10T07:00:00Z');  // 01:00 Central
  assert.equal(ask({ mode: 'safe', now: false, nowMs: NIGHT, lastInstallMs: tonight - 59 * 60e3 }).code, 'UPDATE_WAIT_INSTALLED_TONIGHT');
  assert.equal(ask({ mode: 'safe', now: false, nowMs: NIGHT, lastInstallMs: tonight - 61 * 60e3 }).code, 'UPDATE_INSTALL');
});

test('a UTC offset beyond 14 hours cannot be used: wait for the clock', () => {
  for (const utcOffsetMinutes of [900, -900, 99999]) {
    assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, utcOffsetMinutes }).code, 'UPDATE_WAIT_CLOCK', String(utcOffsetMinutes));
  }
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, utcOffsetMinutes: 840 }).code, 'UPDATE_INSTALL');
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, utcOffsetMinutes: -840 }).code, 'UPDATE_INSTALL');
});

test('a game with no length cannot be timed; a game written with an offset holds it', () => {
  const t = new Date(AFTERNOON + 3600e3).toISOString();
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, engineGames: [{ start: t, end: t }] }).code, 'UPDATE_WAIT_GAMES_UNKNOWN');
  // 16:00 Central is 22:00Z, an hour after AFTERNOON.
  assert.equal(ask({ mode: 'fast', now: false, nowMs: AFTERNOON, engineGames: [{ start: '2026-12-09T16:00:00-06:00', end: '2026-12-09T19:00:00-06:00' }] }).code, 'UPDATE_WAIT_GAME_SOON');
});
