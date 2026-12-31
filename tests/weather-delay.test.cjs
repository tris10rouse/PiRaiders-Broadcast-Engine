'use strict';
// The weather delay without a browser: what counts as a live countdown, its file, its place on an output, and its routes.
// The live page is in tests/browser/weather-delay.browser.cjs. ADR: docs/adr/weather-delay.md
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { lookInPage, createTicking, sameView, TICK_MS } = require('../scripts/lib/weather-look.cjs');
const { createWeatherDelay } = require('../scripts/lib/weather-delay.cjs');
const { createWeatherPage, cropOf, addressOf } = require('../scripts/lib/weather-page.cjs');
const { SlideshowController } = require('../scripts/lib/slideshow-controller.cjs');
const { normalizeRossTalkConfig, parseRossTalkLine } = require('../scripts/lib/rosstalk-protocol.cjs');
const { checkRows } = require('../scripts/lib/switcher-table.cjs');
const words = require('../static/js/piraiders-words.js');
const { DURING, button, renderer, setUp } = require('./fixtures/whole-game.cjs');

// The page's own code over a made-up document, where every element fills the crop.
function seen(html) {
  const { window } = new JSDOM('<body>' + html + '</body>', { runScripts: 'outside-only' }), body = window.document.body;
  window.Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 50, width: 100, height: 50 }); window.Element.prototype.getClientRects = () => [1]; window.Element.prototype.checkVisibility = () => true; window.document.elementFromPoint = () => body;
  return window.eval('(' + lookInPage + ')({"x":0,"y":0,"width":100,"height":50})');
}
test('a countdown is read from the page however it is written; a time of day, a date or a score that is no time is not one', () => {
  const read = html => [...seen(html).timers].map(row => row.seconds);
  for (const [html, value] of [['<b>29:31</b>', 1771], ['<b>1:02:03</b>', 3723], ['<b><i>29</i>:<i>31</i></b>', 1771], ['<b>29 min 31 s</b>', 1771], ['<b>29m 31s</b>', 1771], ['<b>Time left 04:09</b>', 249], ['<b>29 minutes 31 seconds</b>', 1771]]) assert.deepEqual(read(html), [value], html);
  for (const html of ['<b>7:42 PM</b>', '<b>7:42 a.m.</b>', '<b>12/23</b>', '<b>29:71</b>', '<b>29 minutes</b>', '<script>29:31</script>']) assert.deepEqual(read(html), [], html);
  assert.deepEqual(read('<b>29:31</b><b>10:00</b>'), [1771, 600]);
  assert.equal(seen('<p>x</p>').password, false); const page = seen('<b>All clear</b><p>ALL-CLEAR</p><input type="password">'); assert.deepEqual([page.allClear, page.password], [2, true]);
});
test('only a time that goes down with the clock is a countdown, also after a new strike', () => {
  const ticking = createTicking(), see = (seconds, at, x = 50) => ticking.see([{ seconds, x, y: 20 }], at).length;
  assert.equal(see(100, 0), 0, 'never by its first look'); assert.equal(see(99, 1000), 1); assert.equal(see(1800, 2000), 1, 'a new strike'); assert.equal(see(1799, 3000), 1);
  assert.equal(see(1799, 4400), 1); assert.equal(see(1799, 5600), 0, 'it stands still'); assert.ok(TICK_MS >= 2600);
  for (const speed of [.34, 1.5, 2, 3]) { const other = createTicking(); let shown = 0; for (let at = 0; at < 60000; at += 600) if (other.see([{ seconds: Math.ceil(900 - at * speed / 1000), x: 0, y: 0 }], at).length && at > 12000) shown++; assert.equal(shown, 0, speed + ' times the clock'); }
  // The page's first number while it loads, then the real one; and one correction by the service.
  const first = createTicking(), at30 = (seconds, at) => first.see([{ seconds, x: 0, y: 0 }], at).length; for (let at = 0; at < 4200; at += 600) at30(1800, at); at30(754, 4200); assert.equal(at30(753, 5200), 1, 'no wait for the real one'); for (let at = 6200; at < 30000; at += 1000) assert.equal(at30(753 - (at - 5200) / 1000, at), 1);
  assert.equal(at30(720, 30200), 0); assert.equal(at30(719, 31200), 1, 'corrected once');
  const right = createTicking(); for (let at = 0; at < 60000; at += 600) { const late = at + (at % 1800 ? 0 : 900), n = right.see([{ seconds: Math.ceil(900 - at / 1000), x: 0, y: 0 }], late).length; if (at > 2000) assert.equal(n, 1, 'the clock itself, with slow looks'); }
  const up = createTicking(); for (let at = 0; at < 9000; at += 1000) assert.equal(up.see([{ seconds: 100 + at / 1000, x: 0, y: 0 }], at).length, 0, 'counts up');
  const fast = createTicking(); for (let at = 0; at < 9000; at += 1000) assert.equal(fast.see([{ seconds: 900 - at / 20, x: 0, y: 0 }], at).length, 0, 'too fast');
  const end = createTicking(); end.see([{ seconds: 1, x: 0, y: 0 }], 0); assert.equal(end.see([{ seconds: 0, x: 0, y: 0 }], 1000).length, 0, 'zero is no countdown');
  const two = createTicking(), both = at => two.see([{ seconds: 100 - at / 1000, x: 0, y: 0 }, { seconds: 50 - at / 1000, x: 200, y: 0 }], at).length; both(0); assert.equal(both(1000), 2, 'two are seen as two');
  see(50, 20000, 400); assert.equal(see(49, 21000, 50), 0, 'one at another place starts anew');
});
test('a picture still has to look like the one the crew agreed to', () => {
  const crop = { x: 0, y: 0, width: 400, height: 160 }, grid = Array(24).fill('div/'), agreed = { timer: { x: 100, y: 90 }, grid, allClear: 0 }, is = change => sameView({ ...agreed, ...change }, agreed, crop);
  assert.equal(is({}), true); assert.equal(is({ timer: { x: 120, y: 95 } }), true); assert.equal(is({ timer: { x: 140, y: 90 } }), false); assert.equal(is({ timer: { x: 100, y: 120 } }), false);
  assert.equal(is({ grid: grid.map((way, i) => i < 8 ? 'p/' : way) }), true); assert.equal(is({ grid: grid.map((way, i) => i < 9 ? 'p/' : way) }), false); assert.equal(is({ allClear: 1 }), false);
});
test('its file keeps the page without what follows its address, the part and the words; a broken file gives the standard notice', async t => {
  assert.equal(addressOf('https://weather.invalid/map?key=secret#token'), 'https://weather.invalid/map'); for (const bad of ['http://weather.invalid/', 'file:///x', 'about:blank', null]) assert.equal(addressOf(bad), null);
  for (const bad of [null, {}, { x: 0, y: 0, width: 39, height: 20 }, { x: -1, y: 0, width: 40, height: 20 }, { x: 1250, y: 0, width: 40, height: 20 }, { x: .5, y: 0, width: 40, height: 20 }]) assert.equal(cropOf(bad), null);
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders weather ')); t.after(() => fs.rm(folder, { recursive: true, force: true })); const file = path.join(folder, 'weather-delay.json'), make = () => { const value = createWeatherDelay({ folder, browser: () => null }); t.after(() => value.close()); return value; };
  await fs.writeFile(file, '{"title":'); let weather = make(); await weather.ready(); assert.deepEqual(weather.notice(), { title: 'LIGHTNING DELAY', message: 'Please follow the directions of event staff.', covered: 'Delay in effect. Wait for the announcement.', picture: null, bytes: null });
  await Promise.all([weather.setWords({ title: 'Weather', message: 'Go inside.\nStay.' }), weather.setCrop({ x: 1, y: 2, width: 40, height: 20 })]);
  for (const bad of [{ title: '', message: 'x' }, { title: 'a\nb', message: 'x' }, { title: 'x'.repeat(41), message: 'x' }, { title: 'x', message: 'y'.repeat(201) }, { title: 'x', message: '1\n2\n3\n4\n5' }]) await assert.rejects(weather.setWords(bad), { code: 'INVALID_REQUEST' });
  weather = make(); await weather.ready(); assert.deepEqual([weather.state().title, weather.state().message, weather.state().crop], ['Weather', 'Go inside.\nStay.', { x: 1, y: 2, width: 40, height: 20 }]);
  await assert.rejects(weather.show(), { code: 'WEATHER_NO_BROWSER' }); await assert.rejects(weather.use(), { code: 'WEATHER_CLOSED' }); assert.deepEqual(await fs.readdir(folder), ['weather-delay.json'], 'no half files');
  const rename = fs.rename; t.mock.method(fs, 'rename', () => Promise.reject(Error('synthetic'))); await assert.rejects(weather.setWords({ title: 'New', message: 'New' }), { code: 'WEATHER_NOT_SAVED' }); assert.equal(weather.state().title, 'Weather'); assert.ok(rename); assert.deepEqual(await fs.readdir(folder), ['weather-delay.json']);
});
// A stand-in for the browser, which notes everything it is asked.
test('nothing is attached while he signs in, his clicks can’t reach the live page, and its network is never read', async t => {
  const sent = [], all = [], address = 'https://weather.invalid/map', crop = { x: 0, y: 0, width: 400, height: 160 }; let now = 1000, timers = 1, saved = { address: null, crop }, born = 1;
  const look = () => ({ address, password: false, timers: Array.from({ length: timers }, (_, i) => ({ seconds: Math.ceil(900 - now / 1000), x: 10 + i * 100, y: 10 })), allClear: 0, grid: Array(24).fill('div/'), online: true, scrolled: false, born });
  const answers = { 'Target.getTargets': () => ({ targetInfos: [{ type: 'page', targetId: 'p', url: address }] }), 'Target.attachToTarget': () => ({ sessionId: 's' }), 'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'f' } } }), 'Page.createIsolatedWorld': () => ({ executionContextId: 1 }), 'Page.captureScreenshot': () => ({ data: 'AA==' }), 'Page.reload': () => { born++; return {}; },
    'Runtime.evaluate': ({ expression }) => ({ result: { value: expression.includes('visibilityState') ? 'visible' : expression.startsWith('fetch') ? true : look() } }) };
  const page = createWeatherPage({ profile: 'x', home: address, browser: () => 'x', clock: () => now, times: { everyMs: 5 }, saved: () => saved, keep: async change => { saved = { ...saved, ...change }; }, open: () => ({ send: async (method, params) => { sent.push(method); return answers[method]?.(params || {}) ?? {}; }, on() {}, isClosed: () => false, close: async () => {} }) }); t.after(() => page.close());
  const until = async (check, step = 100) => { for (let i = 0; i < 400; i++) { page.current(); if (check()) return; now += step; await new Promise(resolve => setTimeout(resolve, 6)); } throw Error('never'); };
  await page.show(); assert.deepEqual(sent.filter(method => /attach|evaluate|Page|Input/i.test(method)), [], 'his window is his own');
  await page.use(); assert.ok(sent.includes('Input.setIgnoreInputEvents')); await until(() => page.state().frame); const old = page.state().frame; assert.equal(page.agree(old), true); assert.ok(page.current());
  timers = 2; await until(() => page.state().code === 'WEATHER_SEVERAL'); assert.equal(page.current(), null, 'two countdowns'); timers = 1; await until(() => page.current());
  now += 10001; assert.equal(page.agree(old), false, 'too long ago');
  all.push(...sent.splice(0)); await page.show(); assert.ok(sent.includes('Target.detachFromTarget')); await new Promise(resolve => setTimeout(resolve, 30)); all.push(...sent.splice(0)); page.current(); await new Promise(resolve => setTimeout(resolve, 60)); assert.deepEqual([sent, page.current()], [[], null], 'let go of');
  assert.ok(all.length > 20); assert.equal(all.some(method => /^(Network\.enable|Network\.get|Storage\.|Fetch\.)/.test(method)), false);
});
test('when the browser goes, both pipes to it are let go of, so nothing keeps the Engine from ending', async () => {
  const { EventEmitter } = require('node:events'), { PassThrough } = require('node:stream'), { openBrowser } = require('../scripts/lib/browser-pipe.cjs'), child = Object.assign(new EventEmitter(), { stdio: [null, null, null, new PassThrough(), new PassThrough()], kill() {} }); let args = null, closed = 0;
  const browser = openBrowser({ executable: 'x', profile: 'p', address: 'https://weather.invalid/', start: (_, given) => { args = given; return child; } }); browser.on('closed', () => closed++); assert.ok(args.includes('--remote-debugging-pipe')); assert.equal(args.some(value => value.startsWith('--remote-debugging-port')), false);
  const asked = browser.send('Any.thing'); child.emit('exit', 0); await assert.rejects(asked, { code: 'BROWSER_CLOSED' }); assert.deepEqual([closed, browser.isClosed(), child.stdio[3].destroyed, child.stdio[4].destroyed], [1, true, true, true]); await browser.close(); await assert.rejects(browser.send('Any.thing'), { code: 'BROWSER_CLOSED' });
});
test('every reason has its own plain sentence', async () => {
  const source = (await Promise.all(['weather-page', 'weather-delay', 'game-day-web'].map(name => fs.readFile(path.join(__dirname, '../scripts/lib', name + '.cjs'), 'utf8')))).join('');
  for (const code of new Set(source.match(/WEATHER_[A-Z_]+/g))) assert.ok(words.WEATHER[code], code); for (const code of ['DELAY_ON', 'DELAY_NOT_EVERYWHERE']) assert.ok(words.COMMAND[code], code);
});
test('the notice goes over what plays, and only a Stop takes it off', async t => {
  const calls = [], act = name => value => { calls.push(name); if (failing === name) throw Error('synthetic'); }, deck = { id: 'd', slides: ['a', 'b'].map(src => ({ id: src, src })) }; let failing = null;
  const c = new SlideshowController({ deck, mode: 'manual', renderer: { show: act('show'), black: act('black'), pattern: act('pattern'), delay: act('delay') } }); t.after(() => c.close()); const state = () => c.snapshot().state;
  assert.equal((await c.dispatch('launch')).ok, true); assert.equal((await c.dispatch('delay')).ok, true); assert.deepEqual([state(), c.snapshot().index], ['delay', null]);
  assert.equal((await c.dispatch('delay')).ok, true); assert.deepEqual(calls, ['show', 'delay'], 'pressed again it stays as it is');
  assert.equal((await c.dispatch('launch')).code, 'DELAY_ON'); for (const action of ['next', 'previous', { action: 'pattern', part: 1 }]) assert.equal((await c.dispatch(action)).ok, false); assert.equal((await c.replaceDeck({ ...deck, id: 'e' })).ok, true); assert.deepEqual([state(), calls.length], ['delay', 2]);
  assert.equal((await c.dispatch('stop')).ok, true); assert.equal(state(), 'stopped'); assert.equal((await c.dispatch({ action: 'pattern', part: 1 })).ok, true); assert.equal((await c.dispatch('delay')).ok, true, 'also over a test pattern');
  const without = new SlideshowController({ deck, renderer: { show() {}, black() {} } }); t.after(() => without.close()); assert.equal((await without.dispatch('delay')).code, 'UNKNOWN_ACTION');
});
test('no line and no button of the switcher can ask for it', () => {
  const raw = { host: '127.0.0.1', port: 7788, allowedSenders: ['127.0.0.1'], commandMap: { 1: 'launch', 8: 'stop' } }, { commandMap } = normalizeRossTalkConfig(raw);
  assert.throws(() => normalizeRossTalkConfig({ ...raw, commandMap: { 1: 'delay' } })); for (const line of ['delay', 'DELAY', 'GPI delay']) assert.equal(parseRossTalkLine(line, commandMap).ok, false); assert.equal(checkRows([{ gpi: 1, output: 1, action: 'delay' }], raw).rows ?? null, null);
});
test('a whole game: on one output or on every one that sends, over what plays, gone with Stop', { timeout: 120000 }, async t => {
  const g = await setUp(t, [[button('First', 10), 1], [button('Second', 20), 2]], { readNotice: () => null }), [{ eventId }] = await g.service.playbackCatalog.list(), press = output => g.manager.weatherDelay(g.request(), output), states = () => g.outputs().map(row => row[2]);
  assert.equal((await press('all')).code, 'NOT_READY', 'no game is on'); g.clock.now = DURING; assert.equal((await g.start(eventId)).ok, true); await g.onScreens();
  assert.equal((await g.send(1, 'launch')).ok, true); assert.equal((await press(1)).ok, true); assert.deepEqual(states(), ['delay', 'black', 'off']);
  assert.equal((await g.send(1, 'launch')).code, 'DELAY_ON'); assert.equal(g.manager.snapshot().active.runtime.outputs[0].lastError, null, 'no fault of the output'); assert.equal((await g.manager.testPattern(g.request(), 1)).code, 'ON_AIR'); assert.equal((await g.manager.rebuildActive(g.request())).code, 'ON_AIR', 'a new lineup never takes it away');
  assert.deepEqual((await press('all')).outputs, [1, 2]); assert.deepEqual(states(), ['delay', 'delay', 'off']); assert.equal((await g.send(1, 'stop')).ok, true); assert.deepEqual(states(), ['black', 'delay', 'off']);
  assert.equal((await g.manager.stopEverything(g.request())).ok, true); assert.deepEqual(states(), ['black', 'black', 'off']);
  assert.equal((await press(3)).code, 'OUTPUT_EMPTY'); for (const bad of [0, 4, '1', null, undefined, 'ALL']) assert.equal((await press(bad)).code, 'INVALID_REQUEST'); assert.equal((await g.manager.weatherDelay({ ...g.request(), expectedSelection: 0 }, 1)).code, 'STALE_SELECTION'); assert.equal((await g.manager.dispatch('delay', g.request(), 1)).code, 'INVALID_REQUEST');
});

// The real routes over a scripted manager; the weather page is a stand-in.
const http = require('node:http'), express = require('express'), session = require('express-session'), exphbs = require('express-handlebars'), { createGameDayWeb } = require('../scripts/lib/game-day-web.cjs');
async function site(t) {
  const calls = [], shown = 'a'.repeat(16), note = name => async value => { calls.push(value === undefined ? [name] : [name, value]); if (site.fail) throw Object.assign(Error(), { code: site.fail }); };
  const weather = { ready: async () => {}, state: () => ({ phase: 'live', frame: shown }), picture: id => id === shown ? Buffer.from('picture') : null, whole: async () => Buffer.from('page'), show: note('show'), use: note('use'), setCrop: note('crop'), setWords: note('words'), agree: id => { calls.push(['agree', id]); return id === shown; }, forget: () => { calls.push(['forget']); }, notice: () => null, close: async () => {} };
  const manager = { snapshot: () => ({ expectedEventId: null, expectedSelection: 0 }), weatherDelay: async (tuple, output) => { calls.push(['delay', output]); return { ok: true }; } }; for (const key of ['listEvents', 'prepare', 'activate', 'discardCandidate', 'endDeadEvent', 'dispatch', 'close']) manager[key] = async () => ({ ok: true });
  const app = express(), server = http.createServer(app), config = global.config; await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const { port } = server.address(), origin = 'http://127.0.0.1:' + port; global.config = { general: {} };
  const web = createGameDayWeb({ manager, weather, port, appRoot: path.join(__dirname, '..') });
  app.engine('handlebars', exphbs.engine({ extname: '.handlebars', defaultLayout: false, partialsDir: path.join(__dirname, '../views/partials') })); app.set('view engine', 'handlebars'); app.set('views', path.join(__dirname, '../views'));
  app.use(web.guard); app.use(session({ secret: 'synthetic', resave: false, saveUninitialized: false })); app.use(web.router); t.after(async () => { site.fail = null; await web.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); global.config = config; });
  const page = await fetch(origin + '/game-day'), token = /name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(await page.text())?.[1], cookie = page.headers.get('set-cookie')?.split(';')[0];
  const get = async url => { const res = await fetch(origin + url, { headers: { cookie } }); return [res.status, res.headers.get('content-type').startsWith('image') ? await res.text() : await res.json()]; };
  const post = async (route, body, headers = { 'x-piraiders-csrf': token }) => { const res = await fetch(origin + '/game-day/api/' + route, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }); return [res.status, (await res.json()).code ?? null]; };
  return { calls, shown, get, post };
}
const TUPLE = { expectedEventId: null, expectedSelection: 0 };
test('a whole game: pressed for every output just while one page comes back, it is on that one too', { timeout: 60000 }, async t => {
  const g = await setUp(t, [[button('First', 10), 1], [button('Second', 20), 2]], { readNotice: () => null }), [{ eventId }] = await g.service.playbackCatalog.list(), { manager } = g;
  g.clock.now = DURING; assert.equal((await g.start(eventId)).ok, true); const pages = await g.onScreens();
  await g.send(1, 'launch'); await g.send(2, 'launch'); const states = () => g.outputs().map(row => row[2]);
  pages[0].drop(); while (!states().includes('black')) await new Promise(done => setTimeout(done, 2));
  const press = manager.weatherDelay(g.request(), 'all'); await renderer(t, g.sessions[0]);
  assert.deepEqual((await press).outputs, [1, 2]); assert.deepEqual(states(), ['delay', 'delay', 'off']);
  // This page never comes back: closing does not wait for the delay that does.
  pages[1].drop(); while (states().filter(state => state === 'delay').length > 1) await new Promise(done => setTimeout(done, 2));
  const late = manager.weatherDelay(g.request(), 'all'), at = performance.now(); await manager.close(); assert.ok(performance.now() - at < 5000); assert.equal((await late).ok, false);
});
test('the routes: only a picture he saw a moment ago goes on, exact bodies, and the page’s own token', async t => {
  const f = await site(t); assert.deepEqual(await f.get('/game-day/api/weather'), [200, { ok: true, weather: { phase: 'live', frame: f.shown, here: true } }]);
  assert.deepEqual(await f.get('/game-day/weather/picture/' + f.shown), [200, 'picture']); assert.equal((await f.get('/game-day/weather/picture/' + 'b'.repeat(16)))[0], 404); assert.deepEqual(await f.get('/game-day/weather/page/1'), [200, 'page']); assert.equal((await f.get('/game-day/weather/page/x'))[0], 404);
  assert.deepEqual(await f.post('weather-show', { output: 'all', picture: 'b'.repeat(16), ...TUPLE }), [409, 'WEATHER_PICTURE_OLD']); assert.deepEqual(f.calls.splice(0), [['agree', 'b'.repeat(16)]], 'nothing went on');
  assert.deepEqual(await f.post('weather-show', { output: 2, picture: f.shown, ...TUPLE }), [200, null]); assert.deepEqual(await f.post('weather-show', { output: 'all', picture: null, ...TUPLE }), [200, null]); assert.deepEqual(f.calls.splice(0), [['agree', f.shown], ['delay', 2], ['forget'], ['delay', 'all']]);
  for (const bad of [{ output: 4 }, { output: 'any' }, { picture: 'x' }, { picture: 1 }, { more: 1 }]) assert.equal((await f.post('weather-show', { output: 1, picture: null, ...TUPLE, ...bad }))[0], 400);
  const crop = { x: 1, y: 2, width: 40, height: 20 }; for (const [route, body] of [['window', {}], ['use', {}], ['crop', crop], ['words', { title: 'a', message: 'b' }]]) { assert.deepEqual(await f.post('weather-' + route, body), [200, null]); assert.equal((await f.post('weather-' + route, { ...body, more: 1 }))[0], 400); assert.equal((await f.post('weather-' + route, body, {}))[0], 403, 'no token'); }
  assert.deepEqual(f.calls.splice(0), [['show'], ['use'], ['crop', crop], ['words', { title: 'a', message: 'b' }]]);
  site.fail = 'WEATHER_SIGN_IN'; assert.deepEqual(await f.post('weather-use', {}), [409, 'WEATHER_SIGN_IN']); site.fail = 'EPERM C:\\secret'; assert.deepEqual(await f.post('weather-use', {}), [503, 'WEATHER_NOT_READ'], 'nothing else is told');
});
