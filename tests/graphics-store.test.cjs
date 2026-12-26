'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createGraphicsStore } = require('../scripts/lib/graphics-store.cjs');
const { fixture, pack, manifest, sha } = require('./fixtures/graphics-packages.cjs');

async function setup(t) { const base = await fs.mkdtemp(path.join(os.tmpdir(), 'graphics-')); t.after(() => fs.rm(base, { recursive: true, force: true })); const root = path.join(base, 'graphics'); return { base, root, store: createGraphicsStore({ root }) }; }

test('a package is there only once every check passed, and a new start finds it again', async t => {
  const { root, store } = await setup(t), good = fixture('valid.ograf.zip');
  assert.equal(await store.find(sha(good)), null);
  const graphic = await store.put(sha(good), good);
  assert.equal(await fs.readFile(path.join(graphic.folder, 'art', 'mark.svg'), 'utf8'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  assert.equal((await createGraphicsStore({ root }).find(sha(good))).id, 'synthetic-matchup');
});
test('a refused package leaves nothing behind, in or beside the store', async t => {
  const { base, root, store } = await setup(t);
  for (const [name, detail] of [['damaged', 'checksums_mismatch'], ['unsafe-path', 'unsafe_path'], ['people-field', 'unsupported_field']]) { const bytes = fixture(name + '.ograf.zip'); await assert.rejects(store.put(sha(bytes), bytes), { detail }); }
  const good = fixture('valid.ograf.zip');
  await assert.rejects(store.put(sha('other'), good), { detail: 'checksums_mismatch' }, 'bytes that are not the ones named');
  await assert.rejects(store.put(sha(good), good, { active: () => { throw Object.assign(Error('stopped'), { code: 'STOPPED' }); } }), { code: 'STOPPED' });
  assert.deepEqual(await fs.readdir(root), []); assert.deepEqual(await fs.readdir(base), ['graphics']);
});
test('the same version with other bytes is refused, also when both come at once; a new version is taken', async t => {
  const { store } = await setup(t), good = fixture('valid.ograf.zip'), other = fixture('version-conflict.ograf.zip'), next = fixture('replaced.ograf.zip');
  const both = await Promise.allSettled([store.put(sha(good), good), store.put(sha(other), other)]);
  assert.deepEqual(both.map(value => value.status), ['fulfilled', 'rejected']); assert.equal(both[1].reason.detail, 'version_conflict');
  assert.equal((await store.put(sha(next), next)).version, '1.1.0');
});
test('a file changed on this PC makes the graphic not there until it is unpacked again', async t => {
  const { root, store } = await setup(t), good = pack({ manifest: manifest() }), graphic = await store.put(sha(good), good);
  await fs.writeFile(path.join(graphic.folder, 'graphic.mjs'), 'export default 1');
  const again = createGraphicsStore({ root });
  assert.equal(await again.find(sha(good)), null);
  assert.match(await fs.readFile(path.join((await again.put(sha(good), good)).folder, 'graphic.mjs'), 'utf8'), /HTMLElement/);
});
test('cleaning up keeps what a lineup names', async t => {
  const { root, store } = await setup(t), good = fixture('valid.ograf.zip'), next = fixture('replaced.ograf.zip');
  await store.put(sha(good), good); await store.put(sha(next), next); await fs.mkdir(path.join(root, '.new-old'));
  await store.prune(new Set([sha(next)]));
  assert.deepEqual(await fs.readdir(root), [sha(next)]); assert.equal(await store.find(sha(good)), null);
});
test('tidying takes only what was left half made; one that may give way goes once the new one is whole', async t => {
  const { root, store } = await setup(t), good = fixture('valid.ograf.zip'), other = fixture('version-conflict.ograf.zip');
  await store.put(sha(good), good); await fs.mkdir(path.join(root, '.new-old')); await store.tidy();
  assert.deepEqual(await fs.readdir(root), [sha(good)]);
  await assert.rejects(store.put(sha(other), other, { replace: () => false }), { detail: 'version_conflict' }); assert.deepEqual(await fs.readdir(root), [sha(good)]);
  await store.put(sha(other), other, { replace: value => value === sha(good) }); assert.deepEqual(await fs.readdir(root), [sha(other)]);
});
