'use strict';
// Clear out old files: first the list and the ticks by themselves, then on a PC with a synthetic season on it.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto');
const { createClearOut } = require('../scripts/lib/clear-out.cjs');
const graphics = require('./fixtures/graphics-packages.cjs');
const { clip, sha, listOf, publish } = require('./fixtures/videos.cjs');
const { BEFORE, DURING, START, button, publish: publishMedia, setUp } = require('./fixtures/whole-game.cjs');
const { serve } = require('./fixtures/source-web.cjs');
const { image } = require('./exchange-provider-fixtures.cjs');
const until = async ask => { for (let n = 0; n < 2000; n++) { if (await ask()) return; await new Promise(resolve => setTimeout(resolve, 5)); } throw Error('NEVER'); };
const md5 = bytes => crypto.createHash('md5').update(bytes).digest('hex'), KEEP = 'a'.repeat(32), OTHER = 'b'.repeat(32);

function pc() {
  const f = { code: null, stay: new Set(), removed: [], fails: new Set(), items: [], onRemove() {} };
  f.add = (key, year, extra = {}) => f.items.push({ kind: 'video', key, name: key, year, bytes: 10, md5s: async () => [OTHER], ...extra });
  f.clearOut = createClearOut({ look: async () => (f.code ? { code: f.code } : { year: '2027-2028', items: [...f.items] }), marks: async () => f.stay,
    remove: async (kind, keys) => { if (f.fails.has(keys[0])) return false; f.removed.push(...keys); f.items = f.items.filter(item => !keys.includes(item.key)); f.onRemove(); return true; } });
  f.done = async () => { let value; await until(async () => !(value = await f.clearOut.list()).clearing); return value; };
  return f;
}
const names = value => value.files.map(({ group, name }) => [group, name]);

test('last season stands first, and a file of no known year is never called last season’s', async () => {
  const f = pc(); f.add('Now', '2027-2028'); f.add('Unknown', null); f.add('Old 10', '2026-2027'); f.add('Old 2', '2025-2026');
  const value = await f.clearOut.list(); assert.deepEqual(names(value), [['season', 'Old 2'], ['season', 'Old 10'], ['unused', 'Now'], ['unused', 'Unknown']]);
  assert.deepEqual(Object.keys(value.files[0]).sort(), ['bytes', 'group', 'id', 'kind', 'name']); assert.deepEqual(f.removed, [], 'a look deletes nothing');
});
test('the pictures of one name are one row; a marked file, or one that can’t be checked, is left out', async () => {
  const f = pc(), old = '2026-2027'; f.add('one', old, { kind: 'pictures', name: 'Loop' }); f.add('two', old, { kind: 'pictures', name: 'Loop' });
  assert.deepEqual((await f.clearOut.list()).files.map(row => [row.name, row.bytes]), [['Loop', 20]]);
  f.stay = new Set([KEEP]); f.add('three', old, { kind: 'pictures', name: 'Loop', md5s: async () => [OTHER, KEEP] }); f.add('Broken', old, { md5s: async () => { throw Error('EIO'); } }); f.add('Empty', old, { md5s: async () => [] });
  assert.deepEqual((await f.clearOut.list()).files.map(row => [row.name, row.bytes]), [['Loop', 20]]);
  f.stay = null; assert.deepEqual(await f.clearOut.list(), { code: 'CLEAR_OUT_MARKS_UNKNOWN', more: 0, files: [], reading: false, clearing: false, last: null });
});
test('only what was ticked goes, and only as it was shown', async () => {
  const f = pc(); for (const name of ['A', 'B', 'C']) f.add(name, '2026-2027'); f.add('p1', '2026-2027', { kind: 'pictures', name: 'Loop' });
  const { files } = await f.clearOut.list(), id = name => files.find(row => row.name === name).id;
  f.add('p2', '2026-2027', { kind: 'pictures', name: 'Loop' }); f.fails.add('B');
  assert.equal(f.clearOut.clear([id('A'), id('B'), id('Loop'), 'old-' + '0'.repeat(40)]), null); assert.equal(f.clearOut.clear([id('C')]), 'CLEAR_OUT_BUSY');
  const value = await f.done(); assert.deepEqual(f.removed, ['A']); assert.deepEqual(value.last, { asked: 4, cleared: 1, bytes: 10, code: null }); assert.deepEqual(value.files.map(row => row.name), ['B', 'C', 'Loop']);
});
test('a game that comes near, or a mark that arrives, stops what is still to go', async () => {
  const f = pc(); for (const name of ['A', 'B', 'C']) f.add(name, '2026-2027', { md5s: async () => [name === 'B' ? KEEP : OTHER] });
  const all = (await f.clearOut.list()).files.map(row => row.id);
  f.onRemove = () => { f.stay = new Set([KEEP]); if (f.removed.length === 2) f.code = 'CLEAR_OUT_GAME_NEAR'; }; f.add('D', '2026-2027'); all.push((await f.clearOut.list()).files.at(-1).id);
  f.clearOut.clear(all); const value = await f.done(); assert.deepEqual(f.removed, ['A', 'C']); assert.deepEqual(value.last, { asked: 4, cleared: 2, bytes: 20, code: 'CLEAR_OUT_GAME_NEAR' });
});
test('a long look says so and is not begun twice; a long list is cut', async () => {
  let looks = 0, release; const held = new Promise(resolve => { release = resolve; }), items = Array.from({ length: 305 }, (_, n) => ({ kind: 'video', key: 'k' + n, name: 'V' + n, year: '2026-2027', bytes: 1, md5s: async () => [OTHER] }));
  const clearOut = createClearOut({ look: async () => { looks++; await held; return { year: '2027-2028', items }; }, marks: async () => new Set(), remove: async () => true });
  assert.equal((await clearOut.list(5)).reading, true); assert.equal((await clearOut.list(5)).reading, true); assert.equal(looks, 1); release();
  const value = await clearOut.list(); assert.deepEqual([value.files.length, value.more, value.reading], [300, 5, false]);
});

test('items with no name are listed, and what a row needs is asked only once nothing else runs', async () => {
  const f = pc(); f.add('A', '2026-2027', { name: null }); f.add('B', '2026-2027', { name: null }); const { files } = await f.clearOut.list(); assert.deepEqual(files.map(row => row.name), [null, null]);
  let let_go; const clearOut = createClearOut({ look: async () => (f.code ? { code: f.code } : { year: '2027-2028', items: f.items }), marks: async () => new Set(), remove: async () => assert.fail('it is needed now'), turn: async work => { await new Promise(resolve => { let_go = resolve; }); return work(); } });
  clearOut.clear([(await clearOut.list()).files[0].id]); await until(() => let_go); f.code = 'CLEAR_OUT_GAME_NEAR'; let_go(); f.code = 'CLEAR_OUT_GAME_NEAR';
  let value; await until(async () => !(value = await clearOut.list()).clearing); assert.deepEqual(value.last, { asked: 1, cleared: 0, bytes: 0, code: 'CLEAR_OUT_GAME_NEAR' });
});

const ME = '11111111-1111-4111-8111-111111111111', systems = [{ systemKey: 'BD-9', displayName: 'Synthetic Engine', installationIds: [ME] }], VIDEO = clip('silent.mp4'), SPARE = clip('square.mp4'), PACKAGE = graphics.pack();
async function season(t) {
  const media = [[button('Only', 10), 1], [button('Loop', 20, { order: [0, 1] }), 1]], [year, eventKey] = media[0][0].identityTuple; let binding;
  const send = (root, games, sequence) => publish(root, listOf(games, { sequence, systems, schoolYear: sequence > 2 ? later : year, feedId: binding.feedId, epoch: binding.epoch }), [{ bytes: VIDEO }, { bytes: SPARE }]), later = year.replace(/\d{4}/g, digits => String(Number(digits) + 1));
  const g = await setUp(t, media, { installationId: ME, before: async f => { binding = f.config.binding; send(f.config.sourceRoot, { [eventKey]: [{ name: 'Intro', bytes: VIDEO }, { name: 'Spare', bytes: SPARE }] }, 1);
    const { lineupId } = require('../scripts/lib/graphics-lineup.cjs');
    graphics.publish(f.config.sourceRoot, { systems, packages: [PACKAGE], lineups: [graphics.lineupOf([{ bytes: PACKAGE }], { edit(doc) { Object.assign(doc, { ...binding, schoolYear: year, lineupTuple: [year, eventKey, ...doc.lineupTuple.slice(2)] }); doc.lineupId = lineupId(doc.lineupTuple); doc.event.eventKey = eventKey; } })] }); } });
  const root = g.f.config.sourceRoot, settled = () => until(() => !g.service.loadingState().loading && !g.service.videosState().copying), list = () => g.service.clearOut.list(20000);
  await settled(); await until(() => g.service.videosState().ready === 2); await until(() => g.service.graphicsState().ready === 1);
  const board = path.join(g.f.parent, 'To Boards', 'BD0001');
  return { ...g, root, year, later, eventKey, send, settled, list, titles: async () => (await list()).files.map(({ group, kind, name }) => [group, kind, name]),
    mark: async (sequence, bytes) => { await fs.mkdir(board, { recursive: true }); await fs.writeFile(path.join(board, 'list.json'), '{}'); await fs.writeFile(path.join(board, 'stay.json'), JSON.stringify({ contractVersion: 'piraiders-stay/1', boardKey: 'BD0001', staySequence: sequence, files: bytes.map(value => ({ md5: md5(value) })) })); },
    async rollOver() {
      const file = path.join(root, 'catalog.json'), catalog = JSON.parse(await fs.readFile(file, 'utf8')); Object.assign(catalog, { schoolYear: later, catalogSequence: 9, events: [] }); await fs.writeFile(file, JSON.stringify(catalog));
      send(root, {}, 9); const list = path.join(root, 'graphics', 'catalog.json'), doc = JSON.parse(await fs.readFile(list, 'utf8')); await fs.writeFile(list, JSON.stringify({ ...doc, graphicsCatalogSequence: 9, schoolYear: later, events: [] }));
      await g.refresh(); await settled();
    },
    copies: async () => (await fs.readdir(g.f.config.cacheDir)).filter(name => /^[0-9a-f]{8}-/.test(name)).length,
    async clear(pick) { const { files } = await list(), ids = files.filter(pick).map(row => row.id); assert.equal(g.service.clearOut.clear(ids), null); let value; await until(async () => !(value = await list()).clearing); return value; } };
}

test('while its game is to come nothing of it is offered; a version that was replaced is, once the new one is here', { timeout: 120000 }, async t => {
  const g = await season(t); assert.deepEqual(await g.list(), { code: null, more: 0, files: [], reading: false, clearing: false, last: null });
  g.send(g.root, { [g.eventKey]: [{ name: 'Intro', bytes: VIDEO }] }, 2);
  await publishMedia(g.f, [[button('Only', 40, { sequence: 2 }), 1], [button('Loop', 20, { order: [0, 1] }), 1]], 2, [ME]); await g.refresh(); await g.settled();
  assert.deepEqual(await g.titles(), [['unused', 'pictures', 'Only'], ['unused', 'video', 'Spare']]);
  const value = await g.clear(() => true); assert.deepEqual([value.last.cleared, value.last.code, value.files], [2, null, []]); assert.equal(await g.copies(), 2);
  await g.refresh(); await g.settled(); assert.equal(await g.copies(), 2, 'nothing is copied here again'); assert.equal(g.service.videosState().ready, 1);
  g.clock.now = DURING; const [{ eventId }] = await g.service.playbackCatalog.list(), started = await g.start(eventId); assert.equal(started.ok, true, started.code);
});
test('nothing is offered while a game is on or near, while something is ready, or when the schedule or the marks can’t be read', { timeout: 120000 }, async t => {
  const g = await season(t); g.send(g.root, { [g.eventKey]: [{ name: 'Intro', bytes: VIDEO }] }, 2); await g.refresh(); await g.settled();
  const code = async () => { const value = await g.list(); return value.code ?? value.files.length; }, before = g.clock.now; assert.equal(await code(), 1); const [{ id }] = (await g.list()).files;
  g.clock.now = DURING; assert.equal(await code(), 'CLEAR_OUT_GAME_NEAR');
  g.service.clearOut.clear([id]); let last; await until(async () => { const value = await g.list(); last = value.last; return !value.clearing; }); assert.deepEqual([last.cleared, last.code], [0, 'CLEAR_OUT_GAME_NEAR']); assert.equal(g.service.videosState().ready, 2);
  g.clock.now = Date.parse(START) - 40 * 60000; assert.equal(await code(), 'CLEAR_OUT_GAME_NEAR'); g.clock.now = before;
  const [{ eventId }] = await g.service.playbackCatalog.list(), open = await g.service.preparedMedia((await g.service.playbackCatalog.read(eventId)).lineup[0].profile);
  assert.equal(await code(), 'CLEAR_OUT_IN_USE'); open.close(); assert.equal(await code(), 1);
  await g.mark(1, []); await fs.writeFile(path.join(g.f.parent, 'To Boards', 'BD0001', 'stay.json'), '{'); assert.equal(await code(), 'CLEAR_OUT_MARKS_UNKNOWN'); await g.mark(1, []); assert.equal(await code(), 1);
  await fs.rename(g.root, g.root + '-away'); assert.equal(await code(), 'CLEAR_OUT_NO_SCHEDULE'); await fs.rename(g.root + '-away', g.root); assert.equal(await code(), 1);
  await fs.rm(path.join(g.root, 'catalog.json')); await g.service.refreshCatalog(); assert.equal(await code(), 'CLEAR_OUT_NO_SCHEDULE');
});
test('after a rollover last season is offered but for what is marked to stay, and only ticked files go', { timeout: 120000 }, async t => {
  const g = await season(t); await g.mark(1, [SPARE, image('png', 21)]); await g.rollOver();
  assert.equal(await g.copies(), 2, 'the rollover itself deletes nothing'); assert.equal(g.service.videosState().ready, 2);
  assert.deepEqual(await g.titles(), [['season', 'video', 'Intro'], ['season', 'graphic', 'Matchup'], ['season', 'pictures', 'Only']], 'one marked picture keeps its whole piece');
  let value = await g.clear(row => row.kind === 'video'); assert.equal(value.last.cleared, 1); assert.equal(g.service.videosState().ready, 1); assert.equal(await g.copies(), 2);
  assert.deepEqual((await fs.readdir(path.join(g.machine.cacheRoot, 'videos'))).sort(), [sha(SPARE) + '.json', sha(SPARE) + '.mp4']);
  await g.mark(2, []); value = await g.clear(() => true); assert.equal(value.files.length, 0); assert.equal(await g.copies(), 0); assert.equal(g.service.graphicsState().ready, 0); assert.equal((await fs.readdir(g.machine.cacheRoot)).some(name => name.startsWith('.clearing-')), false);
});

test('over HTTP only a press with the page’s own token deletes, and only rows that were listed', { timeout: 120000 }, async t => {
  const g = await season(t); await g.rollOver(); await g.manager.close(); g.service.close();
  await fs.mkdir(path.join(g.f.parent, 'config')); await fs.writeFile(path.join(g.f.parent, 'config', 'spx.json'), '{}');
  const s = await serve(t, () => ({ appRoot: g.f.parent, machineFile: g.file, configFile: path.join(g.f.parent, 'config', 'spx.json'), sourceAcceptance: { nowMs: () => BEFORE, setTimeout: () => ({ unref() {} }), clearTimeout() {} } }));
  const p = await s.page(), url = '/game-day/api/clear-out', read = async () => (await s.request(url, { headers: { Cookie: p.cookie } })).value;
  assert.equal((await read()).clearOut.code, 'CLEAR_OUT_NO_SCHEDULE'); assert.equal((await s.post(p, '/game-day/api/source/refresh', {})).status, 200);
  let value; await until(async () => (value = (await read()).clearOut).files.length === 5); assert.equal(value.here, true); const files = [value.files.find(row => row.name === 'Only').id];
  assert.equal(JSON.stringify(value).includes(g.f.parent), false);
  for (const bad of [{}, { files: [] }, { files: ['old-x'] }, { files: [...files, ...files] }, { files, all: true }]) assert.equal((await s.post(p, url, bad)).status, 400, JSON.stringify(bad));
  assert.equal((await s.request(url, { method: 'POST', json: { files }, headers: { Origin: s.origin, Cookie: p.cookie } })).status, 403); assert.equal(await g.copies(), 2);
  assert.deepEqual((await s.post(p, url, { files })).value, { ok: true }); await until(async () => !(value = (await read()).clearOut).clearing); assert.deepEqual([value.last.cleared, value.files.length], [1, 4]); assert.equal(await g.copies(), 1);
});

const ONLY = red => [[button('Only', red.at, { sequence: red.sequence }), 1], [button('Loop', 20, { order: [0, 1] }), 1]];
test('a version the schedule comes back to while a row waits is kept, and one still here is not copied again', { timeout: 120000 }, async t => {
  const g = await season(t), send = async (at, sequence) => publishMedia(g.f, ONLY({ at, sequence }), sequence, [ME]);
  await send(40, 2); await g.refresh(); await g.settled(); const [old] = (await g.list()).files.filter(row => row.kind === 'pictures'); assert.equal(await g.copies(), 3);
  // The catalog goes back to the first version just before the row is taken.
  await send(10, 3); const refreshed = g.service.refreshCatalog(); g.service.clearOut.clear([old.id]); await refreshed; let value; await until(async () => !(value = await g.list()).clearing);
  assert.equal(value.last.cleared, 0); await g.settled(); assert.equal(await g.copies(), 3);
  // A start on one version, then back to the other, which is still here.
  await send(40, 4); await g.refresh(); await g.settled(); await g.manager.close(); g.service.close(); const service = g.open(); t.after(() => service.close());
  assert.equal((await service.refreshCatalog()).ok, true); await until(() => !service.loadingState().loading); await send(10, 5); assert.equal((await service.refreshCatalog()).ok, true); await until(() => !service.loadingState().loading);
  assert.equal(await g.copies(), 3); assert.ok(service.loadingState().selections.every(row => row.state === 'READY'));
});
test('a damaged list of graphics or videos offers nothing, and neither does a game with nothing but those on', { timeout: 120000 }, async t => {
  const g = await season(t), own = name => path.join(g.machine.runtimeRoot, 'game-' + name + '.json'); await g.manager.close(); g.service.close();
  for (const name of ['graphics', 'videos']) {
    const list = path.join(g.root, name, 'catalog.json'), before = [await fs.readFile(own(name)), await fs.readFile(list)]; await fs.writeFile(own(name), '{'); await fs.writeFile(list, '{');
    const service = g.open(); assert.equal((await service.refreshCatalog()).ok, true); await until(() => !service.loadingState().loading);
    assert.deepEqual([(await service.clearOut.list(20000)).code, name], ['CLEAR_OUT_NO_SCHEDULE', name]); service.close(); await fs.writeFile(own(name), before[0]); await fs.writeFile(list, before[1]);
  }
});
test('lists that were not read to the end for this schedule, or are gone, offer nothing; a lineup that never got here does not hold it up', { timeout: 120000 }, async t => {
  const g = await season(t), both = { [g.eventKey]: [{ name: 'Intro', bytes: VIDEO }, { name: 'Spare', bytes: SPARE }] }, names = async () => { const value = await g.list(); return value.code ?? value.files.map(row => row.name); };
  g.send(g.root, { [g.eventKey]: both[g.eventKey].slice(0, 1) }, 2); await g.refresh(); await g.settled(); assert.deepEqual(await names(), ['Spare']); const [{ id }] = (await g.list()).files;
  // A game's pictures are prepared at once, which cuts the reading of the list that names it again.
  g.send(g.root, both, 3); const [{ eventId }] = await g.service.playbackCatalog.list(), { profile } = (await g.service.playbackCatalog.read(eventId)).lineup[0];
  assert.equal((await g.service.refreshCatalog()).ok, true); (await g.service.preparedMedia(profile)).close();
  assert.equal(await names(), 'CLEAR_OUT_LOADING'); g.service.clearOut.clear([id]); await until(async () => !(await g.list()).clearing); assert.equal(g.service.videosState().ready, 2);
  await g.refresh(); await g.settled(); assert.deepEqual(await names(), []);
  for (const name of ['graphics', 'videos']) {
    const list = path.join(g.root, name, 'catalog.json'); await fs.rename(list, list + '-away'); await g.refresh(); await g.settled(); assert.equal(await names(), 'CLEAR_OUT_NO_SCHEDULE', name);
    await fs.rename(list + '-away', list); await g.refresh(); await g.settled(); assert.deepEqual(await names(), []);
  }
  const list = path.join(g.root, 'graphics', 'catalog.json'), doc = JSON.parse(await fs.readFile(list, 'utf8')), write = (events, graphicsCatalogSequence) => fs.writeFile(list, JSON.stringify({ ...doc, events, graphicsCatalogSequence }));
  const [event] = doc.events, extra = { ...event.lineups[0], lineupId: 'f'.repeat(event.lineups[0].lineupId.length) };
  await write([{ ...event, lineups: [...event.lineups, extra] }], 7); await g.refresh(); await g.settled(); assert.equal(await names(), 'CLEAR_OUT_NO_SCHEDULE');
  await write(doc.events, 8); await g.refresh(); await g.settled(); assert.deepEqual(await names(), []);
});
test('what a game may still start from is kept: a pinned copy, a game set aside, a later year', { timeout: 120000 }, async t => {
  const g = await season(t); const pin = await g.service.pinOfflineSelections(); assert.equal(pin.ok, true, pin.code);
  await publishMedia(g.f, ONLY({ at: 40, sequence: 2 }), 2, [ME]); await g.refresh(); await g.settled(); assert.equal(await g.copies(), 3); assert.deepEqual((await g.list()).files, [], 'the older version is the pinned one');
  const file = path.join(g.root, 'catalog.json'), catalog = JSON.parse(await fs.readFile(file, 'utf8'));
  // The schedule has a problem with its game, so the catalog sets it aside.
  const wrong = JSON.parse(JSON.stringify(catalog)), [entry] = wrong.events[0].selections, tuple = [g.year, g.eventKey, '', 'event', 'old'], id = require('../scripts/lib/exchange-fingerprints.cjs').selectionId(tuple);
  wrong.events[0].selections.push({ ...entry, selectionId: id, identityTuple: tuple, targetBoardKey: null, manifestState: 'removed', occurrenceCount: 0, manifestPath: 'selections/' + id + '/generations/' + entry.generation + '/manifest.json' });
  await fs.writeFile(file, JSON.stringify({ ...wrong, catalogSequence: 5 })); await g.refresh(); await g.settled(); assert.equal(g.service.catalogState().catalog.setAside.length, 1);
  assert.deepEqual((await g.list()).files.filter(row => row.kind === 'pictures'), []);
  // An earlier year than the copies: the season was taken back.
  const back = g.year.replace(/\d{4}/g, digits => String(Number(digits) - 1)); await fs.writeFile(file, JSON.stringify({ ...catalog, schoolYear: back, catalogSequence: 6, events: [] })); await g.refresh(); g.clock.now = DURING + 30 * 86400000; await g.refresh(); await g.settled();
  assert.deepEqual((await g.list()).files, []);
});
test('the provider takes away only copies, never beside a playback, and never a folder of another name', { timeout: 120000 }, async t => {
  const g = await season(t), { createExchangeSourceProvider } = require('../scripts/lib/exchange-source-provider.cjs'), [{ eventId }] = await g.service.playbackCatalog.list(), profile = (await g.service.playbackCatalog.read(eventId)).lineup[0].profile; await g.manager.close(); g.service.close();
  const c = g.f.config, provider = createExchangeSourceProvider({ providerId: 'approved-feed', sourceRoot: c.sourceRoot, cacheDir: c.cacheDir, journalDir: c.journalDir, storeId: c.storeId, binding: c.binding }, {}); t.after(() => provider.close());
  const all = (await fs.readdir(c.cacheDir)).filter(name => /^[0-9a-f]{8}-/.test(name));
  for (const bad of ['videos', '..', '../cache/' + all[0]]) assert.throws(() => provider.removeSnapshots([bad]), { code: 'PROVIDER_OPTIONS_INVALID' });
  const driver = await provider.createPreparedMedia(profile, { authorizeOffline: () => false }); await assert.rejects(provider.removeSnapshots(all), { code: 'PLAYBACK_OPEN' }); assert.equal((await fs.readdir(c.cacheDir)).filter(name => all.includes(name)).length, 2); driver.close();
  assert.deepEqual(await provider.removeSnapshots([all[0]]), [all[0]]); assert.equal((await fs.readdir(c.cacheDir)).filter(name => all.includes(name)).length, 1);
});
