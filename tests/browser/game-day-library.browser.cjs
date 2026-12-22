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
