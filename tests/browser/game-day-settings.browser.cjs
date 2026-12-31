'use strict';
// Settings in a real browser: its sections, how the outputs turn on, Start NDI
// output now, this PC, logos and what is coming. Pairing has its own file
// (game-day-report-pairing), Update now is in game-day-source.
const nodeTest = require('node:test'), { before, after } = nodeTest;
const test = (name, fn) => nodeTest.test(name, { timeout: 90000 }, fn);
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { evidenceShot } = require('./evidence-shot.cjs');
const { scriptedPages, openPage, withRehearsal, game, output } = require('../fixtures/game-day-scripted.cjs');
const evidence = process.env.PIRAIDERS_UI_EVIDENCE_DIR ? path.resolve(process.env.PIRAIDERS_UI_EVIDENCE_DIR) : path.resolve(__dirname, '../../build/game-day-ui-browser');
let browser;
before(async () => { const executablePath = process.env.PIRAIDERS_BROWSER_EXECUTABLE; await fs.mkdir(evidence, { recursive: true }); browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ['--no-sandbox'] }); });
after(() => browser?.close());
async function open(t, hash = '', { width = 1440, height = 1000, prepare, ...options } = {}) {
  const pc = await scriptedPages(options), context = await browser.newContext({ viewport: { width, height } }), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await context.close(); await pc.close(); assert.deepEqual(errors, []); });
  prepare?.(pc.model); await openPage(page, pc.origin + '/game-day/settings' + hash, page.getByText('Connected to application', { exact: true }));
  return { page, model: pc.model };
}
const SECTIONS = ['NDI outputs', 'Switcher (RossTalk)', 'Weather delay', 'Logos', 'This PC', 'Updates', 'Advanced', 'About'];

test('every section opens by keyboard and by its own address, fits 1440 and 390 px, and shows no code, path or id', async t => {
  const { page } = await open(t, '', { prepare: model => { model.logos = { state: 'missing', code: 'LOGO_MISSING', missingCount: 1, missing: ['DEMO'] }; } });
  const nav = page.getByRole('navigation', { name: 'Settings sections' }); assert.deepEqual(await nav.getByRole('link').allTextContents(), SECTIONS);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of SECTIONS) {
      await nav.getByRole('link', { name, exact: true }).focus(); await page.keyboard.press('Enter');
      const heading = page.getByRole('heading', { level: 2, name, exact: true }); await heading.waitFor(); await page.waitForFunction(text => document.activeElement.textContent === text, name);
      assert.equal(await page.locator('.settings-body > section:visible').count(), 1, name); assert.equal(await nav.locator('[aria-current=true]').textContent(), name);
      const text = await page.locator('body').innerText(); assert.doesNotMatch(text, /\b[A-Z0-9]+_[A-Z0-9_]+\b|[A-Za-z]:\\|\b[a-f0-9]{12,}\b|EV-A|game-a|undefined|null/, name);
      const layout = await page.evaluate(() => ({ side: document.documentElement.scrollWidth - innerWidth, small: [...document.querySelectorAll('.settings-body section:not([hidden]) :is(button,input[type=text],select)')].filter(x => x.offsetParent && x.getBoundingClientRect().height < 43.5).map(x => x.id) }));
      assert.deepEqual(layout, { side: 0, small: [] }, name + ' ' + width);
      await evidenceShot(page, path.join(evidence, 'settings-' + name.toLowerCase().replace(/\W+/g, '-') + '-' + width + '.png'));
    }
  }
  // The SPX pages stay reachable, under Advanced and About only.
  await nav.getByRole('link', { name: 'Advanced', exact: true }).click(); assert.deepEqual(await page.locator('#advanced a').evaluateAll(all => all.map(a => a.getAttribute('href'))), ['/shows', '/config']);
  assert.equal(await page.locator('#about a[href="/about"]').count(), 1); await page.goBack(); await page.getByRole('heading', { level: 2, name: 'About', exact: true }).waitFor();
});

test('NDI outputs: his choice is saved and said in words; a refusal puts the saved one back', async t => {
  const { page, model } = await open(t, '#ndi-outputs'); const own = page.getByLabel('By itself, during each game’s window'), press = page.getByLabel('Only when I press Start NDI output');
  await page.getByText('NDI output turns on by itself when the next game’s window opens.', { exact: true }).waitFor(); assert.equal(await own.isChecked(), true);
  await own.focus(); await page.keyboard.press('ArrowDown'); await page.getByText('NDI output turns on only when you press Start NDI output now.', { exact: true }).waitFor();
  assert.equal(await press.isChecked(), true); assert.deepEqual(model.posts.at(-1), { route: 'output-mode', body: { mode: 'manual' }, csrf: 'c'.repeat(64) });
  model.answers['output-mode'] = [[503, { ok: false, code: 'OUTPUT_MODE_NOT_SAVED' }]]; await own.click(); await page.getByText('Your choice could not be saved on this PC. Nothing changed. Try again.', { exact: true }).waitFor(); assert.equal(await press.isChecked(), true);
  assert.deepEqual(await page.locator('#output-names dd').allTextContents(), ['Synthetic output 1', 'Synthetic output 2', 'Synthetic output 3']);
});

test('Start NDI output now: one button for tonight’s loaded game, a refusal in words, and none while it is on', async t => {
  const { page, model } = await open(t, '#ndi-outputs'); const start = page.getByRole('button', { name: 'Start NDI output now for Synthetic home game', exact: true }); await start.waitFor(); assert.equal(await page.locator('#start-games button').count(), 1, 'only tonight’s game');
  model.answers.start = [[409, { ok: false, code: 'PREPARE_FAILED' }]]; await start.click(); await page.getByText('This media could not be read from this PC’s copy. Nothing was started and the current content stays. Look at Health, then press Start again.', { exact: true }).waitFor();
  await page.locator('#start-games button:not([disabled])').waitFor(); await start.click(); await page.getByText('Started. Play its media on Game Day.', { exact: true }).waitFor();
  assert.deepEqual(model.posts.filter(p => p.route === 'start').map(p => p.body), [1, 2].map(() => ({ eventId: 'game-a', expectedEventId: null, expectedSelection: 4 })));
  await page.getByText('NDI output is on for Synthetic home game. Play its media on Game Day.', { exact: true }).waitFor(); assert.equal(await page.locator('#start-games button').count(), 0);
});

test('a game that is not loaded, or an earlier one, offers no Start', async t => {
  const { page, model } = await open(t, '#ndi-outputs', { prepare: model => { model.loading.selections[0].state = 'LOADING'; } });
  await page.getByText('No coming game has its media on this PC yet.', { exact: true }).waitFor(); assert.equal(await page.locator('#start-games button').count(), 0); assert.equal(model.posts.length, 0);
});

test('a game with only graphics can be started and rehearsed', async t => {
  const { page } = await open(t, '#ndi-outputs', { prepare: model => { model.loading.selections = []; model.loading.games[0].gameId = 'game-a'; } });
  await page.getByRole('button', { name: 'Start NDI output now for Synthetic home game', exact: true }).waitFor(); await page.getByRole('button', { name: /^Rehearse.*Synthetic home game/ }).waitFor();
});

test('with no game today the next one that has its media can be started, by its day; without the Scheduler’s list, what this PC has', async t => {
  const { page, model } = await open(t, '#ndi-outputs', { prepare: model => { model.loading.selections = [{ eventKey: 'EV-B', state: 'READY', gameId: 'game-b' }]; model.events = [{ eventId: 'game-b', displayName: 'Synthetic away game', status: 'available' }]; } });
  await page.getByText('No game today has its media on this PC. This is the next one that does.', { exact: true }).waitFor();
  const start = page.locator('#start-games button'); assert.equal(await start.count(), 1); assert.match(await page.locator('#start-games span').textContent(), /^Synthetic away game · \w{3}, \w{3} \d{1,2}$/);
  model.catalog.available = false; await page.getByText('The Scheduler’s list can’t be read now. These start from this PC’s own copy.', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'Start NDI output now for Synthetic away game', exact: true }).click(); await page.getByText('Started. Play its media on Game Day.', { exact: true }).waitFor();
  assert.deepEqual(model.posts.filter(row => row.route === 'start').map(row => row.body.eventId), ['game-b']);
});

test('this PC, logos, and updates say plainly what is there and what is coming', async t => {
  const { page, model } = await open(t, '#this-pc', { prepare: model => { model.pc.startsWithWindows = 'off'; } });
  await page.getByText('Synthetic playback system', { exact: true }).waitFor(); await page.getByText('Off. PiRaiders does not start by itself. To turn it on, run Setup-PiRaiders again and answer yes.', { exact: true }).waitFor(); await page.getByText('Paired. This PC writes its reports for the Scheduler.', { exact: true }).waitFor();
  await page.goto(page.url().replace('#this-pc', '#logos')); await page.getByText('Logos are not copied to this PC. To turn them on, run Setup-PiRaiders again and choose this PC’s playback system.', { exact: true }).waitFor();
  model.logos = { state: 'missing', code: 'LOGO_MISSING', missingCount: 2, missing: ['DEMO', '<b>x</b>'] }; await page.getByText('2 teams in coming games have no logo on this PC. It looks again every 10 minutes. If one stays here, check that school’s logo in the Scheduler:', { exact: true }).waitFor(); assert.deepEqual(await page.locator('#logos-missing li').allTextContents(), ['DEMO']);
  model.logos = { state: 'missing', code: 'FOLDER_MISSING', missingCount: 1, missing: ['DEMO'] }; await page.getByText('One team in a coming game has no logo on this PC. Its Logos folder is missing or cannot be used, so check that folder first:', { exact: true }).waitFor();
  model.logos = { state: 'ready', code: null, missingCount: 0, missing: [] }; await page.getByText('Every logo the Scheduler lists for a coming game is on this PC.', { exact: true }).waitFor(); assert.equal(await page.locator('#logos-missing').isVisible(), false);
  await page.getByRole('link', { name: 'Updates', exact: true }).click(); await page.getByText('Version 1.4.2 · up to date', { exact: true }).waitFor();
});

test('issue #333: the test pattern goes on a black output by his press and comes off by the same button; one that plays, or no game, offers none', async t => {
  const { page, model } = await open(t, '#ndi-outputs'); await page.getByText('A test pattern can be shown while NDI output is on.', { exact: true }).waitFor(); assert.equal(await page.locator('#pattern-outputs').isVisible(), false);
  model.active = game([output(1), output(2, { state: 'showing', item: 1 }), output(3, { empty: true, state: 'off', sending: false, windowOpen: false })]);
  const show = page.getByRole('button', { name: 'Show the test pattern on Output 1', exact: true }), off = page.getByRole('button', { name: 'Take the test pattern off Output 1', exact: true }), rows = () => page.locator('#pattern-outputs li > span').allTextContents();
  await show.waitFor(); assert.equal(model.posts.length, 0, 'nothing starts by itself'); assert.deepEqual(await rows(), ['Output 1 · Black', 'Output 2 · Something plays here now. Stop it first', 'Output 3 · Nothing in this game plays here']); assert.equal(await page.locator('#pattern-outputs button').count(), 1);
  model.answers['test-pattern'] = [[409, { ok: false, code: 'ON_AIR' }]]; await show.click(); await page.getByText('Something plays on this output now, so the test pattern was not shown. Stop it first, then press again.', { exact: true }).waitFor();
  await show.focus(); await page.keyboard.press('Enter'); await off.waitFor(); await page.getByText('The test pattern is on Output 1. Look at its display.', { exact: true }).waitFor();
  assert.deepEqual(model.posts.at(-1), { route: 'test-pattern', body: { output: 1, expectedEventId: 'game-a', expectedSelection: 4 }, csrf: 'c'.repeat(64) }); assert.equal((await rows())[0], 'Output 1 · The test pattern is on');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Take the test pattern off Output 1', 'the keyboard stays on the button');
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 1000 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0); await page.locator('#pattern-outputs').scrollIntoViewIfNeeded(); await evidenceShot(page, path.join(evidence, 'settings-test-pattern-' + width + '.png')); }
  await page.keyboard.press('Enter'); await show.waitFor(); await page.getByText('Output 1 is black.', { exact: true }).waitFor(); assert.deepEqual(model.posts.at(-1).body, { action: 'stop', output: 1, expectedEventId: 'game-a', expectedSelection: 4 }); assert.equal(await page.locator('#pattern-message').isVisible(), false);
  // The keyboard keeps its row when the button goes, also through the next change; one failed read takes nothing away.
  const place = () => page.evaluate(() => document.activeElement.closest('#pattern-outputs li')?.dataset.output), says = text => page.waitForFunction(value => document.querySelector('#pattern-outputs').textContent.includes(value), text);
  await show.focus(); model.active.runtime.outputs[0].state = 'showing'; await says('Output 1 · Something plays'); assert.equal(await place(), '1'); model.active.runtime.outputs[1].state = 'black'; await says('Output 2 · Black'); assert.equal(await place(), '1');
  model.fail.state = 503; await page.waitForFunction(() => document.getElementById('pattern-note').textContent.startsWith('This could not be read.')); assert.equal((await rows()).length, 3); assert.equal(await place(), '1'); model.fail = {}; model.active.runtime.outputs[0].state = 'black'; await show.waitFor();
  // Reads asked for before the press answer after it: what they say is old. The two readers of this page each hold one.
  const later = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }, hold = { route: 'test-pattern', entered: later(), release: later() }, gate = later(), on = page.getByText('The test pattern is on Output 1. Look at its display.', { exact: true });
  let opened = false, held = 0; model.hold = hold; await show.click(); await hold.entered.promise;
  await page.route('**/game-day/api/state', async route => { if (opened) return route.continue(); const response = await route.fetch(); held++; await gate.promise; await route.fulfill({ response }); });
  while (held < 2) await page.waitForTimeout(20); hold.release.resolve(); await on.waitFor(); opened = true; gate.resolve(); await off.waitFor(); assert.equal(await on.isVisible(), true, 'an old answer does not take it back'); await page.unroute('**/game-day/api/state'); await off.click(); await show.waitFor();
  // The read right after the press fails: what he was told stays.
  const second = { route: 'test-pattern', entered: later(), release: later() }; model.hold = second; await show.click(); await second.entered.promise; model.fail.state = 503; second.release.resolve();
  await on.waitFor(); await page.waitForFunction(() => document.getElementById('pattern-note').textContent.startsWith('This could not be read.')); assert.equal(await on.isVisible(), true); model.fail = {}; await off.waitFor(); assert.equal(await on.isVisible(), true); await off.click(); await show.waitFor();
  // The bar's Stop takes it off too, and the page stops saying that it is on.
  await show.click(); await page.getByText('The test pattern is on Output 1. Look at its display.', { exact: true }).waitFor(); await page.getByRole('button', { name: /^Stop/ }).first().click(); await show.waitFor(); await page.locator('#pattern-message').waitFor({ state: 'hidden' });
});

test('Rehearse: one press turns the outputs on for a while, says when it ends, and one press ends it; none while a game is on', async t => {
  const { page, model } = await open(t, '#ndi-outputs'); const rehearse = page.getByRole('button', { name: 'Rehearse with Synthetic home game', exact: true }), end = page.getByRole('button', { name: 'End the rehearsal with Synthetic home game', exact: true }), says = text => page.locator('#rehearse-message').getByText(text, { exact: true }).waitFor();
  await rehearse.waitFor(); await page.getByText(/^Turns the outputs on for 30 minutes to try the displays and the switcher\./).waitFor();
  model.answers.rehearse = [[409, { ok: false, code: 'REHEARSAL_GAME_NEAR' }]]; await rehearse.focus(); await page.keyboard.press('Enter'); await says('A game is on, is ready to start, or starts within a few minutes, so there is no rehearsal now.'); assert.equal(await page.evaluate(() => document.activeElement.dataset.rehearse), 'game-a');
  await page.keyboard.press('Enter'); await says('The rehearsal is on. The outputs are black until you press Play on Game Day.'); await end.waitFor(); assert.deepEqual(model.posts.at(-1).body, { eventId: 'game-a', expectedEventId: null, expectedSelection: 4 });
  await page.getByText(/^Rehearsing with Synthetic home game until \d{1,2}:\d\d\s?[AP]M\./).waitFor(); await page.getByText('A rehearsal is on. End it below to start a game.', { exact: true }).waitFor(); assert.equal(await page.locator('#start-games button').count(), 0); await page.locator('#pattern-outputs button').first().waitFor();
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 900 }); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); await page.evaluate(() => scrollTo(0, 0)); await evidenceShot(page, path.join(evidence, 'settings-rehearsal-' + width + '.png')); }
  assert.equal(await page.evaluate(() => document.activeElement.dataset.rehearse), 'game-a'); await page.keyboard.press('Enter'); await says('The rehearsal is over. The outputs are off.'); await rehearse.waitFor(); assert.deepEqual(model.posts.at(-1), { route: 'end-rehearsal', body: { expectedEventId: 'game-a', expectedSelection: 5 }, csrf: 'c'.repeat(64) });
  await page.keyboard.press('Enter'); await says('The rehearsal is on. The outputs are black until you press Play on Game Day.'); await end.waitFor(); model.active = null; await rehearse.waitFor(); await page.locator('#rehearse-message').waitFor({ state: 'hidden' });
  model.active = game([output(1), output(2), output(3)]); await page.getByText('A game is on or ready, so there is no rehearsal now.', { exact: true }).waitFor(); assert.equal(await page.locator('#rehearse-games button').count(), 0);
});

test('Rehearse is there without any game: the rehearsal media, and it says when video output is off', async t => {
  const { page, model } = await open(t, '#ndi-outputs', { prepare: value => { withRehearsal(value); value.games = []; value.events = []; value.loading = { ...value.loading, games: [], selections: [] }; } }), rehearse = page.getByRole('button', { name: 'Rehearse with Rehearsal media', exact: true });
  await rehearse.waitFor(); await page.getByText(/^Turns the outputs on for 30 minutes .* always before a game\.$/).waitFor();
  model.video = 'none'; await page.locator('#rehearse-note').getByText(/ Video output is turned off in this PC’s setup file, so nothing goes to a display: what you play shows on Game Day only\.$/).waitFor(); await evidenceShot(page, path.join(evidence, 'settings-rehearsal-media-1440.png'));
  await rehearse.click(); await page.getByRole('button', { name: 'End the rehearsal with Rehearsal media', exact: true }).waitFor(); assert.equal(model.posts.at(-1).body.eventId, 'piraiders-rehearsal');
  await page.locator('#rehearse-note').getByText(/^Rehearsing with .* Play its media on Game Day or press the switcher’s buttons\. Video output is turned off/).waitFor();
  // A real game on such a PC is never said to send either.
  model.active = { ...game([output(1), output(2), output(3)]) }; model.active.runtime.output = 'none'; await page.locator('#start-note').getByText(/^Synthetic home game is on\. Play its media on Game Day\. Video output is turned off/).waitFor();
});

test('a refused Start, Rehearse or test pattern says why once its button is on again, and the next press sends what is true by then', async t => {
  const { page, model } = await open(t, '#ndi-outputs');
  for (const [route, name, message] of [['rehearse', 'Rehearse with Synthetic home game', '#rehearse-message'], ['start', 'Start NDI output now for Synthetic home game', '#start-message'], ['test-pattern', 'Show the test pattern on Output 1', '#pattern-message']]) {
    if (route === 'test-pattern') model.active = game([output(1), output(2), output(3)]);
    const button = page.getByRole('button', { name, exact: true }), off = element => element.disabled || element.getAttribute('aria-disabled') === 'true', sent = () => model.posts.filter(post => post.route === route).map(post => post.body.expectedSelection), before = model.selection;
    await button.waitFor(); assert.equal(await button.evaluate(off), false);
    // How the button is at the moment that the reason shows.
    await page.evaluate(([name, message]) => { window.offWhenSaid = null; const box = document.querySelector(message); new MutationObserver(() => { const button = document.querySelector('[aria-label="' + name + '"]'); if (box.dataset.tone === 'warning' && window.offWhenSaid === null) window.offWhenSaid = !button || button.disabled || button.getAttribute('aria-disabled') === 'true'; }).observe(box, { attributes: true }); }, [name, message]);
    let release, held; const gate = new Promise(done => { release = done; }), reading = new Promise(done => { held = done; });
    model.hold = { route, entered: { resolve() {} }, release: { promise: page.route('**/game-day/api/state', async read => { held(); await gate; await read.continue(); }).then(() => { model.selection++; }) } };
    model.answers[route] = [[409, { ok: false, code: 'START_FAILED' }], [409, { ok: false, code: 'START_FAILED' }]];
    await button.click(); await reading; assert.equal(await button.evaluate(off), true, route + ' waits for the read'); assert.equal(await page.locator(message + '[data-tone=warning]').count(), 0);
    release(); await page.locator(message + '[data-tone=warning]').waitFor(); assert.equal(await page.evaluate(() => window.offWhenSaid), false, route); await page.unrouteAll({ behavior: 'wait' });
    const second = page.waitForResponse(response => response.url().endsWith('/api/' + route)); await button.click(); await second; assert.deepEqual(sent(), [before, before + 1]); await page.locator(message + '[data-tone=warning]').waitFor();
  }
});

test('a PC with its own events, and one with NDI output turned off, say so', async t => {
  const { page } = await open(t, '#this-pc', { sourceMode: false, pairHere: false, updateHere: false, prepare: model => { model.pc.ndiNames = null; model.active = game([output(1)]); model.active.runtime.windowAllowed = false; } });
  assert.equal(await page.locator('#pc-system').textContent(), 'This PC plays its own events.'); await page.getByText('This PC plays its own events, so there is nothing to pair.', { exact: true }).waitFor(); assert.equal(await page.locator('#update-now').count(), 0);
  await page.getByRole('link', { name: 'NDI outputs', exact: true }).click(); assert.deepEqual(await page.locator('#output-names dd').allTextContents(), Array(3).fill('NDI output is turned off on this PC.'));
});

const line = (page, gpi) => page.locator('.switcher-row[data-gpi="' + gpi + '"]');
test('Switcher: the table is changed, checked and saved by keyboard; a refusal keeps what he typed', async t => {
  const { page, model } = await open(t, '#switcher'); await line(page, 99).waitFor();
  assert.deepEqual(await page.locator('.switcher-row').evaluateAll(all => all.map(row => row.dataset.gpi)), ['1', '2', '3', '4', '5', '6', '8', '11', '12', '13', '14', '16', '18', '21', '22', '23', '24', '26', '28', '99']);
  assert.equal(await page.locator('#switcher-where').textContent(), 'The switcher sends to 192.0.2.10, port 7788, written like GPI 12.');
  const save = page.getByRole('button', { name: 'Save changes' }), says = text => page.waitForFunction(value => document.getElementById('switcher-message').textContent === value, text);
  assert.equal(await save.isDisabled(), true);
  await page.getByRole('button', { name: 'Add a button' }).focus(); await page.keyboard.press('Enter'); assert.equal(await page.evaluate(() => document.activeElement.dataset.part), 'gpi');
  await save.click(); await says('A button number is a whole number from 0 to 65535. Nothing was saved.'); await page.keyboard.type('12');
  await save.click(); await says('Each number can do one thing only. Change the number that is there twice. Nothing was saved.'); assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-invalid')), 'true');
  const field = page.locator('.switcher-row input[aria-invalid=true]'), told = page.locator('#' + await field.getAttribute('aria-describedby')); assert.match(await told.textContent(), /^Each number can do one thing only\./); const box = await told.boundingBox(); assert.ok(box.y > 0 && box.y + box.height <= 900, 'the reason is in view'); assert.equal(model.posts.length, 0);
  await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.type('30'); await page.getByRole('button', { name: 'Remove GPI 30' }).waitFor(); assert.equal(await told.isVisible(), false); const added = page.locator('.switcher-row').last(); await added.locator('[data-part=output]').selectOption('all'); assert.deepEqual(await added.locator('[data-part=action] option').allTextContents(), ['Stop']);
  await page.getByRole('button', { name: 'Remove GPI 5' }).click(); assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Remove GPI 6');
  model.answers.switcher = [[503, { ok: false, code: 'SWITCHER_NOT_SAVED' }]]; await save.click(); await says('The buttons could not be saved on this PC. Nothing changed. Try again.'); assert.equal(await line(page, 5).count(), 0, 'his changes are still there');
  await save.click(); await says('Saved. The buttons work this way now.'); const sent = model.posts.at(-1).body.table; assert.equal(sent.length, 20); assert.deepEqual(sent.at(-1), { gpi: 30, output: 'all', action: 'stop' }); assert.equal(sent.some(row => row.gpi === 5), false);
  assert.match(await page.locator('#cheat-sheet').innerText(), /GPI 30\s+Stop everything/); assert.equal(await save.isDisabled(), true);
  await line(page, 12).locator('[data-part=action]').selectOption('stop'); await page.getByRole('button', { name: 'Undo changes' }).click(); await says('Your changes are undone.'); assert.equal(await line(page, 12).locator('[data-part=action]').inputValue(), 'next');
});

test('Switcher: a button for one item takes its name from the Library or as typed, is tried and is on the cheat sheet', async t => {
  const { page, model } = await open(t, '#switcher'); await line(page, 99).waitFor(); const says = text => page.waitForFunction(value => document.getElementById('switcher-message').textContent === value, text), save = page.getByRole('button', { name: 'Save changes' });
  await page.locator('#switcher-items option').first().waitFor({ state: 'attached' }); assert.deepEqual(await page.locator('#switcher-items option').evaluateAll(all => all.map(option => option.value)), ['Synthetic halftime', 'Synthetic sponsor loop', 'Synthetic starting lineup']);
  await page.getByRole('button', { name: 'Add a button' }).click(); await page.keyboard.type('31'); const added = page.locator('.switcher-row').last(); await added.locator('[data-part=output]').selectOption('item');
  await save.click(); await says('Type the name of the item this button plays, as Game Day shows it. Nothing was saved.'); assert.equal(model.posts.length, 0); const box = page.getByRole('combobox', { name: 'Item that GPI 31 plays' }); assert.equal(await box.evaluate(element => element === document.activeElement && element.getAttribute('aria-invalid') === 'true'), true);
  await page.keyboard.type('Synthetic halftime '); await page.getByRole('button', { name: 'Try GPI 31: Play Synthetic halftime', exact: true }).waitFor(); await save.click(); await says('Saved. The buttons work this way now.'); assert.deepEqual(model.posts.at(-1).body.table.at(-1), { gpi: 31, output: 'item', action: 'launch', item: 'Synthetic halftime' });
  assert.match(await page.locator('#cheat-sheet .cheat-items').innerText(), /One item\s+GPI 31\s+Synthetic halftime/);
  model.active = game([output(1), output(2), output(3)]); const attempt = page.getByRole('button', { name: 'Try GPI 31: Play Synthetic halftime', exact: true }); await page.waitForFunction(() => document.querySelector('.switcher-row[data-gpi="31"] [data-part=try]').getAttribute('aria-disabled') === 'false');
  await attempt.click(); await line(page, 31).getByText('GPI 31 worked: Play Synthetic halftime. Look at the display.', { exact: true }).waitFor(); assert.deepEqual(model.posts.at(-1).body, { gpi: 31, output: 'item', action: 'launch', item: 'Synthetic halftime', expectedEventId: 'game-a', expectedSelection: 4 });
  await box.fill(' Synthetic halftime '); await attempt.click(); await page.waitForFunction(() => document.getElementById('switcher-message').textContent.startsWith('GPI 31 worked')); assert.deepEqual([model.posts.at(-1).route, model.posts.at(-1).body.item], ['switcher-try', 'Synthetic halftime'], 'a stray space is no change');
  model.answers['switcher-try'] = [[409, { ok: false, code: 'ITEM_NOT_IN_GAME' }]]; await attempt.click(); await line(page, 31).getByText('The game that is on has no item with that name, so nothing changed. Check the name on Game Day.', { exact: true }).waitFor();
  model.lastButton = { gpi: 31, at: Date.now(), worked: false, listed: true, missing: true }; await page.waitForFunction(() => /GPI 31 .*no item with that button’s name\.$/.test(document.getElementById('switcher-heard').textContent));
  await page.evaluate(() => scrollTo(0, 0)); await evidenceShot(page, path.join(evidence, 'settings-switcher-item-1440.png'));
  await page.setViewportSize({ width: 390, height: 844 }); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); assert.ok((await box.boundingBox()).height >= 44); await page.evaluate(() => scrollTo(0, 0)); await evidenceShot(page, path.join(evidence, 'settings-switcher-item-390.png'));
  await line(page, 31).locator('[data-part=output]').selectOption('2'); assert.equal(await line(page, 31).locator('select[data-part=action]').inputValue(), 'launch'); await save.click(); await says('Saved. The buttons work this way now.'); assert.deepEqual(model.posts.at(-1).body.table.find(row => row.gpi === 31), { gpi: 31, output: 2, action: 'launch' });
});

test('Switcher: the last button heard lights its row, a refused device is said without its address, and Try presses for real', async t => {
  const { page, model } = await open(t, '#switcher'); await line(page, 12).waitFor(); const heard = page.locator('#switcher-heard'), attempt = page.getByRole('button', { name: 'Try GPI 12: Next on Output 2', exact: true });
  await page.waitForFunction(() => /while a game’s outputs are on/.test(document.getElementById('switcher-heard').textContent)); await attempt.focus(); await page.keyboard.press('Enter'); await line(page, 12).getByText('No game’s outputs are on. Turn them on in NDI outputs first, then try a button.', { exact: true }).waitFor(); assert.equal(model.posts.length, 0);
  model.active = game([output(1), output(2), output(3)]); model.refusedAt = Date.now() - 1000; await page.locator('#switcher-refused').waitFor(); assert.match(await page.locator('#switcher-refused').textContent(), /^Refused at .+: a device that is not on the allowed list\./);
  model.lastButton = { gpi: 12, at: Date.now(), worked: true, listed: true }; await page.locator('.switcher-row[data-heard]').waitFor(); assert.equal(await page.locator('.switcher-row[data-heard]').getAttribute('data-gpi'), '12'); assert.match(await heard.textContent(), /^Last heard: GPI 12 at \d{1,2}:\d\d:\d\d\s?[AP]M\.$/); assert.equal(await page.locator('#switcher-refused').isVisible(), false);
  await evidenceShot(page, path.join(evidence, 'settings-switcher-heard-1440.png'));
  await page.waitForFunction(() => !document.querySelector('.switcher-row[data-heard]'));
  model.lastButton = { gpi: 45, at: Date.now(), worked: false, listed: false }; await page.waitForFunction(() => /GPI 45 .*It is not in the table/.test(document.getElementById('switcher-heard').textContent));
  await attempt.focus(); await page.keyboard.press('Enter'); await line(page, 12).getByText('GPI 12 worked: Next on Output 2. Look at the display.', { exact: true }).waitFor(); assert.equal(await page.locator('#switcher-message').textContent(), 'GPI 12 worked: Next on Output 2. Look at the display.', 'and it is read out'); assert.deepEqual(model.posts.at(-1), { route: 'switcher-try', body: { gpi: 12, output: 2, action: 'next', expectedEventId: 'game-a', expectedSelection: 4 }, csrf: 'c'.repeat(64) });
  model.answers['switcher-try'] = [[409, { ok: false, code: 'OUTPUT_EMPTY' }]]; await attempt.click(); await line(page, 12).getByText('Nothing is lined up on that output.', { exact: true }).waitFor();
});

test('Switcher: its address is typed and saved by keyboard, a wrong one is said in words and stays, and the buttons he is changing are kept', async t => {
  const { page, model } = await open(t, '#switcher', { prepare: value => { Object.assign(value.switcher, { senders: [], thisPcOnly: true }); } }); await line(page, 99).waitFor();
  const field = page.getByLabel('The switcher’s address', { exact: true }), says = text => page.waitForFunction(value => document.getElementById('switcher-address-message').textContent.startsWith(value), text);
  assert.equal(await field.inputValue(), ''); assert.equal(await page.locator('#switcher-where').textContent(), 'Only this PC itself can press these buttons now. Type the switcher’s address below.');
  await page.getByRole('button', { name: 'Add a button' }).click(); model.answers['switcher-senders'] = [[422, { ok: false, code: 'SWITCHER_ADDRESS' }]];
  await field.focus(); await page.keyboard.type('the switcher'); await page.keyboard.press('Enter'); await says('Type the switcher’s own address in numbers'); assert.equal(await field.inputValue(), 'the switcher'); assert.equal(await field.getAttribute('aria-invalid'), 'true');
  await page.screenshot({ path: path.join(evidence, 'settings-switcher-address-refused.png') });
  await field.fill('192.0.2.20, 192.0.2.21'); await page.keyboard.press('Enter'); await says('Saved. It counts when the outputs turn on. Before that, open Health'); assert.deepEqual(model.posts.at(-1).body, { senders: ['192.0.2.20', '192.0.2.21'] });
  assert.match(await page.locator('#switcher-where').textContent(), /^The switcher sends to 192\.0\.2\.10, port 7788/); assert.equal(await page.locator('.switcher-row').count(), model.switcher.table.length + 1, 'his new button is still there'); assert.equal(await field.getAttribute('aria-invalid'), null);
  await page.screenshot({ path: path.join(evidence, 'settings-switcher-address.png') }); await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await field.focus(); await page.keyboard.press('Enter'); await says('Saved.');
  const clear = await page.evaluate(() => { const box = document.getElementById('switcher-address-message').getBoundingClientRect(), bar = document.querySelector('.switcher-actions').getBoundingClientRect(); return box.top >= 0 && box.bottom <= bar.top; }); await page.screenshot({ path: path.join(evidence, 'settings-switcher-address-phone.png') }); assert.equal(clear, true, 'what it says is not behind the buttons');
  model.switcher.here = false; model.switcher.senders = []; await page.reload(); await page.getByText('The switcher’s address is shown and changed only on the PiRaiders PC itself.', { exact: true }).waitFor(); assert.equal(await field.isDisabled(), true);
});

test('Switcher: the cheat sheet lists every button and prints alone on one landscape page, also with a full table', async t => {
  const { page, model } = await open(t, '#switcher', { prepare: value => { value.switcher.addresses = []; value.switcher.thisPcOnly = true; } }); await line(page, 99).waitFor();
  await page.evaluate(() => { window.print = () => { window.printed = document.body.dataset.print; }; });
  const pages = async () => { const bytes = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1'), box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(bytes); return { count: (bytes.match(/\/Type \/Page\b/g) || []).length, landscape: Number(box[1]) > Number(box[2]) }; };
  const listed = () => page.locator('#cheat-sheet li b').allTextContents();
  await page.getByRole('button', { name: 'Print the cheat sheet' }).click(); assert.equal(await page.evaluate(() => window.printed), 'cheat'); assert.deepEqual(await listed(), model.switcher.table.map(row => 'GPI ' + row.gpi)); assert.deepEqual(await pages(), { count: 1, landscape: true });
  assert.equal(await page.evaluate(() => document.body.dataset.print), undefined, 'the page is itself again after printing');
  await page.evaluate(() => { document.body.dataset.print = 'cheat'; }); await page.emulateMedia({ media: 'print' }); await page.setViewportSize({ width: 1000, height: 740 }); assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), 'rgb(255, 255, 255)'); assert.deepEqual(await page.locator('body *:visible').evaluateAll(all => all.filter(x => !x.closest('.cheat') && !x.querySelector('.cheat')).map(x => x.id || x.tagName)), []);
  await page.screenshot({ path: path.join(evidence, 'settings-cheat-sheet-print.png') }); await page.emulateMedia({ media: null });
  model.switcher.table = Array.from({ length: 64 }, (_, i) => ({ gpi: 65000 + i, output: i === 63 ? 'all' : i % 3 + 1, action: i === 63 ? 'stop' : ['launch', 'toggle-auto', 'reload'][i % 3] })); await page.reload(); await line(page, 65000).waitFor();
  await page.evaluate(() => { document.body.dataset.print = 'cheat'; }); assert.equal((await listed()).length, 64); assert.deepEqual(await pages(), { count: 1, landscape: true });
  const long = 'Synthetic long name '.repeat(9);
  for (const [name, items, others] of [[long, 12, 6], [long, 4, 16], [long, 8, 20], [long, 1, 27], ['', 0, 20], ['', 0, 28], ['Senior night recognition', 64, 0], [long, 64, 0]]) {
    model.switcher.table = Array.from({ length: items + others }, (_, i) => ({ gpi: 65000 + i, ...(i < items ? { output: 'item', action: 'launch', item: name + i } : { output: i % 3 + 1, action: ['launch', 'toggle-auto', 'reload'][i % 3] }) })); await page.reload(); await line(page, 65000).waitFor();
    await page.evaluate(() => { document.body.dataset.print = 'cheat'; }); assert.equal((await listed()).length, items + others); assert.deepEqual(await pages(), { count: 1, landscape: true }, [name.length, items, others].join(' '));
  }
  await page.evaluate(() => { document.body.dataset.print = 'cheat'; }); await page.emulateMedia({ media: 'print' }); await page.screenshot({ path: path.join(evidence, 'settings-cheat-sheet-items-print.png') });
});
