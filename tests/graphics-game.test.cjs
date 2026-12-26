'use strict';
// A game with graphics, from the synthetic exchange folder to its outputs. The renderer here only answers; a real
// browser plays one in tests/browser/graphics-playback.browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict'), net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const graphics = require('./fixtures/graphics-packages.cjs');
const { lineupId } = require('../scripts/lib/graphics-lineup.cjs');
const { serve } = require('./fixtures/source-web.cjs');
const { DEFAULT_PREWARM_MINUTES } = require('../scripts/lib/production-window.cjs');
const { START, BEFORE, DURING, button, publish, renderer, setUp } = require('./fixtures/whole-game.cjs');
const { until, seal, copy } = require('./exchange-provider-fixtures.cjs');
const { switcherTable } = require('../scripts/lib/switcher-table.cjs'), { SwitcherListener } = require('../scripts/lib/switcher-listener.cjs');
const { createGraphicTestPlay } = require('../scripts/lib/graphics-test-play.cjs');
const ME = '11111111-1111-4111-8111-111111111111', FIRST = graphics.pack(), SECOND = graphics.pack({ manifest: graphics.manifest({ id: 'synthetic-second', name: 'Second' }) });

// The lineup of the same game as `media`, with items as graphics.lineupOf takes them.
function lineup(f, media, items, sequence = 1) {
  return graphics.lineupOf(items, { sequence, edit(doc) {
    const [year, eventKey] = media.identityTuple;
    Object.assign(doc, { feedId: f.config.binding.feedId, epoch: f.config.binding.epoch, schoolYear: year, lineupTuple: [year, eventKey, 'BD-9', 'graphics'] });
    doc.event.eventKey = eventKey; doc.lineupId = lineupId(doc.lineupTuple);
  } });
}
const systems = [{ systemKey: 'BD-9', displayName: 'Synthetic Engine', installationIds: [ME] }];
async function game(t, media, items, options = {}) {
  const before = f => graphics.publish(f.config.sourceRoot, { lineups: [lineup(f, media[0][0], items)], systems, packages: [FIRST, SECOND] });
  const g = await setUp(t, media, { installationId: ME, before, ...options }), [{ eventId }] = await g.service.playbackCatalog.list();
  return { ...g, eventId, change: (next, sequence, packages) => graphics.publish(g.f.config.sourceRoot, { lineups: [lineup(g.f, media[0][0], next, sequence)], systems, sequence, ...(packages ? { packages } : {}) }) };
}
const second = { bytes: SECOND, id: 'synthetic-second', name: 'Second' };

test('graphics follow the media of their output, share its buttons, and take Update while they are on', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [{ bytes: FIRST, typed: { title: 'SENT' } }, { ...second, output: 2 }]);
  const listed = await g.service.gameLineup(g.eventId);
  assert.deepEqual(listed.items.map(item => [item.name, item.output, item.state]), [['Only', 1, 'READY'], ['Matchup', 1, 'READY'], ['Second', 2, 'READY']]);
  assert.deepEqual(listed.graphics, { code: null, missingLogos: ['AAA', 'BBB'], missingNames: ['Synthetic High', 'Example High'] });
  g.clock.now = DURING; const started = await g.start(g.eventId); assert.equal(started.ok, true, started.code);
  assert.deepEqual(g.built.map(value => value.buttons), [['Only'], []], 'an output with only graphics runs too'); assert.deepEqual(g.built.map(value => value.logos), ['function', 'function']);
  const [one, two] = await g.onScreens(), [, matchup, other] = listed.items;
  assert.deepEqual(g.manager.snapshot().active.runtime.lineup.map(item => [item.id, item.output, item.count]), listed.items.map(item => [item.id, item.output, 1]));
  assert.equal((await g.send(1, 'launch')).ok, true); assert.equal((await g.send(1, 'next')).ok, true);
  assert.deepEqual([one.shown.at(-1).type, one.shown.at(-1).data.title, one.shown.at(-1).data.homeName], ['graphic', 'SENT', 'Synthetic High']);
  assert.equal((await one.get(one.shown.at(-1).src)).status, 200);
  assert.equal((await g.manager.moveItem({ eventId: g.eventId, itemId: matchup.id, output: 3 })).code, 'ON_AIR');
  const data = await g.service.typeGraphic(g.eventId, matchup.id, { title: 'TYPED' });
  assert.equal((await g.manager.updateGraphic(g.eventId, matchup.id, data)).ok, true);
  assert.deepEqual([one.shown.at(-1).type, one.shown.at(-1).data.title], ['update', 'TYPED']);
  assert.equal((await g.send(1, 'reload')).ok, true); assert.notEqual(one.shown.at(-1).type, 'graphic', 'getting new pictures does not play it again');
  assert.deepEqual(one.shown.filter(value => value.type === 'update').map(value => value.data.title), ['TYPED'], 'what was typed stays on through it');
  assert.equal((await g.send(1, 'next')).ok, true); assert.equal(typeof one.shown.at(-1), 'string', 'after the graphic the first item again');
  assert.equal((await g.manager.dispatch('launch', g.request(), 2, other.id)).ok, true); assert.equal(two.shown.at(-1).tag, 'synthetic-second-v1.0.0');
  assert.deepEqual(g.outputs().map(row => row[2]), ['showing', 'showing', 'off']);
  assert.equal((await g.manager.stopEverything(g.request())).ok, true); assert.deepEqual(g.outputs().map(row => row[2]), ['black', 'black', 'off']);
  assert.equal(JSON.stringify([g.service.graphicsState(), g.manager.snapshot(), g.service.status()]).includes('TYPED'), false, 'what he typed is in no state');
});
test('a switcher button plays a graphic by its name', { timeout: 120000 }, async t => {
  let listener; const table = switcherTable({ 31: 'item:matchup' }), switcher = { table: () => table, listenerFor: ({ press, heard }) => listener = new SwitcherListener({ host: '127.0.0.1', port: 0, allowedSenders: ['127.0.0.1'], commandMap: { 1: 'launch' } }, { table: () => table, press, heard, allowEphemeral: true }) };
  const g = await game(t, [[button('Only', 10), 1]], [{ bytes: FIRST }], { switcher }); g.clock.now = DURING; assert.equal((await g.start(g.eventId)).ok, true); const [one] = await g.onScreens();
  assert.deepEqual(await g.manager.tryButton(g.request(), { gpi: 31, output: 'item', action: 'launch', item: 'matchup' }), { ok: true, gpi: 31 }); assert.equal(one.shown.at(-1).type, 'graphic');
  one.refuse = 'GRAPHIC_TOO_SLOW'; assert.equal((await g.manager.tryButton(g.request(), { gpi: 31, output: 'item', action: 'launch', item: 'matchup' })).code, 'GRAPHIC_TOO_SLOW');
  const socket = net.connect(listener.address().port, '127.0.0.1'); t.after(() => socket.destroy()); socket.write('GPI 31\r\n');
  for (let n = 0; n < 500 && !g.manager.snapshot().lastButton; n++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(g.manager.snapshot().lastButton.why, 'GRAPHIC_TOO_SLOW'); assert.equal(g.manager.snapshot().active.runtime.outputs[0].lastError, null);
});
test('his own order plays: a graphic between and before the media, for Next, Play, the preview and an output that starts again', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('First', 10), 1], [button('Last', 20), 1]], [{ bytes: FIRST }]), [first, last, matchup] = (await g.service.gameLineup(g.eventId)).items.map(item => item.id);
  const order = (item, ...ids) => g.manager.moveItem({ eventId: g.eventId, itemId: item, output: 1, order: ids }), next = async page => { assert.equal((await g.send(1, 'next')).ok, true); const shown = page.shown.at(-1); return shown.type || 'picture'; };
  assert.equal((await order(last, last, matchup, first)).ok, true); assert.equal((await g.manager.moveItem({ eventId: g.eventId, itemId: last, output: 1, order: [first] })).code, 'INVALID_REQUEST');
  g.clock.now = DURING; const started = await g.start(g.eventId); assert.equal(started.ok, true, started.code);
  const running = () => g.manager.snapshot().active.runtime.lineup.map(item => item.id); assert.deepEqual(running(), [last, matchup, first]); assert.deepEqual(g.built[0].buttons, ['Last', 'First']);
  const [page] = await g.onScreens(), deck = () => g.manager.snapshot().active.runtime.outputs[0].deck; assert.equal((await g.send(1, 'launch')).ok, true);
  assert.equal((await order(last, first, last, matchup)).code, 'ON_AIR'); const lastPicture = page.shown.at(-1);
  assert.deepEqual([await next(page), await next(page), await next(page)], ['graphic', 'picture', 'picture']); assert.equal(page.shown.at(-1), lastPicture);
  const at = index => g.manager.slide(1, index, deck()); assert.deepEqual([at(0).index, at(1), at(2).index], [0, null, 0]); assert.notEqual(at(0).prepared, at(2).prepared);
  assert.equal((await g.manager.dispatch('launch', g.request(), 1, matchup)).ok, true); assert.equal(page.shown.at(-1).type, 'graphic'); assert.equal((await g.send(1, 'reload')).ok, true);
  g.children[0].emit('exit', 1); await until(() => g.manager.snapshot().active.runtime.outputs[0].gaveUp); const again = await g.manager.restartOutput(g.request(), 1); assert.equal(again.ok, true, again.code);
  await until(() => g.sessions.length === 2); const fresh = await renderer(t, g.sessions[1]); await until(() => g.manager.snapshot().active.runtime.ready);
  assert.deepEqual(running(), [last, matchup, first]); assert.equal((await g.send(1, 'launch')).ok, true); assert.deepEqual([await next(fresh), await next(fresh)], ['graphic', 'picture']); assert.equal((await g.send(1, 'stop')).ok, true);
  // The new order counts once he uses it.
  assert.equal((await order(matchup, matchup, first, last)).ok, true); assert.deepEqual(running(), [last, matchup, first]); const used = await g.manager.rebuildActive(g.request()); assert.equal(used.ok, true, used.code); assert.deepEqual(running(), [matchup, first, last]);
});
test('what a start plays is in the page’s order, also when an item he placed can’t play yet', { timeout: 120000 }, async t => {
  const late = { bytes: graphics.pack({ manifest: graphics.manifest({ id: 'synthetic-late' }) }), id: 'synthetic-late', name: 'Late' }, g = await game(t, [[button('Only', 10), 1]], [late]), rows = async () => g.manager.arranged(g.eventId, (await g.service.gameLineup(g.eventId)).items);
  const [only, waits] = await rows(); assert.equal(waits.state, 'WAITING'); assert.equal((await g.manager.moveItem({ eventId: g.eventId, itemId: waits.id, output: 1, order: [waits.id, only.id] })).ok, true);
  g.change([late, second], 2); await g.refresh(); assert.deepEqual((await rows()).map(row => row.name), ['Late', 'Second', 'Only']); g.clock.now = DURING; assert.equal((await g.start(g.eventId)).ok, true);
  assert.deepEqual(g.manager.snapshot().active.runtime.lineup.map(row => row.id), (await rows()).filter(row => row.state === 'READY').map(row => row.id));
});
test('a change to the graphics waits until the game is over, and a graphic can be moved for one game', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [{ bytes: FIRST }]), names = async () => (await g.service.gameLineup(g.eventId)).items.slice(1).map(item => item.name);
  const [, item] = (await g.service.gameLineup(g.eventId)).items;
  assert.equal((await g.manager.moveItem({ eventId: g.eventId, itemId: item.id, output: 3 })).ok, true);
  const rundowns = path.join(g.f.parent, 'DATAROOT', 'PiRaiders 2026-2027', 'data'), inSpx = () => fs.readdirSync(rundowns).map(name => JSON.parse(fs.readFileSync(path.join(rundowns, name), 'utf8')).templates.map(row => row.description));
  assert.deepEqual(inSpx(), [['Matchup']], 'SPX has the game too');
  g.clock.now = DURING; g.change([second], 2); await g.refresh(); assert.deepEqual(await names(), ['Matchup']); assert.deepEqual(inSpx(), [['Matchup']]);
  assert.equal((await g.start(g.eventId)).ok, true); assert.deepEqual(g.manager.snapshot().active.runtime.lineup.map(value => value.output), [1, 3]);
  g.clock.now = BEFORE; await g.refresh(); assert.deepEqual(await names(), ['Second']); await until(() => inSpx()[0]?.[0] === 'Second');
  g.clock.now = DURING; for (const name of fs.readdirSync(rundowns)) fs.rmSync(path.join(rundowns, name)); await g.refresh(); assert.deepEqual(inSpx(), [], 'SPX’s files are left alone while a game is on');
});
test('an output that gave up starts again with its graphics and the words typed for them', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [{ bytes: FIRST }, { ...second, output: 2 }]), items = (await g.service.gameLineup(g.eventId)).items.slice(1);
  g.clock.now = DURING; assert.equal((await g.start(g.eventId)).ok, true); await g.onScreens();
  const type = async (item, title) => assert.equal((await g.manager.updateGraphic(g.eventId, item.id, await g.service.typeGraphic(g.eventId, item.id, { title }))).ok, true);
  for (const [at, output] of [[0, 1], [1, 2]]) {
    await type(items[at], 'BEFORE'); g.children.find(child => child.cwd.startsWith(g.built[at].runtimeDir)).emit('exit', 1);
    await until(() => g.manager.snapshot().active.runtime.outputs[at].gaveUp);
    const again = g.manager.restartOutput(g.request(), output); if (at) await type(items[at], 'MEANWHILE');
    const value = await again; assert.equal(value.ok, true, value.code);
    await until(() => g.sessions.length === 3 + at); const page = await renderer(t, g.sessions[2 + at]); await until(() => g.manager.snapshot().active.runtime.ready);
    assert.equal((await g.manager.dispatch('launch', g.request(), output, items[at].id)).ok, true); assert.deepEqual([page.shown.at(-1).type, page.shown.at(-1).data.title], ['graphic', at ? 'MEANWHILE' : 'BEFORE']);
  }
});
test('words typed before the renderer is there, or while the game is prepared, reach the output, and so do the Scheduler’s newer ones', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [{ bytes: FIRST, typed: { title: 'SENT', note: 'SENT NOTE' } }]), [, item] = (await g.service.gameLineup(g.eventId)).items;
  const type = async values => assert.equal((await g.manager.updateGraphic(g.eventId, item.id, await g.service.typeGraphic(g.eventId, item.id, values))).ok, true);
  const preparing = g.manager.prepare(g.eventId, g.request()); await until(() => g.manager.snapshot().operation === 'preparing'); await new Promise(resolve => setTimeout(resolve, 20)); await type({ title: 'WHILE PREPARED' });
  const prepared = await preparing; assert.equal(prepared.ok, true, prepared.code); g.clock.now = Date.parse(START) - DEFAULT_PREWARM_MINUTES * 60000 - 3000;
  assert.equal((await g.manager.activate(g.request({ candidateId: prepared.candidateId }))).ok, true); assert.deepEqual([g.sessions.length, g.children.length], [1, 0], 'it waits for its window');
  await type({ title: 'WHILE WAITING' });
  g.change([{ bytes: FIRST, typed: { title: 'SENT', note: 'NEWER NOTE' } }], 2); await g.refresh();
  g.clock.now = DURING; await until(() => g.children.length > 0, 20000); const page = await renderer(t, g.sessions.at(-1)); await until(() => g.manager.snapshot().active.runtime.ready);
  assert.equal((await g.manager.dispatch('launch', g.request(), 1, item.id)).ok, true); assert.deepEqual([page.shown.at(-1).data.title, page.shown.at(-1).data.note], ['WHILE WAITING', 'NEWER NOTE']);
});
test('words typed while the game is prepared reach a start right after it', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [{ bytes: FIRST }]), [, item] = (await g.service.gameLineup(g.eventId)).items; g.clock.now = DURING;
  const preparing = g.manager.prepare(g.eventId, g.request()); await until(() => g.manager.snapshot().operation === 'preparing'); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal((await g.manager.updateGraphic(g.eventId, item.id, await g.service.typeGraphic(g.eventId, item.id, { title: 'WHILE PREPARED' }))).ok, true); const prepared = await preparing;
  assert.equal((await g.manager.activate(g.request({ candidateId: prepared.candidateId }))).ok, true); const [page] = await g.onScreens();
  assert.equal((await g.manager.dispatch('launch', g.request(), 1, item.id)).ok, true); assert.equal(page.shown.at(-1).data.title, 'WHILE PREPARED');
});
// A game with one standings graphic on Output 1, after its media. `publish` sends the lineup again as version `v`.
const TABLE = graphics.fixtureLineup2('standings').items[0].fields, NO_TABLE = { ...graphics.fixtureLineup2('no-table').items[0].fields, homeName: 'New Home' };
async function standingsGame(t, media, fields, version) {
  const bytes = graphics.fixture2('standings.ograf.zip');
  const publish = (f, values, sequence, v) => { const doc = lineup(f, media[0][0], [{ bytes, id: 'synthetic-standings', name: 'Standings', needs: ['schools', 'standings'], fields: values }], sequence); doc.contractVersion = 'piraiders-graphics-lineup/' + v;
    graphics.publish(f.config.sourceRoot, { lineups: [graphics.seal(doc)], systems, sequence, packages: [bytes] }); };
  const g = await setUp(t, media, { installationId: ME, before: f => publish(f, fields, 1, version) }), [{ eventId }] = await g.service.playbackCatalog.list();
  const item = async () => (await g.service.gameLineup(eventId)).items.find(value => value.graphic), { id } = await item();
  return { ...g, eventId, id, item, again: async (values, v) => { publish(g.f, values, 2, v); await g.refresh(); }, play: () => g.manager.dispatch('launch', g.request(), 1, id), type: async values => g.manager.updateGraphic(eventId, id, await g.service.typeGraphic(eventId, id, values)) };
}
test('standings taken back before the game never air: the press fails, the other words still arrive, and no Update empties the table', { timeout: 120000 }, async t => {
  const g = await standingsGame(t, [[button('Only', 10), 1]], TABLE, 2); await g.start(g.eventId); await g.again(NO_TABLE, 2); assert.equal((await g.item()).code, 'GRAPHIC_NO_STANDINGS');
  g.clock.now = DURING; const [one] = await g.onScreens(), before = one.shown.length;
  assert.equal((await g.play()).code, 'GRAPHIC_NO_STANDINGS'); assert.equal(one.shown.length, before, 'nothing of it reached the output');
  assert.equal((await g.type({ standings: '1|SYN|Synthetic High|1-0|||' })).ok, true); assert.equal((await g.play()).ok, true); assert.deepEqual([one.shown.at(-1).data.standings, one.shown.at(-1).data.homeName], ['1|SYN|Synthetic High|1-0|||', 'New Home']);
  await assert.rejects(g.type({ standings: '' }), { code: 'GRAPHIC_NEEDS_STANDINGS' });
});
test('a game started early follows a lineup that changes its version: the table is needed, or not any more', { timeout: 120000 }, async t => {
  const plain = Object.fromEntries(Object.entries(NO_TABLE).filter(([name]) => !name.startsWith('standings')));
  for (const [fields, from, next, to, code] of [[plain, 1, NO_TABLE, 2, 'GRAPHIC_NO_STANDINGS'], [TABLE, 2, plain, 1, undefined]]) {
    const g = await standingsGame(t, [[button('Only', 10), 1]], fields, from); await g.start(g.eventId); await g.again(next, to); assert.equal((await g.item()).code ?? undefined, code);
    g.clock.now = DURING; await g.onScreens(); assert.equal((await g.play()).code, code, from + ' to ' + to);
  }
});
test('Next goes past a graphic with no table, and a press on it leaves Auto going', { timeout: 120000 }, async t => {
  const g = await standingsGame(t, [[button('First', 10), 1], [button('After', 20), 1]], TABLE, 2), [first, after] = (await g.service.gameLineup(g.eventId)).items.map(value => value.id);
  await g.manager.moveItem({ eventId: g.eventId, itemId: g.id, output: 1, order: [first, g.id, after] }); await g.start(g.eventId); await g.again(NO_TABLE, 2); g.clock.now = DURING; await g.onScreens();
  const now = () => { const value = g.sessions[0].snapshot().presentation.controller; return [value.index, value.autoSuspended]; };
  await g.send(1, 'launch'); await g.send(1, 'auto'); assert.equal((await g.play()).code, 'GRAPHIC_NO_STANDINGS'); assert.deepEqual(now(), [0, false]);
  await g.send(1, 'next'); assert.deepEqual(now(), [2, false]); await g.send(1, 'previous'); assert.deepEqual(now(), [0, false]);
});
test('words typed for a graphic that lost its table while it is on in a rehearsal say they did not go out, and go with the next table', { timeout: 120000 }, async t => {
  const g = await standingsGame(t, [[button('Only', 10), 1]], TABLE, 2), at = ms => new Date(g.clock.now + ms).toISOString();
  const ready = await g.manager.prepare(g.eventId, g.request(), { start: at(-1000), end: at(600000) }); assert.equal((await g.manager.activate(g.request({ candidateId: ready.candidateId }))).ok, true);
  const [one] = await g.onScreens(); assert.equal((await g.play()).ok, true); await g.again(NO_TABLE, 2); const before = one.shown.length;
  assert.equal((await g.type({ homeName: 'TYPED HOME' })).code, 'GRAPHIC_NO_STANDINGS'); assert.equal(one.shown.length, before);
  assert.equal((await g.type({ standings: '1|SYN|Synthetic High|1-0|||' })).ok, true); assert.deepEqual([one.shown.at(-1).data.homeName, one.shown.at(-1).data.standings], ['TYPED HOME', '1|SYN|Synthetic High|1-0|||']);
});
test('a test play closes by itself, and only the newest few stay open', () => {
  let now = 0; const plays = createGraphicTestPlay({ now: () => now }), graphic = { sha256: 'a'.repeat(64), id: 'synthetic', version: '1', folder: '/none', files: [], main: 'graphic.mjs', fields: [] };
  const status = frame => { const res = { statusCode: 200, headers: {}, setHeader() {}, end() {} }; plays.handle({ url: frame, method: 'GET' }, res, () => { throw Error('not taken'); }); return res.statusCode; };
  const first = plays.start(graphic); assert.equal(status(first), 200); now = 30 * 60000; assert.equal(status(first), 404);
  const frames = Array.from({ length: 9 }, () => plays.start(graphic)); assert.equal(status(frames[0]), 404); assert.equal(status(frames[8]), 200);
});
test('what he typed goes when the game is over, also while the exchange folder is away', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [{ bytes: FIRST }]), [, item] = (await g.service.gameLineup(g.eventId)).items, file = path.join(g.machine.runtimeRoot, 'game-graphics-typed.json'), kept = () => fs.readFileSync(file, 'utf8').includes('A SAMPLE');
  await g.service.typeGraphic(g.eventId, item.id, { title: 'A SAMPLE' }); assert.equal(kept(), true); g.service.close();
  fs.renameSync(g.machine.mediaRoot, g.machine.mediaRoot + '-gone'); const again = g.open(); await new Promise(resolve => setTimeout(resolve, 200)); assert.equal(kept(), true, 'the game is still to come'); again.close();
  g.clock.now = DURING + 7 * 86400000; g.open(); g.tick(); await until(() => !kept());
});
test('typed words of a game that moved while this PC was off are kept: it reads the new day before it deletes', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [{ bytes: FIRST }]), [, item] = (await g.service.gameLineup(g.eventId)).items, file = path.join(g.machine.runtimeRoot, 'game-graphics-typed.json');
  await g.service.typeGraphic(g.eventId, item.id, { title: 'A SAMPLE' }); g.service.close();
  // What this PC wrote down says the game is over; the Scheduler's catalog says it is still to come.
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')); fs.writeFileSync(file, JSON.stringify(doc, (key, value) => key === 'until' ? (typeof value === 'number' ? BEFORE - 1000 : new Date(BEFORE - 1000).toISOString()) : value));
  const again = g.open(); g.tick(); await until(() => again.acceptanceState().counts && !again.loadingState().loading); await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal((await again.gameLineup(g.eventId)).items[1].graphic.fields.find(field => field.name === 'title').value, 'A SAMPLE');
});
test('a corrected package under the same name and version comes in once no prepared game plays the first', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [{ bytes: FIRST }]), other = graphics.pack({ files: { 'art/mark.svg': '<svg/>' } }), state = async () => (await g.service.gameLineup(g.eventId)).items[1].graphic?.state ?? (await g.service.gameLineup(g.eventId)).items[1].state;
  const prepared = await g.manager.prepare(g.eventId, g.request()); assert.equal(prepared.ok, true, prepared.code);
  g.change([{ bytes: other }], 2, [other]); await g.refresh(); const held = await state(); await g.refresh(); assert.equal(await state(), held); assert.notEqual(held, 'READY', 'the prepared game still plays the first');
  assert.equal((await g.manager.discardCandidate(g.request({ candidateId: prepared.candidateId }))).ok, true); await g.refresh(); await g.refresh(); assert.equal(await state(), 'READY');
});
test('a graphic that is not ready never holds back the game, and graphics nobody can read play no part', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [{ bytes: FIRST }, second]);
  g.change([{ bytes: FIRST }, { bytes: graphics.pack({ manifest: graphics.manifest({ id: 'synthetic-late' }) }), id: 'synthetic-late', name: 'Late' }], 2); await g.refresh();
  assert.deepEqual((await g.service.gameLineup(g.eventId)).items.map(item => [item.name, item.state, item.code]), [['Only', 'READY', null], ['Matchup', 'READY', null], ['Late', 'WAITING', 'GRAPHIC_ARRIVING']]);
  assert.equal((await g.service.playbackCatalog.read(g.eventId)).graphics.length, 1);
  assert.deepEqual((await g.service.mediaLibrary()).graphics.map(row => [row.name, row.games]), [['Matchup', 1], ['Second', 0]], 'taken off the game, it stays on this PC');
  assert.deepEqual((await g.service.graphicsHere()).map(graphic => graphic.name), ['Matchup'], 'a rehearsal takes only what a game has now');
  fs.writeFileSync(path.join(g.f.config.sourceRoot, 'graphics', 'catalog.json'), '{'); await g.refresh();
  assert.equal(g.service.graphicsState().code, 'GRAPHICS_CATALOG_UNREADABLE');
  assert.equal((await g.service.playbackCatalog.read(g.eventId)).graphics.length, 1, 'what was accepted still plays');
});
// The same game with its media as `state` says (none: the Scheduler lined up no media at all), and what else `edit` changes.
function mediaOf(root, { state = null, sequence = 1, edit = () => {} } = {}) {
  const file = path.join(root, 'catalog.json'), doc = JSON.parse(fs.readFileSync(file, 'utf8')), [event] = doc.events;
  if (state === null) event.selections = []; else for (const entry of event.selections) entry.manifestState = state;
  edit(event); doc.catalogSequence = sequence; fs.writeFileSync(file, JSON.stringify(doc));
}
async function bare(t, items, { state, packages = [FIRST, SECOND] } = {}) {
  const media = [[button('Only', 10), 1]], put = (g, next, sequence, sent) => graphics.publish(g.config.sourceRoot, { lineups: [lineup(g, media[0][0], next, sequence)], systems, sequence, ...(sent ? { packages: sent } : {}) });
  const g = await setUp(t, media, { installationId: ME, accepted: 0, before: f => { if (items) put(f, items, 1, packages); mediaOf(f.config.sourceRoot, { state }); } });
  const loaded = () => { const [row] = g.service.loadingState().games; return row && [row.state, row.code, row.counts.ready]; };
  return { ...g, loaded, list: () => g.service.playbackCatalog.list(), change: (next, sequence, sent) => put(g.f, next, sequence, sent), media: options => mediaOf(g.f.config.sourceRoot, options) };
}
test('a game with only graphics is Ready, opens, plays and ends, and is known without the exchange folder', { timeout: 120000 }, async t => {
  const g = await bare(t, [{ bytes: FIRST }, { ...second, output: 2 }]), [{ eventId, status }, ...more] = await g.list();
  assert.deepEqual([status, more.length, g.loaded()], ['available', 0, ['READY', null, 2]]); assert.equal(g.service.loadingState().games[0].gameId, eventId, 'the page can open it');
  const listed = await g.service.gameLineup(eventId); assert.deepEqual(listed.items.map(item => [item.name, item.output, item.state]), [['Matchup', 1, 'READY'], ['Second', 2, 'READY']]);
  assert.deepEqual((await g.service.mediaLibrary()).graphics.map(row => [row.name, row.games]), [['Matchup', 1], ['Second', 1]]);
  const { createOutputOpener } = require('../scripts/lib/output-opener.cjs');
  const opener = createOutputOpener({ manager: g.manager, catalog: g.service.playbackCatalog, revision: () => g.service.playbackRevision(), clock: () => g.clock.now, setTimer: () => 0, clearTimer: () => {}, mode: { load: async () => 'automatic', current: () => 'automatic' } });
  t.after(() => opener.close()); assert.equal(await opener.check(), 'WAITING');
  g.clock.now = DURING; assert.equal(await opener.check(), 'ON', 'its outputs turn on by themselves');
  assert.deepEqual(g.built.map(value => value.buttons), [[], []]); const screens = await g.onScreens();
  assert.equal((await g.send(1, 'launch')).ok, true); const one = screens.find(screen => screen.shown.at(-1)?.type === 'graphic'); assert.equal(one.shown.at(-1).data.homeName, 'Synthetic High');
  const data = await g.service.typeGraphic(eventId, listed.items[0].id, { title: 'TYPED' }); assert.equal((await g.manager.updateGraphic(eventId, listed.items[0].id, data)).ok, true); assert.equal(one.shown.at(-1).data.title, 'TYPED');
  assert.equal((await g.manager.restartOutput(g.request(), 1)).code, 'OUTPUT_NOT_STOPPED');
  assert.equal((await g.manager.stopEverything(g.request())).ok, true);
  g.clock.now = DURING + 7 * 86400000; assert.equal(await opener.check(), 'WAITING'); assert.equal(g.manager.snapshot().active, null);
  assert.deepEqual([await g.list(), g.loaded()], [[], ['FINISHED', 'EVENT_FINISHED', 0]]);
  g.clock.now = DURING; g.service.close(); fs.renameSync(g.machine.mediaRoot, g.machine.mediaRoot + '-gone');
  const again = g.open(); assert.deepEqual((await again.playbackCatalog.list()).map(value => value.eventId), [eventId]); assert.equal((await again.playbackCatalog.read(eventId)).graphics.length, 2);
});
test('a game with nothing at all still says so, and does not open', { timeout: 120000 }, async t => {
  const g = await bare(t, null); assert.deepEqual([await g.list(), g.loaded()], [[], ['NO_MEDIA', null, 0]]); assert.equal(g.service.loadingState().games[0].gameId, null);
});
test('a game whose graphics are still arriving or are refused says so and does not open; it opens once one is ready', { timeout: 120000 }, async t => {
  const g = await bare(t, [{ bytes: FIRST }], { packages: [] }); assert.deepEqual([await g.list(), g.loaded()], [[], ['LOADING', null, 0]]);
  const before = g.service.playbackRevision(); g.change([{ bytes: FIRST }], 1, [FIRST]); await g.refresh();
  assert.deepEqual([(await g.list()).length, g.loaded()], [1, ['READY', null, 1]]); assert.notEqual(g.service.playbackRevision(), before, 'the opener reads the list again at once');
  const bad = Buffer.from('no package'); g.change([{ bytes: bad }], 2, [bad]); await g.refresh();
  assert.deepEqual([await g.list(), g.loaded(), g.service.loadingState().games[0].reason], [[], ['COULD_NOT_LOAD', 'GRAPHIC_REFUSED', 0], 'checks-failed']);
});
test('graphics open a game whose media was removed', { timeout: 120000 }, async t => {
  const g = await bare(t, [{ bytes: FIRST }], { state: 'removed' }); await until(() => g.loaded()?.[0] === 'READY');
  assert.deepEqual([(await g.list()).length, g.loaded()], [1, ['READY', null, 1]]); assert.deepEqual((await g.service.gameLineup((await g.list())[0].eventId)).items.map(item => item.name), ['Matchup'], 'the removed picture is gone');
  assert.equal(g.service.catalogEventsPage({ revision: g.service.catalogState().catalog.revision }).events.length, 1, 'and the page lists the game');
});
test('graphics open a game while the Scheduler has not finished its media, which stays listed as waiting', { timeout: 120000 }, async t => {
  const g = await bare(t, [{ bytes: FIRST }], { state: 'incomplete' }); assert.deepEqual([(await g.list()).length, g.loaded()], [1, ['READY', null, 1]]); assert.equal(g.service.loadingState().games[0].counts.waiting, 1);
  assert.deepEqual((await g.service.gameLineup((await g.list())[0].eventId)).items.map(item => [item.name, item.state]), [['Only', 'WAITING'], ['Matchup', 'READY']]);
});
test('media that was approved and then waits for the Scheduler again leaves the game to its graphics, at the game’s newest time', { timeout: 120000 }, async t => {
  const media = [[button('Only', 10), 1]], g = await game(t, media, [{ bytes: FIRST }]), read = () => g.service.playbackCatalog.read(g.eventId);
  assert.equal((await read()).lineup.length, 1); const before = g.service.playbackRevision();
  const waits = copy(media[0][0]); Object.assign(waits, { generationSequence: 2, manifestState: 'incomplete', occurrences: [], assets: [] });
  Object.assign(waits.event.timing.broadcastWindow, { startsAt: '2026-10-25T18:00:00-05:00', endsAt: '2026-10-25T23:45:00-05:00' });
  await publish(g.f, [[seal(waits), 1]], 2, [ME]); await g.refresh();
  assert.equal(g.service.loadingState().games[0].state, 'READY'); assert.notEqual(g.service.playbackRevision(), before);
  const entry = await read(); assert.deepEqual([entry.lineup.length, entry.graphics.length, entry.profile.productionWindow.start], [0, 1, '2026-10-25T23:00:00.000Z']);
  g.clock.now = Date.parse('2026-10-26T01:00:00Z'); const started = await g.start(g.eventId); assert.equal(started.ok, true, started.code); assert.deepEqual(g.built.map(value => value.buttons), [[]]);
});
test('a game that is on keeps its media when he sets up the new lineup while the Scheduler changes that media', { timeout: 120000 }, async t => {
  const media = [[button('Only', 10), 1]], g = await game(t, media, [{ bytes: FIRST }]), items = (await g.service.gameLineup(g.eventId)).items.map(item => item.id);
  g.clock.now = DURING; assert.equal((await g.start(g.eventId)).ok, true); await g.onScreens();
  await publish(g.f, [[seal(Object.assign(copy(media[0][0]), { generationSequence: 2, manifestState: 'incomplete', occurrences: [], assets: [] })), 1]], 2, [ME]); await g.refresh();
  assert.equal((await g.manager.moveItem({ eventId: g.eventId, itemId: items[1], output: 2 })).ok, true);
  assert.equal((await g.manager.rebuildActive(g.request())).code, 'PREPARE_FAILED'); assert.deepEqual(g.manager.snapshot().active.runtime.lineup.map(item => [item.id, item.output]), items.map(id => [id, 1]));
});
test('a list of games this PC could not read at its start is tried again, and the game with only graphics opens', { timeout: 120000 }, async t => {
  const g = await bare(t, [{ bytes: FIRST }]), file = path.join(g.machine.runtimeRoot, 'game-lineups.json'); g.service.close();
  fs.renameSync(g.machine.mediaRoot, g.machine.mediaRoot + '-gone'); fs.renameSync(file, file + '-aside'); fs.mkdirSync(file);
  const again = g.open(); assert.equal((await again.playbackCatalog.list()).length, 0); const before = again.playbackRevision();
  fs.rmdirSync(file); fs.renameSync(file + '-aside', file); await until(() => again.playbackRevision() !== before); assert.equal((await again.playbackCatalog.list()).length, 1);
});
test('a game with only graphics moves and is cancelled as the Scheduler says, but never while it is on', { timeout: 120000 }, async t => {
  const g = await bare(t, [{ bytes: FIRST }]), [{ eventId }] = await g.list(), opens = async () => (await g.service.playbackCatalog.read(eventId)).profile.productionWindow.start, first = await opens();
  const later = event => Object.assign(event.timing.broadcastWindow, { startsAt: '2026-10-25T18:00:00-05:00', endsAt: '2026-10-25T23:45:00-05:00' }), off = event => { event.eligibility = { eligible: false, reasonCodes: ['CANCELLED'] }; };
  g.clock.now = DURING; g.media({ sequence: 2, edit: later }); await g.refresh(); assert.equal(await opens(), first, 'it is on now'); assert.equal(g.service.gameOn(), true);
  g.media({ sequence: 3, edit: off }); await g.refresh(); assert.equal((await g.list()).length, 1);
  g.clock.now = BEFORE; g.media({ sequence: 4, edit: event => { later(event); event.eligibility = { eligible: true, reasonCodes: [] }; } }); await g.refresh(); assert.equal(await opens(), '2026-10-25T23:00:00.000Z');
  g.media({ sequence: 5, edit: off }); await g.refresh(); assert.deepEqual([await g.list(), g.loaded()], [[], ['WAITING', 'EVENT_INELIGIBLE', 0]]);
});
test('over HTTP: the fields are typed under the page token, wrong ones are refused, and the files open only as listed', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [{ bytes: FIRST }]); await g.manager.close(); g.service.close();
  fs.mkdirSync(path.join(g.f.parent, 'config')); fs.writeFileSync(path.join(g.f.parent, 'config', 'spx.json'), '{}');
  const s = await serve(t, () => ({ appRoot: g.f.parent, machineFile: g.file, configFile: path.join(g.f.parent, 'config', 'spx.json'), sourceAcceptance: { nowMs: () => BEFORE, setTimeout: () => ({ unref() {} }), clearTimeout() {} } }));
  const p = await s.page(), read = url => s.request(url, { headers: { Cookie: p.cookie } }), send = (values, extra) => s.post(p, '/game-day/api/graphic', { eventId: g.eventId, itemId: item.id, values, ...extra });
  assert.equal(p.response.status, 200, p.response.text);
  assert.equal((await s.post(p, '/game-day/api/source/refresh', {})).status, 200);
  let item; const end = Date.now() + 20000; while (!item) { item = (await read('/game-day/api/lineup/' + g.eventId)).value.lineup?.items.find(row => row.graphic?.fields); if (Date.now() > end) throw Error('Timed out'); }
  const said = async () => (await read('/game-day/api/lineup/' + g.eventId)).value.lineup.items.find(row => row.id === item.id).graphic.fields.find(field => field.name === 'title').value;
  assert.equal((await send({ title: 'TYPED' })).status, 200); assert.equal(await said(), 'TYPED');
  for (const [values, code] of [[{ other: 'x' }, 'GRAPHIC_FIELD_UNKNOWN'], [{ title: '<b>' }, 'GRAPHIC_TEXT_REFUSED'], [{ logoFolder: '/x/' }, 'GRAPHIC_FIELD_UNKNOWN']]) { const answer = await send(values); assert.deepEqual([answer.status, answer.value.code], [422, code]); }
  assert.equal((await send([])).status, 400); assert.equal((await send({ title: 'X' }, { more: 1 })).status, 400);
  assert.equal((await s.request('/game-day/api/graphic', { method: 'POST', json: { eventId: g.eventId, itemId: item.id, values: { title: 'X' } }, headers: { Origin: s.origin, Cookie: p.cookie } })).status, 403); assert.equal(await said(), 'TYPED');
  assert.equal((await read('/game-day/graphic/' + item.graphic.picture)).headers['content-type'], 'image/png'); assert.equal((await read('/game-day/graphic/graphic-' + 'a'.repeat(64))).status, 404);
  const { general } = global.config; global.config.general = { username: 'synthetic', password: 'synthetic' };
  for (const url of ['/game-day/graphic/' + item.graphic.picture, '/game-day/api/graphic-test/' + item.graphic.picture]) assert.equal((await s.request(url)).status, 401, 'with a login set, not without it: ' + url);
  global.config.general = general;
  const sha = item.graphic.picture.slice(8), base = '/templates/piraiders-graphics/' + sha + '/', graphic = g.service.graphicPackage(sha);
  assert.equal((await s.request(base + graphic.main)).status, 200);
  for (const url of [base + 'graphic.json', base + '../graphic.json', base + '..%2Fgraphic.json', '/templates/piraiders-graphics/' + 'a'.repeat(64) + '/' + graphic.main]) assert.equal((await s.request(url)).status, 404, url);
  const frame = (await read('/game-day/api/graphic-test/graphic-' + sha)).value.frame, shown = await s.request(frame);
  assert.equal(shown.status, 200); assert.match(shown.headers['content-security-policy'], /^sandbox allow-scripts;/); assert.equal(shown.text.includes('TYPED'), false);
  assert.equal((await s.request(frame + '/' + graphic.main)).headers['access-control-allow-origin'], '*'); assert.equal((await s.request(frame + '/other.js')).status, 404); assert.equal((await s.request(frame.slice(0, -1) + (frame.endsWith('0') ? '1' : '0'))).status, 404);
  assert.match((await read('/game-day/library')).headers['content-security-policy'], /frame-src 'self'; media-src 'self'$/); assert.doesNotMatch(p.response.headers['content-security-policy'], /frame-src/);
});
