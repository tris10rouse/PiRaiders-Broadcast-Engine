'use strict';
// Library in a real browser: the list, and a test play that stays on this screen.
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
async function open(t, { width = 1440, height = 1000, prepare, ...options } = {}) {
  const pc = await scriptedPages(options), context = await browser.newContext({ viewport: { width, height } }), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await context.close(); await pc.close(); assert.deepEqual(errors, []); });
  await page.clock.install(); prepare?.(pc.model); await page.goto(pc.origin + '/game-day/library'); await page.getByText('Connected to application', { exact: true }).waitFor();
  return { page, model: pc.model };
}
const place = (page, text) => page.locator('#test-place').getByText(text, { exact: true }).waitFor();

test('every media shows its name, pictures and coming games; it fits 1440 and 390 px and shows no code, path or id', async t => {
  const { page } = await open(t); await page.getByText('3 media on this PC', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('#library-list li').evaluateAll(all => all.map(li => [li.querySelector('h2').textContent, li.querySelector('p').textContent])), [
    ['Synthetic sponsor loop', '3 pictures · Lined up in 2 games'], ['Synthetic starting lineup', '1 picture · Lined up in 1 game'], ['Synthetic halftime', '2 pictures · Not lined up in a coming game']]);
  assert.equal(await page.locator('nav [aria-current=page]').textContent(), 'Library');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'sideways ' + width);
    assert.doesNotMatch(await page.locator('body').innerText(), /\b[A-Z0-9]+_[A-Z0-9_]+\b|[A-Za-z]:\\|\b[a-f0-9]{12,}\b|undefined|null/);
    await evidenceShot(page, path.join(evidence, 'library-' + width + '.png'));
  }
});

test('a test play by keyboard: next, previous, by itself, Escape back to its button, and nothing sent to an output', async t => {
  const { page, model } = await open(t, { prepare: value => { value.active = game([output(1), output(2, { empty: true, state: 'off', sending: false }), output(3, { empty: true, state: 'off', sending: false })]); } });
  const button = page.getByRole('button', { name: 'Test play Synthetic sponsor loop', exact: true }); await button.focus(); await page.keyboard.press('Enter');
  await place(page, 'Picture 1 of 3'); assert.equal(await page.evaluate(() => document.activeElement.id), 'test-heading');
  await page.waitForFunction(() => document.getElementById('test-picture').naturalWidth === 160);
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 900 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0); await evidenceShot(page, path.join(evidence, 'library-test-play-' + width + '.png')); }
  await page.locator('#test-next').press('Enter'); await place(page, 'Picture 2 of 3');
  await page.locator('#test-previous').press('Enter'); await page.locator('#test-previous').press('Enter'); await place(page, 'Picture 3 of 3');
  await page.locator('#test-run').press('Enter'); assert.equal(await page.locator('#test-run').textContent(), 'Pause'); await page.clock.runFor(5100); await place(page, 'Picture 1 of 3');
  await page.locator('#test-run').press('Enter'); await page.clock.runFor(11000); await place(page, 'Picture 1 of 3');
  assert.equal(await page.locator('#stop').isEnabled(), true, 'Stop stays in reach'); await page.locator('#test-next').focus(); await page.keyboard.press('Escape');
  assert.equal(await page.locator('#test-play').isHidden(), true); assert.equal(await button.evaluate(element => element === document.activeElement), true);
  assert.deepEqual(model.posts, [], 'only reads');
});

test('one picture needs no buttons, a picture that cannot be read says so, and the list keeps its focus as it changes', async t => {
  const { page, model } = await open(t, { prepare: value => { value.badPicture = '2'; } });
  await page.getByRole('button', { name: 'Test play Synthetic starting lineup', exact: true }).click(); await place(page, 'Picture 1 of 1'); assert.equal(await page.locator('#test-next').isHidden(), true); await page.locator('#test-close').click();
  await page.getByRole('button', { name: 'Test play Synthetic halftime', exact: true }).click(); await page.locator('#test-next').click(); await page.getByText('This picture could not be read from this PC.', { exact: true }).waitFor();
  await page.locator('#test-next').click(); await page.locator('#test-problem').waitFor({ state: 'hidden' }); await page.locator('#test-close').click();
  model.library = { media: model.library.media.slice(1).map(row => ({ ...row, games: null })), more: 0 }; await page.clock.runFor(11000); await page.getByText('2 media on this PC', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Test play Synthetic halftime'); assert.equal(await page.locator('#library-list p').first().textContent(), '1 picture · Games not known now');
});

test('nothing here yet, a read that fails, and a PC with its own events each say so', async t => {
  const empty = await open(t, { prepare: model => { model.library = { media: [], more: 0 }; } }); await empty.page.getByText('No media is on this PC yet. It is copied here by itself once the Scheduler lines it up.', { exact: true }).waitFor();
  const failed = await open(t, { prepare: model => { model.fail.library = 503; } }); await failed.page.getByText('The media on this PC could not be read. PiRaiders tries again by itself.', { exact: true }).waitFor();
  const own = await open(t, { sourceMode: false, prepare: model => { model.library = { media: [], more: 0 }; } }); await own.page.getByText('This PC plays its own events. They are on Game Day.', { exact: true }).waitFor();
});

test('what played: each item of a game with its outputs, times and total, another game, and a spreadsheet', async t => {
  const at = (h, m, s = 0) => new Date(2026, 9, 23, h, m, s).getTime();
  const { page, model } = await open(t, { prepare: value => { value.played = [
    { eventId: 'game-a', name: 'Synthetic home game', startMs: at(18, 0), items: ['Synthetic sponsor loop', '=Synthetic "halftime"'], runs: [[0, 1, at(18, 5), at(18, 15, 30)], [1, 2, at(18, 10), at(18, 10, 40)], [0, 3, at(19, 0), at(19, 2)]] },
    { eventId: 'game-b', name: 'Synthetic away game', startMs: at(18, 0) - 604800000, items: ['Synthetic starting lineup'], runs: [[0, 1, at(18, 5) - 604800000, at(19, 10) - 604800000]] }]; } });
  const rows = () => page.locator('#played-items li').evaluateAll(all => all.map(li => [li.querySelector('h3').textContent, li.querySelector('p').textContent.replaceAll('\u202f', ' '), li.querySelector('b').textContent]));
  await page.locator('#played-items li').first().waitFor(); assert.deepEqual(await rows(), [['Synthetic sponsor loop', 'Output 1 and 3 · 2 times · 6:05 PM to 7:02 PM', '12 min 30 sec'], ['=Synthetic "halftime"', 'Output 2 · once · 6:10 PM to 6:10 PM', '40 sec']]);
  await page.getByText('Every time, in order', { exact: true }).click(); assert.equal((await page.locator('#played-runs li').nth(1).textContent()).replaceAll('\u202f', ' '), '6:10:00 PM to 6:10:40 PM · =Synthetic "halftime" · Output 2');
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 900 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'sideways ' + width); await evidenceShot(page, path.join(evidence, 'library-played-' + width + '.png')); }
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save as a spreadsheet', exact: true }).click()]); assert.equal(file.suggestedFilename(), 'What played 2026-10-23.csv');
  const lines = (await fs.readFile(await file.path(), 'utf8')).replaceAll('\u202f', ' ').split('\r\n'); assert.equal(lines[0], '\uFEFF"Game","Date","Item","Output","On","Off","Seconds"'); assert.equal(lines[2], '"Synthetic home game","2026-10-23","\'=Synthetic ""halftime""","2","6:10:00 PM","6:10:40 PM","40"'); assert.equal(lines.length, 5);
  await page.getByLabel('Game', { exact: true }).selectOption('game-b'); await page.getByText('Synthetic starting lineup', { exact: true }).last().waitFor(); await page.waitForFunction(() => document.querySelectorAll('#played-items li').length === 1); assert.equal((await rows())[0][2], '1 h 5 min');
  // Moved to a week later after something had played: every time says its own day.
  model.played[1].startMs = at(18, 0); model.played[1].runs.push([0, 1, at(18, 5), at(18, 6)]); await page.clock.runFor(10000); await page.waitForFunction(() => document.querySelectorAll('#played-runs li').length === 2);
  assert.equal((await rows())[0][1], 'Output 1 · 2 times · Oct 16, 6:05 PM to Oct 23, 6:06 PM'); const [moved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save as a spreadsheet', exact: true }).click()]);
  assert.deepEqual((await fs.readFile(await moved.path(), 'utf8')).split('\r\n').slice(1, 3).map(row => row.split(',')[1]), ['"2026-10-16"', '"2026-10-23"']);
  model.fail.played = 503; await page.clock.runFor(10000); await page.getByText('This may be old: it could not be read now. PiRaiders tries again by itself.', { exact: true }).waitFor(); assert.equal((await rows()).length, 1);
  model.fail = {}; model.played = []; await page.clock.runFor(10000); await page.getByText('Nothing has played in a game yet.', { exact: true }).waitFor(); assert.equal(await page.getByRole('button', { name: 'Save as a spreadsheet' }).count(), 0);
});

test('a video plays on this screen by itself, one that cannot be played here says so, and closing it ends it', async t => {
  const { page, model } = await open(t, { prepare: value => { value.library.videos = [{ id: 'video-' + 'b'.repeat(64), name: 'Synthetic hype video', seconds: 75, games: 1 }]; } });
  const row = page.locator('#library-list li', { hasText: 'Synthetic hype video' }); assert.equal(await row.locator('p').textContent(), 'Video, 1:15 · Lined up in 1 game');
  await row.getByRole('button').focus(); await page.keyboard.press('Enter'); await page.waitForFunction(() => document.getElementById('test-video').videoWidth === 160);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'test-heading'); assert.equal(await page.locator('#test-picture').isVisible(), false);
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 900 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0, 'sideways ' + width); await evidenceShot(page, path.join(evidence, 'library-video-' + width + '.png')); }
  await page.keyboard.press('Escape'); assert.equal(await page.locator('#test-video').getAttribute('src'), null); assert.equal(await row.getByRole('button').evaluate(element => element === document.activeElement), true);
  model.badPicture = 'video'; await row.getByRole('button').click(); await page.locator('#video-problem').waitFor(); assert.equal(await page.locator('#test-video').isVisible(), false);
  await page.locator('#test-close').click(); await page.getByRole('button', { name: 'Test play Synthetic sponsor loop', exact: true }).click(); await place(page, 'Picture 1 of 3'); assert.equal(await page.locator('#video-problem').isVisible(), false);
  assert.deepEqual(model.posts, [], 'only reads');
});
