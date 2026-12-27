'use strict';
// Clear out old files on the Library page, and its line on Game Day, in a real browser. Every name is made up.
const nodeTest = require('node:test'), { before, after } = nodeTest;
const test = (name, fn) => nodeTest.test(name, { timeout: 90000 }, fn);
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { evidenceShot } = require('./evidence-shot.cjs');
const { scriptedPages } = require('../fixtures/game-day-scripted.cjs');
const evidence = process.env.PIRAIDERS_UI_EVIDENCE_DIR ? path.resolve(process.env.PIRAIDERS_UI_EVIDENCE_DIR) : path.resolve(__dirname, '../../build/game-day-ui-browser');
const until = async ask => { for (let n = 0; n < 1000; n++) { if (ask()) return; await new Promise(resolve => setTimeout(resolve, 5)); } throw Error('NEVER'); };
let browser;
before(async () => { const executablePath = process.env.PIRAIDERS_BROWSER_EXECUTABLE; await fs.mkdir(evidence, { recursive: true }); browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ['--no-sandbox'] }); });
after(() => browser?.close());
const row = (digit, group, kind, name, bytes) => ({ id: 'old-' + digit.repeat(40), group, kind, name, bytes });
const FILES = [row('1', 'season', 'pictures', 'Synthetic starting lineup', 24e6), row('2', 'season', 'video', 'Synthetic intro with a very long name that has to wrap on a small screen somewhere', 1.4e9), row('3', 'season', 'graphic', 'Synthetic matchup', 900), row('4', 'unused', 'video', null, 5e8)];
async function open(t, { at = '/game-day/library', prepare, ...options } = {}) {
  const pc = await scriptedPages(options), context = await browser.newContext({ viewport: { width: 1440, height: 1000 } }), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await context.close(); await pc.close(); assert.deepEqual(errors, []); });
  pc.model.clearOut.files = FILES; await page.clock.install(); prepare?.(pc.model); await page.goto(pc.origin + at);
  return { page, model: pc.model, posts: () => pc.model.posts.filter(post => post.route === 'clear-out').map(post => post.body), note: text => page.locator('#old-note').getByText(text, { exact: true }).waitFor() };
}

test('nothing is ticked at first, and only what he ticked and confirmed is asked for', async t => {
  const f = await open(t), { page } = f, box = name => page.getByRole('checkbox', { name }), button = page.locator('#old-delete');
  await box(/starting lineup/).waitFor(); assert.equal(await page.locator('#old-groups input:checked').count(), 0); assert.equal(await button.isDisabled(), true);
  assert.deepEqual(await page.locator('#old-groups legend').allTextContents(), ['Last season · 3 items, 1.4 GB', 'This season, not used by a coming game · 1 item, 500 MB']);
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 900 }); await page.locator('#old-files').scrollIntoViewIfNeeded(); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); await evidenceShot(page, path.join(evidence, 'old-files-' + width + '.png')); }
  await box('Tick all of these').first().check(); assert.equal(await button.textContent(), 'Delete 3 items, 1.4 GB…'); await box(/very long name/).uncheck(); assert.equal(await box('Tick all of these').first().isChecked(), false);
  assert.equal(await button.textContent(), 'Delete 2 items, 24 MB…'); await button.focus(); await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'old-question'); assert.match(await page.locator('#old-question').textContent(), /^Delete 2 items \(24 MB\) from this PC\?/); assert.equal(await box(/very long name/).isDisabled(), true);
  await evidenceShot(page, path.join(evidence, 'old-files-question.png')); await page.keyboard.press('Escape'); assert.equal(await page.locator('#old-confirm').isVisible(), false); assert.equal(await page.evaluate(() => document.activeElement.id), 'old-delete'); assert.deepEqual(f.posts(), []);
  await button.click(); await page.getByRole('button', { name: 'Delete from this PC' }).click(); await f.note('Deleting…'); assert.deepEqual(f.posts(), [{ files: [FILES[0].id, FILES[2].id] }]); assert.equal(await button.isVisible(), false);
  Object.assign(f.model.clearOut, { clearing: false, reading: true }); await page.clock.runFor(3000); await f.note('Checking the files on this PC…');
  Object.assign(f.model.clearOut, { reading: false, files: FILES.slice(1), last: { asked: 2, cleared: 1, bytes: 24e6, code: null } }); await page.clock.runFor(16000);
  await f.note('1 item deleted, 24 MB freed. 1 item stayed, because a file is open or needed after all.'); assert.equal(await page.locator('#old-groups input:checked').count(), 0); await evidenceShot(page, path.join(evidence, 'old-files-done.png'));
});
test('a tick stays while the list is read again, and a file that is needed after all takes the question back', async t => {
  const f = await open(t), { page } = f; await page.getByRole('checkbox', { name: /starting lineup/ }).check(); f.model.clearOut.files = [...FILES, row('5', 'unused', 'graphic', 'Synthetic late one', 5000)];
  await page.clock.runFor(16000); await page.getByText('Synthetic late one').waitFor(); assert.equal(await page.getByRole('checkbox', { name: /starting lineup/ }).isChecked(), true);
  await page.locator('#old-delete').click(); f.model.clearOut.files = FILES.slice(1); await page.clock.runFor(16000); await page.locator('#old-confirm').waitFor({ state: 'hidden' }); assert.deepEqual(f.posts(), []);
  await f.note('The list changed, so nothing was deleted. Look at it again.'); assert.equal(await page.evaluate(() => document.activeElement.id), 'old-heading');
});
test('why nothing can go now, an empty list, a refusal and another computer each say so', async t => {
  const f = await open(t, { prepare: model => { model.clearOut.files = []; model.clearOut.code = 'CLEAR_OUT_GAME_NEAR'; } }); await f.note('A game is on or starts within the hour. Do this once it has ended.'); await evidenceShot(f.page, path.join(evidence, 'old-files-game.png'));
  f.model.clearOut.code = null; await f.page.clock.runFor(16000); await f.note('No old files are on this PC.');
  f.model.clearOut.files = FILES; f.model.answers['clear-out'] = []; await f.page.clock.runFor(16000); await f.page.getByRole('checkbox', { name: /starting lineup/ }).check(); await f.page.locator('#old-delete').click();
  f.model.answers['clear-out'] = [[409, { ok: false, code: 'CLEAR_OUT_IN_USE' }]]; await f.page.getByRole('button', { name: 'Delete from this PC' }).click(); await f.note('Something is on or ready to go on. Press Stop on Game Day first.');
  const away = await open(t, { prepare: model => { model.clearOut.here = false; } }); await away.note('Files can only be deleted at the PC they are on, so do this there.'); assert.equal(await away.page.locator('#old-groups input:enabled').count(), 0); assert.equal(await away.page.locator('#old-delete').isVisible(), false);
  const own = await open(t, { sourceMode: false }); assert.equal(await own.page.locator('#old-files').isVisible(), false);
});
test('Game Day says that last season’s files are here, and leads to them', async t => {
  const f = await open(t, { at: '/game-day', prepare: model => { model.clearOut.reading = true; } }); await until(() => f.model.reads['clear-out']); f.model.clearOut.reading = false; await f.page.clock.runFor(6000); await f.page.getByText('Last season’s files are still on this PC.').waitFor(); await f.page.locator('#old-season').scrollIntoViewIfNeeded(); await evidenceShot(f.page, path.join(evidence, 'old-files-game-day.png'));
  await f.page.getByRole('link', { name: 'Choose what to delete' }).click(); await f.page.getByRole('heading', { name: 'Clear out old files' }).waitFor();
  const none = await open(t, { at: '/game-day', prepare: model => { model.clearOut.files = FILES.slice(3); } }); await none.page.waitForTimeout(300); assert.equal(await none.page.locator('#old-season').isVisible(), false);
});
