'use strict';
// Health and the bar on top, in a real browser: one plain line for each part of
// this PC, each pill state from made-up data, no code, path or id on any
// screen, and the one Stop. Playwright drives the real page files.
const nodeTest = require('node:test'), { before, after } = nodeTest;
const test = (name, fn) => nodeTest.test(name, { timeout: 90000 }, fn);
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { evidenceShot } = require('./evidence-shot.cjs');
const { scriptedPages, game, output, counts, day } = require('../fixtures/game-day-scripted.cjs');
const { TRAY_CODES, TRAY_WORKING_CODES } = require('../../scripts/lib/tray-state.cjs');
const { updateView } = require('../../scripts/lib/engine-update-words.cjs');
const evidence = process.env.PIRAIDERS_UI_EVIDENCE_DIR ? path.resolve(process.env.PIRAIDERS_UI_EVIDENCE_DIR) : path.resolve(__dirname, '../../build/game-day-ui-browser');
let browser;
before(async () => { const executablePath = process.env.PIRAIDERS_BROWSER_EXECUTABLE; await fs.mkdir(evidence, { recursive: true }); browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ['--no-sandbox'] }); });
after(() => browser?.close());
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

async function open(t, address = '/game-day/health', { width = 1440, height = 1000, prepare, ...options } = {}) {
  const pc = await scriptedPages(options), context = await browser.newContext({ viewport: { width, height } }), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await context.close(); await pc.close(); assert.deepEqual(errors, []); });
  await prepare?.(pc.model, page); await page.goto(pc.origin + address);
  return { page, model: pc.model, origin: pc.origin };
}
const read = page => page.getByText(/^Checked at /).waitFor();
async function again(page, model) { const before = model.reads.state; await page.getByRole('button', { name: 'Check again' }).click(); await page.waitForFunction(() => !document.getElementById('health-again').hasAttribute('aria-busy')); assert.ok(model.reads.state > before); }
const line = (page, name) => page.locator('[data-line="' + name + '"]').evaluate(item => ({ pill: item.querySelector('.pill').textContent, tone: item.querySelector('.pill').dataset.tone || '', text: item.querySelector('p').textContent }));
const lead = page => page.evaluate(() => ({ state: document.getElementById('health-lead').dataset.state, head: document.getElementById('health-lead-state').textContent, text: document.getElementById('health-lead-text').textContent }));
// Nothing a machine wrote for a machine: no fixed code, path, address, key or hash.
async function plainWords(page, where) {
  const text = await page.locator('body').innerText();
  assert.doesNotMatch(text, /\b[A-Z0-9]+_[A-Z0-9_]+\b/, where + ': a code'); assert.doesNotMatch(text, /[A-Za-z]:\\|(?:^|\s)\/[a-z]/m, where + ': a path');
  assert.doesNotMatch(text, /\b[a-f0-9]{12,}\b|\bEV-[A-Z]\b|\bgame-a\b/, where + ': an id'); assert.doesNotMatch(text, /undefined|null|NaN|\[object/, where);
}
const sideways = page => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

test('every part of the PC has one line with a pill and a plain sentence; nothing says it is all good', async t => {
  const { page, model } = await open(t); await read(page);
  assert.deepEqual(await page.locator('#health-lines li:visible h2').allTextContents(), ['Scheduler', 'Tonight’s media', 'Next game’s media', 'Output 1', 'Output 2', 'Output 3', 'Graphics', 'Switcher', 'Windows Firewall', 'Display', 'Version']);
  assert.deepEqual(await lead(page), { state: 'ready', head: 'Nothing needs you.', text: 'This PC’s own checks are fine.' });
  assert.deepEqual(await line(page, 'scheduler'), { pill: 'Heard', tone: 'good', text: 'This PC reads the Scheduler’s list of games. Nothing to do.' });
  assert.deepEqual(await line(page, 'tonight'), { pill: 'Ready', tone: 'good', text: 'Synthetic home game: All its media is loaded on this PC.' });
  assert.deepEqual(await line(page, 'output-1'), { pill: 'Off', tone: '', text: 'No game is on, so nothing is sent.' });
  assert.deepEqual(await line(page, 'board'), { pill: 'Not confirmed', tone: 'wait', text: 'This PC can’t see what a display shows. Look at the display itself.' });
  assert.deepEqual(await line(page, 'version'), { pill: 'Version 1.4.2', tone: 'good', text: 'Up to date. Updates: Fast (testing).' });
  for (const text of await page.locator('#health-lines li:visible p').allTextContents()) { assert.match(text, / .*\.$/, text); assert.doesNotMatch(text, /\bon air\b|all good/i); }
  await plainWords(page, 'health'); await evidenceShot(page, path.join(evidence, 'health-idle-1440.png'));
  // A game on: sending, seen on the network and on the board stay three separate things.
  model.active = game([output(1, { state: 'showing', item: 2 }), output(2), output(3, { empty: true, state: 'off', sending: false })]); model.lastButton = { gpi: 2, at: Date.now() - 60000, worked: true };
  await again(page, model);
  const network = ' Whether the network sees it is not checked, and the display is not confirmed.';
  assert.deepEqual(await line(page, 'output-1'), { pill: 'On the output', tone: 'on', text: 'Sending to NDI as “Synthetic output 1”.' + network });
  assert.deepEqual(await line(page, 'output-2'), { pill: 'Black', tone: 'good', text: 'Sending black to NDI as “Synthetic output 2”.' + network });
  assert.deepEqual(await line(page, 'output-3'), { pill: 'Nothing lined up', tone: '', text: 'Nothing in this game plays on this output.' });
  model.active.runtime.outputs[1].state = 'pattern'; await again(page, model);
  assert.deepEqual(await line(page, 'output-2'), { pill: 'Test pattern', tone: 'wait', text: 'Sending a test pattern to NDI as “Synthetic output 2”. Take it off in Settings › NDI outputs, or press Stop.' + network });
  assert.match((await line(page, 'switcher')).text, /^Last button: GPI 2 at \d{1,2}:\d\d\s?[AP]M\.$/);
  assert.equal(await sideways(page), 0); await evidenceShot(page, path.join(evidence, 'health-game-1440.png'));
  await page.setViewportSize({ width: 390, height: 844 }); assert.equal(await sideways(page), 0, 'no sideways scrolling at 390 px'); await evidenceShot(page, path.join(evidence, 'health-game-390.png'));
});

test('each pill state, from made-up answers', async t => {
  const { page, model } = await open(t); await read(page);
  const states = [
    ['the folder is gone', 'scheduler', () => { model.root = { code: 'SOURCE_UNAVAILABLE' }; }, 'Not heard', /cannot reach the Scheduler’s folder\. Check that Google Drive/],
    ['another folder', 'scheduler', () => { model.root = { code: 'SOURCE_ROOT_MISMATCH' }; }, 'Not heard', /not the one this PC was set up with/],
    ['just started', 'scheduler', () => { model.root = { code: null }; model.catalog = { available: false }; model.status = { catalog: { code: 'CATALOG_NOT_READ' } }; }, 'Reading', /has just started/],
    ['no list yet', 'scheduler', () => { model.status = { catalog: { code: 'SOURCE_UNAVAILABLE' } }; }, 'Not heard', /tries again by itself/],
    ['own list unreadable', 'scheduler', () => { model.catalog = { available: true, catalog: { catalogSequence: 7, setAside: [] } }; model.status = { catalog: { code: null }, approvals: { read: false, code: 'APPROVAL_STORE_UNREADABLE' } }; }, 'Needs you', /own list of accepted media could not be read/],
    ['own list not read yet', 'scheduler', () => { model.status = { catalog: { code: null }, approvals: {} }; }, 'Reading', /Nothing to do/],
    ['a game set aside', 'scheduler', () => { model.status = { catalog: { code: null }, approvals: { read: true } }; model.catalog.catalog.setAside = [{}]; }, 'Heard', /^1 game in the Scheduler’s list could not be read\. Publish it again/],
    ['loading', 'tonight', () => { model.loading.games[0] = { eventKey: 'EV-A', state: 'LOADING', code: null, counts: counts({ ready: 1, loading: 2 }) }; }, 'Loading', /1 of 3 loaded so far/],
    ['could not load', 'tonight', () => { model.loading.games[0] = { eventKey: 'EV-A', state: 'COULD_NOT_LOAD', code: 'STORAGE_FULL', reason: 'storage-full', counts: counts({ failed: 1 }) }; }, 'Could not load', /disk is full/],
    ['a waiting next game', 'next', () => { model.loading.games[1] = { eventKey: 'EV-B', state: 'WAITING', code: 'MEDIA_INCOMPLETE', counts: counts({ waiting: 1 }) }; }, 'Waiting for the Scheduler', /not finished this game’s media yet/],
    ['two games tonight show the one that needs him', 'tonight', () => { model.games = [{ eventKey: 'EV-C', displayName: 'Synthetic second game', eventDate: day(0) }, ...model.games]; model.revision = 'c'.repeat(64); model.loading.games.push({ eventKey: 'EV-C', state: 'READY', code: null, counts: counts({ ready: 1 }) }); }, 'Could not load', /^Synthetic second game: All its media is loaded on this PC\. Synthetic home game: .*disk is full/],
    ['an output that can’t start by itself', 'output-1', () => { model.active = game([output(1, { state: 'faulted', gaveUp: true, sending: false, lastError: 'SERVICE_FAULT' }), output(2), output(3, { empty: true })]); }, 'May show anything', /press Start Output 1 again on Game Day\.$/],
    ['an output that stopped', 'output-1', () => { model.active = game([output(1, { state: 'faulted', sending: false, lastError: 'SERVICE_FAULT' }), output(2, { state: 'off', sending: false }), output(3, { empty: true })]); }, 'May show anything', /Look at its display/],
    ['an output not on yet', 'output-2', () => { model.active.runtime.outputs[1].windowOpen = false; }, 'Off', /turns on in the game’s window/],
    ['an output silent in the window', 'output-2', () => { model.active.runtime.outputs[1].lastError = 'SERVICE_FAULT'; model.active.runtime.outputs[1].windowOpen = true; }, 'Not sending', /window is open but this output sends nothing yet/],
    ['a button that did nothing', 'switcher', () => { model.lastButton = { gpi: 6, at: Date.now(), worked: false }; }, 'Heard', /GPI 6 at .* It did nothing/],
    ['a button that is not in the table', 'switcher', () => { model.lastButton = { gpi: 45, at: Date.now(), worked: false, listed: false }; }, 'Heard', /GPI 45 at .* It is not in the table in Settings › Switcher/],
    ['a device that may not send', 'switcher', () => { model.refusedAt = Date.now() + 1000; }, 'Refused', /not on this PC’s list tried to press a button at/],
    ['a switcher that is not heard', 'switcher', () => { model.refusedAt = null; model.listening = false; }, 'Not heard', /cannot hear the switcher now/],
    ['no button yet', 'switcher', () => { model.lastButton = null; model.listening = true; }, 'No button yet', /Press Stop on the switcher/],
    ['a game whose window is over', 'switcher', () => { model.listening = false; model.active.productionWindow = { ...model.active.productionWindow, end: new Date(Date.now() - 60000).toISOString() }; }, 'Waiting', /^Buttons are heard while a game’s outputs are on\.$/],
    ['NDI off', 'output-2', () => { model.active.runtime.output = 'none'; }, 'No NDI', /turned off on this PC/],
    ['drawn in software', 'graphics', () => { model.caspar = { from: 'bundle', renderer: 'software', layout: 'ready', code: null }; }, 'Working', /without a graphics card/],
    ['drawing failed', 'graphics', () => { model.caspar = { from: 'bundle', renderer: 'software', layout: 'failed', code: 'SOFTWARE_LAYOUT_FAILED' }; }, 'Needs you', /could not be set up/],
    ['an unknown renderer', 'graphics', () => { model.caspar = { from: 'elsewhere', renderer: '<b>gpu</b>' }; }, 'Not known', /could not tell/],
    ['an update that went back', 'version', () => { model.update = updateView({ code: 'UPDATE_WAIT_WENT_BACK', installed: '1.4.2', offered: '1.4.3', mode: null, refused: [], wentBack: { from: '1.4.3', to: '1.4.2', code: 'UPDATE_DID_NOT_START' }, failed: null }); }, 'Updating', /Went back to 1\.4\.2/],
    ['updates not running', 'version', () => { model.update = null; }, 'Not checked', /not running/],
    ['logos missing', 'logos', () => { model.logos = { state: 'missing', code: 'LOGO_MISSING', missingCount: 2, missing: ['DEMO', 'ABC'] }; }, 'Missing', /^2 teams in coming games have no logo/]
  ];
  for (const [name, part, change, pill, words] of states) {
    change(); await again(page, model); const shown = await line(page, part);
    assert.equal(shown.pill, pill, name); assert.match(shown.text, words, name); await plainWords(page, name);
  }
  assert.equal(await page.locator('#health-lines b').count(), 0, 'nothing an answer holds becomes markup');
  await evidenceShot(page, path.join(evidence, 'health-problems-1440.png'));
  model.logos = { state: 'ready', code: null, missingCount: 0, missing: [] }; await again(page, model); assert.equal(await page.locator('[data-line="logos"]').isVisible(), false, 'no logo line when none is missing');
});

test('Diagnose from the icon opens Health, led by the icon’s own words for every state it can have', async t => {
  const { page, model, origin } = await open(t, '/game-day#diagnostics-section'); await page.waitForURL(origin + '/game-day/health'); await read(page);
  for (const code of TRAY_CODES) {
    const state = code === 'READY' ? 'ready' : TRAY_WORKING_CODES.includes(code) ? 'working' : 'needs-you';
    model.tray = { state, code, gameOn: false }; await again(page, model); const shown = await lead(page);
    assert.equal(shown.state, state, code); assert.match(shown.text, / .*\.$/, code); assert.doesNotMatch(shown.text, /This PC did not say|_/, code);
  }
  for (const value of [{ state: 'ready', code: 'NOT_A_CODE' }, { state: 'ready', code: 'APP_STOPPED' }, { state: '<b>x</b>', code: 'READY' }, 'ready', null]) {
    model.tray = value; await again(page, model); assert.deepEqual(await lead(page), { state: 'unknown', head: 'Not known.', text: 'This PC did not say how it is.' }, JSON.stringify(value));
  }
});

test('an answer that takes over 5 seconds or fails shows not known, never the last answer; it recovers by itself', async t => {
  const hold = { route: 'diagnostics', entered: deferred(), release: deferred() };
  const { page, model } = await open(t, '/game-day/health', { prepare: async (model, page) => { await page.clock.install(); await page.route('**/js/piraiders-top-bar.js', route => route.fulfill({ contentType: 'text/javascript', body: '' })); model.hold = hold; } });
  await hold.entered.promise; assert.equal((await line(page, 'scheduler')).pill, 'Reading…'); assert.equal((await lead(page)).head, 'Reading…');
  await page.clock.runFor(5100); await page.waitForFunction(() => document.querySelector('[data-line="scheduler"] .pill').textContent === 'Not known');
  assert.match((await line(page, 'version')).text, /did not answer\. Check again/); hold.release.resolve();
  await again(page, model); assert.equal((await line(page, 'scheduler')).pill, 'Heard');
  model.fail.state = 500; await again(page, model); for (const part of ['output-1', 'output-2', 'output-3', 'switcher']) assert.equal((await line(page, part)).pill, 'Not known', part);
  model.fail = {}; await again(page, model); assert.equal((await line(page, 'output-1')).pill, 'Off');
});

test('signed out: the page says so and reads nothing more until it is reloaded', async t => {
  const { page, model } = await open(t, '/game-day/health', { prepare: model => { model.fail.outputs = 401; } });
  await page.getByText('Sign-in required', { exact: true }).waitFor(); assert.equal(await page.locator('#sign-in').isVisible(), true); assert.equal(await page.locator('#reload-page').isVisible(), true);
  const reads = model.reads.state; await page.getByRole('button', { name: 'Check again' }).click(); await page.waitForTimeout(5600); assert.equal(model.reads.state, reads);
});

test('a PC with its own events: no Scheduler and nothing from it', async t => {
  const { page } = await open(t, '/game-day/health', { sourceMode: false, width: 390, height: 844 }); await read(page);
  for (const part of ['scheduler', 'tonight', 'next']) assert.equal((await line(page, part)).pill, 'Not used', part);
  assert.equal(await page.locator('.pr-scheduler').isVisible(), false); assert.equal(await sideways(page), 0); await plainWords(page, 'local');
});

test('Copy a report: fixed codes and counts, never a game, a name or a path; by keyboard', async t => {
  const { page, model } = await open(t, '/game-day/health', { prepare: async (model, page) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { if (window.refuse) throw Error('denied'); window.copied = text; } } }));
    model.active = game([output(1, { state: 'faulted', lastError: 'SERVICE_FAULT' }), output(2), output(3, { empty: true })]); model.lastButton = { gpi: 2, at: Date.now(), worked: true };
    model.loading.games[1] = { eventKey: 'EV-B', state: 'COULD_NOT_LOAD', code: 'STORAGE_FULL', reason: 'storage-full', counts: counts({ failed: 1 }) };
  } }); await read(page);
  await page.locator('.pr-tabs nav a').last().focus(); const order = [];
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Tab'); order.push(await page.evaluate(() => document.activeElement.id)); }
  assert.deepEqual(order, ['stop', 'health-again', 'health-copy']); await page.keyboard.press('Enter'); await page.getByText('Report copied. Paste it where you need it.', { exact: true }).waitFor();
  const text = await page.evaluate(() => window.copied);
  for (const words of ['overall: ', 'exchangeFolder: reachable', 'READY: 1', 'COULD_NOT_LOAD STORAGE_FULL: 1', 'output 1: faulted sending true SERVICE_FAULT', 'output 3: empty', 'last button: GPI 2 worked true', 'update: Version 1.4.2']) assert.ok(text.includes(words), words + '\n' + text);
  assert.doesNotMatch(text, /Synthetic|EV-|game-a|[a-f0-9]{12,}|\//);
  // A browser that refuses the clipboard shows the report to copy by hand.
  await page.evaluate(() => { window.refuse = true; }); await page.getByRole('button', { name: 'Copy a report' }).click(); await page.getByLabel('The report. Copy it with Ctrl+C.').waitFor();
  assert.match(await page.locator('#health-report-text').inputValue(), /^PiRaiders health report\n/); assert.equal(await page.evaluate(() => document.activeElement.id), 'health-report-text');
});

test('the bar says whether the Scheduler is heard and how many outputs send', async t => {
  const { page, model } = await open(t); await read(page);
  const bar = async () => { await page.evaluate(() => document.dispatchEvent(new Event('piraiders-changed'))); await page.waitForTimeout(150); return page.evaluate(() => [...document.querySelectorAll('.pr-scheduler,.pr-ndi')].map(x => [x.textContent, x.dataset.state])); };
  assert.deepEqual(await bar(), [['Scheduler heard', 'good'], ['NDI output off', 'off']]);
  model.active = game([output(1), output(2), output(3, { empty: true, sending: false })]); assert.deepEqual((await bar())[1], ['NDI output on', 'on']);
  model.active.runtime.outputs[1].sending = false; assert.deepEqual((await bar())[1], ['NDI output on · 1 of 2', 'some']);
  model.root = { code: 'SOURCE_UNAVAILABLE' }; assert.deepEqual((await bar())[0], ['Scheduler not heard', 'bad']);
  model.fail.diagnostics = 500; assert.deepEqual(await bar(), [['Scheduler not known', 'bad'], ['NDI output not known', 'off']]);
});

test('Stop on Health blacks every output of the game on now, and says when it is not confirmed', async t => {
  const { page, model } = await open(t, '/game-day/health', { prepare: model => { model.active = game([output(1), output(2), output(3, { empty: true })]); } }); await read(page);
  const stop = page.getByRole('button', { name: 'Stop · black output', exact: true }), said = page.locator('.pr-said'), press = async words => { await stop.click(); await said.getByText(words, { exact: true }).waitFor(); };
  await press('Every output is black.'); assert.deepEqual(model.posts, [{ route: 'command', body: { action: 'stop', expectedEventId: 'game-a', expectedSelection: 4 }, csrf: 'c'.repeat(64) }]);
  // Another game started meanwhile: Stop asks again and stops that one.
  model.answers.command = [[409, { ok: false, code: 'STALE_SELECTION' }]]; await press('Every output is black.'); assert.equal(model.posts.length, 3);
  model.answers.command = [[503, { ok: false, code: 'STOP_INCOMPLETE' }]]; await press('Not every output confirmed black. Press Stop again and look at each display.'); assert.equal(await said.getAttribute('data-tone'), 'bad');
  model.answers.command = [[500, { ok: false, code: 'OPERATION_FAILED' }]]; await press('Stop was not confirmed. Press Stop again, and look at each display.');
  model.fail.state = 500; await press('PiRaiders did not answer Stop. Press Stop again, and look at each display.'); model.fail = {};
  // Pressed twice while it runs: sent once.
  const hold = { route: 'command', entered: deferred(), release: deferred() }; model.hold = hold; const before = model.posts.length; await stop.click(); await hold.entered.promise; await stop.click(); hold.release.resolve();
  await said.getByText('Every output is black.', { exact: true }).waitFor(); assert.equal(model.posts.length, before + 1);
  // PiRaiders restarted under this open page: its token is dead, and Stop fetches a new one itself.
  model.answers.command = [[403, { ok: false, code: 'CSRF_DENIED' }]]; await press('Every output is black.');
  model.answers.command = [[403, { ok: false, code: 'CSRF_DENIED' }], [403, { ok: false, code: 'CSRF_DENIED' }]]; await press('Stop was not confirmed. Press Stop again, and look at each display.');
  model.active = null; await press('Nothing is playing. Every output is already black.');
  // A game that failed to start and to close may still send: never "already black".
  model.state = 'discarding'; model.candidate = { eventId: 'game-b', cleanup: 'closing' }; await press('Stop was not confirmed. Press Stop again, and look at each display.');
  model.state = 'faulted'; model.candidate = null; await press('Stop was not confirmed. Press Stop again, and look at each display.');
});

test('the NDI licence line and its link are on Health and on Settings', async t => {
  for (const [url, area] of [['/game-day/health', '#main'], ['/game-day/settings#ndi-outputs', '#ndi-outputs'], ['/game-day/settings#about', '#about']]) {
    const { page } = await open(t, url), link = page.locator(area + ' a[href="https://ndi.video"]');
    await link.waitFor(); assert.equal(await link.getAttribute('rel'), 'noopener noreferrer'); assert.match(await page.locator(area).innerText(), /NDI® is a registered trademark of Vizrt NDI AB\./, url);
  }
});

test('Windows Firewall: says when it blocks, and one press lets PiRaiders through', async t => {
  const { page, model } = await open(t, '/game-day/health', { prepare: model => { model.firewall.state = 'blocked'; } }); await read(page);
  const allow = page.getByRole('button', { name: 'Allow PiRaiders…', exact: true }), said = page.locator('#firewall-said'), pill = words => page.locator('[data-line="firewall"] .pill', { hasText: words }).waitFor();
  await pill('Blocked'); assert.match((await line(page, 'firewall')).text, /displays or the switcher may not reach this PC/); await plainWords(page, 'firewall blocked');
  assert.equal((await lead(page)).state, 'needs-you'); assert.match((await lead(page)).text, /^Windows Firewall blocks part of PiRaiders/);
  await evidenceShot(page, path.join(evidence, 'health-firewall-1440.png'));
  // Pressed again before the page has read that Windows is asking, and after it: asked once.
  const hold = { route: 'firewall', entered: deferred(), release: deferred() }; model.hold = hold; await allow.focus(); await page.keyboard.press('Enter'); await hold.entered.promise; await page.keyboard.press('Enter'); hold.release.resolve();
  await said.getByText(/^Windows is asking on this PC now/).waitFor(); await page.keyboard.press('Enter'); assert.equal(await page.evaluate(() => document.activeElement.id), 'firewall-allow');
  assert.deepEqual(model.posts.map(post => post.route), ['firewall-allow']);
  Object.assign(model.firewall, { asking: false, said: 'FIREWALL_DECLINED' }); await said.getByText(/^Nothing was changed, because the administrator question/).waitFor(); assert.equal(await allow.isVisible(), true);
  await allow.click(); await said.getByText(/^Windows is asking/).waitFor(); Object.assign(model.firewall, { asking: false, said: null, state: 'ready' });
  await pill('Allowed'); assert.equal(await page.evaluate(() => document.activeElement.id), 'health-again'); assert.equal((await lead(page)).state, 'ready'); assert.equal(await allow.isVisible(), false); assert.equal(await said.isVisible(), false);
  for (const [state, words] of [['missing', 'Not set'], ['changed', 'Not up to date'], ['shut', 'Blocked'], ['managed', 'Set by the district'], ['off', 'Firewall off'], ['unknown', 'Not known'], ['<b>x</b>', 'Not known']]) {
    model.firewall.state = state; await page.getByRole('button', { name: 'Check again' }).click(); await pill(words); assert.equal(await allow.isVisible(), ['missing', 'changed'].includes(state), state); await plainWords(page, state);
  }
});

test('Windows Firewall: no button from another computer or while a game is on', async t => {
  const { page, model } = await open(t, '/game-day/health', { width: 390, height: 844, prepare: model => { model.firewall.state = 'missing'; model.firewall.here = false; } }); await read(page);
  const allow = page.locator('#firewall-allow'), again = () => page.getByRole('button', { name: 'Check again' }).click();
  await page.getByText('Not set', { exact: true }).waitFor(); assert.equal(await allow.isVisible(), false); await page.getByText(/^Windows asks for an administrator on the PC that runs PiRaiders/).waitFor();
  model.firewall.here = true; await again(); await allow.waitFor(); assert.equal(await sideways(page), 0); await evidenceShot(page, path.join(evidence, 'health-firewall-390.png'));
  model.active = game([output(1), output(2), output(3, { empty: true })]); await again(); await allow.waitFor({ state: 'hidden' }); await page.getByText('A game is on. Do this once it has ended.', { exact: true }).waitFor();
  // The same game, and the connection goes: still no button.
  model.fail = { diagnostics: 500, state: 500 }; await again(); await page.locator('[data-line="firewall"] .pill', { hasText: 'Not known' }).waitFor(); assert.equal(await allow.isVisible(), false);
});

test('Windows Firewall: a lost connection says not known, and it comes back by itself', async t => {
  const { page, model } = await open(t); await read(page); const pill = words => page.locator('[data-line="firewall"] .pill', { hasText: words }).waitFor(); await pill('Allowed');
  model.fail = { diagnostics: 500, firewall: 500 }; await page.getByRole('button', { name: 'Check again' }).click(); await pill('Not known'); assert.match((await line(page, 'firewall')).text, /did not answer/);
  model.fail = {}; await pill('Allowed');
});
