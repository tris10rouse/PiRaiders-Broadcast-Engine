'use strict';
// Graphics on an output's own page, in the real browser: a made-up package played, updated and stopped beside pictures.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');
const { PNG } = require('pngjs');
const { stageSnapshot } = require('../../scripts/lib/media-snapshot.cjs');
const { createPresentationHost } = require('../../scripts/lib/presentation-host.cjs');
const { createGraphicsStore } = require('../../scripts/lib/graphics-store.cjs');
const { graphicPart } = require('../../scripts/lib/graphics-media.cjs');
const { pack, manifest, sha, lineupOf } = require('../fixtures/graphics-packages.cjs');
const { fixture: spxFixture } = require('../fixtures/game-day-spx.cjs');
const { keepSpxProjects, createSpxGraphicFiles } = require('../../scripts/lib/graphics-spx.cjs');
const RED = [240, 20, 20], GREEN = [0, 170, 0], BLACK = [0, 0, 0];
let browser;
before(async () => {
  const executablePath = process.env.PIRAIDERS_BROWSER_EXECUTABLE;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ['--no-sandbox'] });
});
after(async () => { await browser?.close(); });
async function until(check, label, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 15)); }
  throw Error('Timed out: ' + label);
}
async function pixel(page, expected) {
  const png = PNG.sync.read(await page.screenshot()), i = (Math.floor(png.height * .75) * png.width + Math.floor(png.width / 2)) * 4, actual = [...png.data.subarray(i, i + 3)];
  assert.ok(actual.every((v, n) => Math.abs(v - expected[n]) <= 8), actual + ' near ' + expected);
}
const script = (body, load = '') => `export default class extends HTMLElement {
  told(name) { (globalThis.told ||= []).push([this.localName, name]); }
  async load() { this.told('load'); ${load} this.style.background = '#0a0'; }
  async playAction() { this.told('play'); } async updateAction() { this.told('update'); }
  async stopAction() { this.told('stop'); } async dispose() { this.told('dispose'); } ${body} }`;
async function fixture(t, { graphics = [{}], options = {} } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders graphics '));
  let host, context;
  t.after(async () => { await host?.close(); await context?.close(); await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  async function pictures(colors) {
    const sourceDir = await fs.mkdtemp(path.join(root, 'source-'));
    for (const [n, rgb] of colors.entries()) { const png = new PNG({ width: 160, height: 90 }); for (let i = 0; i < png.data.length; i += 4) png.data.set([...rgb, 255], i); await fs.writeFile(path.join(sourceDir, n + '.png'), PNG.sync.write(png)); }
    return (await stageSnapshot({ sourceDir, cacheDir: path.join(root, 'cache'), quietMs: 0 })).snapshotDir;
  }
  const store = createGraphicsStore({ root: path.join(root, 'graphics') }), parts = [], stored = [];
  for (const [n, own] of graphics.entries()) {
    const bytes = pack(own), graphic = await store.put(sha(bytes), bytes, { active() {} }); stored.push(graphic);
    parts.push(graphicPart({ item: 'item-' + n, graphic, data: { homeName: 'SAMPLE', title: 'SENT' } }));
  }
  const media = await pictures([RED]);
  host = await createPresentationHost({ snapshotDir: [media, ...parts], commandTimeoutMs: 12000, controllerOptions: { mode: 'manual' },
    readLogo: async code => (code === 'ABC' ? { bytes: Buffer.from('logo') } : null), ...options });
  context = await browser.newContext({ viewport: { width: 960, height: 540 } });
  await context.route('**/*', route => (new URL(route.request().url()).origin === host.origin ? route.continue() : route.abort()));
  const page = await context.newPage(); await page.goto(host.getProgramURL()); // Only the first opening of the page: a busy Windows runner once needed more than 5 seconds.
  await until(() => host.snapshot().renderer.ready, 'ready', 15000);
  const press = async (action, part) => { const answer = await host.dispatch(action, part); assert.equal(answer.ok, true, action + ' ' + JSON.stringify(answer)); };
  return { root, host, page, context, parts, graphics: stored, media, pictures, press, told: () => page.evaluate(() => (globalThis.told || []).map(call => call.slice(1))) };
}
const names = calls => calls.map(call => call[0]);

test('a graphic plays in its place in the lineup, takes Update and leaves on Next, Previous and Stop', { timeout: 30000 }, async t => {
  const f = await fixture(t), { host, page, press } = f;
  await press('launch'); await pixel(page, RED);
  await press('next'); assert.equal(host.snapshot().controller.index, 1); await pixel(page, GREEN);
  assert.deepEqual(await f.told(), [['load', { renderType: 'realtime', data: { homeName: 'SAMPLE', title: 'SENT' } }], ['play', {}]]);
  assert.equal((await host.updateGraphic('item-0', { homeName: 'SAMPLE', title: 'NEW' })).ok, true);
  assert.deepEqual((await f.told()).at(-1), ['update', { data: { homeName: 'SAMPLE', title: 'NEW' } }]);
  assert.match(await page.locator('.piraiders-graphic').innerText(), /title=NEW/);
  await press('next'); await pixel(page, RED); assert.equal(await page.locator('.piraiders-graphic').count(), 0);
  assert.deepEqual(names(await f.told()).slice(-2), ['stop', 'dispose']);
  await press('previous'); await pixel(page, GREEN);
  assert.equal((await f.told()).at(-2)[1].data.title, 'NEW', 'the last Update is what the next Play shows');
  await press('stop'); await pixel(page, BLACK); assert.equal(host.snapshot().renderer.presentation, 'black');
  assert.deepEqual(names(await f.told()).slice(-2), ['stop', 'dispose']);
  const before = (await f.told()).length;
  assert.equal((await host.updateGraphic('item-0', { homeName: 'SAMPLE', title: 'QUIET' })).ok, true);
  assert.equal((await f.told()).length, before, 'an Update for a graphic that is not on changes nothing on the output');
  await press('launch', 1); assert.equal((await f.told()).at(-2)[1].data.title, 'QUIET');
});
test('Auto stays on a graphic and never moves onto one', { timeout: 30000 }, async t => {
  const f = await fixture(t, { options: { controllerOptions: { mode: 'auto', intervalMs: 200 } } });
  await f.press('launch'); await f.page.waitForTimeout(900);
  assert.equal(f.host.snapshot().controller.index, 0); assert.deepEqual(await f.told(), []);
  await f.press('next'); await f.page.waitForTimeout(700);
  assert.equal(f.host.snapshot().controller.index, 1); await pixel(f.page, GREEN);
});
test('new pictures beside a graphic that is on do not play it again', { timeout: 30000 }, async t => {
  const f = await fixture(t); await f.press('launch'); await f.press('next');
  assert.equal((await f.host.reloadSnapshot([await f.pictures([[20, 20, 240]]), ...f.parts])).ok, true);
  assert.deepEqual(names(await f.told()), ['load', 'play', 'update']); await pixel(f.page, GREEN);
  await f.press('next'); await pixel(f.page, [20, 20, 240]); await f.press('next'); await pixel(f.page, GREEN);
});
test('a broken graphic is reported, and the picture that was on stays', { timeout: 30000 }, async t => {
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': script('', "throw Error('no');") } }] });
  await f.press('launch'); const answer = await f.host.dispatch('next');
  assert.equal(answer.ok, false); assert.equal(answer.code, 'RENDER_FAILED');
  await pixel(f.page, RED); assert.equal(f.host.snapshot().controller.index, 0); assert.equal(f.host.snapshot().renderer.ready, true);
  await f.press('stop'); await pixel(f.page, BLACK);
});
test('Stop blacks an output whose graphic never plays in or out', { timeout: 30000 }, async t => {
  const stuck = script('').replace("async playAction() { this.told('play'); }", 'playAction() { return new Promise(() => {}); }').replace("async stopAction() { this.told('stop'); }", 'stopAction() { return new Promise(() => {}); }');
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': stuck } }] });
  await f.press('launch'); await f.press('next'); await pixel(f.page, GREEN);
  const at = Date.now(); await f.press('stop'); assert.ok(Date.now() - at < 3000); await pixel(f.page, BLACK);
  await f.press('launch'); const next = f.host.dispatch('next'); await until(async () => (await f.told()).filter(call => call[0] === 'load').length === 2, 'loading again');
  const stop = f.host.dispatch('stop'); assert.equal((await next).ok, false); assert.equal((await stop).ok, true);
  await f.page.waitForTimeout(300); await pixel(f.page, BLACK); assert.equal(await f.page.locator('.piraiders-graphic').count(), 0);
});
test('one graphic gives way to another, and only listed, unchanged files and known logos are served', { timeout: 30000 }, async t => {
  const f = await fixture(t, { graphics: [{}, { manifest: manifest({ id: 'synthetic-second' }) }] });
  await f.press('launch', 1); await f.press('next');
  assert.deepEqual(names(await f.told()), ['load', 'play', 'load', 'stop', 'play', 'dispose']); assert.equal(await f.page.locator('.piraiders-graphic').count(), 1);
  const base = f.host.origin + '/piraiders/media/' + f.parts[0].deckId + '/', get = url => f.page.evaluate(async url => { const r = await fetch(url); return [r.status, r.headers.get('content-type'), (await r.arrayBuffer()).byteLength]; }, url);
  assert.deepEqual((await get(base + 'art/mark.svg')).slice(0, 2), [200, 'image/svg+xml']);
  for (const name of ['art/none.svg', '..%2f..%2fgraphic.json', '%2e%2e/graphic.json', '']) assert.equal((await get(base + name))[0], 404, name);
  assert.deepEqual(await get(f.host.origin + '/piraiders-logos/ABC.png?v=1'), [200, 'image/png', 4]);
  assert.equal((await get(f.host.origin + '/piraiders-logos/XYZ.png'))[0], 404);
  const outside = await browser.newContext(); t.after(() => outside.close());
  assert.equal((await outside.request.get(base + 'art/mark.svg')).status(), 403);
  await fs.writeFile(path.join(f.parts[0].folder, 'art', 'mark.svg'), 'changed'); assert.equal((await get(base + 'art/mark.svg'))[0], 503);
});
test('what a graphic puts on the page itself goes with it, also when it comes late', { timeout: 30000 }, async t => {
  const own = script('').replace("this.told('play');", `this.told('play'); for (const wait of [0, 500]) setTimeout(() => { const cover = document.createElement('div'); cover.className = 'cover'; cover.style.cssText = 'position:fixed;inset:0;z-index:99;background:#0a0'; document.body.append(cover); }, wait);`);
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': own } }] }), covers = () => f.page.locator('.cover').count();
  await f.press('launch'); await f.press('next'); await until(covers, 'the cover'); await f.press('stop'); await pixel(f.page, BLACK); assert.equal(await covers(), 0);
  await f.page.waitForTimeout(700); assert.equal(await covers(), 0); await pixel(f.page, BLACK);
  await f.press('launch'); await f.press('next'); await until(covers, 'the cover again'); await f.press('next'); await pixel(f.page, RED); assert.equal(await covers(), 0);
});
test('a new order keeps the graphic that is on, and what was typed reaches it by a reload or while it plays in', { timeout: 30000 }, async t => {
  const slow = script('').replace("this.told('play');", "this.told('play'); await new Promise(resolve => setTimeout(resolve, 400));").replace("async updateAction() { this.told('update'); }", "async updateAction(p) { (globalThis.told ||= []).push([this.localName, 'update', p.data.title]); }");
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': slow } }, { manifest: manifest({ id: 'synthetic-second' }) }] }), { host, parts } = f, last = async () => (await f.told()).at(-1), slide = () => host.snapshot().controller.slide.src;
  await f.press('launch'); const next = host.dispatch('next'); await until(async () => names(await f.told()).includes('play'), 'playing in');
  assert.equal((await host.updateGraphic('item-0', { title: 'DURING' })).ok, true); assert.equal((await next).ok, true); assert.deepEqual(await last(), ['update', 'DURING']);
  const on = slide(); assert.equal((await host.reloadSnapshot([f.media, parts[1], parts[0]])).ok, true);
  assert.equal(slide(), on); assert.equal(host.snapshot().controller.index, 2); assert.equal(names(await f.told()).filter(name => name === 'load').length, 1);
  const again = title => graphicPart({ item: 'item-0', graphic: f.graphics[0], data: { title } });
  assert.equal((await host.reloadSnapshot([f.media, parts[1], again('NEWER')])).ok, true); assert.deepEqual(await last(), ['update', 'NEWER'], 'only the values are new');
  assert.equal((await host.reloadSnapshot([f.media, parts[1], again('NOT YET')], { canCommit: () => false })).code, 'ADMISSION_DENIED'); assert.deepEqual(await last(), ['update', 'NEWER']);
  assert.equal((await host.reloadSnapshot([f.media, again('NEWEST'), parts[1]])).ok, true); assert.deepEqual(await last(), ['update', 'NEWEST'], 'the order and the values are new');
});
test('a graphic that cannot play in leaves the one before it on, and says so', { timeout: 30000 }, async t => {
  const f = await fixture(t, { graphics: [{}, { manifest: manifest({ id: 'synthetic-second' }), files: { 'graphic.mjs': script('').replace("this.told('play');", "throw Error('no');") } }] });
  await f.press('launch', 1); const answer = await f.host.dispatch('next'); assert.equal(answer.code, 'RENDER_FAILED');
  assert.equal(f.host.snapshot().controller.index, 1); await pixel(f.page, GREEN); assert.equal(await f.page.locator('.piraiders-graphic').count(), 1);
  assert.equal((await f.host.updateGraphic('item-0', { title: 'STILL HERE' })).ok, true); assert.match(await f.page.locator('.piraiders-graphic').innerText(), /STILL HERE/);
  await f.press('stop'); await pixel(f.page, BLACK);
});
test('values sent while a graphic or its new version plays in reach it, and a refused reload never shows its own', { timeout: 30000 }, async t => {
  const slow = more => script(more).replace("this.told('play');", "this.told('play'); await new Promise(resolve => setTimeout(resolve, 400));").replace("this.told('load');", "(globalThis.told ||= []).push([this.localName, 'load', p.data.title]);").replace('async load()', 'async load(p)').replace("async updateAction() { this.told('update'); }", "async updateAction(p) { (globalThis.told ||= []).push([this.localName, 'update', p.data.title]); }");
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': slow('') } }, { manifest: manifest({ version: '2.0.0' }), files: { 'graphic.mjs': slow(' ') } }] }), { host } = f;
  const part = (n, title) => graphicPart({ item: 'item-0', graphic: f.graphics[n], data: { title } }), last = async () => (await f.told()).at(-1), plays = async count => until(async () => names(await f.told()).filter(name => name === 'play').length === count, 'play ' + count);
  assert.equal((await host.reloadSnapshot(part(0, 'ZERO'))).ok, true); await f.press('launch'); assert.equal((await host.reloadSnapshot(part(0, 'ONE'))).ok, true); assert.deepEqual(await last(), ['update', 'ONE'], 'the first new values');
  assert.equal((await host.reloadSnapshot([f.media, part(0, 'ONE')])).ok, true); await f.press('stop'); await f.press('launch');
  const next = host.dispatch('next'); await plays(2); const reload = host.reloadSnapshot([f.media, part(0, 'TWO')]);
  assert.equal((await next).ok, true); assert.equal((await reload).ok, true); assert.deepEqual(await last(), ['update', 'TWO'], 'a reload while it plays in');
  const swap = host.reloadSnapshot([f.media, part(1, 'THREE')]); await plays(3); const update = host.updateGraphic('item-0', { title: 'FOUR' });
  assert.equal((await swap).ok, true); assert.equal((await update).ok, true); assert.deepEqual(await last(), ['update', 'FOUR'], 'an Update while its new version plays in');
  await f.press('next'); let allowed = true; const media = await f.pictures([[20, 20, 240]]);
  const presses = [host.dispatch('next'), host.dispatch('next'), host.dispatch('next')]; const refused = host.reloadSnapshot([media, part(1, 'REFUSED')], { canCommit: () => allowed });
  await plays(4); allowed = false; for (const press of presses) assert.equal((await press).ok, true); assert.equal((await refused).code, 'ADMISSION_DENIED');
  assert.ok(!(await f.told()).some(call => call[1] === 'REFUSED')); await f.press('next'); await f.press('next'); assert.deepEqual((await f.told()).filter(call => call[0] === 'load').at(-1), ['load', 'FOUR']);
});
test('a refused reload never shows its values, not even before anything was typed', { timeout: 30000 }, async t => {
  const f = await fixture(t), { host } = f; let asked = 0; await f.press('launch');
  const next = host.dispatch('next'), refused = host.reloadSnapshot([await f.pictures([[20, 20, 240]]), graphicPart({ item: 'item-0', graphic: f.graphics[0], data: { title: 'REFUSED' } })], { canCommit: () => asked++ < 1 });
  assert.equal((await next).ok, true); assert.equal((await refused).code, 'ADMISSION_DENIED'); await f.press('next'); await f.press('next');
  assert.deepEqual((await f.told()).filter(call => call[0] === 'load').map(call => call[1].data.title), ['SENT', 'SENT']);
});
test('a graphic on its own stays on when others join it', { timeout: 30000 }, async t => {
  const f = await fixture(t, { graphics: [{}, { manifest: manifest({ id: 'synthetic-second' }) }] }), [one, two] = f.parts;
  assert.equal((await f.host.reloadSnapshot(one)).ok, true); await f.press('launch');
  assert.equal((await f.host.reloadSnapshot([two, one])).ok, true); assert.equal(f.host.snapshot().controller.index, 1); assert.equal(names(await f.told()).filter(name => name === 'play').length, 1);
  assert.equal((await f.host.reloadSnapshot(one)).ok, true); assert.equal(names(await f.told()).filter(name => name === 'play').length, 1); await pixel(f.page, GREEN);
});
test('what a graphic that fails to load put on the page goes, and what a script put there once comes back with every play', { timeout: 30000 }, async t => {
  const add = name => `{ const node = document.createElement('div'); node.className = '${name}'; document.body.append(node); }`;
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': add('once') + script('') } }, { manifest: manifest({ id: 'synthetic-second' }), files: { 'graphic.mjs': script('', add('cover') + " throw Error('no');") } }, { manifest: manifest({ id: 'synthetic-third' }) }] });
  const count = name => f.page.locator('.' + name).count();
  await f.press('launch', 1); assert.equal(await count('once'), 1);
  assert.equal((await f.host.dispatch('next')).code, 'RENDER_FAILED'); assert.deepEqual([await count('once'), await count('cover')], [1, 0]); await pixel(f.page, GREEN);
  await f.press('stop'); assert.equal(await count('once'), 0); await f.press('launch', 3); assert.equal(await count('once'), 0);
  await f.press('launch', 1); assert.equal(await count('once'), 1); await f.press('stop'); assert.equal(await count('once'), 0);
});
// Issue #353: a graphic too heavy for the PC. `hold` keeps the page busy the way a 3D scene does while it is drawn.
const hold = "const hold = ms => { const end = performance.now() + ms; while (performance.now() < end); };\n";
const draws = (ms, more = '') => hold + script('').replace("this.told('play');", `this.told('play'); const draw = () => { if (!this.isConnected) return; hold(${ms}); requestAnimationFrame(draw); }; requestAnimationFrame(draw); ${more}`);
const heavy = draws(700, 'hold(1800);');
test('a graphic the PC is too slow for fails its press, and what was on comes back on an output that still answers', { timeout: 60000 }, async t => {
  const f = await fixture(t, { graphics: [{ manifest: manifest({ id: 'synthetic-light' }) }, { files: { 'graphic.mjs': heavy } }] }), { host, page, press } = f, { epoch } = host.snapshot().renderer;
  await press('launch', 1); await pixel(page, GREEN);
  assert.deepEqual(await host.dispatch('next'), { action: 'next', ok: false, code: 'GRAPHIC_TOO_SLOW' });
  assert.equal(host.snapshot().controller.index, 1); await pixel(page, GREEN); assert.equal(await page.locator('.piraiders-graphic').count(), 1);
  await press('launch'); await pixel(page, RED); assert.equal((await host.dispatch('previous')).code, 'GRAPHIC_TOO_SLOW');
  assert.equal(host.snapshot().controller.index, 0); await pixel(page, RED); assert.equal(await page.locator('.piraiders-graphic').count(), 0);
  await press('stop'); await pixel(page, BLACK); assert.equal(host.snapshot().renderer.epoch, epoch, 'the page was never dropped');
});
test('a graphic so slow that every step of it ends late still fails its press only', { timeout: 60000 }, async t => {
  let lost = 0; const late = draws(2000, 'return new Promise(() => {});').replace("this.told('load');", "this.told('load'); await new Promise(resolve => setTimeout(resolve, 4000));");
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': late } }], options: { onLost: () => lost++ } });
  await f.press('launch'); assert.equal((await f.host.dispatch('next')).code, 'GRAPHIC_TOO_SLOW'); assert.equal(lost, 0); await pixel(f.page, RED);
});
test('11 frames a second are too few, 30 are enough, also after another graphic of 30', { timeout: 60000 }, async t => {
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': draws(25) } }, { manifest: manifest({ id: 'synthetic-second' }), files: { 'graphic.mjs': draws(25) } }, { manifest: manifest({ id: 'synthetic-slow' }), files: { 'graphic.mjs': draws(90) } }] });
  await f.press('launch', 1); await f.press('launch', 2); await f.press('launch'); assert.equal((await f.host.dispatch('launch', 3)).code, 'GRAPHIC_TOO_SLOW'); await pixel(f.page, RED);
});
// A graphics card that needs `ms` for each frame, one after another, however many are asked of it. The page is never held.
// The fences stand in for the card's; everything else is the browser's own WebGL.
const slowCard = ms => `const P = WebGL2RenderingContext.prototype; let free = 0; const at = new WeakMap(); globalThis.card = { ms: ${ms}, asked: 0, worst: 0, left: () => Math.max(0, free - performance.now()),
  draw() { free = Math.max(free, performance.now()) + this.ms; this.asked++; this.worst = Math.max(this.worst, this.left()); } };
P.clear = WebGLRenderingContext.prototype.clear = () => globalThis.card.draw();
P.fenceSync = function () { const sync = {}; at.set(sync, free); return sync; }; P.deleteSync = () => {}; P.getSyncParameter = function (sync) { return performance.now() < at.get(sync) ? this.UNSIGNALED : this.SIGNALED; };\n`;
const draws3d = "const canvas = document.createElement('canvas'), gl = canvas.getContext(globalThis.kind || 'webgl2'); this.append(canvas); const draw = () => { if (!this.isConnected) return; gl.clear(gl.COLOR_BUFFER_BIT); requestAnimationFrame(draw); }; requestAnimationFrame(draw);";
test('a graphic too heavy for the graphics card fails its press although the page keeps up, and Stop answers once it is black', { timeout: 60000 }, async t => {
  const own = (id, ms) => ({ manifest: manifest({ id }), files: { 'graphic.mjs': slowCard(ms) + script('', draws3d) } });
  const f = await fixture(t, { graphics: [own('synthetic-heavy', 65), own('synthetic-heavier', 900), own('synthetic-enough', 12), own('synthetic-full', 28)] }), { host, page, press } = f, { epoch } = host.snapshot().renderer;
  const card = () => page.evaluate(() => ({ asked: globalThis.card.asked, worst: globalThis.card.worst, left: globalThis.card.left() }));
  await press('launch');
  for (const [n, ms] of [[1, 65], [2, 900], [4, 28]]) {
    assert.equal((await host.dispatch('launch', n)).code, 'GRAPHIC_TOO_SLOW'); await pixel(page, RED);
    assert.ok((await card()).worst <= 3 * ms + 50, 'no more than three frames wait for the card');
    await press('stop'); assert.equal((await card()).left, 0, 'black is not behind the graphic'); await pixel(page, BLACK); await press('launch');
  }
  await press('launch', 3); await pixel(page, GREEN); await page.waitForTimeout(600); assert.ok((await card()).worst <= 90, 'nor while it is on');
  // It grows too heavy while it is on: Stop still waits for the card.
  await page.evaluate(() => { globalThis.card.ms = 400; }); await page.waitForTimeout(1500);
  await press('stop'); assert.equal((await card()).left, 0); await pixel(page, BLACK); assert.equal(host.snapshot().renderer.epoch, epoch, 'the page was never dropped');
});
test('Stop does not say black when the graphics card never gets there', { timeout: 30000 }, async t => {
  let lost = 0; const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': slowCard(1) + script('', draws3d) } }], options: { onLost: () => lost++ } });
  await f.press('launch'); await f.press('next'); await f.page.evaluate(() => { globalThis.card.ms = 60000; }); await f.page.waitForTimeout(200);
  // A card that says nothing for 5 seconds is not waited for: the graphic is not frozen for good.
  const asked = await f.page.evaluate(() => globalThis.card.asked); await f.page.waitForTimeout(5500); assert.ok(await f.page.evaluate(() => globalThis.card.asked) > asked);
  const at = Date.now(), answer = await f.host.dispatch('stop'); assert.equal(answer.ok, false); assert.ok(Date.now() - at < 8000); assert.equal(lost, 1); await pixel(f.page, BLACK);
});
test('the graphics card is waited for whatever way a graphic draws', { timeout: 60000 }, async t => {
  const own = (id, body, before = '') => ({ manifest: manifest({ id }), files: { 'graphic.mjs': slowCard(300) + before + script('', body) } });
  // WebGL 1, a scene drawn away from the page's own frames as a worker does, and one that takes requestAnimationFrame for itself.
  const f = await fixture(t, { graphics: [own('synthetic-webgl1', draws3d, "globalThis.kind = 'webgl';\n"), own('synthetic-elsewhere', 'const again = () => { if (!this.isConnected) return; if (globalThis.card.left() < 1200) globalThis.card.draw(); setTimeout(again, 20); }; again();'),
    own('synthetic-wraps', draws3d, "globalThis.kind = 'webgl2'; globalThis.card.ms = 12; const theirs = requestAnimationFrame; globalThis.requestAnimationFrame = callback => theirs(callback);\n")] }), { host, page, press } = f;
  const left = () => page.evaluate(() => globalThis.card.left());
  await press('launch');
  for (const n of [1, 2]) { assert.equal((await host.dispatch('launch', n)).code, 'GRAPHIC_TOO_SLOW'); await press('stop'); assert.equal(await left(), 0); await press('launch'); }
  await press('launch', 3); await page.evaluate(() => { globalThis.card.ms = 700; }); await page.waitForTimeout(1500);
  await press('stop'); assert.equal(await left(), 0); await pixel(page, BLACK);
});
test('a graphic that grew too heavy gives way to a light one, and begins again when the next one is too heavy as well', { timeout: 60000 }, async t => {
  // It asks for its frames from outside a frame. The light one has one loop for all its plays, and takes its time to load.
  const loop = "globalThis.loaded = arguments[0].data.title; const canvas = document.createElement('canvas'), gl = canvas.getContext('webgl2'); this.append(canvas); (async () => { for (;;) { await new Promise(requestAnimationFrame); if (!this.isConnected) return; gl.clear(gl.COLOR_BUFFER_BIT); } })();";
  const own = (id, ms, body, before = '') => ({ manifest: manifest({ id }), files: { 'graphic.mjs': (ms ? slowCard(ms) : '') + before + script('', body) } });
  const f = await fixture(t, { graphics: [own('synthetic-grew', 10, loop), own('synthetic-heavy', 500, draws3d), own('synthetic-light', 0, 'await new Promise(resolve => setTimeout(resolve, 1200));', 'globalThis.ticks = 0; const tick = () => { ticks++; requestAnimationFrame(tick); }; tick();\n')] }), { host, page, press } = f;
  const grow = async () => { await page.evaluate(() => { globalThis.card.ms = 400; }); await page.waitForTimeout(1500); }, count = name => page.evaluate(name => globalThis[name]?.asked ?? globalThis[name], name);
  await press('launch', 1); assert.equal((await host.updateGraphic('item-0', { title: 'NEW' })).ok, true); await grow();
  assert.equal((await host.dispatch('launch', 2)).code, 'GRAPHIC_TOO_SLOW'); await until(async () => await page.evaluate(() => loaded) === 'NEW', 'it to begin again with what was typed'); await pixel(page, GREEN);
  const asked = await count('card'); await page.waitForTimeout(2500); assert.ok(await count('card') > asked, 'it draws again');
  await press('launch', 3); await pixel(page, GREEN); assert.equal(await page.locator('.piraiders-graphic').count(), 1);
  await page.evaluate(() => { globalThis.card.ms = 10; }); await press('launch', 1); await grow();
  const ticks = await count('ticks'); await press('launch', 3); assert.ok(await count('ticks') > ticks + 5); await press('stop'); await pixel(page, BLACK);
});
test('graphics that are gone leave no 3D context behind, and the ones on the page see no errors', { timeout: 60000 }, async t => {
  const two = "globalThis.made ||= []; for (let n = 0; n < 2; n++) { const canvas = document.createElement('canvas'), gl = canvas.getContext('webgl2'); made.push(new WeakRef(gl)); this.append(canvas); const draw = () => { if (!this.isConnected) return; gl.clear(gl.COLOR_BUFFER_BIT); globalThis.wrong = (globalThis.wrong || 0) + gl.getError(); requestAnimationFrame(draw); }; requestAnimationFrame(draw); }";
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': script('', two) } }] }), { page, press } = f, session = await f.context.newCDPSession(page);
  await press('launch'); for (let n = 0; n < 5; n++) { await press('next'); await press('launch'); }
  await until(async () => { await session.send('HeapProfiler.collectGarbage'); return await page.evaluate(() => made.length === 10 && made.every(ref => !ref.deref())); }, 'the contexts to go', 10000);
  assert.equal(await page.evaluate(() => globalThis.wrong), 0);
});
test('a graphic can still cancel a frame, and one that fails in a frame does not stop the others', { timeout: 30000 }, async t => {
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': script('', "globalThis.ran = []; let b; requestAnimationFrame(() => { cancelAnimationFrame(b); ran.push('a'); throw Error('made up'); }); b = requestAnimationFrame(() => ran.push('b')); requestAnimationFrame(time => ran.push(typeof time)); cancelAnimationFrame(requestAnimationFrame(() => ran.push('c')));") } }] });
  await f.press('launch'); await f.press('next'); assert.deepEqual(await f.page.evaluate(() => globalThis.ran), ['a', 'number']);
});
test('a graphic that fills the card is refused at 30 frames a second too, as CasparCG asks for them', { timeout: 60000 }, async t => {
  const own = (id, ms) => ({ manifest: manifest({ id }), files: { 'graphic.mjs': slowCard(ms) + script('', draws3d) } });
  const f = await fixture(t, { graphics: [own('synthetic-full', 44), own('synthetic-fits', 20)] });
  await f.context.addInitScript(() => { const ask = requestAnimationFrame.bind(window); window.requestAnimationFrame = callback => ask(() => ask(callback)); });
  await f.page.goto('about:blank'); await until(() => !f.host.snapshot().renderer.connected, 'the first page to go');
  await f.page.goto(f.host.getProgramURL()); await until(() => f.host.snapshot().renderer.ready, 'ready again', 15000);
  await f.press('launch'); assert.equal((await f.host.dispatch('launch', 1)).code, 'GRAPHIC_TOO_SLOW'); await pixel(f.page, RED); await f.press('launch', 2);
});
test('after another graphic, one that reaches only half is judged alone, and one that sets itself up in steps still plays', { timeout: 60000 }, async t => {
  const own = (id, body) => ({ manifest: manifest({ id }), files: { 'graphic.mjs': body } });
  const steps = hold + script('').replace("this.told('play');", "this.told('play'); let n = 0; const step = () => { if (n++ < 3) { hold(600); requestAnimationFrame(step); } }; requestAnimationFrame(step);");
  const f = await fixture(t, { graphics: [own('synthetic-first', draws(28)), own('synthetic-half', draws(33)), own('synthetic-light', draws(5)), own('synthetic-slow', draws(65)), own('synthetic-steps', steps)] }), { host, page, press } = f;
  await press('launch', 1); await press('launch', 2); await press('launch', 3);
  assert.equal((await host.dispatch('launch', 4)).code, 'GRAPHIC_TOO_SLOW'); await until(() => page.locator('.piraiders-graphic').count().then(count => count === 1), 'the one before'); await pixel(page, GREEN);
  assert.equal(await page.locator('.piraiders-graphic > *').evaluate(element => element.localName.includes('light')), true); await press('launch', 5);
});
test('one long gap after a graphic has begun to draw is forgiven', { timeout: 30000 }, async t => {
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': hold + script('').replace("this.told('play');", "this.told('play'); requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => hold(2500))));") } },
    { manifest: manifest({ id: 'synthetic-first' }), files: { 'graphic.mjs': draws(25) } }, { manifest: manifest({ id: 'synthetic-gap' }), files: { 'graphic.mjs': draws(25, 'requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => hold(700))));') } }] });
  await f.press('launch'); await f.press('next'); await pixel(f.page, GREEN); await f.press('launch'); await f.press('launch', 2); await f.press('launch', 3);

});
test('a page that is busy for seconds is waited for, with a graphic on or a picture', { timeout: 45000 }, async t => {
  let lost = 0; const f = await fixture(t, { options: { onLost: () => lost++ } }), busy = ms => f.page.evaluate(ms => { setTimeout(() => { const end = performance.now() + ms; while (performance.now() < end); }, 0); }, ms);
  await f.press('launch'); await f.press('next'); await busy(6500); await f.page.waitForTimeout(100); assert.equal(lost, 0); await f.press('next'); assert.equal(f.host.snapshot().renderer.ready, true);
  await busy(6000); await f.page.waitForTimeout(100); await f.press('launch'); await pixel(f.page, RED); assert.equal(lost, 0);
});
test('a graphic that holds the page once while it sets itself up still plays', { timeout: 30000 }, async t => {
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': hold + script('', 'hold(3500);') } }] });
  await f.press('launch'); await f.press('next'); await pixel(f.page, GREEN); await f.press('stop'); await pixel(f.page, BLACK);
});
test('a graphic that asks for 3D where there is none says so, and the picture stays', { timeout: 30000 }, async t => {
  const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': script('', "if (!document.createElement('canvas').getContext('webgl2')) throw Error('no 3D');") } },
    { manifest: manifest({ id: 'synthetic-off-screen' }), files: { 'graphic.mjs': script('', "if (!new OffscreenCanvas(1, 1).getContext('webgl2')) await new Promise(() => {});") } }, { manifest: manifest({ id: 'synthetic-broken' }), files: { 'graphic.mjs': script('', "throw Error('no');") } }, { manifest: manifest({ id: 'synthetic-drawn' }), files: { 'graphic.mjs': draws(90) } }] });
  await f.context.addInitScript(() => { for (const canvas of [HTMLCanvasElement, OffscreenCanvas]) canvas.prototype.getContext = () => null; });
  await f.page.goto('about:blank'); await until(() => !f.host.snapshot().renderer.connected, 'the first page to go');
  await f.page.goto(f.host.getProgramURL()); await until(() => f.host.snapshot().renderer.ready, 'ready again', 15000);
  await f.press('launch'); assert.equal((await f.host.dispatch('next')).code, 'GRAPHIC_NEEDS_3D'); await pixel(f.page, RED);
  assert.equal((await f.host.dispatch('launch', 2)).code, 'GRAPHIC_NEEDS_3D'); assert.equal((await f.host.dispatch('launch', 3)).code, 'RENDER_FAILED', 'one that never asked for 3D is just broken');
  await f.press('launch', 4); // 11 frames a second are enough where there is no graphics card for it.
});
test('a graphic that never lets go of the page is given up soon after Stop, and the output is told', { timeout: 30000 }, async t => {
  let lost = 0; const f = await fixture(t, { graphics: [{ files: { 'graphic.mjs': hold + script('').replace("this.told('play');", 'globalThis.hold = hold;') } }], options: { onLost: () => lost++ } });
  await f.press('launch'); await f.press('next'); await f.page.evaluate(() => { setTimeout(() => globalThis.hold(20000), 0); }); await f.page.waitForTimeout(100);
  const at = Date.now(), stop = await f.host.dispatch('stop'), took = Date.now() - at;
  assert.equal(stop.ok, false); assert.ok(took >= 3000 && took < 9000, 'Stop took ' + took); assert.equal(lost, 1); assert.equal(f.host.snapshot().renderer.connected, false);
});
test('an Update that never ends does not hold up the press after Stop, and a script may have an odd name', { timeout: 30000 }, async t => {
  const main = "it's (new)!~.mjs", files = { [main]: script('').replace("async updateAction() { this.told('update'); }", "updateAction() { this.told('update'); return new Promise(() => {}); }") };
  const f = await fixture(t, { graphics: [{ manifest: manifest({ main }), files }] });
  await f.press('launch'); await f.press('next'); await pixel(f.page, GREEN);
  const update = f.host.updateGraphic('item-0', { title: 'X' }); await until(async () => names(await f.told()).includes('update'), 'update');
  const at = Date.now(); await f.press('stop'); await f.press('launch'); assert.ok(Date.now() - at < 2500, 'took ' + (Date.now() - at)); assert.equal((await update).ok, false); await pixel(f.page, RED);
});
test("Play, Continue, Update and Stop reach a graphic on SPX's own renderer page", { timeout: 45000 }, async t => {
  const f = await spxFixture(t), context = await browser.newContext(); t.after(() => context.close());
  const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.route('**/templates/synthetic/graphic.mjs', route => route.fulfill({ contentType: 'text/javascript', body: script('').replace('async updateAction() {', 'async updateAction(params) { globalThis.updates = [...(globalThis.updates || []), params.data];') }));
  await page.goto(f.origin + '/renderer');
  const send = (spxcmd, more = {}) => page.evaluate(data => { for (const listener of socket.listeners('SPXMessage2Client')) listener(data); }, { spxcmd, webplayout: '5', fields: [{ title: 'ONE' }], ...more });
  const told = () => page.evaluate(() => (globalThis.told || []).map(call => call[1])), last = async name => until(async () => (await told()).at(-1) === name, name);
  await send('playTemplate', { projectFormat: 'OGRAF', relpath: '/synthetic/matchup.ograf.json', ografProps: { id: 'synthetic-matchup', version: '1.0.0', graphicPath: '/synthetic/graphic.mjs' } }); await last('play');
  for (const [title, projectFormat] of [['TWO', 'OGRAF'], ['THREE', undefined]]) {
    await send('updateTemplate', { fields: [{ title }], ...(projectFormat ? { projectFormat } : {}) }); await until(() => page.evaluate(title => globalThis.updates.at(-1).title === title, title), 'Update ' + title);
  }
  await send('nextTemplate', { projectFormat: 'OGRAF' }); await last('play');
  await send('stopTemplate', { projectFormat: 'OGRAF' }); await last('stop');
  assert.deepEqual(errors, []);
});
test("the rundown the Engine keeps for a game opens and plays on SPX's own pages", { timeout: 60000 }, async t => {
  const f = await spxFixture(t), dir = await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders spx rundown ')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bytes = pack(), sha256 = sha(bytes), graphic = await createGraphicsStore({ root: dir }).put(sha256, bytes, { active() {} }), [item] = lineupOf([{ bytes, typed: { title: 'SENT' } }]).items;
  await keepSpxProjects({ folder: path.join(f.appRoot, 'DATAROOT'), games: [{ game: 'game-1', year: '2026-2027', date: '2026-10-23', name: 'Synthetic game', rows: [{ id: 'gfx-1', name: 'Synthetic matchup', graphic, item }] }] });
  const files = express(); files.use(createSpxGraphicFiles(async name => name === sha256 ? graphic : null)); const server = files.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve)); t.after(() => server.close());
  const context = await browser.newContext(); t.after(() => context.close());
  await context.route('**/templates/piraiders-graphics/**', async route => route.fulfill({ response: await route.fetch({ url: 'http://127.0.0.1:' + server.address().port + new URL(route.request().url()).pathname }) }));
  const output = await context.newPage(); await output.goto(f.origin + '/renderer');
  const page = await context.newPage(); await page.goto(f.origin + '/shows'); await page.locator('option', { hasText: 'PiRaiders 2026-2027' }).first().waitFor({ state: 'attached', timeout: 5000 });
  await page.goto(f.origin + '/gc/' + encodeURIComponent('PiRaiders 2026-2027') + '/' + encodeURIComponent('2026-10-23 Synthetic game')); await page.locator('.itemrow', { hasText: 'Synthetic matchup' }).first().waitFor({ timeout: 5000 });
  assert.equal(await page.locator('input[value="SENT"]').count(), 1);
  await page.waitForFunction(() => typeof playItem === 'function'); await page.evaluate(() => playItem(document.querySelector('.itemrow'), 'play'));
  await until(() => output.evaluate(() => (globalThis.told || []).some(call => call[1] === 'play')), 'Play');
  assert.match(await output.locator('.ografRenderTarget').first().evaluate(element => element.shadowRoot?.textContent || element.textContent), /title=SENT/);
});
