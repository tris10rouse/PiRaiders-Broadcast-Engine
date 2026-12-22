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
const { scriptedPages, game, output } = require('../fixtures/game-day-scripted.cjs');
const evidence = process.env.PIRAIDERS_UI_EVIDENCE_DIR ? path.resolve(process.env.PIRAIDERS_UI_EVIDENCE_DIR) : path.resolve(__dirname, '../../build/game-day-ui-browser');
let browser;
before(async () => { const executablePath = process.env.PIRAIDERS_BROWSER_EXECUTABLE; await fs.mkdir(evidence, { recursive: true }); browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ['--no-sandbox'] }); });
after(() => browser?.close());
async function open(t, hash = '', { width = 1440, height = 1000, prepare, ...options } = {}) {
  const pc = await scriptedPages(options), context = await browser.newContext({ viewport: { width, height } }), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await context.close(); await pc.close(); assert.deepEqual(errors, []); });
  prepare?.(pc.model); await page.goto(pc.origin + '/game-day/settings' + hash); await page.getByText('Connected to application', { exact: true }).waitFor();
  return { page, model: pc.model };
}
const SECTIONS = ['Switcher (RossTalk)', 'NDI outputs', 'Logos', 'This PC', 'Updates', 'Advanced', 'About'];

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

test('with no game today the next one that has its media can be started, by its day; without the Scheduler’s list, what this PC has', async t => {
  const { page, model } = await open(t, '#ndi-outputs', { prepare: model => { model.loading.selections = [{ eventKey: 'EV-B', state: 'READY', gameId: 'game-b' }]; model.events = [{ eventId: 'game-b', displayName: 'Synthetic away game', status: 'available' }]; } });
  await page.getByText('No game today has its media on this PC. This is the next one that does.', { exact: true }).waitFor();
  const start = page.locator('#start-games button'); assert.equal(await start.count(), 1); assert.match(await page.locator('#start-games span').textContent(), /^Synthetic away game · \w{3}, \w{3} \d{1,2}$/);
  model.catalog.available = false; await page.getByText('The Scheduler’s list can’t be read now. These start from this PC’s own copy.', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'Start NDI output now for Synthetic away game', exact: true }).click(); await page.getByText('Started. Play its media on Game Day.', { exact: true }).waitFor();
  assert.deepEqual(model.posts.filter(row => row.route === 'start').map(row => row.body.eventId), ['game-b']);
});

test('this PC, logos, updates and the test pattern say plainly what is there and what is coming', async t => {
  const { page, model } = await open(t, '#this-pc', { prepare: model => { model.pc.startsWithWindows = 'off'; } });
  await page.getByText('Synthetic playback system', { exact: true }).waitFor(); await page.getByText('Off. PiRaiders does not start by itself. To turn it on, run Setup-PiRaiders again and answer yes.', { exact: true }).waitFor(); await page.getByText('Paired with key k3. This PC writes its reports for the Scheduler.', { exact: true }).waitFor();
  await page.goto(page.url().replace('#this-pc', '#logos')); await page.getByText('Logos are not copied to this PC. To turn them on, run Setup-PiRaiders again and choose this PC’s boards.', { exact: true }).waitFor();
  model.logos = { state: 'missing', code: 'LOGO_MISSING', missingCount: 2, missing: ['DEMO', '<b>x</b>'] }; await page.getByText('2 teams in coming games have no logo on this PC. It looks again every 10 minutes. If one stays here, check that school’s logo in the Scheduler:', { exact: true }).waitFor(); assert.deepEqual(await page.locator('#logos-missing li').allTextContents(), ['DEMO']);
  model.logos = { state: 'missing', code: 'FOLDER_MISSING', missingCount: 1, missing: ['DEMO'] }; await page.getByText('One team in a coming game has no logo on this PC. Its Logos folder is missing or cannot be used, so check that folder first:', { exact: true }).waitFor();
  model.logos = { state: 'ready', code: null, missingCount: 0, missing: [] }; await page.getByText('Every logo the Scheduler lists for a coming game is on this PC.', { exact: true }).waitFor(); assert.equal(await page.locator('#logos-missing').isVisible(), false);
  await page.getByRole('link', { name: 'Updates', exact: true }).click(); await page.getByText('Version 1.4.2 · up to date', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'NDI outputs', exact: true }).click(); await page.getByText('Coming soon: a test pattern for each output.', { exact: true }).waitFor();
});

test('a PC with its own events, and one with NDI output turned off, say so', async t => {
  const { page } = await open(t, '#this-pc', { sourceMode: false, pairHere: false, updateHere: false, prepare: model => { model.pc.ndiNames = null; model.active = game([output(1)]); model.active.runtime.windowAllowed = false; } });
  assert.equal(await page.locator('#pc-system').textContent(), 'This PC plays its own events.'); await page.getByText('This PC plays its own events, so there is nothing to pair.', { exact: true }).waitFor(); assert.equal(await page.locator('#update-now').count(), 0);
  await page.getByRole('link', { name: 'NDI outputs', exact: true }).click(); assert.deepEqual(await page.locator('#output-names dd').allTextContents(), Array(3).fill('NDI output is turned off on this PC.'));
});
