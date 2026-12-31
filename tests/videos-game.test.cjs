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
