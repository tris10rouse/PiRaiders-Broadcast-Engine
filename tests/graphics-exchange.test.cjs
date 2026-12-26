'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createGraphicsExchange } = require('../scripts/lib/graphics-exchange.cjs');
const { pack, manifest, withFields, sha, publish, lineupOf, fixtureLineup, fixture2, fixtureLineup2 } = require('./fixtures/graphics-packages.cjs');
const ME = '11111111-1111-4111-8111-111111111111', OTHER = '22222222-2222-4222-8222-222222222222', GAME = '2026-2027/EV-1';
const MINE = [{ systemKey: 'BD-9', displayName: 'Synthetic Engine', installationIds: [ME] }], NOW = 1000;
const { feedId, epoch } = fixtureLineup('valid'), FIRST = pack();

async function place(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders lineups '))), root = path.join(dir, 'exchange'), on = { game: false, any: false };
  await fs.mkdir(root); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const make = (more = {}) => createGraphicsExchange({ root, storeRoot: path.join(dir, 'cache', 'graphics'), stateFile: path.join(dir, 'game-graphics.json'), typedFile: path.join(dir, 'typed.json'), binding: { feedId, epoch }, installationId: ME, gameId: tuple => tuple.join('/'), ...more });
  const pass = (exchange, more) => exchange.refresh({ stopped: () => false, heldGame: () => on.game, anyGameOn: () => on.any || on.game, ...more });
  return { dir, root, on, make, pass };
}
const states = exchange => exchange.gameGraphics(GAME).items.map(item => [item.name, item.output, item.state, item.code]);

test('a lineup is Ready only once its whole package is here and right, and keeps its order', async t => {
  const f = await place(t), exchange = f.make(), second = pack({ manifest: manifest({ id: 'synthetic-second', name: 'Second' }) });
  const doc = lineupOf([{ bytes: FIRST, output: 2 }, { bytes: second, id: 'synthetic-second', name: 'Second' }]);
  publish(f.root, { lineups: [doc], systems: MINE, packages: [FIRST] });
  await f.pass(exchange);
  assert.deepEqual(states(exchange), [['Matchup', 2, 'READY', null], ['Second', 1, 'WAITING', 'GRAPHIC_ARRIVING']]);
  assert.deepEqual(exchange.parts(GAME).map(item => item.output), [2], 'only what is ready is played');
  const file = path.join(f.root, 'graphics', 'packages', sha(second) + '.ograf.zip');
  await fs.writeFile(file, second.subarray(0, second.length - 100)); await f.pass(exchange);
  assert.equal(states(exchange)[1][2], 'WAITING', 'half a file is a wait');
  await fs.writeFile(file, second); await f.pass(exchange);
  assert.deepEqual(states(exchange).map(row => row[2]), ['READY', 'READY']);
  assert.deepEqual(exchange.parts(GAME).map(item => item.graphic.data.homeName), ['Synthetic High', 'Synthetic High']);
  assert.equal(exchange.parts(GAME)[0].graphic.data.logoFolder, '/piraiders-logos/');
});
test('for a rehearsal: the schools are named as the lineups name them', async t => {
  const f = await place(t), exchange = f.make(), doc = lineupOf([{ bytes: FIRST }]), { homeName, homeLogo, awayName, awayLogo } = doc.items[0].fields;
  publish(f.root, { lineups: [doc], systems: MINE, packages: [FIRST] }); await f.pass(exchange);
  assert.deepEqual([...exchange.schools()].map(([code, school]) => [code, school.name]), [[homeLogo, homeName], [awayLogo, awayName]]);
});
test('a broken package, a field the contract does not list and a problem the Scheduler found are named, never played', async t => {
  const f = await place(t), exchange = f.make();
  const broken = pack({ sums: sums => { sums.files[0].sha256 = '0'.repeat(64); } }), button = pack({ manifest: { ...withFields({ press: { type: 'string', v_spx: { ftype: 'button' } } }), id: 'synthetic-button' } });
  const doc = lineupOf([{ bytes: broken }, { bytes: button, id: 'synthetic-button' }, { bytes: FIRST, id: 'synthetic-third' }], { edit(value) {
    value.items.push({ ...value.items[0], position: 4, itemKey: 'G-9', packageKey: null, graphicId: null, graphicVersion: null, displayName: 'Lost', needs: [], fields: {}, typed: {}, problem: { code: 'MISSING_FILE', detail: 'trashed' } }); value.lineupState = 'incomplete';
  } });
  publish(f.root, { lineups: [doc], systems: MINE, packages: [broken, button, FIRST] }); await f.pass(exchange);
  assert.deepEqual(states(exchange).map(row => row.slice(2)), [['FAILED', 'GRAPHIC_REFUSED'], ['FAILED', 'GRAPHIC_FIELD_UNKNOWN'], ['FAILED', 'GRAPHIC_REFUSED'], ['FAILED', 'GRAPHIC_MISSING']]);
  assert.deepEqual(exchange.parts(GAME), []);
});
test('only this PC’s own lineups are kept, and a lineup with a field the contract does not list is refused whole', async t => {
  const f = await place(t), exchange = f.make(), doc = lineupOf([{ bytes: FIRST }]);
  publish(f.root, { lineups: [doc], systems: [{ ...MINE[0], installationIds: [OTHER] }], packages: [FIRST] }); await f.pass(exchange);
  assert.deepEqual(states(exchange), []);
  publish(f.root, { lineups: [doc], systems: MINE, sequence: 2 }); await f.pass(exchange); assert.equal(states(exchange).length, 1);
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST, fields: { studentName: 'SAMPLE' } }], { sequence: 2 })], systems: MINE, sequence: 3 }); await f.pass(exchange);
  assert.equal(states(exchange).length, 1, 'what was accepted before stays');
  assert.equal(exchange.gameGraphics(GAME).code, 'GRAPHICS_FILE_INVALID');
  assert.equal(JSON.stringify(exchange.gameGraphics(GAME)).includes('studentName'), false);
});
test('a change waits while its game is on, and no package is unpacked while any game is on', async t => {
  const f = await place(t), exchange = f.make(), second = pack({ manifest: manifest({ id: 'synthetic-second', name: 'Second' }) });
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST }])], systems: MINE, packages: [FIRST, second] }); await f.pass(exchange);
  f.on.game = true;
  publish(f.root, { lineups: [lineupOf([{ bytes: second, id: 'synthetic-second', name: 'Second' }], { sequence: 2 })], systems: MINE, sequence: 2 }); await f.pass(exchange);
  assert.deepEqual(states(exchange), [['Matchup', 1, 'READY', null]]); assert.equal(exchange.gameGraphics(GAME).code, 'GRAPHICS_CHANGE_WAITS');
  publish(f.root, { lineups: [], systems: MINE, sequence: 3 }); await f.pass(exchange); assert.equal(states(exchange).length, 1, 'taken away: it waits too');
  publish(f.root, { lineups: [lineupOf([{ bytes: second, id: 'synthetic-second', name: 'Second' }], { sequence: 2 })], systems: MINE, sequence: 4 });
  f.on.game = false; f.on.any = true; await f.pass(exchange); assert.deepEqual(states(exchange), [['Second', 1, 'WAITING', 'GRAPHIC_ARRIVING']]);
  f.on.any = false; await f.pass(exchange); assert.deepEqual(states(exchange), [['Second', 1, 'READY', null]]); assert.equal(exchange.gameGraphics(GAME).code, null);
});
test('a number that goes back is never followed, a missing file takes nothing away, and a restart knows it all', async t => {
  const f = await place(t), exchange = f.make();
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST, typed: { title: 'NEW' } }], { sequence: 5 })], systems: MINE, sequence: 5, packages: [FIRST] }); await f.pass(exchange);
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST, typed: { title: 'OLD' } }], { sequence: 4 })], systems: MINE, sequence: 6 }); await f.pass(exchange);
  assert.equal(exchange.parts(GAME)[0].graphic.data.title, 'NEW'); assert.equal(exchange.gameGraphics(GAME).code, 'GRAPHICS_SEQUENCE_REFUSED');
  publish(f.root, { lineups: [], systems: MINE, sequence: 5 }); await f.pass(exchange); assert.equal(states(exchange).length, 1); assert.equal(exchange.status().code, 'GRAPHICS_SEQUENCE_REFUSED');
  await fs.rm(path.join(f.root, 'graphics'), { recursive: true }); await f.pass(exchange); assert.equal(exchange.status().code, null);
  const again = f.make(); await again.load(); assert.deepEqual(states(again), [['Matchup', 1, 'READY', null]]); assert.equal(again.parts(GAME)[0].graphic.data.title, 'NEW');
});
test('what he types stays on this PC for that game, wins over a newer lineup, and goes when the game is over', async t => {
  const f = await place(t), exchange = f.make(), people = pack({ manifest: withFields({ playerName: { type: 'string', title: 'Player' } }) });
  publish(f.root, { lineups: [lineupOf([{ bytes: people, typed: { title: 'SENT' } }])], systems: MINE, packages: [people] }); await f.pass(exchange);
  const [item] = exchange.gameGraphics(GAME).items, field = name => exchange.gameGraphics(GAME).items[0].fields.find(value => value.name === name);
  assert.deepEqual([field('playerName').value, field('playerName').private, field('title').value], ['', true, 'SENT']);
  const data = await exchange.setTyped(GAME, item.id, { title: 'TYPED', playerName: 'A SAMPLE' }, 2000);
  assert.deepEqual([data.title, data.playerName, data.homeName], ['TYPED', 'A SAMPLE', 'Synthetic High']);
  await assert.rejects(exchange.setTyped(GAME, item.id, { title: '<b>' }, 2000), { code: 'GRAPHIC_TEXT_REFUSED' });
  await assert.rejects(exchange.setTyped(GAME, item.id, { logoFolder: '/x/' }, 2000), { code: 'GRAPHIC_FIELD_UNKNOWN' });
  publish(f.root, { lineups: [lineupOf([{ bytes: people, typed: { title: 'NEWER', note: 'NEW NOTE' } }], { sequence: 2 })], systems: MINE, sequence: 2 }); await f.pass(exchange);
  assert.deepEqual([field('title').value, field('title').sent, field('note').value], ['TYPED', 'NEWER', 'NEW NOTE']);
  assert.equal((await fs.readFile(path.join(f.dir, 'game-graphics.json'), 'utf8')).includes('A SAMPLE'), false, 'kept apart from everything else');
  await exchange.setTyped(GAME, item.id, { title: 'NEWER' }, 2000); assert.equal(field('title').value, 'NEWER');
  const again = f.make(); await again.load(); assert.equal(again.parts(GAME)[0].graphic.data.playerName, 'A SAMPLE');
  await again.forget({ nowMs: 2001, endOf: () => 3000 }); assert.equal(again.parts(GAME)[0].graphic.data.playerName, 'A SAMPLE', 'the game ends later now');
  const late = f.make(); await late.forget({ nowMs: 2001 }); assert.equal(late.parts(GAME)[0].graphic.data.playerName, 'A SAMPLE', 'the later end is kept too');
  await again.forget({ nowMs: 3001, endOf: () => 3000 }); assert.equal(again.parts(GAME)[0].graphic.data.playerName, ''); assert.equal((await fs.readFile(path.join(f.dir, 'typed.json'), 'utf8')).includes('A SAMPLE'), false);
});
test('version 2: the table plays; without one the graphic waits, the rest plays, and a table typed here makes it ready', async t => {
  const f = await place(t), exchange = f.make(), bytes = fixture2('standings.ograf.zip'), ids = { bytes, id: 'synthetic-standings', name: 'Standings', needs: ['schools', 'standings'] };
  const two = (fields, sequence) => lineupOf([{ ...ids, fields }, { bytes: FIRST }], { sequence, edit(doc) { doc.contractVersion = 'piraiders-graphics-lineup/2'; } });
  const table = fixtureLineup2('standings').items[0].fields, none = fixtureLineup2('no-table').items[0].fields;
  publish(f.root, { lineups: [two(none, 1)], systems: MINE, packages: [bytes, FIRST] }); await f.pass(exchange);
  assert.deepEqual(states(exchange), [['Standings', 1, 'WAITING', 'GRAPHIC_NO_STANDINGS'], ['Matchup', 1, 'READY', null]]);
  assert.deepEqual([exchange.parts(GAME).length, exchange.games()[0].rows.length], [1, 1]);
  const [item] = exchange.gameGraphics(GAME).items; assert.equal(item.fields.find(field => field.name === 'standings').value, '');
  await exchange.setTyped(GAME, item.id, { standings: '1|SYN|Synthetic High|1-0|||' }, 2000);
  assert.equal(states(exchange)[0][2], 'READY'); assert.equal(exchange.parts(GAME)[0].graphic.data.standings, '1|SYN|Synthetic High|1-0|||'); assert.equal(exchange.games()[0].rows.length, 1, 'SPX has only what was sent');
  assert.ok(exchange.logoCodes(GAME).includes('SYN'), 'a school typed here is looked for too');
  for (const standings of ['', ' ']) await assert.rejects(exchange.setTyped(GAME, item.id, { standings }, 2000), { code: 'GRAPHIC_NEEDS_STANDINGS' });
  const other = f.make({ typedFile: path.join(f.dir, 'other.json') }); await other.load(); await other.setTyped(GAME, item.id, { note: 'kept' }, 2000); assert.equal(states(other)[0][3], 'GRAPHIC_NO_STANDINGS', 'other words are kept while it waits');
  publish(f.root, { lineups: [two(table, 2)], systems: MINE, sequence: 2 }); await f.pass(exchange);
  await exchange.setTyped(GAME, item.id, { standings: table.standings }, 2000);
  assert.equal(states(exchange)[0][2], 'READY'); assert.equal(exchange.parts(GAME)[0].graphic.data.standings, table.standings); assert.ok(exchange.logoCodes(GAME).includes('EXA')); assert.equal(exchange.games()[0].rows.length, 2);
  const built = exchange.parts(GAME).map(part => part.graphic); assert.deepEqual(built.map(part => part.table()), [true, false]);
  publish(f.root, { lineups: [lineupOf([{ ...ids, fields: undefined, bytes: FIRST, id: 'synthetic-matchup', needs: undefined, key: 'G-1' }, { ...ids, fields: none, key: 'G-2' }], { sequence: 3, edit(doc) { doc.contractVersion = 'piraiders-graphics-lineup/2'; } })], systems: MINE, sequence: 3 }); await f.pass(exchange);
  assert.deepEqual(built.map(part => part.table()), [true, false], 'a game already built keeps its own graphic’s need when another takes its place');
  publish(f.root, { lineups: [two(table, 4)], systems: MINE, sequence: 4 }); await f.pass(exchange);
  const again = f.make(); await again.load(); assert.equal(again.parts(GAME)[0].graphic.data.standings, table.standings, 'a start without the folder has it');
});
test('a package stays when no lineup names it any more, also over a new start and without the folder', async t => {
  const f = await place(t), exchange = f.make(), second = pack({ manifest: manifest({ id: 'synthetic-second' }) }), folder = bytes => fs.stat(path.join(f.dir, 'cache', 'graphics', sha(bytes))).then(() => true, () => false);
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST }, { bytes: second, id: 'synthetic-second' }])], systems: MINE, packages: [FIRST, second] }); await f.pass(exchange);
  assert.equal(exchange.library().length, 2); assert.equal((await exchange.picture(sha(FIRST))).name, 'preview.png');
  publish(f.root, { lineups: [], systems: MINE, sequence: 2 }); await f.pass(exchange);
  assert.deepEqual([await folder(FIRST), await folder(second), exchange.library().map(value => value.games.size)], [true, true, [0, 0]]);
  const again = f.make(); await again.load(); await fs.rm(path.join(f.root, 'graphics', 'packages'), { recursive: true });
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST }], { sequence: 2 })], systems: MINE, sequence: 3 }); await f.pass(again); assert.equal(again.parts(GAME).length, 1, 'it plays again without another copy');
});
test('another package coming in takes nothing away, and a pass clears what was left half made', async t => {
  const f = await place(t), exchange = f.make(), second = pack({ manifest: manifest({ id: 'synthetic-second' }) }), half = path.join(f.dir, 'cache', 'graphics', '.new-old');
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST }])], systems: MINE, packages: [FIRST, second] }); await f.pass(exchange); await fs.mkdir(half);
  publish(f.root, { lineups: [lineupOf([{ bytes: second, id: 'synthetic-second' }], { sequence: 2 })], systems: MINE, sequence: 2 }); await f.pass(exchange);
  assert.equal(exchange.library().length, 2); await assert.rejects(fs.stat(half), { code: 'ENOENT' });
});
for (const held of ['the folder', 'one file in it']) test('a package that gave way while ' + held + ' was in use goes at a later pass, also after a new start', async t => {
  const f = await place(t), exchange = f.make(), other = pack({ files: { 'art/mark.svg': '<svg/>' } }), root = path.join(f.dir, 'cache', 'graphics'), real = { rename: fs.rename, rm: fs.rm }, busy = () => Object.assign(Error('busy'), { code: 'EBUSY' });
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST }])], systems: MINE, packages: [FIRST, other] }); await f.pass(exchange); t.after(() => Object.assign(fs, real));
  if (held === 'the folder') fs.rename = async (from, to) => { if (from === path.join(root, sha(FIRST))) throw busy(); return real.rename(from, to); };
  else fs.rm = async (target, options) => { if (!path.basename(target).startsWith('.new-')) return real.rm(target, options); await real.rm(path.join(target, 'graphic.json'), { force: true }); throw busy(); };
  publish(f.root, { lineups: [lineupOf([{ bytes: other }], { sequence: 2 })], systems: MINE, sequence: 2 }); await f.pass(exchange);
  assert.deepEqual(states(exchange).map(row => row[2]), ['READY']); assert.equal((await fs.readdir(root)).length, 2); Object.assign(fs, real);
  const again = f.make(); await f.pass(again); assert.equal(again.library().length, 1); assert.deepEqual(await fs.readdir(root), [sha(other)]);
});
test('a package a game was prepared with never gives way to another of its name and version', async t => {
  const f = await place(t), exchange = f.make(), other = pack({ files: { 'art/mark.svg': '<svg/>' } });
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST }])], systems: MINE, packages: [FIRST, other] }); await f.pass(exchange); assert.equal(exchange.parts(GAME).length, 1);
  publish(f.root, { lineups: [lineupOf([{ bytes: other }], { sequence: 2 })], systems: MINE, sequence: 2 }); await f.pass(exchange);
  assert.deepEqual(states(exchange).map(row => row[3]), ['GRAPHIC_SAME_VERSION']); assert.ok(exchange.graphic(sha(FIRST)));
  exchange.release(new Set()); await f.pass(exchange);
  assert.deepEqual([states(exchange).map(row => row[2]), exchange.graphic(sha(FIRST)), exchange.library().length], [['READY'], null, 1]);
});
test('an Update never waits for the exchange folder, and what could not be saved is saved by the next pass', async t => {
  const f = await place(t), exchange = f.make(), state = path.join(f.dir, 'game-graphics.json'); await exchange.load();
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST }])], systems: MINE, packages: [FIRST] });
  await fs.mkdir(state); await f.pass(exchange); assert.equal(exchange.status().code, 'GRAPHICS_NOT_SAVED');
  await fs.rmdir(state); await f.pass(exchange); assert.equal(exchange.status().code, null); assert.equal(JSON.parse(await fs.readFile(state, 'utf8')).schemaVersion, 1);
  const real = fs.lstat; let go; t.after(() => { fs.lstat = real; }); fs.lstat = (...args) => (String(args[0]).endsWith('catalog.json') ? new Promise(resolve => { go = resolve; }).then(() => real(...args)) : real(...args));
  const hanging = f.pass(exchange); while (!go) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await exchange.setTyped(GAME, exchange.gameGraphics(GAME).items[0].id, { title: 'LIVE' }, 2000)).title, 'LIVE'); go(); await hanging;
});
test('a lineup accepted by a pass that was cut short is saved by the next one', async t => {
  const f = await place(t), exchange = f.make(), current = path.join(f.root, 'graphics', 'lineups', lineupOf([{ bytes: FIRST }]).lineupId, 'current.json');
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST }])], systems: MINE, packages: [FIRST] }); const bytes = await fs.readFile(current); await fs.rm(current); await f.pass(exchange);
  await fs.writeFile(current, bytes); await f.pass(exchange, { stopped: () => states(exchange).length > 0 }); await f.pass(exchange); assert.deepEqual(states(exchange).map(row => row[2]), ['READY']);
  const again = f.make(); await again.load(); assert.deepEqual(states(again).length, 1);
});
test('two packages of one name and version: the later one is refused until the first is gone', async t => {
  const f = await place(t), exchange = f.make(), other = pack({ files: { 'art/mark.svg': '<svg/>' } });
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST }])], systems: MINE, packages: [FIRST, other] }); await f.pass(exchange);
  publish(f.root, { lineups: [lineupOf([{ bytes: FIRST }, { bytes: other, id: 'synthetic-matchup-b' }], { sequence: 2 })], systems: MINE, sequence: 2 }); await f.pass(exchange);
  assert.deepEqual(states(exchange).map(row => row[3]), [null, 'GRAPHIC_SAME_VERSION']);
  publish(f.root, { lineups: [lineupOf([{ bytes: other }], { sequence: 3 })], systems: MINE, sequence: 3 }); await f.pass(exchange);
  assert.deepEqual(states(exchange).map(row => row[2]), ['READY']);
});
test('a catalog, pointer or lineup that does not belong together is refused', async t => {
  const f = await place(t), exchange = f.make(), good = lineupOf([{ bytes: FIRST }]), at = (...parts) => path.join(f.root, 'graphics', ...parts);
  const change = async (file, edit) => { const doc = JSON.parse(await fs.readFile(file, 'utf8')); edit(doc); await fs.writeFile(file, JSON.stringify(doc)); };
  publish(f.root, { lineups: [good], systems: MINE, packages: [FIRST] }); await change(at('catalog.json'), doc => { doc.epoch++; }); await f.pass(exchange);
  assert.deepEqual([states(exchange), exchange.status().code], [[], 'GRAPHICS_OTHER_FEED']);
  publish(f.root, { lineups: [good], systems: MINE, sequence: 2 }); await change(at('lineups', good.lineupId, 'current.json'), doc => { doc.playbackFingerprint = 'a'.repeat(64); }); await f.pass(exchange); assert.deepEqual(states(exchange), []);
  publish(f.root, { lineups: [good], systems: MINE, sequence: 3 }); await change(at('lineups', good.lineupId, 'generations', good.generation, 'lineup.json'), doc => { doc.items[0].output = 3; }); await f.pass(exchange); assert.deepEqual(states(exchange), []);
  publish(f.root, { lineups: [good], systems: MINE, sequence: 4 }); await f.pass(exchange); assert.equal(states(exchange).length, 1);
});
