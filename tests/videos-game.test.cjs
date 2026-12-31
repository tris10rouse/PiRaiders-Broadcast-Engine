'use strict';
// A game with videos, from the synthetic exchange folder to its outputs. CasparCG here only answers; the real one plays
// them in scripts/smoke-caspar-video-windows.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const graphics = require('./fixtures/graphics-packages.cjs');
const { clip, sha, listOf, publish } = require('./fixtures/videos.cjs');
const { BEFORE, DURING, button, setUp } = require('./fixtures/whole-game.cjs');
const { until } = require('./exchange-provider-fixtures.cjs');
const { serve } = require('./fixtures/source-web.cjs');
const ME = '11111111-1111-4111-8111-111111111111', systems = [{ systemKey: 'BD-9', displayName: 'Synthetic Engine', installationIds: [ME] }];
const A = clip('silent.mp4'), B = clip('square.mp4'), wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function game(t, media, videos, options = {}) {
  const [year, eventKey] = media[0][0].identityTuple;
  const send = (f, items, sequence, files = [A, B]) => publish(f.config.sourceRoot, listOf({ [eventKey]: items }, { sequence, systems, schoolYear: year, feedId: f.config.binding.feedId, epoch: f.config.binding.epoch }), files.map(bytes => ({ bytes })));
  const g = await setUp(t, media, { installationId: ME, before: f => send(f, videos, 1), ...options }), ready = () => until(() => !g.service.videosState().copying && g.service.videosState().ready > 0); await ready();
  const [{ eventId }] = await g.service.playbackCatalog.list();
  return { ...g, eventId, ready, change: (items, sequence) => send(g.f, items, sequence), on: n => g.children.find(child => child.cwd.includes('output-' + n)), asked(n) { return this.on(n).asked.splice(0); } };
}
const intro = { name: 'Intro', bytes: A, output: 1 }, loop = { name: 'Loop', bytes: B, output: 2, atEnd: 'loop', sound: false };

test('videos follow the media of their output and share its buttons; at its end the output is black, and Next goes on', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [intro, loop]), listed = await g.service.gameLineup(g.eventId);
  assert.deepEqual(listed.items.map(item => [item.name, item.output, item.state, item.video?.atEnd]), [['Only', 1, 'READY', undefined], ['Intro', 1, 'READY', 'black'], ['Loop', 2, 'READY', 'loop']]);
  g.clock.now = DURING; const started = await g.start(g.eventId); assert.equal(started.ok, true, started.code);
  const [one] = await g.onScreens(), video = 'v-' + sha(A) + '.mp4';
  assert.deepEqual((await fs.readdir(path.join(g.on(1).cwd, 'media'))), [video], 'CasparCG has the file in its own folder');
  assert.match(await fs.readFile(path.join(g.on(2).cwd, 'caspar.config'), 'utf8'), /<enable-gpu>false</, 'a video needs no 3D');
  assert.equal((await g.send(1, 'launch')).ok, true); assert.deepEqual(g.asked(1), []);
  assert.equal((await g.send(1, 'next')).ok, true);
  assert.deepEqual(g.asked(1), ['LOADBG 1-20 "' + video + '"', 'MIXER 1-20 FILL 0 0 1 1', 'MIXER 1-20 VOLUME 1', 'PLAY 1-20', 'LOADBG 1-20 #FF000000 AUTO']);
  assert.deepEqual(g.outputs()[0], [1, false, 'showing', 2]); assert.equal(one.shown.length, 1, 'the page gets no video');
  assert.equal((await g.manager.moveItem({ eventId: g.eventId, itemId: listed.items[1].id, output: 3 })).code, 'ON_AIR');
  // New pictures leave it playing.
  assert.equal((await g.send(1, 'reload')).ok, true); assert.deepEqual(g.asked(1), []); assert.equal(g.outputs()[0][3], 2);
  await until(() => g.outputs()[0][2] === 'black'); await until(() => g.on(1).asked.length > 0); assert.deepEqual(g.asked(1), ['CLEAR 1-20']);
  assert.equal((await g.send(1, 'next')).ok, true); assert.equal(g.outputs()[0][3], 1, 'after the last item the first');
  assert.equal((await g.send(1, 'previous')).ok, true); assert.equal(g.outputs()[0][3], 2); g.asked(1);
  assert.equal((await g.send(1, 'launch')).ok, true); assert.deepEqual(g.asked(1), ['CLEAR 1-20'], 'a picture takes the video off'); assert.equal(g.outputs()[0][3], 1);
  await wait(3700); assert.equal(g.outputs()[0][2], 'showing', 'the end of a video that is gone changes nothing');
  assert.equal((await g.send(2, 'launch')).ok, true); assert.match(g.asked(2).join(), / LOOP,.*VOLUME 0,/); await wait(3700); assert.equal(g.outputs()[1][2], 'showing');
  assert.equal((await g.manager.stopEverything(g.request())).ok, true); assert.deepEqual(g.asked(2), ['CLEAR 1-20']); assert.deepEqual(g.outputs().map(row => row[2]), ['black', 'black', 'off']);
});
test('a video that does not start leaves what is on, and a video, a delay and a lost page follow one another right', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [{ ...intro, atEnd: 'hold' }, { ...intro, name: 'Second', bytes: B }], { readNotice: () => null }); g.clock.now = DURING; assert.equal((await g.start(g.eventId)).ok, true);
  const [page] = await g.onScreens(), items = (await g.service.gameLineup(g.eventId)).items, press = n => g.manager.dispatch('launch', g.request(), 1, items[n].id);
  assert.equal((await press(1)).ok, true); g.asked(1); g.on(1).refuses = 'LOADBG 1-21 "v-' + sha(B) + '.mp4"';
  assert.deepEqual([(await press(2)).code, g.outputs()[0][3]], ['VIDEO_NOT_PLAYED', 2]); assert.equal(g.asked(1).some(command => command.startsWith('CLEAR')), false);
  { const value = await g.manager.weatherDelay(g.request(), 1); assert.equal(value.ok, true, JSON.stringify(value)); } assert.equal(g.outputs()[0][2], 'delay'); assert.ok(g.asked(1).includes('CLEAR 1-20'));
  assert.equal((await g.send(1, 'stop')).ok, true); assert.equal((await press(1)).ok, true); g.asked(1);
  // A computer that is busy starting a video may leave its page silent for longer than a picture is waited for.
  assert.equal((await g.send(1, 'stop')).ok, true); page.silentFor(4000); g.asked(1);
  assert.equal((await press(1)).ok, true, 'the video is on, so its page may be slow'); assert.equal(g.asked(1).some(command => command.startsWith('CLEAR')), false);
  page.drop(); await until(() => g.on(1).asked.length > 0); assert.ok(g.asked(1)[0].startsWith('CLEAR'), 'a new page starts black, so no video may stand over it');
  // Stop while it starts: the page never went black, so it is waited for no longer than under a picture.
  const [again] = await g.onScreens(); assert.equal((await press(0)).ok, true); again.silentFor(9000); const starting = press(1); await wait(600); const from = Date.now(); await g.send(1, 'stop'); await starting;
  assert.ok(Date.now() - from < 3500, 'not patient after Stop: ' + (Date.now() - from));
});
test('a switcher button plays a video by its name, and a game with only videos is a game', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [intro]);
  assert.deepEqual((await g.service.mediaLibrary()).videos.map(({ name, seconds, games }) => [name, seconds, games]), [['Intro', 3, 1]]);
  // The one button of the game goes; its video stays.
  const file = path.join(g.f.config.sourceRoot, 'catalog.json'), catalog = JSON.parse(await fs.readFile(file, 'utf8')); catalog.catalogSequence++; catalog.events[0].selections = []; await fs.writeFile(file, JSON.stringify(catalog));
  await g.refresh(); assert.deepEqual((await g.service.gameLineup(g.eventId)).items.map(item => item.name), ['Intro']);
  const state = g.service.loadingState().games[0]; assert.deepEqual([state.state, state.gameId], ['READY', g.eventId]);
  g.clock.now = DURING; const started = await g.start(g.eventId); assert.equal(started.ok, true, started.code); await g.onScreens();
  assert.equal((await g.send(1, 'launch')).ok, true); assert.ok(g.asked(1).includes('PLAY 1-20')); assert.deepEqual(g.outputs().map(row => row[2]), ['showing', 'off', 'off']);
});
test('videos stand before the graphics, and a change waits for the end of the game', { timeout: 120000 }, async t => {
  const FIRST = graphics.pack(), media = [[button('Only', 10), 1]], [year, eventKey] = media[0][0].identityTuple, { lineupId } = require('../scripts/lib/graphics-lineup.cjs');
  const g = await game(t, media, [intro]);
  graphics.publish(g.f.config.sourceRoot, { systems, packages: [FIRST], lineups: [graphics.lineupOf([{ bytes: FIRST }], { edit(doc) { Object.assign(doc, { feedId: g.f.config.binding.feedId, epoch: g.f.config.binding.epoch, schoolYear: year, lineupTuple: [year, eventKey, 'BD-9', 'graphics'] }); doc.event.eventKey = eventKey; doc.lineupId = lineupId(doc.lineupTuple); } })] });
  await g.refresh(); const names = async () => (await g.service.gameLineup(g.eventId)).items.map(item => item.name); assert.deepEqual(await names(), ['Only', 'Intro', 'Matchup']);
  g.clock.now = DURING; g.change([{ ...loop, output: 1 }], 2); await g.refresh(); assert.deepEqual(await names(), ['Only', 'Intro', 'Matchup']);
  assert.equal((await g.service.gameLineup(g.eventId)).graphics.code, 'VIDEOS_CHANGE_WAITS');
});
test('a PC that first sees a game while it is on gets its media, graphics and videos, and only then do its outputs turn on', { timeout: 120000 }, async t => {
  const { createOutputOpener } = require('../scripts/lib/output-opener.cjs'), { lineupId } = require('../scripts/lib/graphics-lineup.cjs');
  const media = button('Only', 10), [year, eventKey] = media.identityTuple, pack = graphics.pack(), about = f => ({ feedId: f.config.binding.feedId, epoch: f.config.binding.epoch });
  const lineup = f => graphics.lineupOf([{ bytes: pack, output: 3 }], { edit(doc) { Object.assign(doc, { ...about(f), schoolYear: year, lineupTuple: [year, eventKey, 'BD-9', 'graphics'] }); doc.event.eventKey = eventKey; doc.lineupId = lineupId(doc.lineupTuple); } });
  const g = await setUp(t, [[media, 1]], { installationId: ME, now: DURING, before: async f => {
    await publish(f.config.sourceRoot, listOf({ [eventKey]: [loop] }, { sequence: 1, systems, schoolYear: year, ...about(f) }), [{ bytes: B }]);
    graphics.publish(f.config.sourceRoot, { lineups: [lineup(f)], systems, packages: [pack] });
  } });
  const opener = createOutputOpener({ manager: g.manager, catalog: g.service.playbackCatalog, revision: () => g.service.playbackRevision(), clock: () => g.clock.now, setTimer: () => 0, clearTimer: () => {}, mode: { load: async () => 'automatic', current: () => 'automatic' } });
  t.after(() => opener.close());
  let state; for (let n = 0; n < 400 && (state = await opener.check()) !== 'ON'; n++) await wait(25);
  assert.equal(state, 'ON');
  const [{ eventId }] = await g.service.playbackCatalog.list(), listed = await g.service.gameLineup(eventId);
  assert.deepEqual(listed.items.map(item => [item.name, item.output, item.state]), [['Only', 1, 'READY'], ['Loop', 2, 'READY'], ['Matchup', 3, 'READY']]);
  assert.deepEqual(g.manager.snapshot().active.runtime.lineup.map(item => item.id), listed.items.map(item => item.id), 'nothing of it is missing');
});
// The same first sight in the cases where the outputs could have turned on without a part: what was late then stayed out until the game was over.
const { copy, seal } = require('./exchange-provider-fixtures.cjs'), wholeGame = require('./fixtures/whole-game.cjs');
const LATE = [Date.parse(wholeGame.END) - 15 * 60000, '2026-10-23T20:00:00-05:00', '2026-10-24T03:00:00-05:00'];
function gameOf(key, name, red, start = wholeGame.START, end = wholeGame.END) {
  const m = copy(button(name, red)); m.identityTuple[1] = m.event.eventKey = key; Object.assign(m.event.timing.broadcastWindow, { startsAt: start, endsAt: end }); return seal(m);
}
const OTHER = () => gameOf('EV-OTHER', 'Other', 50, '2026-10-30T18:00:00-05:00', '2026-10-30T23:00:00-05:00');
async function firstSeen(t, already, now) {
  const { createOutputOpener } = require('../scripts/lib/output-opener.cjs'), g = await setUp(t, [[already, 1]], { installationId: ME }), root = g.f.config.sourceRoot; g.clock.now = now;
  const opener = createOutputOpener({ manager: g.manager, catalog: g.service.playbackCatalog, revision: () => g.service.playbackRevision(), clock: () => g.clock.now, setTimer: () => 0, clearTimer: () => {}, mode: { load: async () => 'automatic', current: () => 'automatic' } });
  t.after(() => opener.close());
  return { ...g, root, opener,
    async list(sequence, ...games) { const events = []; let doc; for (const list of games) { await wholeGame.publish(g.f, list, sequence, [ME]); doc = JSON.parse(await fs.readFile(path.join(root, 'catalog.json'), 'utf8')); events.push(...doc.events); } await fs.writeFile(path.join(root, 'catalog.json'), JSON.stringify({ ...doc, events })); },
    video: ([m], sequence = 1) => publish(root, listOf({ [m.identityTuple[1]]: [loop] }, { sequence, systems, schoolYear: m.identityTuple[0], feedId: g.f.config.binding.feedId, epoch: g.f.config.binding.epoch }), [{ bytes: B }]),
    async pass(service = g.service) { assert.equal((await service.refreshCatalog()).ok, true); await until(() => !service.loadingState().loading); await wait(60); await until(() => !service.videosState().copying); },
    // The clock goes on as on the PC: a look every 5 seconds, a pass every minute.
    async until(state, minutes) { for (let n = 1; n <= minutes * 12; n++) { g.clock.now += 5000; if (n % 12 === 0) await this.pass(); if (await opener.check() === state && !g.manager.snapshot().active?.rehearsal) return; } assert.fail('never ' + state); },
    on: () => g.manager.snapshot().active, async rows() { return (await g.service.gameLineup(g.manager.snapshot().active.eventId)).items.map(item => [item.name, item.state]); } };
}
test('a game first seen while another one is on gets its video once those outputs are off, and only then do its own turn on', { timeout: 120000 }, async t => {
  const a = gameOf('EV-A', 'Only', 10), b = gameOf('EV-B', 'Bee', 30, ...LATE.slice(1)), g = await firstSeen(t, a, DURING);
  assert.equal(await g.opener.check(), 'ON'); const first = g.on().eventId;
  g.clock.now = LATE[0]; await g.list(2, [[a, 1]], [[b, 1]]); await g.video([b]); await g.pass();
  assert.equal(g.service.videosState().ready, 0, 'no video is copied while an output is on'); assert.deepEqual(g.service.loadingState().selections.map(item => item.state), ['READY', 'READY']);
  g.clock.now = Date.parse(wholeGame.END) - 5000; for (let n = 0; n < 12 * 9 && (!g.on() || g.on().eventId === first); n++) { g.clock.now += 5000; if (n % 12 === 11) await g.pass(); await g.opener.check(); }
  assert.deepEqual(await g.rows(), [['Bee', 'READY'], ['Loop', 'READY']]); assert.equal(g.on().runtime.lineup.length, 2);
});
test('a rehearsal does not hold back the video of a game first seen in its window, and ends once that is here', { timeout: 120000 }, async t => {
  const b = gameOf('EV-B', 'Bee', 30), other = OTHER(), g = await firstSeen(t, other, DURING), [{ eventId }] = await g.service.playbackCatalog.list();
  assert.equal((await g.opener.rehearse(eventId, g.request())).ok, true); assert.equal(g.on().rehearsal, true);
  await g.list(2, [[other, 1]], [[b, 1]]); await g.video([b]); await g.pass(); await g.until('ON', 2);
  assert.deepEqual(await g.rows(), [['Bee', 'READY'], ['Loop', 'READY']]); assert.equal(g.on().runtime.lineup.length, 2);
});
test('a button or a graphics lineup that Drive has not brought yet is waited for, a file that is only half here too', { timeout: 120000 }, async t => {
  const { lineupId } = require('../scripts/lib/graphics-lineup.cjs');
  for (const late of ['button', 'lineup', 'half']) {
    const one = button('Only', 10), two = button('Second', 30), [year, key] = one.identityTuple, g = await firstSeen(t, OTHER(), DURING), pack = graphics.pack(), about = { feedId: g.f.config.binding.feedId, epoch: g.f.config.binding.epoch };
    await g.list(2, [[one, 1], [two, 2]]);
    graphics.publish(g.root, { systems, packages: [pack], lineups: [graphics.lineupOf([{ bytes: pack, output: 3 }], { edit(doc) { Object.assign(doc, { ...about, schoolYear: year, lineupTuple: [year, key, 'BD-9', 'graphics'] }); doc.event.eventKey = key; doc.lineupId = lineupId(doc.lineupTuple); } })] });
    const file = path.join(g.root, late === 'lineup' ? 'graphics/lineups' : late === 'half' ? two.assets[0].deliveryPath : JSON.parse(await fs.readFile(path.join(g.root, 'catalog.json'), 'utf8')).events[0].selections[1].manifestPath);
    await fs.rename(file, file + '.later'); if (late === 'half') await fs.writeFile(file, (await fs.readFile(file + '.later')).subarray(0, 20));
    await g.pass(); assert.equal(await g.opener.check(), 'WAITING', late); assert.equal(g.on(), null, late);
    await fs.rename(file + '.later', file); await g.until('ON', 2);
    assert.deepEqual(await g.rows(), [['Only', 'READY'], ['Second', 'READY'], ['Matchup', 'READY']], late); assert.equal(g.on().runtime.lineup.length, 3, late);
    await g.manager.close();
  }
});
test('a restart while a first game arrives still waits for its video and brings it, and a game this PC had gets none while it is on', { timeout: 120000 }, async t => {
  const media = button('Only', 10), g = await firstSeen(t, OTHER(), DURING), files = path.join(g.root, 'videos', 'files');
  await g.list(2, [[media, 1]]); await g.video([media]); await fs.rename(files, files + '.later'); await fs.rename(path.join(g.root, media.assets[0].deliveryPath), path.join(g.root, 'picture.later'));
  await g.pass(); assert.deepEqual(await g.service.playbackCatalog.list(), []); g.service.close();
  const again = g.open(); assert.deepEqual(await again.playbackCatalog.list(), [], 'nor from what was saved');
  await fs.rename(files + '.later', files); await fs.rename(path.join(g.root, 'picture.later'), path.join(g.root, media.assets[0].deliveryPath)); g.clock.now += 20000; await g.pass(again);
  const [{ eventId }] = await again.playbackCatalog.list(); assert.deepEqual((await again.gameLineup(eventId)).items.map(item => [item.name, item.state]), [['Only', 'READY'], ['Loop', 'READY']]);
  const k = await firstSeen(t, media, DURING); await k.video([media]); await k.pass(); assert.equal(k.service.videosState().ready, 0); assert.equal((await k.service.playbackCatalog.list()).length, 1);
});

test('over HTTP the Library gets a video a stretch at a time, only one of its own, and only behind the login', { timeout: 120000 }, async t => {
  const g = await game(t, [[button('Only', 10), 1]], [intro]); await g.manager.close(); g.service.close();
  await fs.mkdir(path.join(g.f.parent, 'config')); await fs.writeFile(path.join(g.f.parent, 'config', 'spx.json'), '{}');
  const s = await serve(t, () => ({ appRoot: g.f.parent, machineFile: g.file, configFile: path.join(g.f.parent, 'config', 'spx.json'), sourceAcceptance: { nowMs: () => BEFORE, setTimeout: () => ({ unref() {} }), clearTimeout() {} } }));
  const p = await s.page(), read = (url, headers = {}) => s.request(url, { headers: { Cookie: p.cookie, ...headers } }), url = '/game-day/video/video-' + sha(A);
  assert.equal((await s.post(p, '/game-day/api/source/refresh', {})).status, 200);
  await until(async () => (await read('/game-day/api/library')).value?.library?.videos?.length === 1);
  const whole = await read(url), part = await read(url, { Range: 'bytes=4-7' });
  assert.deepEqual([whole.status, whole.headers['content-type'], Number(whole.headers['content-length'])], [200, 'video/mp4', A.length]); assert.deepEqual([part.status, part.text, part.headers['content-range']], [206, 'ftyp', 'bytes 4-7/' + A.length]);
  for (const other of ['/game-day/video/video-' + sha(B), '/game-day/video/video-' + 'A'.repeat(64)]) assert.equal((await read(other)).status, 404, other);
  assert.match((await read('/game-day/library')).headers['content-security-policy'], /media-src 'self'/);
  const { general } = global.config; global.config.general = { username: 'synthetic', password: 'synthetic' }; assert.equal((await s.request(url)).status, 401); global.config.general = general;
});
