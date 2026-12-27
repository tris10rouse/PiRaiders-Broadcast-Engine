'use strict';
// Graphics on Game Day and in the Library in a real browser: the fields of the one he chose, Update, what the page says
// about one that is not ready, and a test play of a real (made-up) package. Every name is synthetic.
const nodeTest = require('node:test'), { before, after } = nodeTest;
const test = (name, fn) => nodeTest.test(name, { timeout: 90000 }, fn);
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { chromium } = require('playwright');
const { evidenceShot } = require('./evidence-shot.cjs');
const { scriptedPages, game, item, output } = require('../fixtures/game-day-scripted.cjs');
const graphics = require('../fixtures/graphics-packages.cjs');
const { createGraphicsStore } = require('../../scripts/lib/graphics-store.cjs');
const { createGraphicTestPlay } = require('../../scripts/lib/graphics-test-play.cjs');
const evidence = process.env.PIRAIDERS_UI_EVIDENCE_DIR ? path.resolve(process.env.PIRAIDERS_UI_EVIDENCE_DIR) : path.resolve(__dirname, '../../build/game-day-ui-browser');
let browser;
before(async () => { const executablePath = process.env.PIRAIDERS_BROWSER_EXECUTABLE; await fs.mkdir(evidence, { recursive: true }); browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ['--no-sandbox'] }); });
after(() => browser?.close());

const field = (name, label, kind, value, extra) => ({ name, label, kind, sent: value, value, private: false, ...extra });
const FIELDS = () => [field('title', 'Title', 'textfield', 'Synthetic night'), field('note', 'Line under it', 'textarea', 'First line\nSecond line'),
  field('look', 'Look', 'dropdown', 'dark', { choices: [{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }] }), field('homeColor', 'Home color', 'color', '#123456'), field('personName', 'Name on the graphic', 'textfield', '', { private: true })];
const graphicItem = (id, name, out, extra) => item(id, name, out, null, { graphic: { picture: 'graphic-' + 'a'.repeat(64), fields: FIELDS() }, ...extra });
async function open(t, { width = 1440, height = 1100, on = false, prepare, at = '', address } = {}) {
  const pc = await scriptedPages({}), context = await browser.newContext({ viewport: { width, height } }), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await context.close(); await pc.close(); assert.deepEqual(errors, []); });
  const model = pc.model, lineup = model.lineups['game-a'];
  lineup.items.push(graphicItem('gfx-one', 'Synthetic matchup', 1), graphicItem('gfx-late', 'Synthetic late graphic', 3, { state: 'WAITING', code: 'GRAPHIC_ARRIVING', graphic: { picture: null, fields: null } }), graphicItem('gfx-bad', 'Synthetic refused graphic', 3, { state: 'COULD_NOT_LOAD', code: 'GRAPHIC_REFUSED', graphic: { picture: null, fields: null } }));
  lineup.graphics = { code: null, missingLogos: [] };
  if (on) { model.active = game([output(1), output(2), output(3)]); model.active.runtime.lineup = [...model.active.runtime.lineup, { id: 'gfx-one', output: 1, count: 1 }]; }
  prepare?.(model); await page.goto((address || pc.origin) + '/game-day' + at);
  return { page, model };
}
const choose = (page, name) => page.locator('main [data-item]', { hasText: name }).click();
const says = (page, text) => page.locator('#notice').getByText(text, { exact: true }).waitFor();
const about = (page, text) => page.locator('#graphic-about').getByText(text, { exact: true }).waitFor();

test('a graphic on its output: its fields open below when it is chosen, Update sends only what changed, and typing outlives every read', async t => {
  const { page, model } = await open(t, { on: true });
  await page.getByText('Graphic', { exact: true }).first().waitFor();
  await page.locator('[data-play="gfx-one"]').click(); await says(page, 'Synthetic matchup is on Output 1.'); await choose(page, 'Synthetic matchup');
  await page.locator('.output[data-output="1"] .item-note').getByText('Graphic, on now', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('.output[data-output="1"] img').naturalWidth === 160);
  assert.equal(await page.locator('.output[data-output="1"] [data-part=stage-note]').innerText(), 'No live picture. Sample, not the live words.');
  assert.equal(await page.locator('#selected-place').textContent(), 'On Output 1 now.'); assert.equal(await page.locator('#slideshow').isVisible(), false);
  assert.deepEqual(await page.locator('.graphic-field label').allTextContents(), ['Title', 'Line under it', 'Look', 'Home color', 'Name on the graphic']);
  assert.deepEqual(await page.locator('[data-field]').evaluateAll(all => all.map(input => [input.tagName, input.value])), [['INPUT', 'Synthetic night'], ['TEXTAREA', 'First line\nSecond line'], ['SELECT', 'dark'], ['INPUT', '#123456'], ['INPUT', '']]);
  await about(page, 'This is what the output shows.'); assert.equal(await page.locator('#graphic-update').getAttribute('aria-disabled'), 'true');
  await page.getByLabel('Title', { exact: true }).fill('Changed here'); await page.getByLabel('Look', { exact: true }).selectOption('light'); await about(page, 'Not on the output yet. Press Update.');
  model.lineups['game-a'].items.at(-3).graphic.fields[3].value = '#654321'; await page.waitForFunction(() => document.querySelector('[data-field=homeColor]').value === '#654321', null, { timeout: 15000 });
  assert.equal(await page.getByLabel('Title', { exact: true }).inputValue(), 'Changed here', 'a read never takes away what he types');
  await page.getByLabel('Title', { exact: true }).focus(); await page.keyboard.press('Enter'); await says(page, 'Synthetic matchup is updated on its output.'); await about(page, 'This is what the output shows.');
  assert.deepEqual(model.posts.filter(row => row.route === 'graphic').map(row => row.body), [{ eventId: 'game-a', itemId: 'gfx-one', values: { title: 'Changed here', look: 'light' } }]);
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 1100 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, true); await evidenceShot(page, path.join(evidence, 'graphics-on-' + width + '.png')); }
  await page.locator('.output[data-output="1"] [data-action=next]').click(); await says(page, 'Next on Output 1.'); await page.locator('.output[data-output="1"] [data-part=stage-note]').getByText('No live picture. This one was chosen.', { exact: true }).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /\b[A-Z0-9]+_[A-Z0-9_]+\b|\b[a-f0-9]{12,}\b|gfx-|undefined|null/);
});

test('before the game: the words are kept, a refusal says why and keeps the typing, and a slideshow still has its own buttons', async t => {
  const { page, model } = await open(t); await choose(page, 'Synthetic matchup'); await about(page, 'It plays with these words. They count for this game only.');
  model.answers.graphic = [[422, { ok: false, code: 'GRAPHIC_TEXT_REFUSED' }]];
  await page.getByLabel('Name on the graphic', { exact: true }).fill('<synthetic>'); await about(page, 'Not kept yet. Press Update.'); await page.locator('#graphic-update').press('Enter');
  await page.locator('#notice').getByText(/^Those words can’t be used here\./).waitFor(); assert.equal(await page.getByLabel('Name on the graphic', { exact: true }).inputValue(), '<synthetic>');
  await choose(page, 'Synthetic sponsor loop'); assert.equal(await page.locator('#graphic-form').isVisible(), false); assert.equal(await page.locator('#slideshow').isVisible(), true);
  await choose(page, 'Synthetic matchup'); assert.equal(await page.getByLabel('Name on the graphic', { exact: true }).inputValue(), '<synthetic>');
  await page.getByLabel('Name on the graphic', { exact: true }).fill('Synthetic Person'); await page.locator('#graphic-update').click(); await says(page, 'Synthetic matchup keeps these words for this game.');
  assert.equal(await page.getByText('Stays on this PC.', { exact: true }).count(), 1);
});

test('an Update that did not reach the output can be pressed again, keeps the keyboard’s place, and a big lineup still loads', async t => {
  const many = Array.from({ length: 60 }, (_, n) => graphicItem('gfx-many-' + n, 'Synthetic extra ' + n, 2, { graphic: { picture: null, fields: Array.from({ length: 30 }, (_, at) => field('f' + at, 'Field ' + at, 'textfield', 'Synthetic words ' + at)) } }));
  const { page, model } = await open(t, { on: true, prepare: value => { value.lineups['game-a'].items.push(...many); } }), lineup = model.lineups['game-a'];
  await page.locator('[data-play="gfx-one"]').click(); await says(page, 'Synthetic matchup is on Output 1.'); await choose(page, 'Synthetic matchup'); await about(page, 'This is what the output shows.');
  model.answers.graphic = [[503, { ok: false, code: 'COMMAND_FAILED' }]]; await page.getByLabel('Title', { exact: true }).fill('Second try'); await page.locator('#graphic-update').focus(); await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#notice').dataset.tone === 'error'); lineup.items.find(row => row.id === 'gfx-one').graphic.fields[0].value = 'Second try';
  await about(page, 'The last Update did not go through. Press Update again.'); assert.equal(await page.evaluate(() => document.activeElement.id), 'graphic-update'); await page.keyboard.press('Enter');
  await says(page, 'Synthetic matchup is updated on its output.'); await about(page, 'This is what the output shows.'); assert.equal(await page.evaluate(() => document.activeElement.id), 'graphic-update');
  assert.deepEqual(model.posts.filter(row => row.route === 'graphic').map(row => row.body.values), [{ title: 'Second try' }, { title: 'Second try' }]);
});

test('a graphic with no standings says so, and its table can be typed', async t => {
  const table = value => ({ state: value ? 'READY' : 'WAITING', code: value ? null : 'GRAPHIC_NO_STANDINGS', graphic: { picture: 'graphic-' + 'a'.repeat(64), fields: [field('standings', 'Standings', 'textarea', value)] } });
  const { page, model } = await open(t, { prepare: value => { value.lineups['game-a'].items.push(graphicItem('gfx-table', 'Synthetic standings', 2, table(''))); } });
  await page.locator('.output[data-output="2"] .item-note').getByText('Graphic, no standings yet', { exact: true }).waitFor(); await choose(page, 'Synthetic standings');
  await page.getByText('The Scheduler sent no standings for this graphic, so it can’t play yet. Type them here, or enter the winners in the Scheduler before the game.', { exact: true }).waitFor(); await about(page, 'It plays once its standings are filled in.');
  await page.getByText(/^One line for each school, best first: place\|code\|school/).waitFor();
  for (const width of [390, 1440]) { await page.setViewportSize({ width, height: 1100 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, true); await evidenceShot(page, path.join(evidence, 'graphics-no-standings-' + width + '.png')); }
  await page.getByLabel('Standings', { exact: true }).fill('1|SYN|Synthetic High|1-0|||'); await page.locator('#graphic-update').click(); await says(page, 'Synthetic standings keeps these words for this game.');
  Object.assign(model.lineups['game-a'].items.at(-1), table('1|SYN|Synthetic High|1-0|||')); await about(page, 'It plays with these words. They count for this game only.');
});

test('a graphic that is not ready says why, a missing logo is said before the game, and a change that waits too', async t => {
  const { page, model } = await open(t, { prepare: value => { value.lineups['game-a'].graphics = { code: null, missingLogos: ['AAA', 'BBB'], missingNames: ['Synthetic Hawks', null] }; } });
  await page.getByText('The logos of Synthetic Hawks and a school with no name yet are not on this PC, so this game’s graphics play without them. See Settings › Logos.', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('.output[data-output="3"] .item-note').allTextContents(), ['Graphic, still arriving', 'Graphic, can’t play']);
  await choose(page, 'Synthetic refused graphic'); await page.getByText('This graphic did not pass this PC’s checks, so it can’t play. Export it again, then add it again in the Scheduler.', { exact: true }).waitFor(); assert.equal(await page.locator('#graphic-form').isVisible(), false);
  await evidenceShot(page, path.join(evidence, 'graphics-not-ready-1440.png'));
  await choose(page, 'Synthetic late graphic'); await page.getByText('This graphic is still being copied to this PC. It loads by itself while no game is on.', { exact: true }).waitFor();
  model.lineups['game-a'].graphics = { code: 'GRAPHICS_CHANGE_WAITS', missingLogos: ['AAA'], missingNames: ['Synthetic Hawks'] };
  await page.getByText('The Scheduler changed this game’s graphics. The change comes in when the game is over. The logo of Synthetic Hawks is not on this PC, so this game’s graphics play without it. See Settings › Logos.', { exact: true }).waitFor({ timeout: 15000 });
});

test('a test play in the Library plays the real package in a frame with no way to the page, and stops it', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders test play ')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bytes = graphics.pack(), sha = require('node:crypto').createHash('sha256').update(bytes).digest('hex'), graphic = await createGraphicsStore({ root }).put(sha, bytes, { active() {} }), plays = createGraphicTestPlay();
  const pages = await scriptedPages({}); t.after(() => pages.close());
  // The page and the frame come from one address, as on the PC.
  const front = http.createServer((req, res) => plays.handle(req, res, () => { const up = http.request(pages.origin + req.url, { method: req.method, headers: req.headers }, answer => { const headers = { ...answer.headers }; if (req.url === '/game-day/library') headers['content-security-policy'] += "; frame-src 'self'"; res.writeHead(answer.statusCode, headers); answer.pipe(res); }); req.pipe(up); }));
  front.listen(0, '127.0.0.1'); await once(front, 'listening'); t.after(() => { front.closeAllConnections(); front.close(); });
  pages.model.library = { media: pages.model.library.media.slice(0, 1), more: 0, graphics: [{ id: 'graphic-' + sha, name: 'Synthetic matchup', games: 1 }] };
  const frame = plays.start(graphic); pages.model.answers['graphic-test/graphic-' + sha] = [[200, { ok: true, frame }]];
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } }), page = await context.newPage(); t.after(() => context.close());
  await page.goto('http://127.0.0.1:' + front.address().port + '/game-day/library');
  await page.getByText('Graphic · Lined up in 1 game', { exact: true }).waitFor(); const steps = await page.evaluate(() => history.length);
  await page.getByRole('button', { name: 'Test play Synthetic matchup', exact: true }).press('Enter');
  await page.getByText('Playing with sample words.', { exact: true }).waitFor(); assert.equal(await page.evaluate(() => document.activeElement.id), 'test-heading');
  const inside = page.frames().find(value => value.url().includes('/piraiders/media/test-'));
  assert.equal(await inside.evaluate(() => origin), 'null'); assert.equal(await inside.evaluate(() => document.querySelectorAll('.piraiders-graphic').length), 1);
  assert.equal(await inside.evaluate(() => { try { return parent.document.title; } catch { return 'refused'; } }), 'refused');
  assert.equal(await inside.evaluate(() => fetch('/game-day/api/state').then(() => 'read', () => 'refused')), 'refused');
  await evidenceShot(page, path.join(evidence, 'graphics-test-play-1440.png'));
  await page.setViewportSize({ width: 390, height: 900 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, true); await evidenceShot(page, path.join(evidence, 'graphics-test-play-390.png'));
  await page.locator('#graphic-run').click(); await page.getByText('Stopped.', { exact: true }).waitFor(); assert.equal(await inside.evaluate(() => document.querySelectorAll('.piraiders-graphic').length), 0);
  await page.locator('#graphic-run').click(); await page.getByText('Playing with sample words.', { exact: true }).waitFor();
  // The frame leaves no step behind for the browser's Back, and Play tries again after a play that did not load.
  assert.equal(await page.evaluate(() => history.length), steps);
  await page.locator('#test-close').click(); pages.model.answers['graphic-test/graphic-' + sha] = [[503, { ok: false, code: 'STATE_UNAVAILABLE' }], [200, { ok: true, frame: plays.start(graphic) }]];
  await page.getByRole('button', { name: 'Test play Synthetic matchup', exact: true }).click(); await page.getByText('This graphic did not play here. Press Play to try again.', { exact: true }).waitFor();
  await page.locator('#graphic-run').click(); await page.getByText('Playing with sample words.', { exact: true }).waitFor(); assert.equal(await page.evaluate(() => history.length), steps);
  // A frame that was slow and then played after all: Stop stops it.
  const slow = page.frames().find(frame => /\/test-[a-f0-9]{64}$/.test(frame.url())); await slow.evaluate(() => { parent.postMessage({ graphicTest: 'failed' }, '*'); parent.postMessage({ graphicTest: 'playing' }, '*'); });
  await page.waitForTimeout(50); await page.locator('#graphic-run').click(); await page.getByText('Stopped.', { exact: true }).waitFor();
  await page.locator('#graphic-run').focus(); await page.keyboard.press('Escape'); assert.equal(await page.locator('#test-play').isHidden(), true);
  await page.getByRole('button', { name: 'Test play Synthetic sponsor loop', exact: true }).click(); await page.getByText('Picture 1 of 3', { exact: true }).waitFor(); assert.equal(await page.locator('#graphic-frame').isVisible(), false);
  assert.deepEqual(pages.model.posts, [], 'nothing is sent to an output');
});

test('videos on Game Day: length, end and sound, one still arriving and one that can’t play, and Video on the output that plays one', async t => {
  const film = (id, name, out, seconds, atEnd, sound, extra) => item(id, name, out, null, { video: { seconds, atEnd, sound }, ...extra });
  const { page } = await open(t, { on: true, prepare: model => { model.lineups['game-a'].items.push(film('vid-one', 'Synthetic hype video', 1, 75, 'hold', true), film('vid-late', 'Synthetic late video', 2, null, 'black', false, { state: 'WAITING', code: 'VIDEO_ARRIVING' }), film('vid-bad', 'Synthetic HDR video', 3, null, 'loop', false, { state: 'COULD_NOT_LOAD', code: 'VIDEO_HDR' })); model.active.runtime.lineup.push({ id: 'vid-one', output: 1, count: 1 }); } });
  const note = name => page.locator('.output [data-item]', { hasText: name }).locator('.item-note');
  await page.getByText('Video, 1:15', { exact: true }).waitFor(); assert.deepEqual([await note('Synthetic late video').textContent(), await note('Synthetic HDR video').textContent()], ['Video, still arriving', 'Video, can’t play']);
  await choose(page, 'Synthetic hype video'); assert.equal(await page.locator('#selected-place').textContent(), 'Lined up on Output 1. Video, 1:15. Its last picture stays when it is over. Its sound is sent.');
  assert.equal(await page.locator('#slideshow').isVisible(), false); assert.equal(await page.locator('#graphic-form').isVisible(), false); assert.equal(await page.locator('#graphic-problem').isVisible(), false);
  await page.locator('[data-play="vid-one"]').click(); await says(page, 'Synthetic hype video is on Output 1.'); await page.getByText('Video, on now', { exact: true }).waitFor();
  await page.locator('.output[data-output="1"] [data-part=stage-text]').getByText('Video', { exact: true }).waitFor(); assert.equal(await page.locator('.output[data-output="1"] img').isVisible(), false);
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 1100 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, true); await evidenceShot(page, path.join(evidence, 'videos-on-' + width + '.png')); }
  await choose(page, 'Synthetic HDR video'); await page.locator('#graphic-problem').getByText(/^This is an HDR or 10-bit video/).waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /VIDEO_|undefined|null/);
});
