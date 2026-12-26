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
const {LOG_FOLDER, LOG_NAME, OLD_NAME, MAX_BYTES, MAX_FIELDS, formatEntry} = require('../scripts/lib/app-log.cjs');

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
  const source = read('static/js/piraiders-words.js');
  const match = source.match(/const TRAY_HEAD = (\{[^}]*\});/);
  assert.ok(match, 'the page words have TRAY_HEAD');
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
  assert.deepEqual(items, ['Open Game Day', 'Diagnose', 'Update now', 'Restart', 'Quit']);
  const menu = rows(ICON().slice(ICON().indexOf('| Menu item')));
  assert.deepEqual(menu.map(cells => cells[0]), items.map(item => '**' + item + '**'));
  const readme = README_ICON();
  for (const item of items) assert.ok(readme.includes('**' + item + '**'), 'README names ' + item);
  // What each does, as the code does it.
  assert.match(TRAY, /notify\.DoubleClick \+= delegate \{ Open\(""\); \};/);
  assert.match(menu[0][1], /double-click/);
  assert.match(TRAY, /"Diagnose", null, delegate \{ Open\("#diagnostics-section"\); \}/);
  assert.match(menu[1][1], /Health/);
  // Restart never asks (only Quit does): the documents must not promise a question.
  const restart = TRAY.match(/private void Restart\(\)\s*\{([^}]*)\}/)[1];
  assert.doesNotMatch(restart, /Ask/);
  assert.match(TRAY, /"Update now", null, delegate \{ UpdateNow\(false\); \}/);
  assert.match(menu[2][1], /it asks first/);
  assert.match(readme, /\*\*Update now\*\* \([^)]*asks first when a game starts within 2 hours, never while a game is on/);
  assert.match(menu[3][1], /does not ask, even during a game/);
  assert.match(readme, /\*\*Restart\*\* \([^)]*without asking, even during a game\)/);
  assert.match(TRAY, /"Quit", null, delegate \{ AskQuit\(\); \}/);
  assert.match(menu[4][1], /During a game it asks first/);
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

// Review of PR #257: each "What to do" cell, the watcher's "never gives up",
// the log's size and fields and the Quit row's step are tied to the code too.
const WHAT_TO_DO = {
  Green: 'Nothing. A game waiting for the Scheduler is still green: Game Day lists it.',
  Amber: 'Wait; it turns green or red by itself.',
  Red: 'Right-click the icon, choose **Diagnose** and read its first line: it says what is wrong and what to do. ' +
    'Diagnose opens Game Day only once the application is running; while it keeps stopping no page opens: ' +
    'run `Diagnose-PiRaiders.cmd` in the extracted folder instead (step 5), which works with the application closed.',
};
const MENU_DOES = {
  'Open Game Day': 'Opens Game Day in the default browser (a double-click on the icon does the same).',
  Diagnose: 'Opens the **Health** page, once the application is running.',
  Restart: 'Closes the application and starts it again; the icon stays. It does not ask, even during a game: ' +
    'what plays stops while it restarts, so use it off air or when Diagnose says to.',
  Quit: 'Closes PiRaiders and the icon goes away. During a game it asks first (step 9).',
  'Update now': 'Installs a new version the Scheduler sent, now, in Fast or Safe mode. If a game starts within 2 hours it asks first ' +
    '("A game starts within 2 hours. Update PiRaiders now anyway?"); while a game is on it does not update. Game Day\'s **Update now** does the same.',
};

test('each colour row says exactly what to do, and the Red row\'s Diagnose is as the tray opens it', () => {
  const table = rows(ICON());
  for (const [colour, words] of Object.entries(WHAT_TO_DO)) {
    const row = table.find(cells => cells[0] === colour);
    assert.equal(row[2], words, 'what to do for ' + colour);
  }
  // The tray opens a page only while the app runs; otherwise it waits for a start that may never come.
  const open = TRAY.match(/private void Open\(string fragment\)\s*\{([\s\S]*?)\n    \}/)[1];
  assert.match(open, /if \(current != null && current\.Url != null && !stopping\) \{ Launch\(current\.Url \+ fragment\); return; \}/);
  assert.match(open, /openWhenReady = true;/);
  // The alternative exists, and step 5 says it works with the application closed.
  assert.ok(fs.existsSync(path.join(repo, 'packaging/windows/Diagnose-PiRaiders.cmd')));
  assert.match(section(CHECKLIST, '## 5. Run Diagnose'), /`Diagnose-PiRaiders\.cmd`[^\n]*works with the application open or closed/);
  const readme = README_ICON();
  assert.match(readme, /\*\*Diagnose\*\* \(the Health page, once the application is running\)/);
  assert.match(readme, /while it keeps stopping no page opens: run `Diagnose-PiRaiders\.cmd` instead/);
  assert.doesNotMatch(readme, /choose \*\*Diagnose\*\* and read its first line\. /);
});

test('each menu row says exactly what the item does, and the Quit row\'s step is the step that asks', () => {
  const menu = rows(ICON().slice(ICON().indexOf('| Menu item')));
  for (const [item, words] of Object.entries(MENU_DOES)) {
    const row = menu.find(cells => cells[0] === '**' + item + '**');
    assert.equal(row[1], words, 'what ' + item + ' does');
  }
  const step9 = section(CHECKLIST, '## 9. Close');
  assert.match(step9, /choose \*\*Quit\*\*/);
  assert.match(TRAY, /QuitQuestion = "A game is on\. Quit PiRaiders anyway\?";/);
  assert.ok(step9.includes('"A game is on. Quit PiRaiders anyway?"'), 'step 9 has the question');
  const question = TRAY.match(/UpdateQuestion = "([^"]+)";/)[1];
  assert.ok(MENU_DOES['Update now'].includes('"' + question + '"'), 'the Update now row has the tray\'s question');
  // It asks only while a game is on: the documents must not say it always asks.
  assert.match(TRAY, /if \(gameOn\)\s*\{\s*asking = true;/);
});

test('the watcher never gives up, as both documents say', () => {
  const ended = TRAY.match(/private void Ended\(Generation g\)\s*\{([\s\S]*?)\n    \}/)[1];
  const returns = [...ended.matchAll(/[^\n;]*return;/g)].map(m => m[0].trim());
  assert.deepEqual(returns, ['if (g.Stopping || g != current) return;', 'if (quitting) return;'], 'no limit ends the restarts');
  assert.match(ended, /Math\.Min\(quickExits, Delays\.Length - 1\) \+ 1/, 'the last wait repeats');
  assert.match(ended, /restartTimer\.Start\(\);\s*$/);
  // A start that never answered counts towards red, however long the app waited for it.
  assert.match(ended, /bool quick = g\.Url == null \|\| g\.Ran\.ElapsedMilliseconds < RanLongEnoughMs;/);
  assert.match(ICON(), /then 60 seconds\); it never gives up\./);
  assert.match(README_ICON(), /then 60 seconds; it never gives up\./);
});

test('the log\'s size and fields are app-log.cjs\'s own', () => {
  const mb = 2 * MAX_BYTES / (1024 * 1024);
  assert.equal(mb, 2, 'two files of 1 MiB');
  const fields = ['zero', 'one', 'two', 'three', 'four', 'five'][MAX_FIELDS];
  // A fifth field, or one that is not a number, true/false or a fixed word, is left out and counted.
  assert.equal(formatEntry('APP_STARTED', {a: 1, b: true, c: 'ready', d: 2, e: 3, f: 'C:/x'}), 'APP_STARTED a=1 b=true c=ready d=2 dropped=2');
  for (const [name, text] of [['checklist', ICON()], ['README', README_ICON()]]) {
    assert.ok(text.includes('at most about ' + mb + ' MB'), name + ': at most about ' + mb + ' MB');
    assert.ok(text.includes('a time, a fixed code and at most ' + fields + ' fields'), name + ': ' + fields + ' fields');
    assert.ok(text.includes('a whole number, true or false, or a fixed word'), name + ': the field values');
    assert.ok(text.includes('then a count of any field it left out'), name + ': the dropped count');
    assert.doesNotMatch(text, /a fixed code only/);
  }
});
