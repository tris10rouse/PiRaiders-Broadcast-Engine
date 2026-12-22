'use strict';
// The SPX project of a school year and the rundown of each game, which the Engine keeps so he never makes one.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { keepSpxProjects } = require('../scripts/lib/graphics-spx.cjs');
const { createGraphicsStore } = require('../scripts/lib/graphics-store.cjs');
const { pack, lineupOf } = require('./fixtures/graphics-packages.cjs');
const BYTES = pack();

async function setUp(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders spx '))); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const graphic = await createGraphicsStore({ root: path.join(dir, 'graphics') }).put(crypto.createHash('sha256').update(BYTES).digest('hex'), BYTES, { active() {} });
  const folder = path.join(dir, 'DATAROOT'), item = lineupOf([{ bytes: BYTES, typed: { title: 'SENT' } }]).items[0], project = path.join(folder, 'PiRaiders 2026-2027');
  const game = (id, more = {}) => ({ game: id, year: '2026-2027', date: '2026-10-23', name: 'Synthetic: home/away?', rows: [{ id: 'gfx-1', name: 'Matchup', graphic, item }], ...more });
  const read = async name => JSON.parse(await fs.readFile(path.join(project, name), 'utf8')), names = async () => (await fs.readdir(path.join(project, 'data'))).sort();
  return { graphic, folder, project, game, read, names, keep: games => keepSpxProjects({ folder, games }) };
}

test('one project for the school year and one rundown for each game, as SPX reads them, with what was sent', async t => {
  const f = await setUp(t); await f.keep([f.game('game-1'), f.game('game-2')]);
  assert.deepEqual(await f.names(), ['2026-10-23 Synthetic home away 2.json', '2026-10-23 Synthetic home away.json']);
  const rundown = await f.read('data/2026-10-23 Synthetic home away.json'), [item] = rundown.templates, profile = await f.read('profile.json');
  assert.deepEqual([rundown.project, rundown.rundown, profile.templates.length], ['PiRaiders 2026-2027', '2026-10-23 Synthetic home away', 1]);
  assert.match(item.itemID, /^\d+$/); assert.equal(item.onair, 'false'); assert.equal(item.ografProps.graphicPath, '/piraiders-graphics/' + f.graphic.sha256 + '/' + f.graphic.main);
  const fields = Object.fromEntries(item.DataFields.map(field => [field.field, [field.ftype, field.value]]));
  assert.deepEqual([fields.title, fields.homeColor, fields.note[0], fields.seconds, fields.look[0], fields.homeName[1]], [['textfield', 'SENT'], ['color', fields.homeColor[1]], 'textarea', ['number', '8'], 'dropdown', 'Synthetic High']);
});
test('a rundown is written again only when its graphics changed, goes with its game, and what he made himself stays', async t => {
  const f = await setUp(t), name = 'data/2026-10-23 Synthetic home away.json'; await f.keep([f.game('game-1')]);
  const changed = { ...await f.read(name), note: 'by hand' }; await fs.writeFile(path.join(f.project, name), JSON.stringify(changed)); await fs.writeFile(path.join(f.project, 'data', 'His own.json'), '{"templates":[]}');
  await f.keep([f.game('game-1')]); assert.equal((await f.read(name)).note, 'by hand', 'nothing changed, nothing written');
  await f.keep([f.game('game-1', { rows: [{ ...f.game('game-1').rows[0], name: 'New name' }] })]); assert.deepEqual([(await f.read(name)).note, (await f.read(name)).templates[0].description], [undefined, 'New name']);
  await f.keep([]); assert.deepEqual(await f.names(), ['His own.json']); assert.deepEqual((await f.read('profile.json')).templates, []);
});
test('a project of the same name that he made is never touched', async t => {
  const f = await setUp(t); await fs.mkdir(path.join(f.project, 'data'), { recursive: true }); await fs.writeFile(path.join(f.project, 'profile.json'), '{"templates":[]}');
  await f.keep([f.game('game-1')]); assert.deepEqual([await f.names(), await f.read('profile.json')], [[], { templates: [] }]);
});
test('a project this PC could not finish is finished by the next pass', async t => {
  const f = await setUp(t); let asked = 0; await keepSpxProjects({ folder: f.folder, games: [f.game('game-1'), f.game('game-2')], stopped: () => asked++ > 0 });
  assert.equal((await f.names()).length, 1); await f.keep([f.game('game-1'), f.game('game-2')]); assert.equal((await f.names()).length, 2); assert.equal((await f.read('profile.json')).templates.length, 1);
  await fs.rm(f.project, { recursive: true }); await fs.mkdir(f.project, { recursive: true }); await f.keep([f.game('game-1')]); assert.equal((await f.names()).length, 1);
});
