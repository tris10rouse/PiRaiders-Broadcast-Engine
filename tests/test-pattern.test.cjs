'use strict';
// Issue #333: the test pattern of one output, from the manager to what the renderer is told. ADR: docs/adr/game-outputs.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { PNG } = require('pngjs');
const { SlideshowController } = require('../scripts/lib/slideshow-controller.cjs');
const { normalizeRossTalkConfig, parseRossTalkLine } = require('../scripts/lib/rosstalk-protocol.cjs');
const { checkRows } = require('../scripts/lib/switcher-table.cjs');
const { DURING, button, setUp } = require('./fixtures/whole-game.cjs');
const SRC = n => '/piraiders/media/test-pattern/output-' + n + '.png';
const states = g => g.outputs().map(row => row[2]);

test('the test pattern goes on a black output only, on that output alone; Stop, Stop everything and Play take it off', { timeout: 120000 }, async t => {
  const g = await setUp(t, [[button('First', 10), 1], [button('Second', 20), 1], [button('Third', 30), 2]]), [{ eventId }] = await g.service.playbackCatalog.list();
  assert.equal((await g.manager.testPattern(g.request(), 1)).code, 'NOT_READY', 'no game is on'); g.clock.now = DURING;
  assert.equal((await g.start(eventId)).ok, true); const [one, two] = await g.onScreens(), press = n => g.manager.testPattern(g.request(), n), last = page => page.shown.at(-1);
  assert.deepEqual([states(g), one.shown, two.shown], [['black', 'black', 'off'], [], []], 'it never starts by itself');
  assert.equal((await press(2)).ok, true); assert.deepEqual(states(g), ['black', 'pattern', 'off']); assert.deepEqual([one.shown, two.shown], [[], [SRC(2)]]);
  const row = g.manager.snapshot().active.runtime.outputs[1]; assert.deepEqual([row.item, row.sending, row.lastError], [null, true, null]);
  const answer = await two.get(SRC(2)); assert.equal(answer.status, 200); const png = PNG.sync.read(answer.bytes); assert.deepEqual([png.width, png.height], [1920, 1080]);
  assert.equal((await press(2)).ok, true); assert.equal(two.shown.length, 1, 'pressed again it stays as it is');
  for (const action of ['next', 'previous']) assert.equal((await g.send(2, action)).ok, false); assert.equal(states(g)[1], 'pattern');
  assert.equal((await g.manager.rebuildActive(g.request())).code, 'ON_AIR', 'a new lineup never takes it away');
  assert.equal((await g.send(2, 'stop')).ok, true); assert.equal(states(g)[1], 'black');
  assert.equal((await press(3)).code, 'OUTPUT_EMPTY'); for (const bad of [0, 4, '1', null, undefined]) assert.equal((await press(bad)).code, 'INVALID_REQUEST');
  assert.equal((await g.manager.testPattern({ ...g.request(), expectedSelection: 0 }, 1)).code, 'STALE_SELECTION');
  assert.equal((await g.manager.dispatch('pattern', g.request(), 1)).code, 'INVALID_REQUEST', 'it is no playback command');
  // Something plays: it stays, and that is no fault of the output.
  assert.equal((await g.send(1, 'launch')).ok, true); const playing = last(one); assert.equal((await press(1)).code, 'ON_AIR'); assert.equal(last(one), playing); assert.equal(g.manager.snapshot().active.runtime.outputs[0].lastError, null);
  assert.equal((await g.send(1, 'stop')).ok, true); const [play, pattern] = await Promise.all([g.send(1, 'launch'), press(1)]); assert.deepEqual([play.ok, pattern.code], [true, 'ON_AIR'], 'a Play that was first keeps the output'); assert.equal(last(one), playing); assert.equal(g.manager.snapshot().active.runtime.outputs[0].lastError, null);
  assert.equal((await g.manager.stopEverything(g.request())).ok, true);
  assert.equal((await press(1)).ok, true); assert.equal((await press(2)).ok, true); assert.deepEqual(states(g), ['pattern', 'pattern', 'off']);
  assert.equal((await g.manager.stopEverything(g.request())).ok, true); assert.deepEqual(states(g), ['black', 'black', 'off']);
  assert.equal((await press(1)).ok, true); assert.equal((await g.send(1, 'launch')).ok, true); assert.deepEqual(g.outputs()[0], [1, false, 'showing', 1]); assert.equal(last(one), playing);
});

test('new pictures, Auto and a failed Play leave the pattern on; a failed pattern leaves black', async t => {
  const deck = { id: 'deck', slides: [{ id: 'a', src: 'a.png' }, { id: 'b', src: 'b.png' }] }, calls = []; let fail = false;
  const act = name => async value => { calls.push([name, value.output ?? value.index]); if (fail) throw Error('synthetic'); };
  const c = new SlideshowController({ deck, renderer: { show: act('show'), black: act('black'), pattern: act('pattern'), feedback: act('feedback') } }), press = output => c.dispatch({ action: 'pattern', part: output }), state = () => c.snapshot().state; t.after(() => c.close());
  for (const bad of ['pattern', { action: 'pattern' }, { action: 'pattern', part: -1 }]) assert.equal((await c.dispatch(bad)).code, 'UNKNOWN_ACTION');
  fail = true; assert.equal((await press(2)).code, 'RENDER_FAILED'); assert.equal(state(), 'stopped'); fail = false;
  assert.equal((await press(2)).ok, true); assert.deepEqual([state(), c.snapshot().index, c.snapshot().nextAdvanceAt], ['pattern', null, null]);
  assert.equal((await c.replaceDeck({ ...deck, id: 'newer' })).ok, true); await c.dispatch('auto'); await c.setReloadState('complete'); assert.deepEqual([state(), c.deck.id, c.snapshot().nextAdvanceAt], ['pattern', 'newer', null]);
  fail = true; assert.equal((await c.dispatch('launch')).code, 'RENDER_FAILED'); assert.equal(state(), 'pattern'); fail = false;
  assert.equal((await c.dispatch('launch')).ok, true); assert.deepEqual([state(), c.snapshot().index], ['playing', 0]); assert.equal((await press(2)).code, 'PLAYING');
  await c.dispatch('stop'); assert.deepEqual(calls, [['pattern', 2], ['pattern', 2], ['show', 0], ['show', 0], ['black', undefined]]);
  const without = new SlideshowController({ deck, renderer: { show() {}, black() {} } }); t.after(() => without.close()); assert.equal((await without.dispatch({ action: 'pattern', part: 1 })).code, 'UNKNOWN_ACTION');
});

test('RossTalk does not know the test pattern: no line and no table can ask for it', () => {
  const raw = { host: '127.0.0.1', port: 7788, allowedSenders: ['127.0.0.1'], commandMap: { 1: 'launch' } }, { commandMap } = normalizeRossTalkConfig(raw);
  assert.throws(() => normalizeRossTalkConfig({ ...raw, commandMap: { 1: 'pattern' } }));
  for (const line of ['pattern', 'PATTERN', 'GPI pattern']) assert.equal(parseRossTalkLine(line, commandMap).ok, false);
  assert.equal(checkRows([{ gpi: 1, output: 1, action: 'pattern' }], raw).rows ?? null, null);
});
