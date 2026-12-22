'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readGraphicPackage, refusal } = require('../scripts/lib/graphics-package.cjs');
const { fixture, pack, manifest, withFields, text } = require('./fixtures/graphics-packages.cjs');

const says = async (bytes, options) => { try { await readGraphicPackage(bytes, options); return 'good'; } catch (error) { const detail = refusal(error); if (!detail) throw error; return detail; } };

test('the Scheduler\'s own fixtures are read as its table says', async () => {
  for (const [name, answer] of Object.entries({ valid: 'good', replaced: 'good', 'version-conflict': 'good', damaged: 'checksums_mismatch', 'unknown-need': 'unknown_needs',
    'button-field': 'unsupported_field', 'people-field': 'unsupported_field', 'unsafe-path': 'unsafe_path' })) assert.equal(await says(fixture(name + '.ograf.zip')), answer, name);
});
test('a good package names its graphic, its fields and every file, and hands each file over once', async () => {
  const saved = new Map(), graphic = await readGraphicPackage(pack({ deflate: true }), { save: async (name, bytes) => { assert.ok(!saved.has(name)); saved.set(name, Buffer.from(bytes)); } });
  assert.equal(graphic.id + '-v' + graphic.version, 'synthetic-matchup-v1.0.0');
  assert.deepEqual([...saved.keys()].sort(), ['art/mark.svg', 'checksums.json', 'graphic.mjs', 'matchup.ograf.json', 'preview.png']);
  assert.deepEqual(graphic.files.map(file => file.path).sort(), [...saved.keys()].sort());
  const roles = Object.fromEntries(graphic.fields.map(field => [field.name, field.role]));
  assert.deepEqual(roles, { homeName: 'fact', homeLogo: 'fact', homeColor: 'fact', awayName: 'fact', awayLogo: 'fact', awayColor: 'fact', logoFolder: 'logos', title: 'typed', note: 'typed', seconds: 'fixed', look: 'typed' });
});
test('every spelling of checksums.json the Scheduler takes is taken, and every file must still match', async () => {
  const map = (sums, turn) => Object.fromEntries(sums.files.map(turn));
  for (const [why, sums] of Object.entries({
    list: s => s.files, map: s => map(s, f => [f.path, { size: f.bytes, sha256: f.sha256 }]), 'wrapped map': s => ({ files: map(s, f => ['./' + f.path, { length: f.bytes, 'sha-256': f.sha256.toUpperCase() }]) }),
    'top folder': s => s.files.map(f => ({ name: 'matchup/' + f.path, byteLength: f.bytes, SHA256: f.sha256 })) })) assert.equal(await says(pack({ sums })), 'good', why);
  for (const [why, sums] of Object.entries({
    'a file left out': s => { s.files.pop(); }, 'a file that is not there': s => { s.files.push({ path: 'x.js', bytes: 1, sha256: 'a'.repeat(64) }); }, 'itself': s => { s.files.push({ path: 'checksums.json', bytes: 1, sha256: 'a'.repeat(64) }); },
    'a wrong length': s => { s.files[0].bytes++; }, 'two lengths': s => { s.files[0].size = 1; }, 'the same file twice': s => { s.files.push(s.files[0]); }, 'not a list': () => 'x' })) assert.equal(await says(pack({ sums })), 'checksums_mismatch', why);
});
test('a zip that could write elsewhere, hide a file or lie about its size is refused before use', async () => {
  const names = (index, name) => ({ entries: list => { list[index].name = name; } });
  for (const name of ['matchup/../up.svg', '/matchup/a.svg', 'matchup//a.svg', 'matchup\\a.svg', 'matchup/c:a.svg', 'matchup/CON.svg', 'matchup/aux', 'matchup/a.svg.', 'matchup/a ', 'matchup/COM1.x.js', 'matchup/' + 'a'.repeat(260), 'matchup/PREVIEW.png', 'matchup/graphic.mjs/a.svg', ...[...'<>"|?*'].map(c => 'matchup/a' + c + '.svg')])
    assert.equal(await says(pack(names(3, name))), 'unsafe_path', name);
  assert.equal(await says(pack(names(3, 'other/mark.svg'))), 'not_a_package', 'two top folders');
  assert.equal(await says(pack({ entries: list => { list[3].attr = 0xa1ff0000; } })), 'not_a_package', 'a link');
  assert.equal(await says(pack({ entries: list => { Object.assign(list[3], { attr: 0xa1ff0000, madeBy: 0x1314 }); } })), 'not_a_package', 'a link made on a Mac');
  assert.equal(await says(pack({ entries: list => { list[3].flags = 0x801; } })), 'not_a_package', 'encrypted');
  assert.equal(await says(pack({ entries: list => { list[3].method = 9; } })), 'not_a_package', 'another method');
  assert.equal(await says(pack({ entries: list => { list[3].local = 'matchup/art/marx.svg'; } })), 'not_a_package', 'two names');
  assert.equal(await says(pack({ deflate: true, entries: list => { list[1].size = 10; } })), 'not_a_package', 'more than it said');
  assert.equal(await says(pack({ deflate: true, entries: list => { list[1].size = 300 * 1024 * 1024; } })), 'too_large', 'too much unpacked');
  const many = extra => says(pack({ entries: list => [...list, ...Array.from({ length: 4096 - list.length + extra }, (_, n) => ({ name: 'matchup/d' + n + '/' }))] }));
  assert.equal(await many(0), 'good'); assert.equal(await many(1), 'too_large', 'too many entries');
  assert.equal(await says(Buffer.alloc(41943041)), 'too_large');
  assert.equal(await says(pack().subarray(0, 500)), 'not_a_package', 'cut short');
});
test('a manifest outside version 1 is refused with the contract\'s own word', async () => {
  const v = manifest().v_piraiders, cases = [
    ['unknown_package_version', { v_piraiders: { ...v, package: 2 } }], ['not_a_package', { v_piraiders: undefined }], ['unsupported_steps', { stepCount: 2 }], ['not_a_package', { id: 'Upper' }],
    ['not_a_package', { version: '1.0 b' }], ['not_a_package', { main: '../graphic.mjs' }], ['not_a_package', { main: 'art/mark.svg' }], ['not_a_package', { supportsRealTime: false }],
    ['not_a_package', { v_piraiders: { ...v, preview: 'art/mark.svg' } }], ['unknown_needs', { v_piraiders: { ...v, needs: ['game', 'game'] } }], ['unsupported_field', { customActions: [{ id: 'x', name: 'X' }] }]];
  for (const [answer, more] of cases) assert.equal(await says(pack({ manifest: manifest(more) })), answer, JSON.stringify(more));
  for (const [name, field] of Object.entries({ go: text('Go', { v_spx: { ftype: 'Button' } }), plug: text('P', { v_spx: { ftype: 'plugin' } }), list: { type: 'array' }, group: { type: 'object' }, homePLAYER: text('N', { default: 'Sample' }), rosterSize: { type: 'integer' } }))
    assert.equal(await says(pack({ manifest: withFields({ [name]: field }) })), 'unsupported_field', name);
  assert.equal(await says(pack({ manifest: withFields({ playerName: text('Name', { default: '' }) }) })), 'good');
  assert.equal(await says(pack({ manifest: manifest({ name: '\u{1F3C8}'.repeat(200) }) })), 'good'); assert.equal(await says(pack({ manifest: manifest({ name: 'x'.repeat(201) }) })), 'not_a_package', 'a long name');
  assert.equal(await says(pack({ files: { 'other.ograf.json': '{}' } })), 'not_a_package', 'two manifests');
});
