'use strict';
// Q-124 (review round): the tray's Diagnose opens the Game Day page, which leads
// with what the icon by the clock says, in plain words. The browser test checks
// only a few of those sentences; this pins every tray code's sentence and its
// state on Linux, so two codes' sentences swapped, a code left unworded or a
// sentence shared by two codes fails here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {TRAY_CODES, TRAY_NEEDS_YOU_CODES, TRAY_WORKING_CODES} = require('../scripts/lib/tray-state.cjs');

const PAGE = path.join(__dirname, '..', 'static', 'js', 'piraiders-game-day.js');

// The page's own tables, run as they are (no DOM: the slice is plain constants and two loops).
function pageTables() {
  const source = fs.readFileSync(PAGE, 'utf8');
  const start = source.indexOf('const TRAY_HEAD');
  const end = source.indexOf('function showTray');
  assert.ok(start > 0 && end > start, 'the tray tables are in the page script');
  const context = {};
  vm.runInNewContext(source.slice(start, end) + '\n;globalThis.out = {TRAY_HEAD, TRAY_WORDS, TRAY_OF};', context);
  return context.out;
}

const RESTART = 'Use Restart on the PiRaiders icon by the clock.';
const restart = 'use Restart on the PiRaiders icon by the clock.';
const EXPECTED = {
  APP_STOPPED: 'Part of PiRaiders stopped and could not start again. ' + RESTART,
  APP_STATE_UNKNOWN: 'PiRaiders could not tell its own state. ' + RESTART,
  DIAGNOSTICS_UNAVAILABLE: 'This PC’s states could not be read. Read them again; if this stays, ' + restart,
  STATE_UNKNOWN: 'Something on this PC answered in a way PiRaiders does not know. Read the lines below.',
  EXCHANGE_FOLDER_UNREACHABLE: 'This PC cannot reach the exchange folder. Check that Google Drive for desktop is running and signed in.',
  EXCHANGE_FOLDER_MISMATCH: 'The exchange folder is not the one this PC was set up with. Check this PC’s setup.',
  CATALOG_UNAVAILABLE: 'No list of games from the Scheduler could be read. Check that Google Drive for desktop is running; this PC tries again by itself.',
  CATALOG_EVENTS_SET_ASIDE: 'The Scheduler’s list had a game this PC could not read, so that game was set aside. Publish it again from the Scheduler.',
  APPROVALS_UNREADABLE: 'This PC’s approval list could not be read. ' + RESTART,
  SOFTWARE_RENDERER_FAILED: 'The graphics could not be set up to draw without a graphics card. ' + RESTART,
  RENDERER_STOPPED: 'The graphics for the active event stopped and could not start again. End that event above, then start it again.',
  CLEANUP_FAILED: 'A game that ended could not be closed on this PC. When no game is on, ' + restart,
  PREPARATION_REFUSED: 'A game’s media could not be set up on this PC. Its code is on the Prepared event line below.',
  MEDIA_COULD_NOT_LOAD: 'Some media could not be loaded onto this PC. Each game above says why.',
  LOADING_FAILED: 'Loading media onto this PC stopped. It tries again by itself; if this stays, ' + restart,
  APP_STARTING: 'PiRaiders is starting. Nothing to do.',
  APP_RESTARTING: 'PiRaiders is starting part of itself again. Nothing to do.',
  APP_CLOSING: 'PiRaiders is closing.',
  APPROVALS_NOT_READ: 'This PC has not read its approval list yet. Nothing to do; it reads it by itself.',
  PREPARING: 'A game’s media is being set up on this PC. Nothing to do.',
  CLEANING_UP: 'A game that ended is being closed on this PC. Nothing to do.',
  NDI_SENDER_STARTING: 'This PC’s NDI output is starting. Nothing to do.',
  RENDERER_WAITING: 'The graphics of the active event are starting. Nothing to do.',
  MEDIA_LOADING: 'Media is loading onto this PC. Nothing to do.',
  READY: 'This PC’s own checks below are fine.'
};

test('Q-124: every tray code has its own sentence on the Game Day page, exactly as pinned', () => {
  const {TRAY_WORDS} = pageTables();
  assert.deepEqual(Object.keys(TRAY_WORDS).sort(), [...TRAY_CODES].sort(), 'the page words exactly the tray\'s codes');
  assert.deepEqual(Object.keys(EXPECTED).sort(), [...TRAY_CODES].sort(), 'this pin covers every tray code');
  for (const code of TRAY_CODES) assert.equal(TRAY_WORDS[code], EXPECTED[code], code);
  const sentences = Object.values(TRAY_WORDS);
  assert.equal(new Set(sentences).size, sentences.length, 'no two codes share a sentence');
  for (const sentence of sentences) {
    assert.match(sentence, / .*\.$/, sentence);
    assert.doesNotMatch(sentence, /\b(?:on air|ready)\b/i, 'never claims on air or ready: ' + sentence);
  }
});

test('Q-124: the page puts each code under the same state the tray rule does', () => {
  const {TRAY_HEAD, TRAY_OF} = pageTables();
  const expected = {READY: 'ready'};
  for (const code of TRAY_WORKING_CODES) expected[code] = 'working';
  for (const code of TRAY_NEEDS_YOU_CODES) expected[code] = 'needs-you';
  assert.deepEqual({...TRAY_OF}, expected);
  assert.deepEqual({...TRAY_HEAD}, {ready: 'Nothing needs you.', working: 'Working.', 'needs-you': 'Needs you.'});
});
