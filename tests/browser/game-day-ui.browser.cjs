'use strict';
// Game Day in a real browser: the three outputs, one game's media, moving an item by
// drag and drop and by keyboard, and a Stop nothing holds up. Every name is synthetic.
const nodeTest = require('node:test'), { before, after } = nodeTest;
const test = (name, fn) => nodeTest.test(name, { timeout: 90000 }, fn);
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { evidenceShot } = require('./evidence-shot.cjs');
const { livePicture, scriptedPages, openPage, withRehearsal, game, item, output } = require('../fixtures/game-day-scripted.cjs');
const evidence = process.env.PIRAIDERS_UI_EVIDENCE_DIR ? path.resolve(process.env.PIRAIDERS_UI_EVIDENCE_DIR) : path.resolve(__dirname, '../../build/game-day-ui-browser');
let browser;
before(async () => { const executablePath = process.env.PIRAIDERS_BROWSER_EXECUTABLE; await fs.mkdir(evidence, { recursive: true }); browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), args: ['--no-sandbox'] }); });
after(() => browser?.close());
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
const OFF = { empty: true, state: 'off', ready: false, sending: false, windowOpen: false, deck: null };
const onNow = () => game([output(1), output(2), output(3, OFF)]);
async function open(t, { width = 1440, height = 1000, active = onNow(), prepare, now, ...options } = {}) {
  const pc = await scriptedPages(options), context = await browser.newContext({ viewport: { width, height } }), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await context.close(); await pc.close(); assert.deepEqual(errors, []); });
  pc.model.active = active; prepare?.(pc.model);
  if (now) await page.clock.setFixedTime(now);
  await openPage(page, pc.origin + '/game-day', page.locator('#tray-items li').first());
  return { page, model: pc.model, origin: pc.origin };
}
const panel = (page, n) => page.locator('.output[data-output="' + n + '"]');
const pill = (page, n) => panel(page, n).locator('[data-part=state]').textContent();
const says = (page, text) => page.locator('#notice').getByText(text, { exact: true }).waitFor();
const barSays = (page, text) => page.locator('.pr-said').getByText(text, { exact: true }).waitFor();
const play = (page, id) => page.locator('[data-play="' + id + '"]');
const lineup = (page, n) => panel(page, n).locator('.item-name').allTextContents();
const commands = model => model.posts.filter(row => row.route === 'command').map(row => [row.body.action, row.body.output, row.body.item]);
const PRIVATE = /\b[A-Z0-9]+_[A-Z0-9_]+\b|[A-Za-z]:\\|\b[a-f0-9]{12,}\b|\bEV-|item-|undefined|null|NaN/;
const fits = async (page, label) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, true, 'sideways ' + label);

test('the chosen game: its media with each output, three outputs side by side with their buttons and lineups; no code, path or id', async t => {
  const { page, model } = await open(t, { prepare: value => { value.lastButton = { gpi: 2, at: Date.now(), worked: true }; } });
  // Each item once: what an output has is in its lineup only.
  assert.equal(await page.locator('.chip').count(), 0); assert.equal(await page.locator('#tray-items').textContent(), 'Every item is on an output. Drop one here to take it off.');
  assert.equal(await page.locator('#game-name').textContent(), 'Synthetic home game'); assert.deepEqual(await page.locator('.game-title').allTextContents(), ['Synthetic home game', 'Synthetic away game']); assert.deepEqual(await page.locator('.game-row .pill').allTextContents(), ['On now', 'Ready']);
  assert.deepEqual(await panel(page, 1).locator('.item-number').allTextContents(), ['1', '2']); assert.equal(await panel(page, 2).locator('.lineup-head span').textContent(), 'From the top: GPI 11');
  assert.deepEqual(await Promise.all([1, 2, 3].map(n => pill(page, n))), ['Black', 'Black', 'Not sending']);
  assert.deepEqual(await Promise.all([1, 2, 3].map(n => lineup(page, n))), [['Synthetic sponsor loop', 'Synthetic starting lineup'], ['Synthetic halftime'], []]);
  // Separate facts, never one "all good".
  assert.deepEqual(await panel(page, 1).locator('.pills li').allTextContents(), ['NDI sending', 'Display not confirmed']);
  await panel(page, 1).getByText('GPI 8', { exact: true }).waitFor(); for (const [n, own] of [[1, ['GPI 3', 'GPI 8', 'GPI 2']], [3, ['GPI 23', 'GPI 28', 'GPI 22']]]) assert.deepEqual(await panel(page, n).locator('.remote small').allTextContents(), own);
  assert.match(await page.locator('#last-button').textContent(), /^Last button from the switcher: GPI 2 at .+\.$/);
  assert.equal(await page.locator('#scheduler-waits').textContent(), 'A change from the Scheduler waits until the game ends.');
  assert.equal(await page.getByRole('button', { name: /^(start|prepare|activate)\b/i }).count(), 0, 'nothing here starts a game');
  const [a, b, c] = await Promise.all([1, 2, 3].map(n => panel(page, n).boundingBox())); assert.ok(a.y === b.y && b.y === c.y && a.x < b.x && b.x < c.x, 'side by side');
  await play(page, 'item-starters').click(); await says(page, 'Synthetic starting lineup is on Output 1.');
  await page.waitForFunction(() => document.querySelector('.output[data-output="1"] img').naturalWidth === 160);
  assert.equal(await pill(page, 1), 'On the output'); assert.equal(await page.locator('#selected-place').textContent(), 'On Output 1 now. Slide 1 of 3.'); assert.equal(await page.locator('#auto').textContent(), 'Auto (20 seconds)');
  model.moves = { 'item-halftime': null }; await page.locator('.chip').waitFor(); assert.deepEqual(await page.locator('.chip').allTextContents(), ['Synthetic halftime']);
  for (const width of [1440, 900, 390, 320]) {
    await page.setViewportSize({ width, height: 900 }); await fits(page, width); assert.doesNotMatch(await page.locator('body').innerText(), PRIVATE);
    const small = await page.locator('main button:visible, main [role=button], main select:visible').evaluateAll(all => all.filter(element => element.getBoundingClientRect().height < 44).map(element => element.textContent)); assert.deepEqual(small, []);
    const tiny = await page.locator('main *:visible').evaluateAll(all => all.filter(element => parseFloat(getComputedStyle(element).fontSize) < 15).map(element => element.textContent)); assert.deepEqual(tiny, []);
    await evidenceShot(page, path.join(evidence, 'game-day-' + width + '.png'));
  }
});

test('Play names the item and its output; Previous, Next, Auto and Manual go to that output, and each preview follows its own', async t => {
  const { page, model } = await open(t);
  assert.equal(await panel(page, 1).getByRole('button', { name: 'Next on Output 1' }).isDisabled(), true, 'nothing to step while it is black');
  await play(page, 'item-starters').click(); await says(page, 'Synthetic starting lineup is on Output 1.');
  await play(page, 'item-halftime').click(); await says(page, 'Synthetic halftime is on Output 2.');
  await panel(page, 2).getByRole('button', { name: 'Next on Output 2' }).click(); await says(page, 'Next picture on Output 2.');
  await panel(page, 1).getByRole('button', { name: 'Previous on Output 1' }).click(); await says(page, 'Previous picture on Output 1.');
  // One before the second item is the last picture of the first.
  await panel(page, 1).getByText('On now, picture 3 of 3', { exact: true }).waitFor(); assert.equal(await panel(page, 1).locator('[data-showing=true] .item-name').textContent(), 'Synthetic sponsor loop');
  for (const n of [1, 2]) await panel(page, n).locator('img').waitFor();
  assert.match(await panel(page, 1).locator('img').getAttribute('src'), /^\/game-day\/output\/1\/3\/[a-f0-9]{16}$/); assert.match(await panel(page, 2).locator('img').getAttribute('src'), /^\/game-day\/output\/2\/2\/[a-f0-9]{16}$/);
  await panel(page, 2).locator('.item').click(); assert.equal(await page.locator('#selected-place').textContent(), 'On Output 2 now. Slide 2 of 6.');
  await page.locator('#auto').click(); await says(page, 'Pictures change by themselves on Output 2.'); await page.waitForFunction(() => document.getElementById('auto').getAttribute('aria-pressed') === 'true');
  await page.locator('#manual').click(); await page.locator('#reload-media:enabled').click(); await says(page, 'The newest pictures are ready on Output 2.');
  assert.deepEqual(commands(model), [['launch', 1, 'item-starters'], ['launch', 2, 'item-halftime'], ['next', 2, undefined], ['previous', 1, undefined], ['auto', 2, undefined], ['manual', 2, undefined], ['reload', 2, undefined]]);
  assert.ok(model.posts.every(row => row.csrf === 'c'.repeat(64) && row.body.expectedEventId === 'game-a' && row.body.expectedSelection === 4));
});

test('each pill state in words, a fault names its output, and a picture that cannot be read says so', async t => {
  const { page, model } = await open(t, { active: game([output(1, { state: 'faulted', ready: false, sending: false, lastError: 'SERVICE_FAULT' }), output(2, { state: 'showing', item: 2 }), output(3, OFF)]), prepare: value => { value.badPicture = '2'; } });
  assert.deepEqual(await Promise.all([1, 2, 3].map(n => pill(page, n))), ['May show anything', 'On the output', 'Not sending']);
  assert.match(await panel(page, 1).locator('[data-part=problem]').textContent(), /^Output 1 has a fault and may show anything\. Look at its display\. /); assert.equal(await panel(page, 1).locator('[data-part=stage-text]').textContent(), 'Not known');
  await panel(page, 2).getByText('No preview', { exact: true }).waitFor(); assert.equal(await panel(page, 2).locator('img').isVisible(), false);
  assert.equal(await play(page, 'item-loop').isDisabled(), true); assert.equal(await play(page, 'item-halftime').isEnabled(), true, 'the other output keeps playing'); assert.equal(await page.locator('#dead-event').isVisible(), false);
  model.active.runtime.outputs = [output(1, { windowOpen: false, sending: false, ready: false }), output(2, { sending: false, ready: false, seenOnNetwork: 'not-seen' }), output(3, OFF)];
  await page.waitForFunction(() => document.querySelector('.output[data-output="1"] [data-part=state]').textContent === 'Not sending');
  assert.deepEqual(await panel(page, 2).locator('.pills li').allTextContents(), ['NDI not sending', 'Not seen on the network', 'Display not confirmed']); assert.equal(await pill(page, 2), 'Black');
});

test('issue #331: a stopped output says so and starts again by one press, while the other output stays in reach and keeps its picture', async t => {
  const STOPPED = { state: 'faulted', gaveUp: true, ready: false, sending: false, lastError: 'SERVICE_FAULT' };
  const { page, model } = await open(t, { active: game([output(1, STOPPED), output(2, { state: 'showing', item: 2 }), output(3, OFF)]) }), again = panel(page, 1).getByRole('button', { name: 'Start Output 1 again', exact: true });
  await again.waitFor(); assert.equal(await panel(page, 1).locator('[data-part=problem]').textContent(), 'Output 1 stopped and can’t start again by itself. Look at its display, then start it again here. The other outputs play on.');
  assert.deepEqual(await page.locator('[data-restart]:visible').count(), 1);
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 900 }); await fits(page, width); await evidenceShot(page, path.join(evidence, 'game-day-stopped-output-' + width + '.png')); }
  const hold = model.hold = { route: 'restart-output', entered: deferred(), release: deferred() }; await again.focus(); await page.keyboard.press('Enter'); await hold.entered.promise;
  await panel(page, 1).getByRole('button', { name: 'Starting…', exact: true }).waitFor(); assert.equal(await panel(page, 1).locator('[data-restart]').getAttribute('aria-disabled'), 'true');
  const focused = () => page.evaluate(() => document.activeElement.dataset.restart || document.activeElement.id); assert.equal(await focused(), '1', 'the keyboard stays on it while it starts'); await page.keyboard.press('Enter');
  model.operation = 'restarting'; await wait(1700); assert.equal(await focused(), '1');
  await panel(page, 2).getByRole('button', { name: 'Next on Output 2' }).click(); await says(page, 'Next picture on Output 2.'); await panel(page, 1).locator('[data-restart]').focus(); assert.equal(model.active.runtime.outputs[1].item, 3);
  model.operation = null; hold.release.resolve(); await says(page, 'Output 1 is starting again with its newest pictures. It stays black until you press Play on an item.'); await panel(page, 1).locator('[data-restart]').waitFor({ state: 'hidden' }); assert.equal(await focused(), 'output-1-name', 'and goes to its output when the button is gone');
  assert.equal(await pill(page, 1), 'Black'); assert.equal(await pill(page, 2), 'On the output'); assert.deepEqual(model.posts.filter(row => row.route === 'restart-output').map(row => row.body), [{ output: 1, expectedEventId: 'game-a', expectedSelection: 4 }]);
  Object.assign(model.active.runtime.outputs[0], STOPPED); model.answers['restart-output'] = [[503, { ok: false, code: 'START_FAILED' }]]; await again.click(); await says(page, 'This output could not start, so it is still off. Try again.'); await page.waitForFunction(() => document.querySelector('[data-restart="1"]').getAttribute('aria-disabled') === 'false'); assert.equal(await focused(), '1', 'after a failure the keyboard is still on it');
});

test('drag and drop: a chip onto an output, a lineup item to another output, and back to the tray; what is on an output stays', async t => {
  const { page, model } = await open(t, { active: null });
  const drag = async (from, to) => { await from.and(page.locator('[draggable=true]')).waitFor(); 
    const a = await from.boundingBox(), b = await to.boundingBox(); await page.mouse.move(a.x + 20, a.y + 20); await page.mouse.down(); await page.mouse.move(a.x + 40, a.y + 26, { steps: 3 });
    await page.mouse.move(b.x + b.width / 2, b.y + 30, { steps: 4 }); assert.equal(await page.locator('.dropping').count(), 1, 'where it would land is shown'); await page.mouse.up();
  };
  await drag(panel(page, 1).locator('.item', { hasText: 'sponsor loop' }), panel(page, 3)); await says(page, 'Synthetic sponsor loop is lined up on Output 3.'); await panel(page, 3).locator('.item').waitFor();
  assert.deepEqual(await lineup(page, 3), ['Synthetic sponsor loop']);
  await drag(panel(page, 3).locator('.item'), panel(page, 2)); await says(page, 'Synthetic sponsor loop is lined up on Output 2.');
  await panel(page, 2).locator('.item', { hasText: 'sponsor' }).waitFor(); await drag(panel(page, 2).locator('.item', { hasText: 'sponsor' }), page.locator('#tray')); await says(page, 'Synthetic sponsor loop is off the outputs.');
  await page.locator('.chip', { hasText: 'sponsor loop' }).waitFor(); assert.deepEqual(await lineup(page, 2), ['Synthetic halftime']);
  assert.deepEqual(model.posts.filter(row => row.route === 'move').map(row => row.body), [3, 2, null].map(to => ({ eventId: 'game-a', itemId: 'item-loop', output: to })));
  assert.equal(await page.locator('.dropping').count(), 0);
  // On its output: neither place lets it go until it is stopped.
  model.moves = {}; model.active = onNow(); model.active.runtime.outputs[1] = output(2, { state: 'showing', item: 1 }); await panel(page, 2).getByText('On the output', { exact: true }).waitFor();
  await panel(page, 2).locator('.item[draggable=false]').waitFor(); 
  await page.locator('.item', { hasText: 'halftime' }).click(); assert.equal(await page.locator('[data-move="1"]').isDisabled(), true); assert.equal(model.posts.filter(row => row.route === 'move').length, 3);
});

test('the order within an output: by drag to a place that is shown, and by keyboard; the game on now keeps its old order until the new lineup is used', async t => {
  const { page, model } = await open(t, { height: 1500, prepare: value => { value.lineups['game-a'].items.push(item('item-anthem', 'Synthetic anthem', 1, 1)); } });
  const row = (n, words) => panel(page, n).locator('.lineup li', { hasText: words }), orders = () => model.posts.filter(value => value.route === 'move').map(value => value.body);
  const drag = async (from, to, low) => { await from.and(page.locator('[draggable=true]')).waitFor(); const a = await from.boundingBox(), b = await to.boundingBox();
    await page.mouse.move(a.x + 20, a.y + 20); await page.mouse.down(); await page.mouse.move(a.x + 40, a.y + 26, { steps: 3 }); await page.mouse.move(b.x + b.width / 2, b.y + (low ? b.height - 6 : 6), { steps: 4 });
    await page.mouse.move(b.x + b.width / 2 + 2, b.y + (low ? b.height - 5 : 5)); }; // The first move onto an element only enters it.
  assert.deepEqual(await lineup(page, 1), ['Synthetic sponsor loop', 'Synthetic starting lineup', 'Synthetic anthem']);
  await drag(row(1, 'anthem').locator('.item'), row(1, 'sponsor'), false); await page.locator('.drop-before', { hasText: 'sponsor loop' }).waitFor();
  await evidenceShot(page, path.join(evidence, 'game-day-order-drag-1440.png')); await page.mouse.up(); await says(page, 'Synthetic anthem is number 1 on Output 1.'); assert.equal(await page.locator('.drop-before, .drop-after').count(), 0);
  assert.deepEqual(await lineup(page, 1), ['Synthetic anthem', 'Synthetic sponsor loop', 'Synthetic starting lineup']); assert.deepEqual(orders(), [{ eventId: 'game-a', itemId: 'item-anthem', output: 1, order: ['item-anthem', 'item-loop', 'item-starters'] }]);
  // From another output, to below its last item.
  await drag(row(2, 'halftime').locator('.item'), row(1, 'starting'), true); await page.locator('.drop-after', { hasText: 'starting lineup' }).waitFor(); await page.mouse.up(); await says(page, 'Synthetic halftime is number 4 on Output 1.');
  // Let go where it was: nothing is sent.
  await drag(row(1, 'halftime').locator('.item'), row(1, 'halftime'), true); await page.waitForTimeout(100); await page.mouse.up(); await page.waitForTimeout(100); assert.equal(orders().length, 2);
  await page.locator('.item', { hasText: 'sponsor loop' }).click(); const place = page.locator('#place-now'), up = page.locator('[data-shift="-1"]'), down = page.locator('[data-shift="1"]'); await place.getByText('Number 2 of 4 on Output 1.', { exact: true }).waitFor();
  await down.focus(); await page.keyboard.press('Enter'); await says(page, 'Synthetic sponsor loop is number 3 on Output 1.'); await page.waitForFunction(() => document.querySelector('[data-shift="1"]').getAttribute('aria-disabled') === 'false'); await page.keyboard.press('Enter'); await says(page, 'Synthetic sponsor loop is number 4 on Output 1.');
  await place.getByText('Number 4 of 4 on Output 1.', { exact: true }).waitFor(); await page.waitForFunction(() => document.querySelector('[data-shift="-1"]').getAttribute('aria-disabled') === 'false'); assert.equal(await down.getAttribute('aria-disabled'), 'true');
  await page.keyboard.press('Enter'); assert.equal(await page.evaluate(() => document.activeElement.dataset.shift), '1', 'the keyboard keeps its place at the end'); assert.equal(orders().length, 4);
  assert.deepEqual(await lineup(page, 1), ['Synthetic anthem', 'Synthetic starting lineup', 'Synthetic halftime', 'Synthetic sponsor loop']); await page.getByText('Next and Previous on Output 1 follow the old order until the new lineup is used.', { exact: false }).waitFor();
  await evidenceShot(page, path.join(evidence, 'game-day-order-1440.png')); await page.setViewportSize({ width: 390, height: 900 }); await fits(page, 'order'); await evidenceShot(page, path.join(evidence, 'game-day-order-390.png')); await page.setViewportSize({ width: 1440, height: 1500 });
  await page.locator('#use-moves').click(); await says(page, 'The new lineup is in use. Press Play on an item.'); await page.locator('#pending').waitFor({ state: 'hidden' });
  // What is on now stays in its place; the others can still go around it.
  await play(page, 'item-loop').click(); await panel(page, 1).getByText('On the output', { exact: true }).waitFor(); await page.waitForFunction(() => document.querySelector('[data-shift="-1"]').getAttribute('aria-disabled') === 'true'); await panel(page, 1).getByText('On now, picture 1 of 3', { exact: true }).waitFor();
  await page.locator('.item', { hasText: 'anthem' }).click(); await page.waitForFunction(() => document.querySelector('[data-shift="1"]').getAttribute('aria-disabled') === 'false'); await down.click(); await says(page, 'Synthetic anthem is number 2 on Output 1.');
});

test('a new place: another game chosen meanwhile is left alone, and a list that changed during the drag still puts it at the line', async t => {
  const { page, model } = await open(t, { height: 1500, active: null, prepare: value => { value.lineups['game-b'] = { name: 'Synthetic away game', date: null, items: [item('item-away', 'Synthetic away loop', 1, 1), item('item-away-two', 'Synthetic away lineup', 1, 1)] }; value.loading.selections.push({ eventKey: 'EV-B', state: 'READY', gameId: 'game-b' }); } });
  const row = words => panel(page, 1).locator('.lineup li', { hasText: words }); model.lineups['game-a'].items.push(item('item-anthem', 'Synthetic anthem', 1, 1)); await page.reload(); await row('anthem').waitFor();
  const a = await row('anthem').locator('.item').boundingBox(), b = await row('starting').boundingBox(); await page.mouse.move(a.x + 20, a.y + 20); await page.mouse.down(); await page.mouse.move(a.x + 40, a.y + 26, { steps: 3 }); await page.mouse.move(b.x + 100, b.y + 6, { steps: 4 }); await page.mouse.move(b.x + 102, b.y + 5);
  await page.locator('.drop-before', { hasText: 'starting' }).waitFor(); model.lineups['game-a'].items.unshift(item('item-new', 'Synthetic new loop', 1, 1)); const read = model.reads['lineup/game-a']; for (let n = 0; n < 100 && model.reads['lineup/game-a'] < read + 2; n++) await page.waitForTimeout(100); await page.mouse.up(); await says(page, 'Synthetic anthem is number 3 on Output 1.');
  assert.deepEqual(model.posts.at(-1).body.order, ['item-new', 'item-loop', 'item-anthem', 'item-starters']);
  // The Scheduler adds one while the answer is on its way: nothing is lost, and the new order shows.
  const slow = model.hold = { route: 'move', entered: deferred(), release: deferred() }; await row('starting').locator('.item').click(); await page.waitForFunction(() => document.querySelector('[data-shift="-1"]').getAttribute('aria-disabled') === 'false'); await page.locator('[data-shift="-1"]').click(); await slow.entered.promise;
  model.lineups['game-a'].items.push(item('item-extra', 'Synthetic extra', 1, 1)); await row('extra').waitFor(); slow.release.resolve(); await says(page, 'Synthetic starting lineup is number 3 on Output 1.');
  await page.waitForFunction(() => [...document.querySelectorAll('.output[data-output="1"] .item-name')].map(name => name.textContent).join() === 'Synthetic new loop,Synthetic sponsor loop,Synthetic starting lineup,Synthetic anthem,Synthetic extra');
  const hold = { route: 'move', entered: deferred(), release: deferred() }; model.hold = hold;
  await row('anthem').locator('.item').click(); await page.waitForFunction(() => document.querySelector('[data-shift="1"]').getAttribute('aria-disabled') === 'false'); await page.locator('[data-shift="1"]').click(); await hold.entered.promise;
  await page.locator('[data-game]').nth(1).click(); await row('away lineup').waitFor(); hold.release.resolve(); await says(page, 'Synthetic anthem is number 5 on Output 1.'); assert.deepEqual(await lineup(page, 1), ['Synthetic away loop', 'Synthetic away lineup']);
});

test('by keyboard: every control is reached, an item is chosen and moved, and the focus stays on it', async t => {
  const { page, model } = await open(t); await play(page, 'item-loop').click(); await panel(page, 1).getByText('On the output', { exact: true }).waitFor(); await panel(page, 2).locator('.item').focus(); await page.keyboard.press('Enter');
  const wanted = await page.locator('.pr-tabs a, button:visible:enabled, [role=button], select:visible:enabled').evaluateAll(all => all.map((element, index) => { element.dataset.reach = index; return index; }));
  const reached = new Set(); await page.locator('.skip-link').focus();
  for (let i = 0; i < wanted.length + 6; i++) { await page.keyboard.press('Tab'); const at = await page.evaluate(() => document.activeElement?.dataset?.reach ?? null); if (at !== null) reached.add(Number(at)); }
  // A row drawn again meanwhile loses its mark, so what is missing is looked for by its own words.
  assert.deepEqual(await page.evaluate(seen => [...document.querySelectorAll('[data-reach]')].filter(element => !seen.includes(Number(element.dataset.reach)) && element.tabIndex < 0).map(element => element.textContent), [...reached]), []); assert.ok(reached.size >= wanted.length - 2, reached.size + ' of ' + wanted.length);
  await page.locator('[data-move="3"]').focus(); await page.keyboard.press('Enter'); await says(page, 'Synthetic halftime is lined up on Output 3.');
  await page.waitForFunction(() => document.querySelector('[data-move="3"]').getAttribute('aria-pressed') === 'true'); assert.equal(await page.locator('#selected-place').textContent(), 'Lined up on Output 3. 6 pictures.');
  const chip = page.locator('.item', { hasText: 'starting lineup' }); await chip.focus(); await page.keyboard.press('Space'); assert.equal(await page.locator('#selected-name').textContent(), 'Synthetic starting lineup'); assert.equal(await chip.evaluate(element => element === document.activeElement), true, 'choosing it keeps the focus');
  assert.deepEqual(model.posts.at(-1).body, { eventId: 'game-a', itemId: 'item-halftime', output: 3 });
});

test('keyboard focus never lands under the bar at the top', async t => {
  const { page } = await open(t, { width: 390, height: 700 }); await page.locator('footer a, main button:visible:enabled').last().focus();
  for (let i = 0; i < 40; i++) { await page.keyboard.press('Shift+Tab'); const under = await page.evaluate(() => { const e = document.activeElement, bar = document.querySelector('.pr-tabs'); if (!e || e === document.body || bar.contains(e) || e.classList.contains('skip-link')) return null; const r = e.getBoundingClientRect(), b = bar.getBoundingClientRect(); return r.top < b.bottom - 1 ? e.id || e.textContent : null; }); assert.equal(under, null); }
});

test('issue #333: a test pattern is named as one, holds back the new lineup, and Stop or Play takes it off', async t => {
  const { page, model } = await open(t, { active: game([output(1, { state: 'pattern' }), output(2), output(3, OFF)]), prepare: value => { value.moves['item-halftime'] = 3; } });
  await panel(page, 1).locator('[data-part=state]').getByText('Test pattern', { exact: true }).waitFor(); assert.equal(await panel(page, 1).locator('[data-part=stage-text]').textContent(), 'Test pattern'); assert.equal(await panel(page, 1).locator('img').isVisible(), false);
  await page.getByText(/so stop them all first\. A break in the game is the best time\.$/).waitFor(); assert.equal(await page.locator('#use-moves').isDisabled(), true); await evidenceShot(page, path.join(evidence, 'game-day-test-pattern.png'));
  await panel(page, 1).getByRole('button', { name: 'Stop Output 1' }).click(); await barSays(page, 'Output 1 is black.'); await page.locator('#use-moves:enabled').waitFor(); assert.equal(await pill(page, 1), 'Black');
  model.active.runtime.outputs[0].state = 'pattern'; await page.waitForFunction(() => document.querySelector('.output[data-output="1"] [data-part=state]').textContent === 'Test pattern'); await play(page, 'item-loop').click(); await panel(page, 1).getByText('On the output', { exact: true }).waitFor();
});

test('a move in the game on now waits, and the new lineup is used only once every output is black', async t => {
  const { page, model } = await open(t); assert.equal(await page.locator('#pending').isVisible(), false);
  await play(page, 'item-loop').click(); await panel(page, 1).getByText('On the output', { exact: true }).waitFor();
  await page.locator('.item', { hasText: 'halftime' }).click(); await page.locator('[data-move="3"]').click(); await page.locator('#pending').waitFor();
  assert.equal(await page.locator('#pending-text').textContent(), 'One item moved or became ready. It can’t play until the new lineup is used; the rest plays on. Using it keeps every output black for about a minute, so stop them all first. A break in the game is the best time.'); assert.equal(await page.locator('#use-moves').isDisabled(), true);
  await panel(page, 3).getByText('Plays here once the new lineup is used', { exact: true }).waitFor(); assert.equal(await play(page, 'item-halftime').isDisabled(), true, 'it cannot play where it is not yet');
  await panel(page, 1).getByRole('button', { name: 'Stop Output 1' }).click(); await barSays(page, 'Output 1 is black.'); await page.locator('#use-moves:enabled').waitFor();
  assert.match(await page.locator('#pending-text').textContent(), /black for about a minute\.$/); await evidenceShot(page, path.join(evidence, 'game-day-new-lineup.png'));
  await page.locator('#use-moves').click(); await says(page, 'The new lineup is in use. Press Play on an item.'); await page.locator('#pending').waitFor({ state: 'hidden' });
  await page.locator('[data-play="item-halftime"]:enabled').click(); await says(page, 'Synthetic halftime is on Output 3.');
  assert.deepEqual(commands(model), [['launch', 1, 'item-loop'], ['stop', 1, undefined], ['launch', 3, 'item-halftime']]); assert.deepEqual(model.posts.find(row => row.route === 'use-moves').body, { expectedEventId: 'game-a', expectedSelection: 4 });
});

test('the games: the one on now first, another one by choice, and what a game waits for in plain words', async t => {
  const { page, model } = await open(t, { active: null, prepare: value => {
    value.loading.games[1] = { eventKey: 'EV-B', state: 'COULD_NOT_LOAD', code: 'STORAGE_FULL', reason: 'storage-full', counts: { ready: 0, loading: 0, waiting: 0, failed: 1, finished: 0 } };
    value.loading.selections.push({ eventKey: 'EV-B', state: 'COULD_NOT_LOAD', gameId: 'game-b' });
    value.lineups['game-b'] = { name: 'Synthetic away game', date: null, items: [item('item-b', 'Synthetic away loop', 3, null, { state: 'COULD_NOT_LOAD' })] };
  } });
  await page.getByText('Ready. All its media is loaded on this PC. Its outputs turn on by themselves in its window.').waitFor();
  assert.equal(await play(page, 'item-loop').isDisabled(), true, 'nothing plays before the game is on');
  assert.match((await page.locator('#game-select option').allTextContents()).join('|'), /^Synthetic home game · .+\|Synthetic away game · .+$/);
  model.active = onNow(); await page.getByText(/^On now\. Its outputs turn off by themselves at /).waitFor();
  await page.locator('[data-game]').nth(1).click(); await panel(page, 3).getByText('Could not load', { exact: true }).waitFor();
  assert.match(await page.locator('#game-state').textContent(), /^Could not load\. This PC’s disk is full, .+$/); assert.equal(await page.locator('#elsewhere-text').textContent(), 'You are looking at Synthetic away game. The pictures and the buttons on each output are still Synthetic home game, the game on now.');
  assert.equal(await pill(page, 1), 'Black', 'the outputs are what is on now'); await wait(3500); assert.match(await page.locator('#game-select').inputValue(), /^game-b$/, 'his choice stays'); assert.equal(await page.locator('#pending').isVisible(), false);
  model.outputs = { mode: 'manual', code: 'MANUAL' }; model.active = null; await page.locator('[data-game]').nth(0).click(); await page.getByText(/Its outputs turn on when you press Start NDI output now in Settings › NDI outputs\.$/).waitFor();
});

test('looking at another game says so and goes back by one press; a refusal stays in view and a result goes by itself', async t => {
  const { page, model } = await open(t, { height: 900, prepare: value => { value.lineups['game-b'] = { name: 'Synthetic away game', date: null, items: [item('item-away', 'Synthetic away loop', 1, 1)] }; value.loading.selections.push({ eventKey: 'EV-B', state: 'READY', gameId: 'game-b' }); } });
  const away = page.locator('#elsewhere'), inView = locator => locator.evaluate(element => { const r = element.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
  assert.equal(await away.isVisible(), false);
  // Before he scrolls: each output's buttons and its first Play.
  for (const n of [1, 2]) { assert.equal(await inView(panel(page, n).locator('.remote')), true); assert.equal(await inView(panel(page, n).locator('.play').first()), true); }
  await page.locator('[data-game="game-b"]').click(); await away.waitFor(); await panel(page, 1).locator('.item', { hasText: 'away loop' }).waitFor(); assert.equal(await page.locator('#game-name').textContent(), 'Synthetic away game'); assert.equal(await page.locator('.game-row[aria-current=true] .game-title').textContent(), 'Synthetic away game');
  await evidenceShot(page, path.join(evidence, 'game-day-elsewhere-1440.png'));
  await away.getByRole('button', { name: 'Back to the game on now', exact: true }).focus(); await page.keyboard.press('Enter'); await away.waitFor({ state: 'hidden' }); assert.equal(await page.evaluate(() => document.activeElement.id), 'game-name', 'the keyboard is not sent to the top'); await panel(page, 1).locator('.item', { hasText: 'sponsor loop' }).waitFor();
  const notice = page.locator('#notice'); model.answers.command = [[409, { ok: false, code: 'STALE_SELECTION' }]]; await play(page, 'item-loop').click(); await page.waitForFunction(() => document.getElementById('notice').dataset.tone === 'error');
  for (const y of [0, 9999]) { await page.evaluate(top => scrollTo(0, top), y); assert.equal(await inView(notice), true, 'in view at ' + y); }
  assert.equal(await notice.evaluate(element => element.getBoundingClientRect().right <= document.querySelector('.output').getBoundingClientRect().left), true, 'beside the outputs, never over a Stop');
  const refusal = await notice.textContent(); await new Promise(resolve => setTimeout(resolve, 10500)); assert.ok(refusal); assert.equal(await notice.textContent(), refusal, 'a refusal stays longer than a result');
  await play(page, 'item-loop').click(); await says(page, 'Synthetic sponsor loop is on Output 1.'); assert.equal(await play(page, 'item-loop').textContent(), 'Replay'); assert.equal(await play(page, 'item-loop').getAttribute('aria-label'), 'Replay Synthetic sponsor loop on Output 1');
  await page.waitForFunction(() => document.getElementById('notice').textContent === '', null, { timeout: 15000 });
});

test('the chosen item opens in view, stays open through a second press, and Escape or Close gives the keyboard back to it', async t => {
  const { page } = await open(t, { height: 700 }), panelOf = page.locator('#selected'), chosen = panel(page, 1).locator('.item', { hasText: 'sponsor loop' });
  assert.equal(await panelOf.isVisible(), false); await play(page, 'item-halftime').click(); await says(page, 'Synthetic halftime is on Output 2.'); assert.equal(await panelOf.isVisible(), false, 'Play opens nothing');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 700 }); await chosen.focus(); await page.keyboard.press('Enter'); await panelOf.waitFor(); await page.keyboard.press('Enter'); assert.equal(await panelOf.isVisible(), true);
    assert.equal(await panelOf.evaluate(element => { const r = element.getBoundingClientRect(); return r.top > 0 && r.top < innerHeight && r.bottom <= innerHeight + 1; }), true, 'in view at ' + width); await fits(page, width);
    await evidenceShot(page, path.join(evidence, 'game-day-chosen-' + width + '.png'));
    if (width === 1440) { await page.locator('[data-move="1"]').focus(); await page.keyboard.press('Escape'); } else await page.locator('#selected-close').click();
    await panelOf.waitFor({ state: 'hidden' }); assert.equal(await page.evaluate(() => document.activeElement.dataset.item), 'item-loop'); assert.equal(await chosen.getAttribute('aria-pressed'), 'false');
  }
});

test('the list says "On now" only while the game can play', async t => {
  const { page, model } = await open(t, { prepare: value => { value.lineups['game-b'] = { name: 'Synthetic away game', date: null, items: [] }; value.loading.selections.push({ eventKey: 'EV-B', state: 'READY', gameId: 'game-b' }); } }), pill = page.locator('[data-game="game-a"] .pill'), says = async (word, tone) => { await pill.getByText(word, { exact: true }).waitFor(); assert.equal(await pill.getAttribute('data-tone'), tone); assert.equal(await page.locator('#game-label').textContent(), word + '.'); };
  await says('On now', 'good'); const end = model.active.productionWindow.end;
  model.active.runtime.windowAllowed = false; await says('Ready', 'good'); model.active.runtime.windowAllowed = true; model.active.runtime.ready = false; await says('Starting', 'wait');
  model.active.runtime.restartsExhausted = true; await says('Stopped', 'bad'); Object.assign(model.active.runtime, { restartsExhausted: false, ready: true }); model.active.productionWindow.end = new Date(Date.now() - 60000).toISOString(); await says('Over', 'wait');
  model.active.productionWindow.end = end; await says('On now', 'good');
  // The same when he looks at another game: only a game that can play is "the game on now".
  await page.locator('[data-game="game-b"]').click(); const away = page.locator('#elsewhere-text'), back = page.locator('#elsewhere-back'); await away.getByText(/ are still Synthetic home game, the game on now\.$/).waitFor(); assert.equal(await back.textContent(), 'Back to the game on now');
  model.active.runtime.windowAllowed = false; await away.getByText(/ are still Synthetic home game\.$/).waitFor(); assert.equal(await back.textContent(), 'Back to Synthetic home game');
});

test('in a very small window Tab never lands on a button that the open item covers', async t => {
  const { page } = await open(t, { height: 500 });
  // Beside the item, in the list of games, nothing is covered: it stays open.
  await panel(page, 1).locator('.item', { hasText: 'sponsor loop' }).focus(); await page.keyboard.press('Enter'); await page.locator('#selected').waitFor(); await page.evaluate(() => scrollTo(0, 0));
  await page.locator('[data-game="game-a"]').focus(); await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => { const at = document.activeElement.getBoundingClientRect(), dock = document.getElementById('selected').getBoundingClientRect(); return at.bottom > dock.top && at.right <= dock.left; }), true, 'lower than its top, and beside it'); assert.equal(await page.locator('#selected').isVisible(), true);
  await page.locator('#selected-close').click(); await page.setViewportSize({ width: 320, height: 568 }); await panel(page, 1).locator('.item', { hasText: 'sponsor loop' }).focus(); await page.keyboard.press('Enter'); await page.locator('#selected').waitFor();
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => { const at = document.activeElement, dock = document.getElementById('selected'); return dock.hidden || dock.contains(at) || !document.getElementById('main').contains(at) || at.getBoundingClientRect().bottom <= dock.getBoundingClientRect().top; }), true, 'Tab ' + i);
  }
});

test('a game whose outputs stay off says to press Start; one that could not be closed can be ended', async t => {
  const { page, model } = await open(t, { active: null, prepare: value => { value.active = null; Object.assign(value.outputs, { code: 'LEFT_TO_OPERATOR', left: ['game-a'] }); } });
  const detail = page.locator('#game-detail'), off = 'Its outputs turn on when you press Start NDI output now in Settings › NDI outputs.';
  await detail.getByText(off).waitFor(); Object.assign(model.outputs, { code: 'WAITING', left: [] }); await page.reload(); await detail.getByText('Its outputs turn on by themselves in its window.').waitFor();
  Object.assign(model.outputs, { code: 'LEFT_TO_OPERATOR', left: ['game-b'] }); await page.reload(); await detail.getByText('Its outputs turn on by themselves in its window.').waitFor(); Object.assign(model.outputs, { code: 'SEVERAL_TO_CHOOSE', left: ['game-a', 'game-b'] }); await page.reload(); await detail.getByText('Choose it below to turn on its outputs.').waitFor(); Object.assign(model.outputs, { code: 'PREPARE_FAILED', left: ['game-a'] }); await page.reload(); await detail.getByText('Its outputs turn on by themselves in its window.').waitFor();
  model.active = { ...game([output(1, { state: 'faulted', lastError: 'CLOSE_FAILED' }), output(2), output(3, { empty: true })]), cleanup: 'failed' }; await page.reload();
  await page.locator('#dead-event-text').getByText('Synthetic home game could not be closed, and nothing can play until it is. End it, then start it again in Settings › NDI outputs.', { exact: true }).waitFor(); assert.match(await panel(page, 1).locator('[data-part=problem]').textContent(), /^Output 1 has a fault and may show anything\. Look at its display\./);
  await page.locator('#end-dead').click(); assert.match(await page.locator('#dead-event-text').textContent(), /Look at each display/);
});

test('two games on at once: Game Day asks which one, and one press turns it on', async t => {
  const { page, model } = await open(t, { active: null, prepare: value => {
    value.active = null; value.outputs = { mode: 'automatic', code: 'SEVERAL_TO_CHOOSE', left: ['game-a', 'game-b'] };
    value.events.push({ eventId: 'game-b', displayName: 'Synthetic away game', status: 'available' }); value.loading.selections.push({ eventKey: 'EV-B', state: 'READY', gameId: 'game-b' });
    // One whose time has not come is no choice.
    value.events.push({ eventId: 'game-c', displayName: 'Synthetic later game', status: 'available' }); value.games.push({ eventKey: 'EV-C', displayName: 'Synthetic later game', eventDate: new Date(Date.now() + 86400000).toLocaleDateString('en-CA') }); value.loading.selections.push({ eventKey: 'EV-C', state: 'READY', gameId: 'game-c' });
  } });
  const box = page.locator('#choose-game'); await box.getByText(/^More than one game is on now, so every output is off\./).waitFor();
  assert.equal(await box.getByRole('button').count(), 2); await fits(page, 'choose 1440');
  await evidenceShot(page, path.join(evidence, 'game-day-choose-game-1440.png'));
  await page.setViewportSize({ width: 390, height: 844 }); await fits(page, 'choose 390'); await evidenceShot(page, path.join(evidence, 'game-day-choose-game-390.png'));
  // A refusal keeps the choice.
  model.answers.start = [[409, { ok: false, code: 'BUSY' }]];
  const second = box.getByRole('button', { name: /^Turn on the outputs for Synthetic away game/ });
  await second.focus(); await page.keyboard.press('Enter'); await says(page, 'PiRaiders is still finishing the last step. What is on now stays. Try again in a moment.'); assert.equal(await box.isVisible(), true);
  await second.click(); await box.waitFor({ state: 'hidden' }); await page.getByText(/^On now\./).waitFor();
  assert.deepEqual(model.posts.filter(row => row.route === 'start').map(row => row.body.eventId), ['game-b', 'game-b']);
  // The game he chose is on: an answer that is a moment old does not ask again.
  await page.reload(); await page.getByText(/^On now\./).waitFor(); await wait(300); assert.equal(await box.isVisible(), false);
});

test('a game whose window has ended leaves the list, media or not; the coming ones stay', async t => {
  const at = hours => ({ broadcastWindow: { startsAt: new Date(Date.now() + (hours - 3) * 3600000).toISOString(), endsAt: new Date(Date.now() + hours * 3600000).toISOString() } });
  const { page } = await open(t, { active: null, prepare: value => {
    value.active = null; value.games.unshift({ eventKey: 'EV-OLD', displayName: 'Synthetic old game', eventDate: '2020-01-01', timingProposal: at(-1) });
    Object.assign(value.games[1], { timingProposal: at(1) }); value.loading.games.push({ eventKey: 'EV-OLD', state: 'NO_MEDIA', code: null, reason: null, counts: { ready: 0, loading: 0, waiting: 0, failed: 0, finished: 0 } });
  } });
  await page.locator('#games .game-title').first().waitFor();
  assert.deepEqual(await page.locator('#games .game-title').allTextContents(), ['Synthetic home game', 'Synthetic away game']);
});

test('a game with only graphics opens on the page with its graphics, and one with nothing says so', async t => {
  const { page, model } = await open(t, { active: null, prepare: value => {
    value.active = null; value.loading.selections = []; Object.assign(value.loading.games[0], { gameId: 'game-a' }); Object.assign(value.loading.games[1], { gameId: null, state: 'NO_MEDIA', counts: { ready: 0, loading: 0, waiting: 0, failed: 0, finished: 0 } });
    value.lineups['game-a'].items = [item('gfx-one', 'Split Matchup', 1, { media: null, pictures: null, graphic: { picture: null, fields: [] } })];
  } });
  await page.locator('.item-name').getByText('Split Matchup', { exact: true }).first().waitFor();
  assert.deepEqual(await page.locator('#games .pill').allTextContents(), ['Ready', 'No media assigned']); assert.deepEqual(await lineup(page, 1), ['Split Matchup']);
  await fits(page, 'graphics only'); await evidenceShot(page, path.join(evidence, 'game-day-only-graphics-1440.png'));
  await page.locator('#games .game-row').nth(1).click(); await page.getByText('No media is assigned to this game.', { exact: true }).waitFor(); assert.equal(model.posts.length, 0);
});

test('a game with media stays until this PC says it is finished, though the list says its window ended', async t => {
  const { page, model } = await open(t, { active: null, prepare: value => {
    value.active = null; value.games[0].timingProposal = { broadcastWindow: { startsAt: new Date(Date.now() - 4 * 3600000).toISOString(), endsAt: new Date(Date.now() - 60000).toISOString() } };
  } });
  await page.locator('#games .game-title').first().waitFor();
  assert.deepEqual(await page.locator('#games .game-title').allTextContents(), ['Synthetic home game', 'Synthetic away game']);
  model.loading.games[0].state = 'WAITING'; await page.reload(); await page.locator('#games .game-title').first().waitFor();
  assert.deepEqual(await page.locator('#games .game-title').allTextContents(), ['Synthetic away game'], 'one that only waited for the Scheduler goes');
});

test('with no coming games the narrow drop-down says so once the games are read', async t => {
  const { page } = await open(t, { active: null, width: 390, prepare: value => { value.active = null; value.games = []; value.loading.games = []; value.loading.selections = []; if (Array.isArray(value.events)) value.events = []; } });
  await page.waitForFunction(() => document.querySelector('#game-select').textContent === 'The Scheduler lists no coming games for this PC');
});

test('the bar says it is reading the Scheduler right after a start, never that it is not heard, and then heard', async t => {
  const { page, model } = await open(t), pill = page.locator('.pr-scheduler');
  const read = model.catalog, status = model.status;
  model.catalog = { available: false }; model.status = { catalog: { code: 'CATALOG_NOT_READ' } }; model.root = { code: null }; await page.reload();
  await pill.getByText('Reading the Scheduler…', { exact: true }).waitFor(); assert.equal(await pill.getAttribute('data-state'), 'off');
  model.catalog = read; model.status = status; await pill.getByText('Scheduler heard', { exact: true }).waitFor({ timeout: 4000 });
});

test('a game whose time is over, one before its window, and one still starting each say so', async t => {
  const { page, model } = await open(t), hours = n => new Date(Date.now() + n * 3600000).toISOString();
  Object.assign(model.active.productionWindow, { start: hours(-5), end: hours(-2) }); await page.getByText('Over. This game’s time is over, so nothing can play. It closes by itself.').waitFor();
  Object.assign(model.active.productionWindow, { start: hours(2), end: hours(5) }); Object.assign(model.active.runtime, { windowAllowed: false, ready: false }); await page.getByText(/^Ready\. Its outputs turn on when its window opens at .+\.$/).waitFor();
  Object.assign(model.active.productionWindow, { start: hours(-1) }); model.active.runtime.windowAllowed = true; await page.getByText('Starting. Its graphics are starting. This can take a minute.').waitFor();
});

test('a PC with its own events: each is a game with one item; one that cannot be read is said', async t => {
  const { page, model } = await open(t, { sourceMode: false, active: null, prepare: value => { value.lineups = { 'game-a': { name: 'Synthetic home game', date: null, items: [item('game-a', 'Synthetic home game', 1, null)] } }; } });
  assert.deepEqual(await lineup(page, 1), ['Synthetic home game']); assert.match(await page.locator('#scheduler-waits').textContent(), /^Pictures you change in the event’s folder wait/); assert.equal(await page.locator('#source-refresh').count(), 0);
  model.events = [...model.events, { eventId: 'broken', displayName: 'Unavailable event', status: 'invalid' }]; await page.locator('#refresh-events').click(); await says(page, 'One event on this PC could not be read. Correct it, then read the events again.');
  model.answers.events = Array(4).fill([503, { ok: false, code: 'CATALOG_INVALID' }]); await page.locator('#refresh-events').click(); await says(page, 'This PC’s event settings could not be read. Correct them, then refresh the event list.');
});

test('Stop overtakes a game that started since the last read, and never calls a failed close black', async t => {
  const { page, model } = await open(t);
  model.answers.command = [[409, { ok: false, code: 'STALE_SELECTION' }]]; await page.locator('#stop').click(); await barSays(page, 'Every output is black.'); assert.deepEqual(commands(model).map(row => row[0]), ['stop', 'stop']);
  Object.assign(model, { active: null, state: 'faulted' }); await page.locator('#stop').click(); await barSays(page, 'Stop was not confirmed. Press Stop again, and look at each display.');
  model.state = null; await page.locator('#stop').click(); await barSays(page, 'Nothing is playing. Every output is already black.');
});

test('Stop never waits for a pending press, one output’s Stop never holds up the Stop for all, and what they say stays', async t => {
  const { page, model } = await open(t), held = () => ({ route: 'command', entered: deferred(), release: deferred() });
  await panel(page, 1).locator('.item').first().click(); const first = model.hold = held(); await page.locator('#reload-media').click(); await first.entered.promise;
  assert.equal(await play(page, 'item-loop').isDisabled(), true); assert.equal(await page.locator('#stop').isEnabled(), true); assert.equal(await panel(page, 2).getByRole('button', { name: 'Stop Output 2' }).isEnabled(), true);
  const second = model.hold = held(); await panel(page, 2).getByRole('button', { name: 'Stop Output 2' }).click(); await second.entered.promise;
  await page.locator('#stop').click(); await barSays(page, 'Every output is black.'); first.release.resolve(); second.release.resolve(); await barSays(page, 'Output 2 is black.');
  await page.locator('[data-play="item-loop"]:enabled').waitFor(); assert.equal(await page.locator('#stop').isEnabled(), true); assert.deepEqual(commands(model).map(row => row.slice(0, 2)).sort(), [['reload', 1], ['stop', 2], ['stop', undefined]].sort());
});

test('a held Stop keeps every other press back and a second press adds no second Stop', async t => {
  const { page, model } = await open(t), hold = model.hold = { route: 'command', entered: deferred(), release: deferred() };
  await page.locator('#stop').click(); await hold.entered.promise; await page.locator('[data-play="item-loop"]:disabled').waitFor(); assert.equal(await page.locator('#stop').isEnabled(), true);
  await play(page, 'item-loop').evaluate(button => button.dispatchEvent(new MouseEvent('click', { bubbles: true }))); await page.locator('#stop').click(); await barSays(page, 'Making every output black…');
  hold.release.resolve(); await barSays(page, 'Every output is black.'); await page.locator('[data-play="item-loop"]:enabled').waitFor(); assert.deepEqual(commands(model).map(row => row[0]), ['stop']);
});

test('an answer read before a press never lands after it', async t => {
  const { page, model } = await open(t), hold = model.hold = { route: 'state', entered: deferred(), release: deferred() }; await hold.entered.promise;
  const before = model.active; await page.locator('[data-play="item-starters"]').click(); await says(page, 'Synthetic starting lineup is on Output 1.'); assert.equal(before.runtime.outputs[0].item, 4);
  hold.release.resolve(); await panel(page, 1).getByText('On now, picture 1 of 3', { exact: true }).waitFor(); await wait(200); assert.equal(await pill(page, 1), 'On the output');
});

test('a refused press, a lost connection and a dead sign-in each say what to do, and what is known stays on screen', async t => {
  const { page, model } = await open(t); model.answers.command = [[409, { ok: false, code: 'STALE_SELECTION' }]]; await play(page, 'item-loop').click(); await says(page, 'The game changed on this PC meanwhile. Look at it again, then press again.');
  model.fail.state = 503; await page.locator('[data-play="item-loop"]:disabled').waitFor({ timeout: 10000 }); assert.equal(await page.locator('.item').count(), 3); assert.equal(await page.locator('#stop').isEnabled(), true); delete model.fail.state; await page.locator('[data-play="item-loop"]:enabled').waitFor();
  for (const [code, status, label, link] of [['CSRF_DENIED', 403, 'Page authorization expired', 'reload-page'], ['AUTH_POLICY_REQUIRED', 403, 'SPX configuration required', 'configure-spx'], ['ORIGIN_DENIED', 403, 'Request access refused', 'reload-page'], ['AUTH_REQUIRED', 401, 'Sign-in required', 'sign-in']]) {
    model.answers.command = [[status, { ok: false, code }]]; await page.locator('[data-play="item-loop"]:enabled').click(); await page.getByText(label, { exact: true }).waitFor(); assert.equal(await page.locator('#' + link).isVisible(), true); assert.equal(await page.locator('#sign-in').isVisible(), code === 'AUTH_REQUIRED');
    await page.locator('[data-play="item-loop"]:disabled').waitFor(); await wait(1700); assert.equal(await page.locator('#connection').textContent(), label, 'a later answer does not hide it');
    await page.locator('#reload-page').click(); await page.getByText('Connected to application', { exact: true }).waitFor();
  }
});

test('the bar on top keeps every page, its states and Stop in reach at supported widths and wrap-prone fonts', async t => {
  const { page } = await open(t); const measurements = [];
  for (const font of ['system-ui', 'DejaVu Sans', 'Arial']) for (const width of [1440, 390, 360, 340, 320]) {
    await page.setViewportSize({ width, height: 844 }); await page.evaluate(value => { for (const element of [document.documentElement, document.querySelector('.pr-tabs')]) element.style.fontFamily = value; }, font); await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    const value = await page.evaluate(({ font, width }) => { const seen = element => { const r = element.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { name: element.textContent.trim(), fragments: element.getClientRects().length, hit: hit === element, inside: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, height: r.height }; };
    return { font, width, side: document.documentElement.scrollWidth - innerWidth, links: [...document.querySelectorAll('.pr-tabs nav a')].map(seen), stop: seen(document.getElementById('stop')) }; }, { font, width });
    measurements.push(value); await fs.writeFile(path.join(evidence, 'top-bar-layout.json'), JSON.stringify(measurements, null, 2));
    const label = font + ' ' + width; assert.ok(value.side <= 0, label + ' scrolls sideways'); assert.deepEqual(value.links.map(link => link.name), ['Game Day', 'Library', 'Health', 'Settings']);
    for (const one of [...value.links, value.stop]) { assert.equal(one.fragments, 1, label + ' ' + one.name); assert.equal(one.hit, true, label + ' ' + one.name + ' is covered'); assert.equal(one.inside, true, label + ' ' + one.name + ' is off screen'); assert.ok(one.height >= 44, label + ' ' + one.name + ' is ' + one.height + ' px high'); }
  }
});

test('long names wrap and stay inside at 1440 and 390 px', async t => {
  const long = 'Synthetic senior night and community recognition for every visiting school at the west field';
  const { page } = await open(t, { prepare: value => { value.lineups['game-a'].items[0].name = long; value.games[0].displayName = long; value.active.displayName = long; } });
  await page.locator('.item', { hasText: long }).click(); for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 844 }); await fits(page, width);
    assert.deepEqual(await page.locator('main button:visible, main [role=button], main h2').evaluateAll(all => all.filter(element => { const r = element.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth || element.scrollWidth > element.clientWidth + 1; }).map(element => element.textContent)), []); await evidenceShot(page, path.join(evidence, 'game-day-long-' + width + '.png')); }
});

test('a rehearsal is never taken for the game: Game Day says so, when it ends, and ends it by one press', async t => {
  const on = (hour, minute) => { const now = new Date(2026, 9, 23, hour, minute); return { now, prepare: value => { value.active.rehearsal = true; value.active.productionWindow = { start: now.toISOString(), end: new Date(now.getTime() + 1800000).toISOString(), prewarmMinutes: 0 }; } }; };
  // One that ends after midnight names the day.
  const late = await open(t, on(23, 45)); await late.page.locator('#rehearsal').getByText(/ turn off by themselves at Sat 12:15\s?AM, and always before a game\.$/).waitFor();
  const { page, model } = await open(t, on(14, 0));
  const box = page.locator('#rehearsal'); await box.getByText(/^This is a rehearsal\. What you play shows on the displays\. The outputs turn off by themselves at 2:30\s?PM, and always before a game\.$/).waitFor(); assert.equal(await page.locator('#game-label').textContent(), 'Rehearsal.');
  await play(page, 'item-halftime').click(); await says(page, 'Synthetic halftime is on Output 2.');
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 900 }); await fits(page, 'rehearsal ' + width); if (width === 1440) assert.equal(await page.locator('.game-row[aria-current=true] .pill').textContent(), 'Rehearsal'); await evidenceShot(page, path.join(evidence, 'game-day-rehearsal-' + width + '.png')); }
  const end = page.getByRole('button', { name: 'End the rehearsal', exact: true }); assert.ok((await end.boundingBox()).height >= 44); await end.focus(); await page.keyboard.press('Enter'); await says(page, 'The rehearsal is over. The outputs are off.'); await box.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'notice'); assert.equal(model.posts.at(-1).route, 'end-rehearsal'); assert.equal(await page.locator('#game-label').textContent(), 'Ready.');
});

const colourOf = (page, n) => panel(page, n).locator('canvas').evaluate(canvas => [...canvas.getContext('2d').getImageData(320, 180, 1, 1).data.slice(0, 3)]);
const near = (got, want) => got.every((value, i) => Math.abs(value - want[i]) < 12);
async function shows(page, n, want) { for (const end = Date.now() + 5000; Date.now() < end; await wait(30)) if (await panel(page, n).locator('canvas').isVisible() && near(await colourOf(page, n), want)) return; assert.fail('Output ' + n + ' never showed ' + want); }
const stage = (page, n) => panel(page, n).locator('.stage').innerText();
test('the live pictures: each output shows what it is sending, says when there is none, and never waits for them', async t => {
  const RED = [200, 40, 40], BLUE = [30, 60, 200], live = {};
  const { page, model } = await open(t, { active: game([output(1, { state: 'showing', item: 1 }), output(2), output(3, OFF)]), prepare: value => { value.live = live; } });
  await panel(page, 1).getByText('Getting the live picture…', { exact: true }).waitFor(); assert.equal(await stage(page, 3), 'Not sending'); assert.equal(await panel(page, 1).locator('img').isVisible(), false, 'nothing else stands in for it meanwhile');
  live[1] = { serial: 1, bytes: livePicture(RED) }; live[2] = { serial: 2, bytes: livePicture(BLUE) };
  await shows(page, 1, RED); await shows(page, 2, BLUE); assert.equal(await stage(page, 1), 'Live'); assert.equal(await stage(page, 2), 'Live');
  live[1] = { serial: 3, bytes: livePicture(BLUE) }; await shows(page, 1, BLUE);
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 1000 }); await fits(page, 'live ' + width); await evidenceShot(page, path.join(evidence, 'live-pictures-' + width + '.png')); }
  await page.setViewportSize({ width: 1440, height: 1000 });
  // One at a time and at most about ten in a second, so a press always has a connection.
  const from = model.liveReads.length; await wait(1000); assert.ok(model.liveReads.length - from <= 12, 'asked ' + (model.liveReads.length - from) + ' times');
  // Gone: he is told, and sees what was chosen under its own words.
  model.live = 'refuse'; await panel(page, 1).getByText('No live picture. This one was chosen.', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await panel(page, 1).locator('canvas').isVisible(), false); assert.equal(await panel(page, 1).locator('img').isVisible(), true); assert.equal(await stage(page, 2), 'Black\nNo live picture');
  await evidenceShot(page, path.join(evidence, 'live-pictures-none.png'));
  await panel(page, 2).getByRole('button', { name: 'Stop Output 2' }).click(); for (const end = Date.now() + 3000; !commands(model).some(row => row[0] === 'stop'); await wait(10)) assert.ok(Date.now() < end, 'a press does not wait for pictures');
  model.live = live; await shows(page, 1, BLUE);
  // An answer that never comes: the word goes when the picture is 2 seconds old, and so does the picture.
  live[1] = { serial: 3, bytes: livePicture(BLUE), age: 600 }; await wait(300);
  model.live = 'hang'; await wait(2300); assert.equal(await panel(page, 1).locator('canvas').isVisible(), false); assert.equal(await stage(page, 1), 'Getting the live picture…'); assert.equal(await stage(page, 2), 'Black\nGetting the live picture…');
  await panel(page, 1).getByText('No live picture. This one was chosen.', { exact: true }).waitFor({ timeout: 9000 });
  // The server waiting for a picture does not make it older a second time.
  model.live = live; await shows(page, 1, BLUE); Object.assign(live[1], { age: 900 }); model.liveHeld = 800; await wait(1000);
  for (const end = Date.now() + 2500; Date.now() < end; await wait(40)) assert.equal(await stage(page, 1), 'Live');
  // One that is on its way for longer than that is never live, and he is told so after a while.
  model.liveHeld = 0; model.liveWay = 2500; await wait(6000); assert.equal(await panel(page, 1).locator('canvas').isVisible(), false);
  await panel(page, 1).getByText('No live picture. This one was chosen.', { exact: true }).waitFor({ timeout: 6000 });
  model.liveWay = 0; await shows(page, 1, BLUE);
  // An output that is off shows nothing, whatever the last picture was.
  Object.assign(model.active.runtime.outputs[0], { ...OFF, empty: false }); await panel(page, 1).getByText('Not sending', { exact: true }).last().waitFor(); assert.equal(await panel(page, 1).locator('canvas').isVisible(), false);
});

test('the live pictures are not asked for while the page is hidden, or while nothing sends', async t => {
  const { page, model } = await open(t, { prepare: value => { value.live = { 1: { serial: 1, bytes: livePicture([200, 40, 40]) } }; } });
  await shows(page, 1, [200, 40, 40]);
  const hide = hidden => page.evaluate(value => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => value }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
  await hide(true); await wait(300); let from = model.liveReads.length; await wait(1200); assert.equal(model.liveReads.length, from, 'hidden');
  await hide(false); await shows(page, 1, [200, 40, 40]); assert.ok(model.liveReads.length > from);
  model.active = null; await panel(page, 1).getByText('Not sending', { exact: true }).last().waitFor(); await wait(300); from = model.liveReads.length; await wait(1200); assert.equal(model.liveReads.length, from, 'nothing sends');
});

test('no game at all: Game Day opens on the rehearsal media, one press starts it black, and it plays', async t => {
  const { page, model } = await open(t, { active: null, prepare: value => { withRehearsal(value); value.games = []; value.events = []; value.loading = { ...value.loading, games: [], selections: [] }; } });
  await page.locator('#game-name').getByText('Rehearsal media', { exact: true }).waitFor(); await play(page, 'rehearsal-welcome').waitFor();
  assert.equal(await page.locator('#game-name').textContent(), 'Rehearsal media'); assert.deepEqual(await page.locator('.game-row .pill').allTextContents(), ['Always ready']); await page.locator('#games').getByText('The Scheduler lists no coming games for this PC.', { exact: true }).waitFor();
  // The list for narrow screens says it too, and nothing here speaks of a game or the Scheduler.
  assert.deepEqual(await page.locator('#game-select option').evaluateAll(all => all.map(one => [one.textContent, one.disabled])), [['The Scheduler lists no coming games for this PC', true], ['Rehearsal media', false]]);
  assert.equal(await page.locator('#counts-for').textContent(), 'It counts for the rehearsal media only.'); assert.equal(await page.locator('#scheduler-waits').isVisible(), false);
  assert.deepEqual(await Promise.all([1, 2, 3].map(n => lineup(page, n))), [['Sponsor loop', 'Starting lineup'], ['Crowd prompts', 'Halftime'], ['Welcome', 'Final score']]);
  const box = page.locator('#rehearse'), start = page.getByRole('button', { name: 'Start the rehearsal', exact: true }); await box.getByText(/^Every picture says REHEARSAL\..* What you play then shows on the displays\.$/).waitFor();
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 900 }); await fits(page, 'rehearsal media ' + width); assert.ok((await start.boundingBox()).height >= 44); await evidenceShot(page, path.join(evidence, 'game-day-rehearsal-media-' + width + '.png')); }
  model.answers.rehearse = [[409, { ok: false, code: 'REHEARSAL_GAME_NEAR' }]]; await start.focus(); await page.keyboard.press('Enter'); await says(page, 'A game is on, is ready to start, or starts within a few minutes, so there is no rehearsal now.');
  await page.keyboard.press('Enter'); await says(page, 'The rehearsal is on. The outputs are black until you press Play on an item.'); await box.waitFor({ state: 'hidden' });
  assert.deepEqual(model.posts.at(-1), { route: 'rehearse', body: { eventId: 'piraiders-rehearsal', expectedEventId: null, expectedSelection: 4 }, csrf: 'c'.repeat(64) }); assert.equal(await page.evaluate(() => document.activeElement.id), 'end-rehearsal');
  assert.deepEqual(await page.locator('.game-title').allTextContents(), ['Rehearsal media']); assert.equal(await pill(page, 3), 'Black');
  await play(page, 'rehearsal-welcome').click(); await says(page, 'Welcome is on Output 3.'); assert.equal(await pill(page, 3), 'On the output');
});

test('with nothing at all to choose, the list for narrow screens still says why', async t => {
  const { page } = await open(t, { active: null, prepare: value => { value.games = []; value.events = []; value.loading = { ...value.loading, games: [], selections: [] }; } }); await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForFunction(() => document.querySelector('#game-select').selectedOptions[0]?.textContent === 'The Scheduler lists no coming games for this PC');
});

test('with games the rehearsal media is last in the list and never chosen by itself; it can’t start while a game is on', async t => {
  const { page, model } = await open(t, { prepare: withRehearsal });
  await page.locator('#game-name').getByText('Synthetic home game', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('.game-title').allTextContents(), ['Synthetic home game', 'Synthetic away game', 'Rehearsal media']); assert.equal(await page.locator('#game-name').textContent(), 'Synthetic home game'); assert.equal(await page.locator('#rehearse').isVisible(), false);
  await page.locator('[data-game="piraiders-rehearsal"]').click(); await page.locator('#elsewhere').waitFor(); assert.equal(await page.locator('#rehearse').isVisible(), false); assert.equal(await play(page, 'rehearsal-welcome').isDisabled(), true);
  model.active = null; await page.locator('#rehearse').waitFor();
});

test('a PC without video output says so before and during a rehearsal, and never that it sends', async t => {
  const { page, model } = await open(t, { active: null, prepare: value => { withRehearsal(value); value.video = 'none'; } }); const off = /Video output is turned off in this PC’s setup file, so nothing goes to a display: what you play shows on Game Day only\./;
  await page.locator('[data-game="piraiders-rehearsal"]').click(); await page.locator('#rehearse').getByText(off).waitFor(); await page.getByRole('button', { name: 'Start the rehearsal', exact: true }).click(); await page.locator('#rehearsal').getByText(off).waitFor();
  await play(page, 'rehearsal-crowd').click(); await says(page, 'Crowd prompts is on Output 2.'); assert.deepEqual(await panel(page, 2).locator('.pills li').allTextContents(), ['Video output is off']); assert.equal(await pill(page, 2), 'Plays on this page');
  assert.equal(await panel(page, 2).locator('img').isVisible(), true); assert.doesNotMatch(await page.locator('.outputs').innerText(), /\blive\b/i, 'nothing is sent, so nothing is called live or missing'); assert.deepEqual(model.liveReads, []);
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 900 }); await fits(page, 'video off ' + width); await evidenceShot(page, path.join(evidence, 'game-day-rehearsal-video-off-' + width + '.png')); }
  assert.doesNotMatch(await page.locator('body').innerText(), /NDI sending|shows on the displays/); assert.equal(model.active.runtime.output, 'none');
});

test('Try a matchup: choose two schools, step through them all, swap, and add a graphic by hand', async t => {
  const school = (code, name, logo = true) => ({ code, name, logo });
  const { page, model } = await open(t, { active: null, prepare: value => { withRehearsal(value); value.matchup = { home: 'AAA', away: 'BBB', graphics: 0, schools: [school('AAA', 'Synthetic Hawks'), school('BBB', 'Synthetic Owls'), school('CCC', 'Synthetic Bears', false), school('DDD', 'Synthetic Foxes')] }; } });
  const box = page.locator('#matchup'), text = page.locator('#matchup-text'), pair = () => page.evaluate(() => ['matchup-home', 'matchup-away'].map(id => document.getElementById(id).value)); assert.equal(await box.isVisible(), false, 'a real game has none');
  await page.locator('[data-game="piraiders-rehearsal"]').click(); await text.getByText('This PC has 4 schools but no matchup graphic yet. Add its .ograf.zip file here, or line it up for a game in the Scheduler.', { exact: true }).waitFor(); assert.equal(await page.locator('#matchup-schools').isVisible(), false);
  model.answers['matchup-graphic'] = [[422, { ok: false, code: 'GRAPHIC_NOT_MATCHUP' }]]; const file = { name: 'made-up.ograf.zip', mimeType: 'application/zip', buffer: Buffer.from('made up') };
  await page.locator('#matchup-file').setInputFiles(file); await says(page, 'This graphic does not show two schools, so there is no matchup to try with it. Nothing was added.');
  await page.locator('#matchup-file').setInputFiles(file); await says(page, 'The graphic is added. It is on Output 1 in the next rehearsal.'); assert.deepEqual(model.posts.at(-1), { route: 'matchup-graphic', body: { zip: 'made up' }, csrf: 'c'.repeat(64) });
  model.answers['matchup-graphic'] = [[200, { ok: true, name: 'Synthetic matchup', newer: '1.1.3' }]]; await page.locator('#matchup-file').setInputFiles(file); await says(page, 'The graphic is added, but this PC has a newer version of it, 1.1.3. A rehearsal shows that one.');
  await page.locator('#matchup-schools').waitFor(); assert.deepEqual(await pair(), ['AAA', 'BBB']); assert.deepEqual(await page.locator('#matchup-home option').allTextContents(), ['Synthetic Hawks', 'Synthetic Owls', 'Synthetic Bears · no logo', 'Synthetic Foxes']);
  const next = page.getByRole('button', { name: 'Next matchup', exact: true }); await next.click(); await says(page, 'The matchup is Synthetic Bears and Synthetic Foxes.'); assert.deepEqual(await pair(), ['CCC', 'DDD']); await text.getByText(/ No logo on this PC: Synthetic Bears\.$/).waitFor();
  await next.click(); await says(page, 'The matchup is Synthetic Hawks and Synthetic Owls.');
  await page.getByRole('button', { name: 'Swap home and away', exact: true }).click(); await says(page, 'The matchup is Synthetic Owls and Synthetic Hawks.');
  await page.locator('#matchup-home').selectOption('AAA'); await says(page, 'The matchup is Synthetic Hawks and Synthetic Owls.'); assert.deepEqual(model.posts.at(-1).body, { home: 'AAA', away: 'BBB' }, 'a school never plays itself');
  // By keyboard: the list keeps the focus while it is sent, and quick presses end on the last one.
  await page.locator('#matchup-away').focus(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.waitForFunction(() => document.getElementById('matchup-away').value === 'DDD'); await says(page, 'The matchup is Synthetic Hawks and Synthetic Foxes.');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'matchup-away'); assert.deepEqual(model.posts.at(-1).body, { home: 'AAA', away: 'DDD' });
  // Also when the second press comes after the first is done.
  await page.locator('#matchup-away').selectOption('BBB'); await says(page, 'The matchup is Synthetic Hawks and Synthetic Owls.'); await page.keyboard.press('ArrowDown'); await says(page, 'The matchup is Synthetic Hawks and Synthetic Bears.'); await page.keyboard.press('ArrowDown'); await says(page, 'The matchup is Synthetic Hawks and Synthetic Foxes.');
  // Both lists changed while the first is still on its way: both count.
  const hold = route => setTimeout(() => route.continue().catch(() => {}), 400); await page.route('**/api/matchup', hold);
  await page.locator('#matchup-home').selectOption('CCC'); await page.locator('#matchup-away').selectOption('BBB'); await says(page, 'The matchup is Synthetic Bears and Synthetic Owls.'); await page.unroute('**/api/matchup', hold);
  await page.locator('#matchup-home').selectOption('AAA'); await says(page, 'The matchup is Synthetic Hawks and Synthetic Owls.');
  // A school gone since: the list is read again by itself.
  model.answers.matchup = [[422, { ok: false, code: 'MATCHUP_SCHOOL_UNKNOWN' }]]; model.matchup.schools = model.matchup.schools.filter(value => value.code !== 'CCC'); await page.locator('#matchup-away').selectOption('CCC'); await says(page, 'That school is no longer on this PC. Choose another one.'); await page.waitForFunction(() => document.querySelectorAll('#matchup-away option').length === 3);
  for (const width of [1440, 390]) { await page.setViewportSize({ width, height: 900 }); await fits(page, 'matchup ' + width); for (const name of ['matchup-home', 'matchup-next', 'matchup-swap', 'matchup-add']) assert.ok((await page.locator('#' + name).boundingBox()).height >= 44, name); await evidenceShot(page, path.join(evidence, 'game-day-matchup-' + width + '.png')); }
  await page.getByRole('button', { name: 'Start the rehearsal', exact: true }).click(); await page.locator('#rehearsal').waitFor(); await page.getByRole('button', { name: 'Add a graphic', exact: true }).focus(); await page.keyboard.press('Enter'); await says(page, 'The outputs are in use. Add the graphic when no game or rehearsal is on. Nothing was added.');
  // Alike ones are told apart by the mascot, else by a number, and one without a name says so: a code is never shown.
  await page.setViewportSize({ width: 1440, height: 900 }); model.matchup = { ...model.matchup, home: 'AAA', away: 'DDD', schools: [{ ...school('AAA', 'Synthetic High'), mascot: 'Hawks' }, { ...school('BBB', 'Synthetic High'), mascot: 'Owls' }, school('CCC', 'Synthetic Twin'), school('EEE', 'Synthetic Twin'), school('DDD', null), school('FFF', null, false)] };
  await page.reload(); await page.locator('[data-game="piraiders-rehearsal"]').click(); await page.locator('#matchup-schools').waitFor();
  assert.deepEqual(await page.locator('#matchup-home option').allTextContents(), ['Synthetic High Hawks', 'Synthetic High Owls', 'Synthetic Twin (1)', 'Synthetic Twin (2)', 'No name yet (1)', 'No name yet (2) · no logo']);
  await text.getByText(/ 2 schools have no name on this PC yet\. The names come from Library › Schools in the Scheduler\.$/).waitFor(); assert.doesNotMatch(await box.innerText(), /AAA|BBB|CCC|DDD|EEE|FFF/); await evidenceShot(page, path.join(evidence, 'game-day-matchup-names.png'));
  model.matchup.schools = [school('AAA', 'Synthetic Hawks')]; await page.setViewportSize({ width: 1440, height: 900 }); await page.reload(); await page.locator('[data-game="piraiders-rehearsal"]').click(); await text.getByText('This PC has only one school to choose from yet. They come from the Scheduler with the school logos, which Setup turns on.', { exact: true }).waitFor();
});
test('the rehearsal media stays in sight under a long list of games, and hides none of them', async t => {
  const { page } = await open(t, { active: null, prepare: value => { withRehearsal(value); value.active = null; value.games = Array.from({ length: 20 }, (_, n) => ({ eventKey: 'EV-' + n, displayName: 'Synthetic game ' + (n + 1), eventDate: '2099-01-' + String(n + 1).padStart(2, '0') })); value.loading.games = []; } });
  await page.setViewportSize({ width: 1440, height: 900 }); await page.locator('#games .practice').waitFor(); await page.locator('#games .game-row').nth(20).waitFor();
  const seen = locator => locator.evaluate(row => { const box = row.getBoundingClientRect(); return [box.top + 2, box.bottom - 2].every(y => row.contains(document.elementFromPoint(box.left + 20, y))); }), rows = page.locator('#games li:not(.practice) .game-row'), practice = page.locator('#games .practice .game-row'), last = await rows.count() - 1; assert.ok(last >= 19);
  assert.match(await practice.textContent(), /^Rehearsal media/); assert.deepEqual([await seen(rows.nth(0)), await seen(rows.nth(last)), await seen(practice)], [true, false, true]);
  await evidenceShot(page, path.join(evidence, 'game-day-rehearsal-many-games.png'));
  // By keyboard, every game comes out from under it.
  await rows.nth(0).focus(); for (let n = 1; n <= last; n++) { await page.keyboard.press('Tab'); assert.equal(await seen(rows.nth(n)), true, 'game ' + (n + 1)); }
  await practice.click(); assert.equal(await page.locator('#game-name').textContent(), 'Rehearsal media');
});
