'use strict';
// Q-125 (part 5 of Q-086): OPERATOR-CHECKLIST.md and README-WINDOWS.md say the
// Engine starts with an icon by the clock (no Command Prompt window), what each
// colour means, the menu and where the log is. Each is read from the code it
// describes, so a menu item, colour, wait or log name changed in the code and
// not in the documents (or the other way round) fails here. Linux checks only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {TRAY_STATES} = require('../scripts/lib/tray-state.cjs');
const {LOG_FOLDER, LOG_NAME, OLD_NAME} = require('../scripts/lib/app-log.cjs');

const repo = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(repo, relative), 'utf8');
const TRAY = read('native/windows/Tray.cs');
const CHECKLIST = read('packaging/windows/OPERATOR-CHECKLIST.md');
const README = read('packaging/windows/README-WINDOWS.md');

// The checklist's section "The icon by the clock" (to the next heading).
function section(text, heading) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(line => line === heading);
  assert.ok(start >= 0, 'the document has the heading ' + heading);
  const end = lines.findIndex((line, i) => i > start && /^#+ /.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
}
const ICON = () => section(CHECKLIST, '### The icon by the clock');
const README_ICON = () => section(README, '## The icon by the clock');
// The first table's rows under its header: the cells of each `| … |` line, the header and the rule left out.
function rows(text) {
  const lines = text.split(/\r?\n/), start = lines.findIndex(line => /^\|/.test(line));
  const end = lines.findIndex((line, i) => i > start && !/^\|/.test(line));
  return lines.slice(start, end < 0 ? undefined : end).slice(2)
    .map(line => line.replace(/^\|\s*|\s*\|$/g, '').split(/\s*\|\s*/));
}

// The page's own heading for each state (what Diagnose leads with).
function pageHeads() {
  const source = read('static/js/piraiders-game-day.js');
  const match = source.match(/const TRAY_HEAD = (\{[^}]*\});/);
  assert.ok(match, 'the page script has TRAY_HEAD');
  return vm.runInNewContext('(' + match[1] + ')');
}

// The tray program's icon fill for each state, named by its hue.
function hueName([r, g, b]) {
  if (g > r && g > b) return 'Green';
  if (r > 2 * g && r > 2 * b) return 'Red';
  if (r > g && g > b && g >= r / 2) return 'Amber';
  return null;
}
function trayColours() {
  const out = {};
  for (const m of TRAY.matchAll(/(\w+)Icon = MakeIcon\(Color\.FromArgb\((\d+), (\d+), (\d+)\)/g)) out[m[1]] = hueName([+m[2], +m[3], +m[4]]);
  return out;
}

test('the tray program has the three colours the documents name, one per state', () => {
  assert.deepEqual(trayColours(), {ready: 'Green', working: 'Amber', needsYou: 'Red'});
  assert.deepEqual(Object.keys(TRAY_STATES), ['ready', 'working', 'needsYou']);
});

test('the checklist says the icon is by the clock and no Command Prompt window shows', () => {
  const icon = ICON();
  assert.match(icon, /icon/);
  assert.match(icon, /by the clock/);
  assert.match(icon, /no Command Prompt window/);
  assert.match(README_ICON(), /icon by the clock/);
  assert.match(README_ICON(), /not a Command Prompt window/);
});

test('each colour row names the tray\'s colour for that state and the page\'s own words for it', () => {
  const colours = trayColours(), heads = pageHeads();
  const table = rows(ICON());
  assert.equal(table.length, 3, 'one row per colour');
  const label = {ready: 'Ready', working: 'Working', needsYou: 'Needs you'};
  for (const [key, state] of Object.entries(TRAY_STATES)) {
    const row = table.find(cells => cells[0] === colours[key]);
    assert.ok(row, 'a row for ' + colours[key]);
    assert.ok(row[1].startsWith(label[key] + ': "' + heads[state] + '"'), row[1]);
    assert.ok(row[2].length > 0, 'what to do for ' + colours[key]);
    const readme = README_ICON();
    assert.ok(readme.includes('**' + colours[key].toLowerCase() + '** '), 'README names ' + colours[key]);
    assert.ok(readme.includes('"' + heads[state] + '"'), 'README has the words ' + heads[state]);
  }
  // Red also covers the tray's own reasons: three failed reads, three quick stops.
  assert.match(TRAY, /pollFailures >= 3\) return NeedsYou/);
  assert.match(TRAY, /NeedsYouAfterQuickExits = 3;/);
  const red = table.find(cells => cells[0] === 'Red').join(' ');
  assert.match(red, /three times in a row/);
  assert.match(red, /three times within a minute/);
  assert.match(red, /\*\*Diagnose\*\*/);
});

test('the menu table lists exactly the tray\'s menu items, in its order, and the double-click', () => {
  const items = [...TRAY.matchAll(/menu\.Items\.Add\("([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(items, ['Open Game Day', 'Diagnose', 'Restart', 'Quit']);
  const menu = rows(ICON().slice(ICON().indexOf('| Menu item')));
  assert.deepEqual(menu.map(cells => cells[0]), items.map(item => '**' + item + '**'));
  const readme = README_ICON();
  for (const item of items) assert.ok(readme.includes('**' + item + '**'), 'README names ' + item);
  // What each does, as the code does it.
  assert.match(TRAY, /notify\.DoubleClick \+= delegate \{ Open\(""\); \};/);
  assert.match(menu[0][1], /double-click/);
  assert.match(TRAY, /"Diagnose", null, delegate \{ Open\("#diagnostics-section"\); \}/);
  assert.match(menu[1][1], /Diagnostics/);
  // Restart never asks (only Quit does): the documents must not promise a question.
  const restart = TRAY.match(/private void Restart\(\)\s*\{([^}]*)\}/)[1];
  assert.doesNotMatch(restart, /Ask/);
  assert.match(menu[2][1], /does not ask, even during a game/);
  assert.match(readme, /\*\*Restart\*\* \([^)]*without asking, even during a game\)/);
  assert.match(TRAY, /"Quit", null, delegate \{ AskQuit\(\); \}/);
  assert.match(menu[3][1], /During a game it asks first/);
  assert.match(readme, /\*\*Quit\*\* \(asks first during a game\)/);
});

test('the watcher\'s waits are the tray\'s own', () => {
  const ms = TRAY.match(/int\[\] Delays = new int\[\] \{([^}]*)\}/)[1].split(',').map(n => Number(n.trim()) / 1000);
  assert.deepEqual(ms, [1, 2, 5, 10, 30, 60]);
  const words = ms.slice(0, -1).join(', ') + ', then ' + ms.at(-1) + ' seconds';
  assert.ok(ICON().includes(words), 'checklist: ' + words);
  assert.ok(README_ICON().includes(words), 'README: ' + words);
});

test('both documents say where the log is, by the log module\'s own names', () => {
  const log = 'app\\' + LOG_FOLDER + '\\' + LOG_NAME, old = 'app\\' + LOG_FOLDER + '\\' + OLD_NAME;
  for (const [name, text] of [['checklist', ICON()], ['README', README_ICON()]]) {
    assert.ok(text.includes('`' + log + '`'), name + ' names ' + log);
    assert.ok(text.includes('`' + old + '`'), name + ' names ' + old);
    assert.match(text, /never a name, address or path/);
  }
  assert.match(ICON(), /`extraIn` `appLog`/);
});
