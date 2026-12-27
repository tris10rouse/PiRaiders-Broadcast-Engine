'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createVideosExchange } = require('../scripts/lib/videos-exchange.cjs');
const { createVideosStore } = require('../scripts/lib/videos-store.cjs');
const { createVideosGate } = require('../scripts/lib/videos-lineup.cjs');
const { clip, sha, example, listOf, publish } = require('./fixtures/videos.cjs');
const { feedId, epoch } = example('valid'), ME = '11111111-1111-4111-8111-111111111111', GAME = '2026-2027/G1';
const A = clip('silent.mp4'), B = clip('square.mp4');

async function place(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders videos '))), root = path.join(dir, 'exchange'), storeRoot = path.join(dir, 'cache', 'videos'), on = { game: false };
  await fs.mkdir(root); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const make = (more = {}) => createVideosExchange({ root, storeRoot, stateFile: path.join(dir, 'game-videos.json'), binding: { feedId, epoch }, installationId: ME, gameId: tuple => tuple.join('/'), ...more });
  const pass = async exchange => { await exchange.refresh({ stopped: () => false, heldGame: () => on.game }); await exchange.copy({ stopped: () => false, anyGameOn: () => on.game }); };
  return { dir, root, storeRoot, on, make, pass };
}
const states = exchange => exchange.gameVideos(GAME).items.map(item => [item.name, item.output, item.state, item.code]);

test('the Scheduler’s schema and examples are the ones it froze', async () => {
  const dir = path.join(__dirname, '..', 'scripts', 'lib', 'videos-schemas'), pinned = JSON.parse(await fs.readFile(path.join(dir, 'provenance.json'), 'utf8'));
  const check = async (folder, items) => { for (const { file, bytes, sha256 } of items) { const data = await fs.readFile(path.join(folder, file)); assert.deepEqual([data.length, sha(data)], [bytes, sha256], file); } };
  await check(dir, pinned.schemas); await check(path.join(__dirname, 'fixtures', 'videos-1'), pinned.fixtures);
  const gate = createVideosGate();
  for (const name of ['valid', 'empty']) gate.check(example(name));
  for (const name of ['both-file-and-problem', 'extra-member', 'unknown-detail', 'unknown-end']) assert.throws(() => gate.check(example(name)), { code: 'VIDEOS_FILE_INVALID' }, name);
  const wrong = edit => { const doc = example('valid'); edit(doc); assert.throws(() => gate.check(doc), { code: 'VIDEOS_FILE_INVALID' }); };
  wrong(doc => { doc.events[0].videos[1].position = 3; }); wrong(doc => { doc.events[0].videos[0].fileKey = 'f9'; }); wrong(doc => { doc.events[0].videos[0].systemKey = 'Other'; });
  wrong(doc => { doc.files[0].deliveryPath = doc.files[1].deliveryPath; }); wrong(doc => { doc.events.pop(); doc.events[0].videos.pop(); }); wrong(doc => { doc.events[1].videos[0].videoId = doc.events[0].videos[0].videoId; });
});
test('a video is Ready once its whole file is here and right; what a start plays is only that', async t => {
  const f = await place(t), exchange = f.make();
  await f.pass(exchange); assert.deepEqual([exchange.status().code, exchange.lined()], [null, []], 'no list at all is no trouble');
  publish(f.root, listOf({ G1: [{ name: 'Intro', bytes: A, output: 2, atEnd: 'loop', sound: false }, { name: 'Late', bytes: B }, { name: 'Gone', problem: { code: 'MISSING_FILE', detail: 'trashed' } }, { name: 'Copying', problem: { code: 'WAITING', detail: 'copying' } }] }), [{ bytes: A }]);
  await fs.writeFile(path.join(f.root, 'videos', 'files', sha(B) + '.mp4'), B.subarray(0, B.length - 10));
  await f.pass(exchange);
  assert.deepEqual(states(exchange), [['Intro', 2, 'READY', null], ['Late', 1, 'WAITING', 'VIDEO_ARRIVING'], ['Gone', 1, 'FAILED', 'VIDEO_MISSING'], ['Copying', 1, 'WAITING', 'VIDEO_ARRIVING']]);
  assert.deepEqual(exchange.gameVideos(GAME).items[0].video, { seconds: 3, atEnd: 'loop', sound: false });
  const [part, ...rest] = exchange.parts(GAME); assert.equal(rest.length, 0);
  assert.deepEqual([part.output, part.graphic.name, part.graphic.atEnd, part.graphic.sound], [2, 'v-' + sha(A) + '.mp4', 'loop', false]);
  assert.deepEqual(await fs.readFile(part.graphic.file), A);
  // The same length with another byte in it is another file.
  const other = Buffer.from(B); other[other.length - 1] ^= 1; await fs.writeFile(path.join(f.root, 'videos', 'files', sha(B) + '.mp4'), other); await f.pass(exchange);
  assert.equal(states(exchange)[1][2], 'WAITING');
  publish(f.root, listOf({ G1: [{ name: 'Intro', bytes: A, output: 2, atEnd: 'loop', sound: false }, { name: 'Late', bytes: B }] }, { sequence: 2 }), [{ bytes: B }]); await f.pass(exchange);
  assert.deepEqual(states(exchange).map(row => row[2]), ['READY', 'READY']); assert.deepEqual(exchange.lined(), [['2026-2027', 'G1']]);
  // A restart with the exchange folder gone still has both, and reads neither again.
  await fs.rename(f.root, f.root + ' away'); const again = f.make(); await again.load(); assert.deepEqual(states(again).map(row => row[2]), ['READY', 'READY']);
});
test('a video this PC can’t play says why, keeps no file, and is not copied again', async t => {
  const f = await place(t), exchange = f.make(), big = clip('big.mp4');
  publish(f.root, listOf({ G1: [{ name: 'Big', bytes: big }, { name: 'Cut', bytes: clip('cut.mp4') }, { name: 'Fine', bytes: A }] }), [{ bytes: big }, { bytes: clip('cut.mp4') }, { bytes: A }]);
  await f.pass(exchange);
  const expected = [['Big', 1, 'FAILED', 'VIDEO_TOO_LARGE'], ['Cut', 1, 'FAILED', 'VIDEO_DAMAGED'], ['Fine', 1, 'READY', null]]; assert.deepEqual(states(exchange), expected);
  assert.deepEqual((await fs.readdir(f.storeRoot)).sort(), [sha(big) + '.json', sha(clip('cut.mp4')) + '.json', sha(A) + '.json', sha(A) + '.mp4'].sort());
  let copies = 0; const store = createVideosStore({ root: f.storeRoot }), again = f.make({ store: { ...store, put: (...all) => { copies++; return store.put(...all); } } });
  await f.pass(again); assert.deepEqual(states(again), expected); assert.equal(copies, 0);
});
test('a change waits while its game is on, nothing is copied then, and a new game’s videos do not wait', async t => {
  const f = await place(t), exchange = f.make();
  publish(f.root, listOf({ G1: [{ name: 'Intro', bytes: A }] }), [{ bytes: A }]); await f.pass(exchange);
  f.on.game = true; publish(f.root, listOf({ G1: [{ name: 'Outro', bytes: B }], G2: [{ name: 'New', bytes: B }] }, { sequence: 2 }), [{ bytes: B }]); await f.pass(exchange);
  assert.deepEqual(states(exchange), [['Intro', 1, 'READY', null]]); assert.equal(exchange.gameVideos(GAME).code, 'VIDEOS_CHANGE_WAITS');
  assert.deepEqual(exchange.gameVideos('2026-2027/G2').items.map(item => item.code), ['VIDEO_ARRIVING']); assert.equal(exchange.status().ready, 1);
  f.on.game = false; await f.pass(exchange); assert.deepEqual(states(exchange), [['Outro', 1, 'READY', null]]); assert.equal(exchange.gameVideos(GAME).code, null);
  assert.deepEqual((await fs.readdir(f.storeRoot)).filter(name => name.endsWith('.mp4')), [sha(A) + '.mp4', sha(B) + '.mp4'].sort(), 'what no game names any more stays for the season');
  assert.deepEqual(exchange.library().map(row => row.name), ['Outro'], 'the Library has the games’ own');
  publish(f.root, listOf({ G1: [{ name: 'Intro', bytes: A }] }, { sequence: 3 })); await fs.rm(path.join(f.root, 'videos', 'files'), { recursive: true }); await f.pass(exchange);
  assert.deepEqual(states(exchange), [['Intro', 1, 'READY', null]], 'put back on a game: ready at once, with no file to copy');
  const kept = JSON.parse(await fs.readFile(path.join(f.dir, 'game-videos.json'), 'utf8')).kept; assert.deepEqual([kept[sha(A)], kept[sha(B)].name], [{ name: 'Intro', year: '2026-2027' }, 'New']);
});
test('a video stays when its games are over, over a restart and without its record', async t => {
  const f = await place(t), exchange = f.make();
  publish(f.root, listOf({ G1: [{ name: 'Intro', bytes: A }] }), [{ bytes: A }]); await f.pass(exchange); const [part] = exchange.parts(GAME);
  publish(f.root, listOf({}, { sequence: 2 })); await f.pass(exchange); assert.equal((await fs.stat(part.graphic.file)).size, A.length);
  exchange.release(new Set([sha(A)])); await f.pass(exchange); assert.equal((await fs.stat(part.graphic.file)).size, A.length);
  exchange.release(new Set()); await f.pass(exchange); assert.equal((await fs.stat(part.graphic.file)).size, A.length);
  const record = path.join(f.storeRoot, sha(A) + '.json'); await fs.rm(record); await fs.writeFile(path.join(f.storeRoot, sha(B) + '.mp4'), 'cut'); await fs.writeFile(path.join(f.storeRoot, '.new-0123456789abcdef'), 'half');
  const again = f.make(); await f.pass(again); assert.deepEqual((await fs.readdir(f.storeRoot)).sort(), [sha(A) + '.json', sha(A) + '.mp4'].sort(), 'only what is whole stays'); assert.equal(again.video(sha(A)).sha256, sha(A));
  await fs.writeFile(record, ''); const torn = f.make({ binding: { feedId, epoch: epoch + 1 } }); await torn.load(); assert.equal(torn.video(sha(A)).sha256, sha(A), 'a torn record');
  publish(f.root, listOf({}, { epoch: epoch + 1 })); await f.pass(torn); assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.dir, 'game-videos.json'), 'utf8')).kept, { [sha(A)]: { name: 'Intro', year: '2026-2027' } }, 'the feed started over');
});
test('a list that goes back, repeats its number with other contents, is of another feed or broken takes nothing away', async t => {
  const f = await place(t), exchange = f.make(), good = listOf({ G1: [{ name: 'Intro', bytes: A }] }, { sequence: 5 });
  publish(f.root, good, [{ bytes: A }]); await f.pass(exchange);
  for (const [doc, code] of [[listOf({}, { sequence: 4 }), 'VIDEOS_SEQUENCE_REFUSED'], [listOf({}, { sequence: 5 }), 'VIDEOS_SEQUENCE_REFUSED'], [listOf({}, { sequence: 6, epoch: epoch + 1 }), 'VIDEOS_OTHER_FEED'], [{ ...good, more: 1 }, 'VIDEOS_FILE_INVALID'], ['{', 'VIDEOS_CATALOG_UNREADABLE']]) {
    publish(f.root, doc); if (doc === '{') await fs.writeFile(path.join(f.root, 'videos', 'catalog.json'), doc);
    await f.pass(exchange); assert.equal(exchange.status().code, code); assert.deepEqual(states(exchange), [['Intro', 1, 'READY', null]], code);
  }
  const elsewhere = f.make({ installationId: '22222222-2222-4222-8222-222222222222', stateFile: path.join(f.dir, 'other.json'), storeRoot: path.join(f.dir, 'other') });
  publish(f.root, good); await f.pass(elsewhere); assert.deepEqual(elsewhere.lined(), [], 'videos of another playback system are not this PC’s');
});
test('a copy stops when a game begins, a full disk or a Drive that hangs is no lasting failure, and no link is followed', async t => {
  const f = await place(t), relative = 'videos/files/' + sha(A) + '.mp4', item = { from: f.root, relative, sha256: sha(A), type: 'mp4', byteLength: A.length };
  publish(f.root, listOf({ G1: [{ name: 'Intro', bytes: A }] }), [{ bytes: A }]);
  let room = 0; const store = createVideosStore({ root: f.storeRoot, freeSpace: async () => room }), exchange = f.make({ store });
  await f.pass(exchange); assert.deepEqual(states(exchange)[0].slice(2), ['FAILED', 'VIDEO_NO_ROOM']);
  await assert.rejects(createVideosStore({ root: f.storeRoot }).put(item, { active() { throw Object.assign(Error('x'), { code: 'VIDEOS_PAUSED' }); } }), { code: 'VIDEOS_PAUSED' });
  assert.deepEqual(await fs.readdir(f.storeRoot), [], 'nothing half made is left');
  room = 2 ** 40; await f.pass(exchange); assert.equal(states(exchange)[0][2], 'READY');
  if (process.platform !== 'win32') {
    const real = path.join(f.root, relative); await fs.rename(real, path.join(f.dir, 'real')); await fs.symlink(path.join(f.dir, 'real'), real);
    await assert.rejects(createVideosStore({ root: path.join(f.dir, 'fresh') }).put(item), { code: 'VIDEO_SOURCE_UNSAFE' });
    // A pipe that no one writes to hangs as a cloud drive can.
    await fs.rm(real); require('node:child_process').execFileSync('mkfifo', [real]);
    await assert.rejects(createVideosStore({ root: path.join(f.dir, 'fresh'), stallMs: 100 }).put(item), { code: 'VIDEO_SOURCE_STALLED' });
    require('node:fs').closeSync(require('node:fs').openSync(real, 'r+'));
  }
});
test('a kept file that was changed on this PC is noticed and copied again', async t => {
  const f = await place(t); publish(f.root, listOf({ G1: [{ name: 'Intro', bytes: A }] }), [{ bytes: A }]); await f.pass(f.make());
  const file = path.join(f.storeRoot, sha(A) + '.mp4'), wrong = Buffer.from(A); wrong[5000] ^= 1; await fs.writeFile(file, wrong);
  const again = f.make(); await again.load(); assert.equal(states(again)[0][2], 'WAITING'); await f.pass(again); assert.equal(states(again)[0][2], 'READY'); assert.deepEqual(await fs.readFile(file), A);
  await fs.utimes(file, new Date(), new Date(Date.now() - 60000)); const touched = f.make(); await touched.load(); assert.equal(states(touched)[0][2], 'READY', 'the same bytes with another date still count');
});
test('Auto holds on a video, as on a graphic', () => {
  const { videoPart, createVideoMediaHandler } = require('../scripts/lib/videos-media.cjs');
  const { deck } = createVideoMediaHandler({ spec: videoPart({ item: 'v', video: { sha256: 'a'.repeat(64), file: 'x', type: 'mp4', aspect: 1, durationMs: 1000 }, atEnd: 'black', sound: false }) });
  assert.deepEqual(deck.slides.map(slide => slide.hold), [true]);
});
