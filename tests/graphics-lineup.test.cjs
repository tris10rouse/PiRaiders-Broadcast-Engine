'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createGraphicsGate, checkLineup, checkCurrent, checkPinned, itemProblem, lacksStandings, logosOf, graphicData, openFields, typedHereOk } = require('../scripts/lib/graphics-lineup.cjs');
const { readGraphicPackage } = require('../scripts/lib/graphics-package.cjs');
const { DIR, DIR2, fixture2, fixtureLineup2, sha, fixture, fixtureLineup, pack, seal, withFields, manifest, text } = require('./fixtures/graphics-packages.cjs');
const gate = createGraphicsGate();
const refused = doc => { try { checkLineup(gate.check('lineup', doc)); return null; } catch (error) { return error.code; } };
const changed = change => { const doc = fixtureLineup('valid'); change(doc); return seal(doc); };

test('the schemas and fixtures are the Scheduler\'s bytes', () => {
  const folder = path.join(__dirname, '../scripts/lib/graphics-schemas'), provenance = JSON.parse(fs.readFileSync(path.join(folder, 'provenance.json')));
  for (const [dir, list] of [[folder, provenance.schemas], [DIR, provenance.fixtures], [DIR2, provenance.fixtures2]]) {
    assert.deepEqual(fs.readdirSync(dir).filter(name => name !== 'provenance.json').sort(), list.map(item => item.file).sort());
    for (const item of list) assert.equal(sha(fs.readFileSync(path.join(dir, item.file))), item.sha256, item.file);
  }
});
test('a schema that is not the Scheduler\'s is not used', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piraiders-schemas-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.join(__dirname, '../scripts/lib/graphics-schemas'), dir, { recursive: true }); createGraphicsGate({ dir });
  fs.appendFileSync(path.join(dir, 'graphics-lineup.schema.json'), '\n'); assert.throws(() => createGraphicsGate({ dir }), { code: 'GRAPHICS_SCHEMA_MISMATCH' });
});
test('the valid lineup is taken; an unlisted, people or reserved name refuses all of it', () => {
  assert.equal(refused(fixtureLineup('valid')), null);
  for (const name of ['unlisted-field', 'people-field']) assert.equal(refused(fixtureLineup(name)), 'GRAPHICS_FILE_INVALID', name);
  for (const [where, name] of [['fields', 'logoFolder'], ['fields', 'standings'], ['fields', 'title'], ['typed', 'standingsTitle'], ['typed', 'homeName'], ['typed', 'logoFolder'], ['typed', 'rosterNote'], ['typed', 'starATHLETE']])
    assert.equal(refused(changed(doc => { doc.items[0][where][name] = 'x'; })), 'GRAPHICS_FILE_INVALID', name);
  for (const value of ['<b>', 'a\\b', 'see //x', 'DATA:x', ' /etc', 'logo.PNG ', 'a\tb', '', 'x'.repeat(501)]) assert.equal(refused(changed(doc => { doc.items[0].typed.title = value; })), 'GRAPHICS_FILE_INVALID', value);
});
test('rules between members refuse the whole lineup', () => {
  const second = doc => { doc.items.push({ ...structuredClone(doc.items[0]), position: 2, itemKey: 'FK-2', graphicId: 'other' }); };
  assert.equal(refused(changed(second)), null, 'two items may use one package');
  for (const [why, change] of Object.entries({
    'a gap in positions': doc => { doc.items[0].position = 2; }, 'an item key twice': doc => { second(doc); doc.items[1].itemKey = doc.items[0].itemKey; }, 'a graphic twice': doc => { second(doc); doc.items[1].graphicId = doc.items[0].graphicId; },
    'a package nobody uses': doc => { doc.packages.push({ ...doc.packages[0], packageKey: 'p2' }); }, 'a package that is not there': doc => { doc.items[0].packageKey = 'p2'; doc.packages = []; doc.packages.push({ ...fixtureLineup('valid').packages[0] }); },
    'another path': doc => { doc.packages[0].deliveryPath = 'graphics/packages/' + 'a'.repeat(64) + '.ograf.zip'; }, 'another game': doc => { doc.event.eventKey = 'EV-2'; }, 'another system': doc => { doc.system.systemKey = 'BD-1'; }, 'another id': doc => { doc.lineupId = 'gfx_' + 'a'.repeat(32); } }))
    assert.equal(refused(changed(change)), 'GRAPHICS_LINEUP_INVALID', why);
  for (const [why, change] of Object.entries({ 'a fingerprint that does not match': doc => { doc.items[0].output = 2; }, 'the other fingerprint': doc => { doc.metadataFingerprint = 'a'.repeat(64); doc.generation = doc.generation.slice(0, -12) + 'a'.repeat(12); },
    'another generation': doc => { doc.generation = doc.generation.slice(0, -12) + 'a'.repeat(12); } })) {
    const doc = fixtureLineup('valid'); change(doc); assert.equal(refused(doc), 'GRAPHICS_LINEUP_INVALID', why);
  }
  const big = last => changed(doc => {
    const [item] = doc.items, [one] = doc.packages; doc.items = []; doc.packages = [];
    for (let n = 1; n <= 13; n++) { const digest = sha('p' + n); doc.packages.push({ ...one, packageKey: 'p' + n, sha256: digest, deliveryPath: 'graphics/packages/' + digest + '.ograf.zip', byteLength: n < 13 ? 41943040 : last }); doc.items.push({ ...structuredClone(item), position: n, itemKey: 'K-' + n, graphicId: 'graphic-' + n, packageKey: 'p' + n }); }
  });
  assert.equal(refused(big(536870912 - 12 * 41943040)), null); assert.equal(refused(big(536870913 - 12 * 41943040)), 'GRAPHICS_LINEUP_INVALID', 'over 512 MiB together');
});
test('the pointer may be newer than the catalog, never older or different', () => {
  const doc = fixtureLineup('valid'), digest = sha(fixture('valid.lineup.json')), binding = { feedId: doc.feedId, epoch: doc.epoch };
  const pin = { generation: doc.generation, generationSequence: 3, lineupPath: 'graphics/lineups/' + doc.lineupId + '/generations/' + doc.generation + '/lineup.json', lineupSha256: digest, lineupState: doc.lineupState, playbackFingerprint: doc.playbackFingerprint, metadataFingerprint: doc.metadataFingerprint };
  const current = { contractVersion: 'piraiders-graphics-current/1', ...binding, lineupId: doc.lineupId, lineupTuple: doc.lineupTuple, ...pin }, entry = { lineupId: doc.lineupId, systemKey: 'BD-9', itemCount: 1, ...pin };
  gate.check('current', current);
  assert.equal(checkPinned(doc, digest, checkCurrent(current, entry, binding)), doc);
  checkCurrent(current, { ...entry, generationSequence: 2, lineupSha256: 'a'.repeat(64) }, binding);
  for (const bad of [{ ...entry, generationSequence: 4 }, { ...entry, lineupSha256: 'a'.repeat(64) }, { ...entry, systemKey: 'BD-1' }]) assert.throws(() => checkCurrent(current, bad, binding), { code: 'GRAPHICS_POINTER_INVALID' });
  assert.throws(() => checkCurrent(current, entry, { ...binding, epoch: 2 }), { code: 'GRAPHICS_POINTER_INVALID' });
  const elsewhere = current.lineupPath.replace('/lineup.json', '/other.json');
  assert.throws(() => checkCurrent({ ...current, lineupPath: elsewhere }, { ...entry, lineupPath: elsewhere }, binding), { code: 'GRAPHICS_POINTER_INVALID' });
  assert.throws(() => checkPinned(doc, 'a'.repeat(64), current), { code: 'GRAPHICS_POINTER_INVALID' });
  for (const [key, value] of Object.entries({ feedId: 'x', epoch: 2, lineupId: 'x', generation: 'x', generationSequence: 9, lineupState: 'x', playbackFingerprint: 'x', metadataFingerprint: 'x', lineupTuple: ['x', 'y', 'z'] }))
    assert.throws(() => checkPinned(doc, digest, { ...current, [key]: value }), { code: 'GRAPHICS_POINTER_INVALID' }, key);
});
test('version 2: a whole table is taken, a partial, unasked or broken one refuses the lineup, and version 1 still takes none', () => {
  assert.deepEqual(['standings', 'no-table', 'half-table', 'not-asked', 'bad-line'].map(name => refused(fixtureLineup2(name))), [null, null, 'GRAPHICS_FILE_INVALID', 'GRAPHICS_FILE_INVALID', 'GRAPHICS_FILE_INVALID']);
  const one = fixtureLineup2('standings'); one.contractVersion = 'piraiders-graphics-lineup/1'; assert.equal(refused(seal(one)), 'GRAPHICS_FILE_INVALID');
  const typed = fixtureLineup2('standings'); typed.items[0].typed.standings = 'x'; assert.equal(refused(seal(typed)), 'GRAPHICS_FILE_INVALID');
});
test('version 2: the table reaches the fields the package has, and none is a reason not to play', async () => {
  const graphic = await readGraphicPackage(fixture2('standings.ograf.zip')), doc = fixtureLineup2('standings'), none = fixtureLineup2('no-table'), data = graphicData(graphic, doc.items[0]);
  assert.equal(itemProblem(doc.items[0], graphic), null); assert.equal(data.standings, doc.items[0].fields.standings); assert.equal(data.standingsTitle, 'District 1-X'); assert.equal(lacksStandings(doc, graphic, data), false);
  assert.deepEqual(logosOf(data), [data.homeLogo, data.awayLogo, 'SYN', 'EXA', 'MAD']); assert.deepEqual(logosOf({ standings: 'a|CON|x\nno table\n1|../x|y' }), []);
  const empty = graphicData(graphic, none.items[0]); assert.deepEqual([empty.standings, empty.standingsTitle, empty.standingsDate], ['', '', ''], 'never the sample');
  assert.equal(lacksStandings(none, graphic, empty), true); assert.equal(lacksStandings(none, graphic, { standings: '1|A' }), false);
  assert.equal(lacksStandings({ ...none, contractVersion: 'piraiders-graphics-lineup/1' }, graphic, empty), false, 'version 1 as before');
  const fewer = { ...graphic, fields: graphic.fields.filter(field => field.name !== 'standingsDate') }; assert.equal(itemProblem(doc.items[0], fewer), null); assert.equal('standingsDate' in graphicData(fewer, doc.items[0]), false);
});
test('what only the package shows makes that one item not Ready', async () => {
  const graphic = await readGraphicPackage(pack({ manifest: withFields({ standingsDate: text('Date'), playerName: text('Name') }) })), item = fixtureLineup('valid').items[0];
  assert.equal(itemProblem(item, graphic), null);
  const other = change => { const copy = structuredClone(item); change(copy); return itemProblem(copy, graphic); };
  assert.equal(other(x => { x.graphicVersion = '1.0.1'; }), 'not_a_package');
  assert.equal(other(x => { x.graphicId = 'another'; }), 'not_a_package');
  assert.equal(other(x => { x.needs = ['game']; }), 'not_a_package');
  assert.equal(other(x => { x.fields.venue = 'x'; }), 'unsupported_field', 'a name it does not have');
  assert.equal(other(x => { x.typed.seconds = '9'; }), 'unsupported_field', 'not text');
  assert.equal(other(x => { x.typed.look = 'blue'; }), 'unsupported_field', 'a choice it does not offer');
  assert.equal(other(x => { x.typed.title = 'a\nb'; }), 'unsupported_field', 'a line break');
  assert.equal(other(x => { x.typed = { look: 'light', note: 'a\nb' }; }), null);
});
test('a graphic is told sent values, then what was typed here; a sample is never a fact', async () => {
  const graphic = await readGraphicPackage(pack({ manifest: withFields({ venue: text('Venue', { default: 'SAMPLE' }), homeColor2: text('C', { default: '#ABCDEF' }), standingsTitle: text('S', { default: 'SAMPLE' }), playerName: text('Name', { default: '' }) }) })), item = fixtureLineup('valid').items[0];
  const data = graphicData(graphic, item);
  assert.deepEqual({ venue: data.venue, homeColor2: data.homeColor2, standingsTitle: data.standingsTitle, playerName: data.playerName, logoFolder: data.logoFolder, title: data.title, note: data.note, look: data.look, seconds: data.seconds, homeName: data.homeName },
    { venue: '', homeColor2: '#ABCDEF', standingsTitle: '', playerName: '', logoFolder: '/piraiders-logos/', title: 'HOMECOMING', note: '', look: 'dark', seconds: 8, homeName: 'Synthetic High' });
  const here = graphicData(graphic, item, { title: '', playerName: 'Typed Here', logoFolder: 'x', seconds: '1' });
  assert.deepEqual([here.title, here.playerName, here.logoFolder, here.seconds], ['', 'Typed Here', '/piraiders-logos/', 8]);
  const open = openFields(graphic, item, { title: 'Now' }), find = name => open.find(field => field.name === name);
  assert.equal(find('logoFolder'), undefined); assert.equal(find('seconds'), undefined);
  assert.deepEqual([find('title').sent, find('title').value, find('playerName').private, find('homeColor').kind, find('look').choices.length], ['HOMECOMING', 'Now', true, 'color', 2]);
});
test('text typed here follows the contract\'s rules', async () => {
  const graphic = await readGraphicPackage(pack({ manifest: manifest() })), ok = (name, value) => typedHereOk(graphic.fields.find(field => field.name === name), value);
  for (const [name, value] of [['title', 'Senior night, 7-0'], ['title', ''], ['note', 'a\nb'], ['look', 'light'], ['homeColor', '#aabbcc'], ['homeLogo', 'AAA'], ['homeLogo', 'CONN'], ['title', '\u{1F3C8}'.repeat(500)]]) assert.equal(ok(name, value), true, name + value);
  for (const [name, value] of [['title', 'a\nb'], ['title', '<i>'], ['title', 'x.png'], ['title', '\ud800'], ['title', 'x'.repeat(501)], ['title', 5], ['look', 'blue'], ['homeColor', 'red'], ['homeLogo', '../a'], ['homeLogo', 'CON'], ['homeLogo', 'LPT1'], ['logoFolder', '/x/'], ['seconds', '9'], ['nothing', 'x']]) assert.equal(ok(name, value), false, name + value);
});
