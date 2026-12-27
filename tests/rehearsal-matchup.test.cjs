'use strict';
// A rehearsal's matchups on their own: which graphics it keeps, what it tells them, and that a game's own are never held.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { byVersion, createRehearsalMatchup, joinSchools } = require('../scripts/lib/rehearsal-matchup.cjs');
const { createGraphicsStore } = require('../scripts/lib/graphics-store.cjs');
const { pack, manifest, withFields, sha } = require('./fixtures/graphics-packages.cjs');
const school = (code, name, more = {}) => ({ code, name, primary: null, secondary: null, logo: false, ...more });
const named = (id, more = {}) => pack({ manifest: manifest({ id, name: id, ...more }) });
const changed = () => pack({ manifest: withFields({ extra: { type: 'string', title: 'Extra', default: '' } }) });

async function place(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders matchup ')); t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const on = { busy: false, here: [], schools: [school('AAA', 'Synthetic Hawks'), school('BBB', 'Synthetic Owls', { logo: true, primary: '#AA0000', secondary: '#00AA00' }), school('CCC', 'Synthetic Bears', { logo: true })] };
  const game = createGraphicsStore({ root: path.join(dir, 'game') }), root = path.join(dir, 'rehearsal');
  const make = () => createRehearsalMatchup({ root, busy: () => on.busy, source: () => ({ schools: async () => on.schools, graphicsHere: async () => on.here }) });
  const bring = async bytes => { const graphic = await game.put(sha(bytes), bytes); on.here = [...on.here, graphic]; return graphic; };
  const kept = async () => (await fs.readdir(root).catch(() => [])).filter(name => !name.startsWith('.')).sort();
  const age = (folder, minutes) => { const at = new Date(Date.now() - minutes * 60000); return fs.utimes(path.join(folder, 'graphic.json'), at, at); };
  return { dir, root, on, game, make, bring, kept, age };
}

test('what a game brought is copied, survives the game and a restart, and is played from the copy only', async t => {
  const f = await place(t), matchup = f.make(), bytes = pack(), graphic = await f.bring(bytes);
  await matchup.keep(); assert.deepEqual(await f.kept(), [sha(bytes)]);
  const [part] = await matchup.parts(); assert.ok(part.graphic.files.every(file => path.resolve(file.path ?? '', '') !== graphic.folder)); assert.equal(JSON.stringify(part).includes(JSON.stringify(path.join(f.dir, 'game')).slice(1, -1)), false, 'nothing of the game’s folder is held');
  // The game is over: its own copy goes.
  await f.game.prune(new Set()); f.on.here = [];
  assert.deepEqual([(await matchup.state()).graphics, (await f.make().state()).graphics], [1, 1]);
  assert.ok((await f.make().picture(sha(bytes))).bytes.length > 0);
});
test('while an output is in use nothing is copied or added, and it is tried again after', async t => {
  const f = await place(t), matchup = f.make(), bytes = pack(); await f.bring(bytes); f.on.busy = true;
  await matchup.keep(); assert.deepEqual(await f.kept(), []); await assert.rejects(matchup.add(bytes), { code: 'OUTPUTS_IN_USE' });
  f.on.busy = false; await matchup.keep(); assert.deepEqual(await f.kept(), [sha(bytes)]);
  // Its use begins half way: the copy is given up, and nothing half made stays.
  const other = named('synthetic-other'); await f.bring(other); let asked = 0; const half = createRehearsalMatchup({ root: f.root, busy: () => ++asked > 4, source: () => ({ schools: async () => f.on.schools, graphicsHere: async () => f.on.here }) });
  await half.keep(); assert.deepEqual(await fs.readdir(f.root), [sha(bytes)]); assert.ok(asked > 4);
});
test('of one name and version the newest wins: a corrected one from a game, or his own', async t => {
  const f = await place(t), matchup = f.make(), first = pack(), second = changed(), graphic = await f.bring(first);
  await f.age(path.join(graphic.folder, '..'), 30); await matchup.keep(); assert.deepEqual(await f.kept(), [sha(first)]);
  await matchup.add(second); await matchup.keep(); assert.deepEqual(await f.kept(), [sha(second)], 'his own is newer, and stays');
  // The game's is corrected after that.
  await f.age(path.join(f.root, sha(second)), 10); await f.game.prune(new Set()); f.on.here = []; await f.bring(first); await matchup.keep(); assert.deepEqual(await f.kept(), [sha(first)]);
});
test('only the newest version of a graphic is shown, and the older ones stay on the PC', async t => {
  const f = await place(t), matchup = f.make(), of = version => named('synthetic-rivalry', { version }), shown = async () => (await matchup.parts()).map(part => part.id), idOf = bytes => 'rehearsal-graphic-' + sha(bytes).slice(0, 40);
  const [old, next, last, other] = [of('1.9.0'), of('1.10.0-beta'), of('1.10.0'), named('synthetic-other', { version: '1.0.0' })];
  await f.bring(next); await f.bring(old); await f.bring(other); await matchup.keep(); assert.deepEqual((await shown()).sort(), [idOf(next), idOf(other)].sort());
  await f.bring(last); await matchup.keep(); assert.deepEqual((await shown()).sort(), [idOf(last), idOf(other)].sort());
  assert.equal((await matchup.state()).graphics, 2); assert.equal((await matchup.lineup()).length, 2); assert.equal((await matchup.choose('AAA', 'BBB')).length, 2);
  assert.deepEqual(await f.kept(), [old, next, last, other].map(sha).sort(), 'no file is taken away');
  // An older one added by hand says which one is shown.
  assert.deepEqual(await matchup.add(of('1.2.0')), { name: 'synthetic-rivalry', newer: '1.10.0' }); assert.deepEqual(await matchup.add(of('2.0')), { name: 'synthetic-rivalry', newer: null }); assert.deepEqual(await shown(), [idOf(named('synthetic-other', { version: '1.0.0' })), idOf(of('2.0'))]);
});
test('an older version goes before any graphic that is shown, and of two alike the later one is shown', async t => {
  const f = await place(t), matchup = f.make(), newest = named('main', { version: '2.0.0' }), old = named('main', { version: '1.0.0' }), mine = Array.from({ length: 11 }, (_, n) => named('mine-' + n));
  for (const [n, bytes] of [newest, ...mine].entries()) { await matchup.add(bytes); await f.age(path.join(f.root, sha(bytes)), 100 - n); }
  assert.deepEqual(await matchup.add(old), { name: 'main', newer: '2.0.0' }); assert.deepEqual(await f.kept(), [newest, ...mine].map(sha).sort());
  const again = await place(t), other = again.make(), one = named('main', { version: '1.0' });
  for (let n = 0; n < 6; n++) {
    const same = named('main', { version: '1.0' + '.0'.repeat(n + 1) }); await other.add(one); await again.age(path.join(again.root, sha(one)), 50 - n); await other.add(same);
    assert.deepEqual((await other.parts()).map(part => part.id), ['rehearsal-graphic-' + sha(same).slice(0, 40)]); await again.age(path.join(again.root, sha(same)), 60);
  }
});
test('versions are told apart by their numbers', () => {
  const sorted = ['1.0.0-rc1', '1.0.0', '1.0.1', '1.1', '1.1.2', '1.1.3', '1.9', 'v1.10', '2', '10.0'];
  assert.deepEqual([...sorted].reverse().sort(byVersion), sorted); assert.equal(byVersion('1.0', '1.0.0'), 0); assert.ok(byVersion('final', '0.1') < 0);
});
test('a rehearsal asked for while a graphic takes another’s place has the new one, whole', async t => {
  const f = await place(t), matchup = f.make(), first = pack(), second = changed(); await matchup.add(first);
  for (let round = 0; round < 10; round++) {
    const bytes = round % 2 ? first : second, adding = matchup.add(bytes); for (let n = 0; n < round; n++) await new Promise(setImmediate);
    const parts = await matchup.parts(); await adding; assert.deepEqual(parts.map(part => part.id), ['rehearsal-graphic-' + sha(bytes).slice(0, 40)]); await fs.stat(path.join(f.root, sha(bytes), 'files', 'graphic.mjs'));
  }
});
test('a copy that can not be finished takes nothing away, and holds back no other', async t => {
  const f = await place(t), matchup = f.make(), old = pack(), corrected = await (async () => { await matchup.add(old); await f.age(path.join(f.root, sha(old)), 10); return f.bring(changed()); })();
  const other = named('synthetic-other'); await f.bring(other);
  const whole = await fs.readFile(path.join(corrected.folder, 'graphic.mjs')); await fs.rm(path.join(corrected.folder, 'graphic.mjs'));
  await matchup.keep(); assert.deepEqual(await f.kept(), [old, other].map(sha).sort()); await fs.writeFile(path.join(corrected.folder, 'graphic.mjs'), whole);
  // A rehearsal that starts at any moment of the copy has the old one or the new one.
  for (let after = 0; after < 40; after++) {
    await f.make().add(old); await f.age(path.join(f.root, sha(old)), 10); let asked = 0;
    const starting = createRehearsalMatchup({ root: f.root, busy: () => ++asked > after, source: () => ({ schools: async () => f.on.schools, graphicsHere: async () => f.on.here }) });
    void starting.keep(); assert.equal((await starting.parts()).length, 2, 'after ' + after);
  }
});
test('the newest twelve stay, and besides them all that games bring now', async t => {
  const f = await place(t), matchup = f.make(), game = named('from-a-game'); const own = await f.bring(game); await f.age(path.join(own.folder, '..'), 999); await matchup.keep();
  const mine = Array.from({ length: 14 }, (_, n) => named('mine-' + n));
  for (const [n, bytes] of mine.entries()) { await matchup.add(bytes); await f.age(path.join(f.root, sha(bytes)), 100 - n); }
  assert.deepEqual(await f.kept(), [game, ...mine.slice(2)].map(sha).sort());
});
test('a graphic for a table or a person, or for one school, is not a matchup', async t => {
  const f = await place(t), matchup = f.make(), needs = value => ({ v_piraiders: { ...manifest().v_piraiders, needs: value } });
  const one = manifest(); delete one.schema.properties.awayName; delete one.schema.properties.awayLogo;
  for (const bytes of [named('table', needs(['schools', 'standings'])), named('person', needs(['person'])), pack({ manifest: one })]) { await assert.rejects(matchup.add(bytes), { code: 'GRAPHIC_NOT_MATCHUP' }); await f.bring(bytes); }
  await matchup.keep(); assert.deepEqual(await f.kept(), []);
});
test('the names the Scheduler sends come first, then a game’s own, and a school with neither has none', () => {
  const listed = [school('AAA', null), { ...school('BBB', 'Synthetic Owls', { logo: true, primary: '#AA0000' }), mascot: null }, school('CCC', null, { logo: true })];
  const all = joinSchools(listed, new Map([['BBB', { name: 'Owls at the game', mascot: 'Other' }], ['CCC', { name: 'Synthetic Bears', mascot: 'Bears' }], ['DDD', { name: 'Synthetic Foxes' }]]));
  assert.deepEqual(all.map(one => [one.code, one.name, one.mascot ?? null, one.logo]), [['CCC', 'Synthetic Bears', 'Bears', true], ['DDD', 'Synthetic Foxes', null, false], ['BBB', 'Synthetic Owls', null, true], ['AAA', null, null, false]]);
});
test('a school with no name says so in the graphic, and never shows its code', async t => {
  const f = await place(t), matchup = f.make(); await matchup.add(pack()); f.on.schools = [school('AAA', null), school('BBB', 'Synthetic Owls', { mascot: 'Owls' })];
  const [{ data }] = await matchup.choose('AAA', 'BBB'); assert.deepEqual([data.homeName, data.awayName], ['No name yet', 'Synthetic Owls']);
  assert.deepEqual((await matchup.state()).schools, [{ code: 'AAA', name: null, mascot: null, logo: false }, { code: 'BBB', name: 'Synthetic Owls', mascot: 'Owls', logo: false }]);
});
test('two schools: logos first, their colours and logos in the graphic, and none asked for that is not here', async t => {
  const f = await place(t), matchup = f.make(); await matchup.add(pack());
  assert.deepEqual([(await matchup.state()).home, (await matchup.state()).away], ['BBB', 'CCC'], 'two with a logo');
  const [{ data }] = await matchup.choose('AAA', 'BBB');
  assert.deepEqual([data.homeName, data.homeLogo, data.homeColor, data.awayName, data.awayLogo, data.awayColor], ['Synthetic Hawks', '', '#112233', 'Synthetic Owls', 'BBB', '#AA0000']);
  // The one he chose is gone: another takes its place, and there is never a school against itself.
  f.on.schools = f.on.schools.slice(1); assert.deepEqual([(await matchup.state()).home, (await matchup.state()).away], ['CCC', 'BBB']);
  f.on.schools = f.on.schools.slice(1); assert.deepEqual([(await matchup.state()).home, await matchup.parts(), await matchup.lineup()], [null, [], []]);
});
