'use strict';
// The weather delay in real browsers: the weather page read live (a made-up one), what an output shows, Game Day and Settings.
// ADR: docs/adr/weather-delay.md
const nodeTest = require('node:test'), { before, after } = nodeTest;
const test = (name, fn) => nodeTest.test(name, { timeout: 120000 }, fn);
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const { evidenceShot } = require('./evidence-shot.cjs');
const { stageSnapshot } = require('../../scripts/lib/media-snapshot.cjs');
const { createPresentationHost } = require('../../scripts/lib/presentation-host.cjs');
const { createWeatherDelay } = require('../../scripts/lib/weather-delay.cjs');
const { weatherSite } = require('../fixtures/weather-site.cjs');
const { scriptedPages, openPage, game, output } = require('../fixtures/game-day-scripted.cjs');
const evidence = process.env.PIRAIDERS_UI_EVIDENCE_DIR ? path.resolve(process.env.PIRAIDERS_UI_EVIDENCE_DIR) : path.resolve(__dirname, '../../build/game-day-ui-browser');
const executablePath = process.env.PIRAIDERS_BROWSER_EXECUTABLE || undefined;
// The workflows install only the shell of the browser, beside where the whole one would be.
const shell = () => chromium.executablePath().replace(/chromium-(\d+)/, 'chromium_headless_shell-$1').replace(/chrome-([a-z0-9-]+)([\\/])chrome(\.exe)?$/, 'chrome-headless-shell-$1$2chrome-headless-shell$3');
let browser;
before(async () => { await fs.mkdir(evidence, { recursive: true }); browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ['--no-sandbox'] }); });
after(() => browser?.close());
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label, ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return; await wait(50); } throw Error('Timed out: ' + label); }
// What uses the folder is closed before it is removed: Windows never lets go of a file that is in use.
async function folder(t, close) { const value = await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders weather ')); t.after(async () => { await close(); await fs.rm(value, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }); return value; }
// The real reader over a made-up page, in the browser of the tests, up to a picture the crew agreed to.
async function live(t, { times, agree = true } = {}) {
  let weather = null, site = null; const root = await folder(t, async () => { await weather?.close(); await site?.close(); }); site = await weatherSite(); site.strike(1500);
  weather = createWeatherDelay({ folder: root, home: site.url, browser: () => executablePath || shell(), args: ['--no-sandbox', '--headless=new'], ...(times ? { times } : {}) });
  await weather.show(); await until(async () => { try { await weather.use(); return true; } catch (error) { assert.ok(['WEATHER_NO_PAGE', 'WEATHER_NOT_READ'].includes(error.code), error.code); return false; } }, 'the page is there');
  await weather.setCrop(site.crop); await until(() => weather.state().frame, 'the first picture');
  if (agree) assert.equal(weather.agree(weather.state().frame), true);
  return { root, site, weather, on: () => weather.notice().picture !== null };
}
const covered = (f, code, ms) => until(() => !f.on() && f.weather.state().code === code, code, ms), back = f => until(f.on, 'the countdown is back');

test('the countdown of the page is shown only while it runs: a frozen page or one with a message over it is covered', async t => {
  const f = await live(t, { agree: false }), { site, weather } = f;
  assert.equal(f.on(), false, 'nothing goes on a board before the crew saw it'); assert.equal(weather.agree('0'.repeat(16)), false); assert.equal(f.on(), false);
  assert.equal(weather.agree(weather.state().frame), true); assert.equal(f.on(), true);
  const now = weather.notice(), png = PNG.sync.read(now.bytes); assert.deepEqual([png.width, png.height], [800, 320], 'the crop alone, twice as sharp'); assert.deepEqual([...png.data.subarray(0, 3)], [187, 0, 0]);
  await fs.writeFile(path.join(evidence, 'weather-crop.png'), now.bytes);
  site.strike(1800); await until(() => weather.state().frame !== now.picture && f.on(), 'a new strike');
  site.state.frozen = true; await until(() => !f.on(), 'a frozen page is covered', 20000); site.state.frozen = false; await back(f);
  site.state.covered = true; await until(() => !f.on(), 'a message over it');
  assert.equal(weather.notice().covered, 'Delay in effect. Wait for the announcement.');
});

test('a page that moved its countdown, lost its connection or ended the delay is covered, and nothing says all clear', async t => {
  const f = await live(t, { times: { pingMs: 500, heardMs: 2500 } }), { site, weather } = f;
  site.state.moved = true; await until(() => !f.on(), 'moved'); site.state.moved = false; await back(f);
  site.cut(); await covered(f, 'WEATHER_NO_ANSWER'); site.cut(false); await back(f);
  site.strike(3); await covered(f, 'WEATHER_NO_COUNTDOWN'); assert.doesNotMatch(JSON.stringify({ ...weather.notice(), bytes: null }), /clear/i);
});

test('the page is loaded again and again without a gap; one that does not come, or another page instead, covers it', async t => {
  const f = await live(t, { times: { reloadMs: 3000 } }), { site, weather } = f, loads = () => site.asked.filter(row => row.url === '/lightning').length, first = loads();
  const end = Date.now() + 9000; while (Date.now() < end) { assert.equal(f.on(), true, 'no gap while it loads'); await wait(50); } assert.ok(loads() - first >= 2);
  // A page address that answers without a page leaves the old one standing: it is not new, so it is covered.
  site.state.empty = true; await until(() => !f.on(), 'the reload brought nothing', 15000); for (let i = 0; i < 80; i++) { assert.equal(f.on(), false); await wait(50); } site.state.empty = false; await until(f.on, 'loaded again', 30000);
  site.state.login = true; const left = Date.now(); await covered(f, 'WEATHER_MOVED', 8000); assert.ok(Date.now() - left < 6000); site.state.login = false;
  await weather.show(); await assert.rejects(weather.setCrop({ x: 0, y: 0, width: 1, height: 1 }), { code: 'INVALID_REQUEST' });
});

test('a sign-in covers it at once and is never touched, also one in a frame', async t => {
  const f = await live(t), { site, weather, root } = f;
  site.state.framed = true; await covered(f, 'WEATHER_SIGN_IN', 5000); await weather.show(); await assert.rejects(weather.use(), { code: 'WEATHER_SIGN_IN' }); assert.equal(weather.state().phase, 'hands');
  site.state.signedOut = true; await wait(1500);
  await weather.show(); assert.deepEqual([weather.state().phase, weather.state().code, f.on()], ['hands', 'WEATHER_HANDS', false]);
  await assert.rejects(weather.use(), { code: 'WEATHER_SIGN_IN' }); assert.equal(weather.state().phase, 'hands');
  await assert.rejects(weather.whole(), { code: 'WEATHER_CLOSED' }, 'no picture of a sign-in');
  assert.ok(site.asked.filter(row => row.url.startsWith('/favicon.ico?piraiders=')).every(row => row.cookie === null));
  const kept = JSON.parse(await fs.readFile(path.join(root, 'weather-delay.json'), 'utf8')); assert.deepEqual(Object.keys(kept).sort(), ['address', 'crop', 'message', 'title']); assert.equal(kept.address, site.url);
  await weather.close(); assert.deepEqual([weather.state().phase, f.on()], ['closed', false]);
});

test('an output shows the notice over what plays; without the Engine’s word the countdown is covered; Stop leaves black', async t => {
  let host = null, context = null; const root = await folder(t, async () => { await host?.close(); await context?.close(); }), source = path.join(root, 'source'); await fs.mkdir(source); const flat = (rgb, width, height) => { const png = new PNG({ width, height }); for (let i = 0; i < png.data.length; i += 4) png.data.set([...rgb, 255], i); return PNG.sync.write(png); };
  await fs.writeFile(path.join(source, '01.png'), flat([240, 20, 20], 160, 90)); const staged = await stageSnapshot({ sourceDir: source, cacheDir: path.join(root, 'cache'), quietMs: 0 });
  let number = 1, notice = { title: 'LIGHTNING DELAY', message: 'Go inside.\nStay there.', covered: 'Delay in effect. Wait for the announcement.', picture: null, bytes: null };
  const picture = rgb => { notice = { ...notice, picture: String(number++).padStart(16, '0'), bytes: flat(rgb, 800, 320) }; };
  host = await createPresentationHost({ snapshotDir: staged.snapshotDir, commandTimeoutMs: 4000, controllerOptions: { mode: 'manual' }, readNotice: () => notice });
  context = await browser.newContext({ viewport: { width: 1920, height: 1080 } }); const page = await context.newPage();
  await page.goto(host.getProgramURL()); await until(() => host.snapshot().renderer.ready, 'renderer'); const shot = name => page.screenshot({ path: path.join(evidence, name) }), middle = async () => { const png = PNG.sync.read(await page.screenshot()), i = (540 * 1920 + 960) * 4; return [...png.data.subarray(i, i + 3)]; };
  assert.equal((await host.dispatch('launch')).ok, true); picture([20, 160, 60]); assert.equal((await host.dispatch('delay')).ok, true);
  const words = page.getByText(notice.covered, { exact: true }); assert.equal(await words.isVisible(), false); assert.deepEqual(await middle(), [20, 160, 60]); await shot('weather-output-countdown.png');
  assert.deepEqual([(await host.dispatch('launch')).code, (await host.dispatch('next')).ok, host.snapshot().controller.state], ['DELAY_ON', false, 'delay'], 'nothing plays over it');
  picture([20, 60, 200]); await until(async () => String(await middle()) === '20,60,200', 'the next picture');
  notice = { ...notice, picture: null, bytes: null }; await words.waitFor({ timeout: 3000 }); await shot('weather-output-covered.png');
  picture([20, 160, 60]); await words.waitFor({ state: 'hidden' });
  // The Engine stops answering: the page's own clock covers it.
  await context.route('**/weather-delay/**', () => {}); await words.waitFor({ timeout: 6000 }); await context.unroute('**/weather-delay/**'); await words.waitFor({ state: 'hidden', timeout: 8000 });
  // One picture that never arrives does not end the asking; it is covered, then the next one shows.
  picture([20, 60, 200]); Object.defineProperty(notice.bytes, 'length', { value: notice.bytes.length + 1000 }); await words.waitFor({ timeout: 6000 }); picture([20, 60, 200]); await until(async () => String(await middle()) === '20,60,200', 'asked again', 8000);
  // Long words get smaller; the countdown keeps its size and nothing runs over anything.
  for (const [title, message] of [['W'.repeat(40), 'One\nTwo\nThree\nFour'], ['LIGHTNING DELAY FOR EVERY FIELD AND LOT', 'Please go to your car or inside now. '.repeat(5).trim()]]) for (const shown of [true, false]) {
    notice = { ...notice, title, message }; if (shown) picture([20, 160, 60]); else notice = { ...notice, picture: null, bytes: null }; await page.getByText(title, { exact: true }).waitFor(); await words.waitFor({ state: shown ? 'hidden' : 'visible' });
    const at = await page.evaluate(() => { const box = name => { const r = document.querySelector('.piraiders-delay-' + name).getBoundingClientRect(); return [r.top, r.bottom]; }, wide = document.querySelector('.piraiders-delay-title'); return { title: box('title'), stage: box('stage'), message: box('message'), fits: wide.scrollWidth <= wide.clientWidth }; });
    assert.ok(at.fits && at.title[1] <= at.stage[0] && at.stage[1] <= at.message[0] && at.message[1] <= 1080 - 17 && at.stage[1] - at.stage[0] >= 440, JSON.stringify(at)); await shot('weather-output-long-' + (shown ? 'countdown' : 'covered') + '-' + message.length + '.png');
  }
  assert.equal((await host.dispatch('stop')).ok, true); assert.deepEqual(await middle(), [0, 0, 0]); assert.equal(await page.locator('.piraiders-delay').count(), 0); assert.equal((await host.dispatch('launch')).ok, true);
});

async function open(t, address, ready, { width = 1440, prepare } = {}) {
  const pc = await scriptedPages(), context = await browser.newContext({ viewport: { width, height: 1000 } }), page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await context.close(); await pc.close(); assert.deepEqual(errors, []); }); prepare?.(pc.model); await openPage(page, pc.origin + address, ready(page)); return { page, model: pc.model, posts: () => pc.model.posts.map(({ route, body }) => [route, body]) };
}
const connected = page => page.getByText('Connected to application', { exact: true });

test('Game Day: the crew sees the picture first, puts it on by hand and takes it down with a Stop', async t => {
  const f = await open(t, '/game-day', connected, { prepare: model => { model.active = game([output(1, { state: 'showing', item: 1 }), output(2), output(3, { empty: true, state: 'off', sending: false })]); } }), { page, model } = f;
  assert.equal(model.reads.weather, undefined, 'closed, it asks nothing'); await page.locator('#weather-open').focus(); await page.keyboard.press('Enter');
  const put = page.getByRole('button', { name: 'Put it on', exact: true }), down = page.getByRole('button', { name: 'Take it down', exact: true }); await put.waitFor(); await page.getByText('The countdown is live.', { exact: true }).waitFor(); assert.equal(await down.isVisible(), false);
  assert.equal(await page.locator('#weather-output option[value="3"]').isDisabled(), true); await evidenceShot(page, path.join(evidence, 'weather-game-day-1440.png'));
  await page.locator('#weather-board summary').focus(); await page.keyboard.press('Enter'); await put.waitFor({ state: 'hidden' }); await page.waitForFunction(() => document.activeElement.id === 'weather-open'); assert.equal(await page.locator('#weather-open').getAttribute('aria-expanded'), 'false');
  await page.keyboard.press('Enter'); await put.waitFor(); assert.equal(await page.locator('#weather-open').getAttribute('aria-expanded'), 'true');
  model.answers['weather-show'] = [[409, { ok: false, code: 'WEATHER_PICTURE_OLD' }]]; await put.click(); await page.getByText('The countdown changed while you pressed, so nothing was put on. Look at it again, then press again.', { exact: true }).waitFor();
  await put.click(); await page.getByText('On Output 1, Output 2 now. Taking it down leaves the output black.', { exact: true }).waitFor();
  assert.deepEqual(f.posts().at(-1), ['weather-show', { output: 'all', picture: 'a'.repeat(16), expectedEventId: 'game-a', expectedSelection: 4 }]);
  await page.locator('#weather-board').scrollIntoViewIfNeeded(); await evidenceShot(page, path.join(evidence, 'weather-game-day-on-1440.png'));
  await down.click(); await page.getByText('Not on an output.', { exact: true }).waitFor(); assert.deepEqual(f.posts().slice(-2).map(row => [row[0], row[1].action, row[1].output]), [['command', 'stop', 1], ['command', 'stop', 2]]);
  Object.assign(model.weather, { code: 'WEATHER_NO_ANSWER', frame: null }); const bare = page.getByRole('button', { name: 'Put it on without the countdown', exact: true }); await bare.waitFor(); await page.getByText('The weather service does not answer. Look at this PC’s internet connection.', { exact: true }).waitFor();
  await page.getByLabel('Show it on', { exact: true }).selectOption('2'); await bare.click(); await page.getByText('On Output 2 now. Taking it down leaves the output black.', { exact: true }).waitFor(); assert.deepEqual(f.posts().at(-1)[1].picture, null);
  await page.setViewportSize({ width: 390, height: 900 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0); await evidenceShot(page, path.join(evidence, 'weather-game-day-390.png'));
  Object.assign(model.weather, { title: 'LIGHTNING DELAY FOR EVERY FIELD AND LOT', message: 'One\nTwo\nThree\nFour', frame: 'b'.repeat(16), code: null }); await page.locator('#weather-picture').waitFor(); await wait(1200);
  const room = await page.evaluate(() => { const all = ['title', 'picture', 'says'].map(name => document.getElementById('weather-' + name).getBoundingClientRect()), box = document.querySelector('.weather-preview').getBoundingClientRect(); return all[0].bottom <= all[1].top + 1 && all[1].bottom <= all[2].top + 1 && all[2].bottom <= box.bottom && all[1].height >= box.height * .3 ? [] : [box, ...all].map(r => [r.top, r.bottom]); }); await evidenceShot(page, path.join(evidence, 'weather-game-day-long-390.png')); assert.deepEqual(room, []);
  assert.doesNotMatch(await page.locator('body').innerText(), /WEATHER_|undefined/);
});

test('Settings: the window, the part of the page and the words; another device can only change the words', async t => {
  const f = await open(t, '/game-day/settings#weather', connected, { prepare: model => { Object.assign(model.weather, { phase: 'closed', code: 'WEATHER_CLOSED', frame: null, crop: null }); } }), { page, model } = f, press = name => page.getByRole('button', { name, exact: true }).click(), enabled = name => page.locator('button[aria-disabled=false]', { hasText: name }).waitFor();
  await enabled('Open the weather window'); await page.locator('#weather-use').click({ force: true }); assert.deepEqual(f.posts(), []); await press('Open the weather window'); await enabled('Use this page');
  await press('Use this page'); await enabled('Choose the part to show'); await page.getByText('No part of the page is chosen yet.', { exact: false }).waitFor(); await press('Choose the part to show'); await page.locator('#weather-page').waitFor();
  const box = await page.locator('#weather-surface').boundingBox(), at = (x, y) => page.mouse.move(box.x + box.width * x, box.y + box.height * y); await at(.25, .25); await page.mouse.down(); await at(.5, .5); await at(.75, .5); await page.mouse.up();
  const width = Number(await page.getByLabel('Width', { exact: true }).inputValue()), left = page.getByLabel('From the left', { exact: true }); assert.ok(Math.abs(width - 640) <= 4, String(width)); await evidenceShot(page, path.join(evidence, 'weather-settings-crop-1440.png'));
  await left.fill('1200'); await press('Save this part'); await page.getByText('Draw a larger box, inside the page.', { exact: true }).waitFor(); await left.fill('100'); await press('Save this part'); await page.getByText('Saved. Check it on Game Day, under Weather delay, before a game needs it.', { exact: true }).waitFor(); assert.deepEqual([f.posts().at(-1)[0], f.posts().at(-1)[1].x, f.posts().at(-1)[1].width], ['weather-crop', 100, width]);
  await page.getByLabel('Title', { exact: true }).fill('Weather delay'); await page.getByLabel('Message', { exact: true }).fill('Go inside.\nStay there.'); await wait(1500); await press('Save the words'); await page.getByText('Saved. An output that shows the notice changes at once.', { exact: true }).waitFor(); assert.deepEqual(f.posts().at(-1), ['weather-words', { title: 'Weather delay', message: 'Go inside.\nStay there.' }]);
  model.weather.here = false; await page.getByText('Open the window and choose the part to show on the stadium PC itself.', { exact: true }).waitFor(); for (const name of ['Go back to the weather window', 'Use this page', 'Choose the part to show']) assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0, name); assert.equal(await page.getByRole('button', { name: 'Save the words', exact: true }).count(), 1);
});
