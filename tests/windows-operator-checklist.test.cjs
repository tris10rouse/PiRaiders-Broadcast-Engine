'use strict';
// 5f-2: the Windows ZIP carries OPERATOR-CHECKLIST.md at its root. Every code
// the checklist names is one the setup, diagnose or launch command can print;
// every code those commands print on a refusal has a first thing to do in it;
// every Game Day page control it names exists on the page. Linux checks only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const bundle = require('../scripts/lib/windows-bundle.cjs');

const repo = path.resolve(__dirname, '..');
const SOURCE = 'packaging/windows/OPERATOR-CHECKLIST.md';
const read = relative => fs.readFileSync(path.join(repo, relative), 'utf8');
const literals = (relative, pattern = /'([A-Z][A-Z0-9_]{3,})'/g) => new Set([...read(relative).matchAll(pattern)].map(m => m[1]));
const union = (...sets) => new Set(sets.flatMap(set => [...set]));

// What each command prints: the command file, the library it answers from and
// the store codes the setup step forwards as they are.
const SETUP_FILES = ['scripts/piraiders-setup.cjs', 'scripts/lib/exchange-setup.cjs', 'scripts/lib/machine-file-setup.cjs', 'scripts/lib/courier-section-setup.cjs', 'scripts/lib/reports-section-setup.cjs', 'scripts/lib/graphics-check.cjs', 'scripts/lib/vc-runtime.cjs', 'scripts/lib/autostart.cjs'];
const DIAGNOSE_FILES = ['scripts/piraiders-diagnose.cjs', 'scripts/lib/game-day-diagnose.cjs', 'scripts/lib/graphics-check.cjs', 'scripts/lib/vc-runtime.cjs', 'scripts/lib/autostart.cjs'];
const LAUNCH_FILES = ['scripts/piraiders-app.cjs'];
const VERIFY_FILES = ['scripts/piraiders-verify-bundle.cjs'];
// Q-033: the bench test's console words (PASS, FAIL, its step names) in the quick test.
const BENCH_FILES = ['scripts/piraiders-bench-test.cjs', 'scripts/lib/bench-test.cjs'];
// Q-098: the load codes Diagnose prints from the running app, with their reasons.
const LOADING_FILES = ['scripts/lib/game-day-loading.cjs'];
// The logo codes Diagnose prints from the running app: the courier module's and its job states.
const LOGO_FILES = ['scripts/lib/courier-module.cjs', 'vendor/courier/core/jobs.js'];
const FORWARDED_FILES = ['scripts/lib/game-day-catalog.cjs', 'scripts/lib/exchange-journal.cjs',
  'scripts/lib/exchange-approval-store.cjs', 'scripts/lib/exchange-source-service.cjs'];
// The launcher's codes that reach its console (main's catch, a fault or a
// failed close). The others in that file are mapped to APP_STARTUP_TIMEOUT
// before they are printed, or are never printed (SPX_PROCESS_FAULT,
// BROWSER_OPEN_FAILED: browserOpened false instead).
const LAUNCH_PRINTED = ['APP_OPTIONS_INVALID', 'APP_CONFIG_INVALID', 'APP_HOST_MISSING', 'WINDOWS_REQUIRED', 'APP_PORT_BUSY',
  'APP_PORT_UNAVAILABLE', 'APP_PROCESS_FAILED', 'APP_IDENTITY_STALE', 'APP_STARTUP_TIMEOUT', 'APP_CLOSED', 'APP_START_FAILED', 'APP_CLOSE_FAILED'];
// Store codes setup forwards that an operator can meet (EXCHANGE_SETUP.md).
const SETUP_FORWARDED = ['MACHINE_CONFIG_INVALID', 'JOURNAL_INVALID', 'APPROVAL_INVALID', 'APPROVAL_CONFLICT', 'OFFLINE_PIN_CACHE_TOO_LARGE'];

function checklist() { return read(SOURCE); }
function named(text) { return new Set([...text.matchAll(/`([A-Z][A-Z0-9_]{3,})`/g)].map(m => m[1])); }

test('the bundle packages the operator checklist at the ZIP root from a tracked file', () => {
  const map = new Map(bundle.TEMPLATES);
  assert.equal(map.get(SOURCE), 'OPERATOR-CHECKLIST.md');
  const tracked = execFileSync('git', ['ls-files', '--', SOURCE], { cwd: repo, encoding: 'utf8' }).trim();
  assert.equal(tracked, SOURCE, 'the checklist is tracked (the build refuses untracked templates)');
});

// Codes of the bench before Q-127 (approve, prepare, activate), named only in the record of a run with that build.
const RETIRED_BENCH_CODES = ['BUTTON_ACTIVE_RENDERER_READY'];
test('every code the checklist names is one the commands can print', () => {
  const printable = union(...[...SETUP_FILES, ...DIAGNOSE_FILES, ...LAUNCH_FILES, ...VERIFY_FILES, ...BENCH_FILES, ...FORWARDED_FILES, ...LOADING_FILES, ...LOGO_FILES].map(file => literals(file)),
    // Setup's firewall lines start with their code.
    literals('scripts/lib/windows-firewall.cjs', /'(FIREWALL_[A-Z_]+): /g));
  const codes = named(checklist());
  assert.ok(codes.size >= 20, 'the checklist names the commands\' codes');
  // Q-127: a code an earlier build printed stays only in the dated record of
  // the owner's run with that build (Q-078); the bench no longer prints it.
  const RECORD = /One owner bench run on the stadium PC \(reported 2026-12-03, demo data\)/;
  for (const code of RETIRED_BENCH_CODES) {
    assert.ok(!printable.has(code), code + ' is printed again: take it off the retired list');
    for (const line of checklist().split(/\r?\n/).filter(l => l.includes('`' + code + '`')))
      assert.match(line, RECORD, code + ' appears outside the dated record');
    codes.delete(code);
  }
  for (const code of codes) assert.ok(printable.has(code), code + ' is not printed by any command');
});

test('every refusal code of setup, diagnose and launch has its own line in the checklist', () => {
  const codes = named(checklist());
  const setup = union(...SETUP_FILES.map(file => literals(file, /'(SETUP_[A-Z0-9_]+)'/g)));
  const diagnose = union(...DIAGNOSE_FILES.map(file => literals(file, /'((?:APP|DIAGNOSE|SOURCE|APPROVAL|CATALOG|STATE)_[A-Z0-9_]+)'/g)));
  const launch = literals(LAUNCH_FILES[0]);
  assert.ok(setup.size >= 10 && diagnose.size >= 10, 'codes found in the command sources');
  // 'SETUP_FEED_' is the prefix of SETUP_FEED_<reader code>, named as such.
  assert.ok(setup.delete('SETUP_FEED_'), 'the feed prefix is in the setup step');
  assert.match(checklist(), /`SETUP_FEED_…`/);
  // Q-013: every code the verify command prints, success included.
  const verify = union(...VERIFY_FILES.map(file => literals(file, /'((?:BUNDLE|MANIFEST|VERIFY)_[A-Z0-9_]+)'/g)));
  assert.deepEqual([...verify].sort(), ['BUNDLE_DIFFERS', 'BUNDLE_VERIFIED', 'MANIFEST_INVALID', 'VERIFY_FAILED', 'VERIFY_USAGE']);
  for (const code of [...setup, ...diagnose, ...verify, ...SETUP_FORWARDED]) assert.ok(codes.has(code), code + ' missing from the checklist');
  for (const code of LAUNCH_PRINTED) {
    assert.ok(launch.has(code), code + ' is printed by the launcher');
    assert.ok(codes.has(code), code + ' missing from the checklist');
  }
  // A code's line says what to do: every table row with a code has a non-empty action.
  for (const line of checklist().split(/\r?\n/).filter(l => /^\|\s*`[A-Z]/.test(l))) {
    const cells = line.split('|').map(c => c.trim()).filter(Boolean);
    assert.ok(cells.length >= 2 && cells[cells.length - 1].length > 10, 'no action on: ' + line);
  }
});

// Q-059: start at sign-in: its step after Setup, the question, how to turn it
// off, and a row for each code Setup can print on the console.
test('Q-059: step 4a says how start at sign-in is turned on and off, with a row for each code', () => {
  const autostart = require('../scripts/lib/autostart.cjs');
  const step = checklist().split('## 4a. Start at sign-in (optional)')[1].split('## 5.')[0];
  assert.ok(step.includes('**' + autostart.PROMPT.trim() + '**'), 'the question as Setup asks it');
  assert.match(step, /Task Manager › Startup apps/);
  for (const words of ['`Setup-PiRaiders.cmd --autostart on`', '`Setup-PiRaiders.cmd --autostart off`', 'within 5 minutes', '`APP_PORT_BUSY`', 'manual check'])
    assert.ok(step.includes(words), words);
  for (const state of autostart.STATES) assert.ok(step.includes('`' + state + '`'), state);
  for (const change of autostart.CHANGES) assert.ok(step.includes('`' + change + '`'), change);
  const rows = step.split(/\r?\n/).filter(line => /^\|\s*`AUTOSTART_/.test(line)).map(line => line.match(/`([A-Z_]+)`/)[1]);
  assert.deepEqual(rows, [...autostart.CODES]);
  for (const line of [autostart.FAILED_LINE, autostart.UNAVAILABLE_LINE]) assert.ok(autostart.CODES.includes(line.split(':')[0]), line);
});

// Q-027: every VC++ runtime code Setup can print has its own line in step 4.
test('every VC++ runtime code has its own line in step 4, with the question and the manual gate', () => {
  const vc = require('../scripts/lib/vc-runtime.cjs');
  const step4 = checklist().split('## 4. Run Setup')[1].split('## 5.')[0];
  const rows = step4.split(/\r?\n/).filter(l => /^\|\s*`VCRUNTIME_/.test(l)).map(l => l.match(/`([A-Z_]+)`/)[1]);
  const codes = [...vc.CHECK_CODES, ...vc.INSTALL_CODES].filter(c => c !== 'VCRUNTIME_PRESENT' && c !== 'VCRUNTIME_OLD');
  for (const code of codes) assert.ok(rows.includes(code), code + ' has no row in step 4');
  for (const code of vc.CHECK_CODES) assert.match(step4, new RegExp('`' + code + '`'));
  for (const word of ['not-needed', 'not-checked', 'declined', 'not-asked', 'not-bundled']) {
    assert.ok(read('scripts/lib/vc-runtime.cjs').includes("'" + word + "'"), word);
    assert.match(step4, new RegExp('`' + word + '`'));
  }
  assert.ok(step4.includes(vc.PROMPT.trim()), 'the question as Setup asks it');
  assert.match(step4, /A published build does not include Microsoft's installer: there Setup asks nothing, runs nothing/, 'Q-114');
  assert.match(step4, /not tested\*\* \(a manual check on a clean PC\)/);
  assert.match(checklist().split('## 5. Run Diagnose')[1], /Diagnose never asks and never installs/);
});

test('the success words it names are the ones the commands print', () => {
  const text = checklist();
  assert.match(read('scripts/piraiders-app.cjs'), /event:'controller-available'/);
  assert.match(text, /`controller-available`/);
  assert.match(read('scripts/lib/exchange-setup.cjs'), /\{ok:true,step:'done',code:null,done\}/);
  assert.match(text, /`\{"ok":true,"step":"done"`/);
  for (const word of ['initialized', 'present', 'bound']) assert.match(text, new RegExp('`' + word + '`'));
  for (const word of ['pinned', 'unchanged', 'notPrepared', 'ineligible']) {
    assert.match(read('scripts/lib/exchange-setup.cjs') + read('docs/design/EXCHANGE_SETUP.md'), new RegExp(word));
    assert.match(text, new RegExp('`' + word + '`'));
  }
  const diagnose = read('scripts/lib/game-day-diagnose.cjs');
  for (const word of ['reachable', 'readable', 'not-running', 'not-used']) {
    assert.ok(diagnose.includes("'" + word + "'"), word);
    assert.match(text, new RegExp('`' + word + '`'));
  }
});

// Q-098 (Q-085 part 5): Diagnose's `loading` and every reason a load can fail
// with, each with its codes and a first thing to do; the page words the same
// reasons; nothing in the Game Day steps asks to approve or prepare.
test('Q-098: step 5 explains loading with a row per reason; the page words each reason; step 7 asks for no approval', () => {
  const {loadReason, GAME_DAY_LOAD_REASONS} = require('../scripts/lib/game-day-loading.cjs');
  const step5 = checklist().split('## 5. Run Diagnose')[1].split('## 6.')[0];
  for (const word of ['"loading"', '`read`', '`not-run`', '`couldNotLoad`', '`noMedia`', '`reason`', 'Diagnose never names a game', '`LOADING_NOT_REPORTED`'])
    assert.ok(step5.includes(word), word);
  assert.ok(read('scripts/lib/game-day-diagnose.cjs').includes("'LOADING_NOT_REPORTED'"), 'Diagnose prints LOADING_NOT_REPORTED');
  const rows = step5.split(/\r?\n/).filter(l => /^\|\s*`[a-z]/.test(l));
  assert.deepEqual(rows.map(l => l.match(/`([a-z-]+)`/)[1]), [...GAME_DAY_LOAD_REASONS], 'one row per reason, in order');
  for (const row of rows) {
    const [reason, codes, action] = row.split('|').map(c => c.trim()).filter(Boolean);
    for (const code of [...codes.matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map(m => m[1])) assert.equal(loadReason(code), reason.replace(/`/g, ''), code);
    assert.ok(action.length > 20, 'a first thing to do for ' + reason);
  }
  const script = read('static/js/piraiders-words.js');
  const words = script.split('const COULD_NOT_LOAD_WHY = {')[1].split('};')[0];
  const keys = [...words.matchAll(/^\s*'?([a-z-]+)'?:/gm)].map(m => m[1]);
  assert.deepEqual(keys, [...GAME_DAY_LOAD_REASONS], 'the page words every reason, and only those');
  assert.doesNotMatch(words, /\b(prepare|approve)\b/i);
  const step7 = checklist().split('## 7.')[1].split('## 8.')[0];
  assert.match(step7, /There is nothing to approve or prepare/);
  assert.match(step7, /Could not load \(why, in plain words;/);
  assert.doesNotMatch(checklist(), /board buttons|approved button|prepare it online/i, 'his words: media, nothing to approve or prepare');
  const readme = read('packaging/windows/README-WINDOWS.md');
  assert.match(readme, /`loading`: what this PC loaded by itself/);
  assert.match(readme, /there is nothing to approve on Game Day/);
  assert.doesNotMatch(readme, /pins prepared buttons/);
});

test('the steps come in the evaluation order', () => {
  const headings = checklist().split(/\r?\n/).filter(line => /^## \d+\. /.test(line));
  const order = ['Check the download', 'Choose local or source mode', 'Write the machine file', 'Run Setup', 'Run Diagnose',
    'Launch', 'Check the games and play one on Game Day', 'Stop', 'Close', 'Pin offline', 'Cached start'];
  assert.equal(headings.length, order.length, headings.join('\n'));
  headings.forEach((heading, index) => assert.ok(heading.startsWith('## ' + (index + 1) + '. ' + order[index]), heading));
});

test('every Game Day control it names is on the page', () => {
  const page = ['views/view-game-day.handlebars', 'views/view-library.handlebars', 'views/view-health.handlebars', 'views/view-settings.handlebars', 'views/partials/piraiders-tabs.handlebars'].map(read).join('\n');
  const script = ['game-day', 'library', 'health', 'settings'].map(name => read('static/js/piraiders-' + name + '.js')).join('\n');
  const controls = [...checklist().matchAll(/\[([^\]\n]+)\](?!\()/g)].map(m => m[1]);
  const made = new Set([...script.matchAll(/make\('button', '[^']*', '([^']+)'\)/g)].map(m => m[1]));
  assert.ok(controls.length >= 8, 'names the page controls');
  for (const control of controls) {
    const label = control.replace(/&/g, '&amp;');
    // A label is a button's whole text, or one branch of a mode switch in it, or
    // (Q-126) the whole text the page script gives a button it makes per media.
    assert.ok(page.includes('>' + label + '<') || page.includes('}}' + label + '{{') || script.includes(".textContent = '" + control + "'") || made.has(control), control + ' is not on the page');
  }
});

test('it says plainly what is not shown, and holds no private data', () => {
  const text = checklist();
  for (const gap of [/stadium PC/, /Windows 10/, /display/, /NDI over a network/, /Drive/, /on air/i]) assert.match(text, gap);
  assert.doesNotMatch(text, /\b(?:\d{1,3}\.){3}\d{1,3}\b(?<!127\.0\.0\.1)/);
  assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  assert.doesNotMatch(text, /(drive|docs|sheets)\.google\.com|https?:\/\//i);
  assert.doesNotMatch(text, /[A-Za-z]:\\Users\\|\\\\[A-Za-z0-9]/);
});

test('README-WINDOWS.md points to the checklist and no longer calls setup, diagnostics or the checklist missing', () => {
  const readme = read('packaging/windows/README-WINDOWS.md');
  assert.match(readme, /OPERATOR-CHECKLIST\.md/);
  assert.doesNotMatch(readme, /operator checklist remain/i);
  assert.doesNotMatch(readme, /diagnostics\/preflight\/soak/i);
  assert.doesNotMatch(readme, /exchange importer, diagnostics/i);
});

// Review round (5f-2): what the entries and Diagnose really print.
test('the entries\' own refusals are their sentences, not codes, and Diagnose states are not refusals', () => {
  const text = checklist();
  for (const name of ['Setup-PiRaiders.cmd', 'Diagnose-PiRaiders.cmd', 'Launch-PiRaiders.cmd']) {
    const entry = read('packaging/windows/' + name);
    // Each of an entry's refusals before Node runs prints a sentence and exits 2.
    assert.match(entry, /echo Application configuration is missing\. Read README-WINDOWS\.md before starting\./);
    assert.match(entry, /echo Bundled Node runtime is missing\./);
    assert.match(entry, /set "PIRAIDERS_BUNDLE_EXIT=2"\r?\n  goto piraiders_end/);
  }
  assert.match(text, /Application configuration is missing/);
  assert.match(text, /Bundled Node runtime is missing/);
  // SETUP_USAGE and DIAGNOSE_USAGE come only from the scripts run directly.
  for (const usage of ['SETUP_USAGE', 'DIAGNOSE_USAGE']) {
    const line = text.split(/\r?\n/).find(l => l.startsWith('| `' + usage + '`'));
    assert.ok(line && /directly/.test(line), usage + ' row says it comes only from the script run directly');
  }
  // Diagnose answers ok:true, exit 0, with a state's code; only these two refuse.
  const diagnose = read('scripts/piraiders-diagnose.cjs');
  assert.match(diagnose, /exitCode:answer\.ok\?0:1/);
  assert.match(read('scripts/lib/game-day-diagnose.cjs'), /return Object\.freeze\(\{ok:true,scope:'game-day-diagnostics-command'/);
  assert.match(text, /state codes inside an exit-0 line/);
  // Diagnose sends no credential, so a browser sign-in cannot clear APP_AUTH_REQUIRED.
  assert.doesNotMatch(read('scripts/lib/game-day-diagnose.cjs'), /[Cc]ookie|[Aa]uthorization/);
  const auth = text.split(/\r?\n/).find(l => l.startsWith('| `APP_AUTH_REQUIRED`'));
  assert.ok(auth && /cannot sign in/.test(auth) && /Health/.test(auth), auth);
});

// 5f-4: the ZIP's own documents say what the evaluation build is and is not,
// and the Windows job prints the ZIP's SHA-256 so the record can quote it.
function section(text, heading) {
  const start = text.search(new RegExp('^#+ ' + heading + '\\s*$', 'm'));
  assert.ok(start >= 0, 'missing section: ' + heading);
  const rest = text.slice(start).split(/\r?\n/);
  const end = rest.findIndex((line, i) => i > 0 && /^#+ /.test(line));
  return rest.slice(0, end < 0 ? undefined : end).join('\n');
}

test('README-WINDOWS.md and the checklist say what the evaluation build is and is not', () => {
  for (const relative of ['packaging/windows/README-WINDOWS.md', SOURCE]) {
    const part = section(read(relative), 'Evaluation build');
    // What it is: one master commit, every check green, recorded outside the ZIP.
    assert.match(part, /master commit/, relative);
    assert.match(part, /every check/, relative);
    assert.match(part, /docs\/operations\/EVALUATION_BUILD\.md/, relative);
    assert.match(part, /SHA-256/, relative);
    // What it is not.
    for (const not of [/not signed/, /not a release/, /not deployed/, /stadium PC/, /display/, /on air/])
      assert.match(part, not, relative + ' ' + not);
    assert.doesNotMatch(part, /https?:\/\/|\b[0-9a-f]{40}\b/, relative);
  }
});

test('README-WINDOWS.md no longer calls the extracted ZIP\'s setup and diagnose run a later part', () => {
  const readme = read('packaging/windows/README-WINDOWS.md');
  assert.doesNotMatch(readme, /until then they are tested on Linux only/);
  assert.doesNotMatch(readme, /setup and diagnostics run from the extracted ZIP on Windows \(part 5f-3\)/);
});

test('the Windows job prints the ZIP\'s SHA-256 sidecar after the ZIP is built and before it is uploaded', () => {
  const ci = read('.github/workflows/ci.yml');
  const build = ci.indexOf('run: npm run package:windows');
  const print = ci.search(/run: Get-Content -LiteralPath build\/windows\/PiRaiders-Development-win-x64\.zip\.sha256/);
  const upload = ci.indexOf('name: piraiders-windows-development');
  assert.ok(build > 0 && print > build && upload > print, JSON.stringify({ build, print, upload }));
  const step = ci.slice(ci.lastIndexOf('- name:', print), print);
  assert.match(step, /if: runner\.os == 'Windows'/);
});

// Q-015: the opening paragraph, the "Extract and configure" lead and the
// evidence paragraph agree with the "Evaluation build" section.
test('README-WINDOWS.md opening, extract lead and evidence paragraph match the evaluation build', () => {
  const readme = read('packaging/windows/README-WINDOWS.md');
  // Q-033: the quick test comes first; the opening paragraph follows it.
  const opening = readme.split(/\r?\n\r?\n/).find(part => part.startsWith('This unsigned development artifact'));
  assert.ok(opening, 'opening paragraph');
  const extract = section(readme, 'Extract and configure a disposable workstation').split(/\r?\n\r?\n/)[1];
  const evidence = section(readme, 'Compatibility and automated evidence');
  for (const [name, part] of [['opening', opening], ['extract', extract]]) {
    assert.match(part, /evaluation build/i, name);
    assert.match(part, /disposable,? nonproduction Windows x64 PC/, name);
  }
  // Opening: what it is not, and the stadium warning until the owner's off-air test.
  for (const not of [/not signed/, /not a release/, /not deployed/, /carries pinned CasparCG Server, Mesa's x64 OpenGL files and the NDI runtime DLL/, /THIRD-PARTY-NOTICES\.md/,
    /the evaluation build recorded since Q-022 carries them/, /the app starts that bundled Caspar by default/, /nothing else to install/, /Microsoft's VC\+\+ runtime installer Caspar needs \(`runtime\/vcredist\/VC_redist\.x64\.exe`, unchanged\)/, /Setup asks "Install the Microsoft Visual C\+\+ Runtime now\? \(Y\/N\)" and runs the installer only on Y/, /untested on a PC without the runtime/,
    /Do not install on stadium equipment/, /owner approves an off-air test/])
    assert.match(opening, not, 'opening ' + not);
  // Extracted-app output is CI evidence from the named hosted-Windows check.
  for (const part of [opening, evidence]) assert.match(part, /actual-extracted-full-app-private-ndi/);
  assert.match(evidence, /hosted Windows/);
  // The old wording is gone everywhere.
  for (const old of [/not the first user-testable release/, /output from this extracted artifact .* remain unverified/,
    /No manual testing is requested from the project owner until/, /extracted full application, reproducible legal/, /does not yet configure CI.s explicit software-Mesa/,
    /Do not describe this ZIP as a user-testable build/, /Setup does not run that installer yet/, /CasparCG, Mesa and NDI binaries are not included/, /app does not start them yet/, /the app does not use them yet/, /Caspar\/Mesa\/NDI binaries are not bundled here/, /separately prepare verified\/legal CasparCG\/Mesa\/NDI components/, /Actual output from the extracted application still requires/,
    /recorded evaluation build predates them/, /Not shown by any test yet: the bundled Caspar starting from the extracted ZIP/])
    assert.doesNotMatch(readme, old, String(old));
});

// Q-020: the documents point at the bundled components and keep the stadium
// warning with CasparCG's AMCP listener on every interface.
test('Q-020: examples, README and checklist point at the bundled CasparCG, Mesa and NDI runtime', () => {
  for (const file of ['packaging/windows/piraiders-app.example.json', 'packaging/windows/piraiders-app.source.example.json']) {
    const value = JSON.parse(read(file));
    assert.equal(Object.hasOwn(value, 'caspar'), false, file + ' names no Caspar: the bundle is used');
    assert.equal(Object.hasOwn(value.output, 'runtimeDirectory'), false, file + ' names no NDI folder');
    assert.doesNotMatch(read(file), /PiRaiders-Components|Processing\.NDI/);
  }
  const readme = read('packaging/windows/README-WINDOWS.md'), bundled = section(readme, 'Bundled CasparCG, renderer and NDI \\(Q-020\\)');
  for (const words of [/runtime\\caspar\\casparcg\.exe/, /runtime-software\\caspar\\/, /runtime\\ndi\\Processing\.NDI\.Lib\.x64\.dll/, /https:\/\/ndi\.video/,
    /NDI® is a registered trademark of Vizrt NDI AB/, /`renderer: gpu` or `software`/, /MESA_RUNTIME_MISSING/, /AMCP control port listens on every network interface/,
    /do not install it on stadium equipment without the owner's approval and an off-air test/, /gpu` path on a PC with a graphics card/])
    assert.match(bundled, words, String(words));
  const list = checklist();
  assert.match(list, /Leave out a `caspar` block and the NDI `runtimeDirectory`/);
  assert.match(list, /Nothing else needs to be installed/);
  assert.doesNotMatch(list, /not yet used to start CasparCG/);
});

// Q-036: the owner's operator run (2026-11-29) found the recorded evaluation
// build (Q-022) predates Test-PiRaiders.cmd. Both quick-test sections say which
// recorded build carries it.
test('Q-036: both quick-test sections say the evaluation build recorded since Q-036 carries Test-PiRaiders.cmd', () => {
  const readme = read('packaging/windows/README-WINDOWS.md');
  const quick = [
    ['README-WINDOWS.md', readme.split(/\r?\n\r?\n/).find(part => part.startsWith('Quick test:'))],
    [SOURCE, section(checklist(), 'Quick test: run Test-PiRaiders.cmd')],
  ];
  for (const [name, part] of quick) {
    assert.ok(part, name + ' quick test');
    assert.match(part, /`Test-PiRaiders\.cmd` is in the evaluation build recorded since Q-036; the build recorded by Q-022 predates it/, name);
    assert.doesNotMatch(part, /https?:\/\/|\b[0-9a-f]{7,40}\b/, name);
  }
});

// Q-038: step 6 tells the operator to open the Game Day address exactly; a host
// name such as localhost is refused (the Host check stays), and what they see.
test('Q-038: step 6 says to open the Game Day address exactly and that localhost is refused', () => {
  const step = section(checklist(), '6\\. Launch');
  assert.match(step, /open the Game Day address exactly/i);
  assert.match(step, /`localhost` is refused/);
  assert.match(step, /numeric address `127\.0\.0\.1`, then the port .*then `\/game-day`/);
  assert.match(step, /Open Game Day at this address/);
  // Q-144: the icon starts PiRaiders with no console, so no address is printed.
  assert.match(section(checklist(), 'Game Day from your work PC \\(optional\\)'), /Open Game Day at this address/);
  assert.doesNotMatch(checklist(), /printed address|address Launch prints/i);
});

// #328: the icon runs PiRaiders with no console, so a code seen after a normal
// start or Quit sends the operator to the application's log, never to a console.
test('the not-running and close-failed codes point to the application log, not a console', () => {
  for (const code of ['APP_NOT_RUNNING', 'APP_CLOSE_FAILED']) {
    const row = checklist().split(/\r?\n/).find(line => line.startsWith('| `' + code + '` |'));
    assert.ok(row, code);
    assert.match(row, /`app\\logs\\piraiders-app\.log`/, code);
    assert.doesNotMatch(row, /console/i, code);
    assert.match(row, /step 6, The icon by the clock/, code + ': where the log is after an update');
  }
  // A fault is followed by the close it causes, so the log's last line is not the cause.
  assert.match(checklist(), /last code that is not `APP_CLOSING` or `APP_CLOSED`/);
  const { PREFIX } = require('../scripts/lib/engine-update-look.cjs');
  assert.ok(section(checklist(), 'The icon by the clock').includes('in its own folder beside this one: `' + PREFIX + 'A`, `' + PREFIX + 'B` or `' + PREFIX + 'C`'), 'the updated version\'s log folder');
  assert.doesNotMatch(checklist(), /software copy of CasparCG;[^)]*console output/);
  for (const file of ['docs/design/TRAY_STATE.md', 'docs/design/REMOTE_GAME_DAY.md']) {
    assert.doesNotMatch(read(file), /printed address|printed only on the launch console/, file);
    assert.match(read(file), /Settings › This PC[^\n]*\*\*Game Day from another computer\*\*/, file);
  }
});

// Q-037: the owner's bench run (2026-11-29) passed on the `gpu` renderer. The
// documents record it as one data point, never as "not tested" and never as
// more than one run: still a manual gate for the stadium PC, a soak and a receiver.
test('Q-037: README, checklist and design note record the one owner gpu bench run and keep the manual gate', () => {
  const RECORD = /one owner bench run on 2026-11-29 \(Windows 11, NVIDIA card, demo data\) passed on the `gpu` renderer/i;
  const GATE = /still a manual gate for the stadium PC, a soak and a receiver/;
  const parts = [
    ['README-WINDOWS.md', section(read('packaging/windows/README-WINDOWS.md'), 'Bundled CasparCG, renderer and NDI \\(Q-020\\)')],
    [SOURCE + ' step 4', section(checklist(), '4\\. Run Setup')],
    ['BUNDLED_RUNTIME.md', read('docs/design/BUNDLED_RUNTIME.md')],
  ];
  for (const [name, part] of parts) {
    assert.ok(part, name);
    assert.match(part, RECORD, name);
    assert.match(part, GATE, name);
    assert.doesNotMatch(part, /a PC with a graphics card is not tested|Not shown by any test yet: the `gpu` path|manual gate on a real PC with a graphics card, not tested/, name);
  }
  assert.doesNotMatch(read('packaging/windows/README-WINDOWS.md'), /The GPU renderer is a manual gate on a real PC\./);
});

// Q-068: the owner's request (2026-12-01) for a setup and install guide whose
// build opens at sign-in. The recorded build (Q-036) predates reports, remote
// Game Day and start at sign-in; both "Evaluation build" sections say which
// recorded build carries them.
test('Q-068: both evaluation build sections say the build recorded since Q-068 carries reports, remote Game Day and start at sign-in', () => {
  for (const relative of ['packaging/windows/README-WINDOWS.md', SOURCE]) {
    const part = section(read(relative), 'Evaluation build');
    assert.match(part, /The build recorded since Q-068 carries reports to the scheduler \(pairing\), remote Game Day and start at sign-in; the builds recorded before it \(Q-036 and earlier\) predate them\./, relative);
    assert.doesNotMatch(part, /https?:\/\/|\b[0-9a-f]{7,40}\b/, relative);
  }
});

// Q-078: the owner ran Test-PiRaiders.cmd on the stadium PC (reported
// 2026-12-03, demo data) and it passed all 13 steps. The documents record that
// one run, with codes and timings only, and keep every limit: not the display, on
// air, a soak or a receiver; the stadium warning stays.
test('Q-078: README, checklist and design note record the one owner bench run on the stadium PC and keep its limits', () => {
  const RECORD = /One owner bench run on the stadium PC \(reported 2026-12-03, demo data\) passed all 13 steps\./;
  const LIMITS = /Still not the display, on air, a soak or a receiver; "NDI sender running" is not "received"\./;
  const readme = read('packaging/windows/README-WINDOWS.md');
  const parts = [
    ['README-WINDOWS.md', readme.slice(0, readme.search(/^## /m))],
    [SOURCE + ' quick test', section(checklist(), 'Quick test: run Test-PiRaiders\\.cmd')],
    ['BUNDLED_RUNTIME.md', section(read('docs/design/BUNDLED_RUNTIME.md'), 'Extracted-ZIP proof from the bundle only \\(Q-021, fence 118\\)')],
  ];
  for (const [name, part] of parts) {
    assert.match(part, RECORD, name);
    assert.match(part, LIMITS, name);
    for (const words of [/`BUNDLE_VERIFIED` files=6540 extra=0/, /`SETUP_DONE`/, /`BUTTON_ACTIVE_RENDERER_READY` slides=3/,
      /`STOPPED_BLACK` 56 ms/, /15134 ms/, /renderer not in the summary/, /a build carrying `Test-PiRaiders\.cmd` \(Q-036 or later\)/])
      assert.match(part, words, name + ': ' + words);
    // Codes and timings only: no path, address or name of a person or PC in the record's line.
    const line = part.split(/\r?\n/).find(text => RECORD.test(text));
    assert.doesNotMatch(line, /\b\d{1,3}(?:\.\d{1,3}){3}\b|[A-Za-z]:\\|\\Users\\/, name);
  }
  // The flat "never tested on the stadium PC" lines now name the one bench run.
  assert.doesNotMatch(readme, /It was not tested on the stadium PC, Windows 10/);
  assert.doesNotMatch(checklist(), /It is not tested on the stadium PC\./);
  assert.doesNotMatch(checklist(), /Not shown by any test yet:\*\* the stadium PC, Windows 10/);
  // The stadium warnings stay.
  assert.match(readme, /\*\*Stadium warning: CasparCG's AMCP control port listens on every network interface\.\*\*/);
  assert.match(readme, /do not install it on stadium equipment without the owner's approval and an off-air test/);
});

test('Q-133: the checklist and the loading note name Send now, what waits on output, and that removals still wait', () => {
  const checklist = read(SOURCE), note = read('docs/design/GAME_DAY_LOADS_BY_ITSELF.md');
  for (const [name, text] of [['checklist', checklist], ['note', note]]) {
    assert.match(text, /\*\*Send now\*\*/, name + ' names Send now');
    assert.match(text, /MEDIA_ON_OUTPUT/, name + ': a new version of media on output waits');
  }
  assert.match(checklist, /nothing on output or cued is replaced, removed or reordered/);
  assert.match(checklist, /A removal still waits for the end of the game\./);
  assert.doesNotMatch(checklist.match(/During a game[^\n]*/)[0], /\b[Bb]oards?\b|\b[Bb]uttons?\b/, 'playback system and media, never board or button');
});

// Q-136: started from its icon, PiRaiders has no console, so the remote Game
// Day steps send the operator to this PC's own Settings page for the address,
// never to `Launch-PiRaiders.cmd --console`; Settings › This PC carries that section.
test('Q-136: the remote Game Day steps read the address on this PC\'s Settings page, not on a console', () => {
  const sections = [[SOURCE, '## Game Day from your work PC'], ['packaging/windows/README-WINDOWS.md', '## Game Day from another computer']];
  for (const [relative, heading] of sections) {
    const text = read(relative), start = text.indexOf(heading);
    assert.ok(start >= 0, relative);
    const next = text.indexOf('\n## ', start + 1), part = text.slice(start, next < 0 ? undefined : next);
    assert.doesNotMatch(part, /--console/, relative);
    assert.doesNotMatch(part, /printed address|seen only there/, relative);
    assert.match(part, /Settings › This PC[^\n]*\*\*Game Day from another computer\*\*[^\n]*`Remote Game Day: on a listed computer, open/, relative);
  }
  const view = read('views/view-settings.handlebars');
  assert.match(view, /<h3 id="remote-heading">Game Day from another computer<\/h3>/);
  assert.match(view, /\{\{#if remoteLine\}\}/);
});
