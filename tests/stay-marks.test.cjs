'use strict';
// The files marked to stay, read from a synthetic exchange folder. What is missing or broken never takes a mark away.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { createStayMarks } = require('../scripts/lib/stay-marks.cjs');
const A = 'a'.repeat(32), B = 'b'.repeat(32), C = 'c'.repeat(32);

async function setUp(t) {
  const top = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders stay '))); t.after(() => fs.rm(top, { recursive: true, force: true }));
  const toEngine = path.join(top, 'To Engine'), stateFile = path.join(top, 'own', 'stay-marks.json'), folder = board => path.join(top, 'To Boards', board); await fs.mkdir(toEngine);
  const open = (boards, more) => { const marks = createStayMarks({ toEngine, boards, stateFile, ...more }); return async () => { const got = await marks.marks(); return got && [...got].sort(); }; };
  return { top, toEngine, stateFile, folder, open,
    list: async board => { await fs.mkdir(folder(board), { recursive: true }); await fs.writeFile(path.join(folder(board), 'list.json'), '{}'); },
    stay: (board, staySequence, md5s, text) => fs.writeFile(path.join(folder(board), 'stay.json'), text ?? JSON.stringify({ contractVersion: 'piraiders-stay/1', boardKey: board, staySequence, files: md5s.map(md5 => ({ md5 })) })) };
}

test('no list or no stay.json beside one means nothing is marked; every list there counts for a PC that has none of its own', async t => {
  const f = await setUp(t), all = f.open(null);
  assert.deepEqual(await all(), [], 'the Scheduler writes no lists yet');
  await f.list('BD0001'); await f.list('BD0002'); assert.deepEqual(await all(), []);
  await f.stay('BD0001', 5, [A]); await f.stay('BD0002', 5, [A, B]);
  assert.deepEqual(await all(), [A, B]); assert.deepEqual(await f.open(['BD0001'])(), [A]);
});
test('a file that is gone, broken, for another list or older takes no mark away, also after a restart; a newer one does', async t => {
  const f = await setUp(t), read = f.open(['BD0001']); await f.list('BD0001'); await f.stay('BD0001', 5, [A, B]); assert.deepEqual(await read(), [A, B]);
  const file = path.join(f.folder('BD0001'), 'stay.json');
  for (const change of [() => fs.rm(file), () => f.stay('BD0001', 0, [], '{'), () => f.stay('BD0001', 4, [C]), () => fs.rm(path.join(f.top, 'To Boards'), { recursive: true })]) { await change(); assert.deepEqual(await f.open(['BD0001'])(), [A, B]); }
  assert.deepEqual(await f.open(null)(), [A, B]);
  await f.list('BD0001'); await f.stay('BD0001', 6, [B]); assert.deepEqual(await read(), [B]);
});
test('marks that can’t be known are never read as none', async t => {
  const f = await setUp(t); assert.equal(await f.open(['BD0001'])(), null, 'its own list is not here');
  await f.list('BD0001'); await f.stay('BD0001', 1, [], 'not json'); assert.equal(await f.open(['BD0001'])(), null, 'one is there that was never read');
  await fs.rm(path.join(f.folder('BD0001'), 'stay.json')); await fs.mkdir(path.dirname(f.stateFile)); await fs.writeFile(f.stateFile, '{"schema');
  assert.equal(await f.open(['BD0001'])(), null, 'there were marks, and this PC’s copy of them is damaged');
  await f.stay('BD0001', 9, [C]); assert.deepEqual(await f.open(['BD0001'])(), [C]); await fs.rm(path.join(f.folder('BD0001'), 'stay.json')); assert.deepEqual(await f.open(['BD0001'])(), [C], 'and is whole again');
  await fs.rm(f.stateFile); assert.equal(await f.open(null, { readdir: () => new Promise(() => {}), lookMs: 20 })(), null, 'Drive does not answer');
  assert.equal(await createStayMarks({ toEngine: path.join(f.top, 'elsewhere'), stateFile: f.stateFile }).marks(), null);
  await fs.rm(f.toEngine, { recursive: true }); assert.equal(await f.open(null)(), null, 'the exchange folder is away');
});

test('marks of a list that is gone hold beside another list, until a newer file says otherwise', async t => {
  const f = await setUp(t), all = f.open(null); await f.list('BD0001'); await f.list('BD0002'); await f.stay('BD0001', 5, [A]); assert.deepEqual(await all(), [A]);
  await fs.rm(f.folder('BD0001'), { recursive: true }); assert.deepEqual(await all(), [A]); assert.deepEqual(await f.open(null)(), [A]);
  await f.stay('BD0002', 6, [B]); assert.deepEqual(await all(), [B]); assert.deepEqual(await f.open(null)(), [B]);
  await fs.mkdir(f.folder('BD0003')); assert.equal(await all(), null, 'a folder that is still arriving says nothing');
});
test('marks that could not be saved count all the same', async t => {
  const f = await setUp(t); await fs.writeFile(path.dirname(f.stateFile), 'in the way'); await f.list('BD0001'); await f.stay('BD0001', 5, [A]);
  const read = f.open(['BD0001']); assert.deepEqual(await read(), [A]); await fs.rm(path.join(f.folder('BD0001'), 'stay.json')); assert.deepEqual(await read(), [A]);
  await fs.rm(path.dirname(f.stateFile)); await read(); assert.deepEqual(await f.open(['BD0001'])(), [A], 'and are saved once that works');
});
