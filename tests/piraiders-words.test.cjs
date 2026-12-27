'use strict';
// No page shows a code, an id or a path (issue #310). Every fixed code the PC can answer has its own plain
// sentence in static/js/piraiders-words.js, or is named here with the reason it never reaches a page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const W = require('../static/js/piraiders-words.js');
const { GAME_DAY_GAME_STATES, GAME_DAY_LOAD_REASONS } = require('../scripts/lib/game-day-loading.cjs');
const { STATES: AUTOSTART_STATES } = require('../scripts/lib/autostart.cjs');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const CODE = /'([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|BUSY|CLOSED|FAULTED|CANCELLED|MANUAL|WAITING|ON)'/g;
const codesIn = file => new Set([...read('scripts/lib/' + file).matchAll(CODE)].map(match => match[1]));

function covered(files, tables, never) {
  const words = Object.assign({}, ...tables), seen = new Set(files.flatMap(file => [...codesIn(file)]));
  assert.deepEqual([...seen].filter(code => !Object.hasOwn(words, code) && !never.includes(code)).sort(), [], 'a code with no sentence');
  assert.deepEqual(never.filter(code => !seen.has(code)), [], 'a code named here that is gone');
}

test('every code a press on Game Day or a read of it can answer has a sentence', () => {
  covered(['game-day-web.cjs', 'game-day-manager.cjs', 'output-moves.cjs'], [W.COMMAND, W.WEATHER, W.SOURCE, W.REPORT, W.PAIR, W.UPDATE], [
    // The approval routes stay for other callers; no page calls them (Q-118).
    'APPROVAL_CONFLICT', 'APPROVAL_INSPECTION_STALE', 'APPROVAL_REQUEST_INVALID', 'APPROVAL_SELECTION_INELIGIBLE', 'APPROVAL_WINDOW_INVALID', 'SOURCE_SELECTION_INVALID',
    // A list the page asked for wrongly or that moved on: SOURCE_GENERAL, or read again without a word.
    'CATALOG_EVENT_MISSING', 'CATALOG_QUERY_INVALID', 'CATALOG_REFRESH_SUPERSEDED', 'SOURCE_SERVICE_FAILED',
    // Answered only to the launcher, or thrown while the app starts.
    'INVALID_PROBE', 'MANAGER_OPTIONS_INVALID', 'MOVES_OPTIONS_INVALID', 'MOVES_INVALID', 'MOVES_UNREADABLE',
    // Told apart before a page: not a problem once paired, and Health's Graphics line has its own words.
    'REPORT_NOT_PAIRED', 'SOFTWARE_LAYOUT_FAILED'
  ]);
});

test('every reason a graphic or a lineup of graphics is not used has a sentence', () => {
  covered(['graphics-exchange.cjs'], [W.GRAPHIC, W.GRAPHICS, W.COMMAND], [
    // Inside a pass, or before the first one; the package's own word for a missing file; an item's state.
    'GRAPHICS_NONE', 'GRAPHICS_PAUSED', 'GRAPHICS_NOT_READ', 'MISSING_FILE', 'WAITING'
  ]);
  for (const code of codesIn('graphics-lineup.cjs')) if (code.startsWith('GRAPHICS_')) assert.ok(W.GRAPHICS[code], code);
});

test('every reason the outputs are on or not has a sentence', () => {
  covered(['output-opener.cjs', 'output-mode.cjs'], [W.OUTPUT_MODE, W.COMMAND], ['OUTPUT_MODE_INVALID', 'OUTPUT_MODE_OPTIONS_INVALID', 'OUTPUT_OPENER_OPTIONS_INVALID']);
});

test('every report problem has a sentence', () => {
  // The page is told only REPORT_ codes (reportProblem in game-day-web.cjs), never these.
  const inside = ['REPORT_HOOKS_OPTIONS_INVALID', 'REPORT_WRITER_OPTIONS_INVALID', 'REPORT_NOT_PAIRED'], words = { ...W.REPORT, ...W.PAIR };
  const seen = ['exchange-report-writer.cjs', 'exchange-report-hooks.cjs', 'exchange-report.cjs'].flatMap(file => [...codesIn(file)]).filter(code => code.startsWith('REPORT_'));
  assert.ok(seen.length > 10);
  assert.deepEqual(seen.filter(code => !Object.hasOwn(words, code) && !inside.includes(code)), []);
});

test('every answer of Update now has a sentence', () => {
  const files = fs.readdirSync(path.join(root, 'scripts/lib')).filter(file => /^engine-update.*\.cjs$/.test(file));
  const seen = [...new Set(files.flatMap(file => [...codesIn(file)]))].filter(code => code.startsWith('UPDATE_'));
  const inside = ['UPDATE_INSTALLED_RECORDED', 'UPDATE_INSTALLING', 'UPDATE_NOTE_MISSING', 'UPDATE_OPTIONS_INVALID', 'UPDATE_OUTPUT_EXISTS', 'UPDATE_SWITCHED', 'UPDATE_UNPACKED'];
  assert.deepEqual(seen.filter(code => !Object.hasOwn(W.UPDATE, code) && !inside.includes(code)).sort(), []);
  assert.equal(W.update('UPDATE_INSTALLING', '1.4.3'), 'Updating to 1.4.3. PiRaiders restarts by itself when it is ready.');
  assert.doesNotMatch(W.update('UPDATE_SOMETHING_NEW', null), /UPDATE_/);
});

test('every load state, load reason and sign-in state has a sentence', () => {
  assert.deepEqual(Object.keys(W.GAME).sort(), Object.values(GAME_DAY_GAME_STATES).sort());
  assert.deepEqual(Object.keys(W.COULD_NOT_LOAD_WHY).sort(), Object.values(GAME_DAY_LOAD_REASONS).sort());
  assert.deepEqual(Object.keys(W.AUTOSTART).sort(), [...AUTOSTART_STATES].sort());
});

test('a graphic this PC can’t draw, or a video that does not start, has its own sentence, for a press and for a switcher button', () => {
  const { GRAPHIC_CODES } = require('../scripts/lib/slideshow-controller.cjs');
  assert.equal(GRAPHIC_CODES.length, 4);
  for (const code of ['OUTPUT_STARTING', ...GRAPHIC_CODES]) { assert.notEqual(W.say(W.COMMAND, code), W.GENERAL); assert.equal(W.heard({ gpi: 6, worked: false, listed: true, why: code }, '7:00'), 'GPI 6 at 7:00. ' + W.COMMAND[code]); }
  assert.match(W.heard({ gpi: 6, worked: false, listed: true, why: '__proto__' }, '7:00'), /not ready for it/);
});

test('no sentence holds a code, a path or a file name', () => {
  const sentences = [];
  (function walk(value) { if (typeof value === 'string') sentences.push(value); else if (value && typeof value === 'object') Object.values(value).forEach(walk); })(
    Object.fromEntries(Object.entries(W).filter(([, value]) => typeof value !== 'function')));
  assert.ok(sentences.length > 150);
  for (const sentence of sentences) {
    assert.doesNotMatch(sentence, /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|[A-Za-z]:\\|\.(?:cmd|cjs|json|exe)\b|\bsource\./, sentence);
    assert.doesNotMatch(sentence, /[—–]/, sentence);
  }
});

test('an unknown code gets a general sentence, never itself', () => {
  for (const code of ['NEWER_CODE', '__proto__', 'constructor', null, undefined, 7]) assert.equal(W.say(W.COMMAND, code), W.GENERAL);
  assert.deepEqual(W.game({ state: 'WAITING', code: 'NEWER_CODE', counts: {} }), { state: 'WAITING', label: 'Waiting for the Scheduler', detail: 'Its media waits for the Scheduler.' });
  assert.equal(W.game({ state: 'NEWER' }).label, 'Not checked yet');
});

test('no page script writes an answer’s code on the screen', () => {
  for (const name of ['game-day', 'health', 'settings', 'page', 'top-bar']) {
    const script = read('static/js/piraiders-' + name + '.js');
    assert.doesNotMatch(script, /diag-code|textContent = [^;]*\.code\b|setText\([^;]*' \+ [\w.]*\bcode\b/, name);
  }
});
