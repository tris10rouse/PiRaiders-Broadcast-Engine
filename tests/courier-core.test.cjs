'use strict';
// Q-072: the courier's core, as the Engine copies it (vendor/courier/core/), reads every board-list case of the
// courier's frozen contract 1.0 (tests/fixtures/courier-board-lists/, copied byte for byte) as its expected.json says,
// with the Engine's own pinned board-list.schema.json through Ajv set up as the report validator sets it. Nothing in
// the Engine runs the copy yet (Q-074 does).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const VENDOR = path.join(ROOT, 'vendor/courier/core');
const FIX = path.join(__dirname, 'fixtures/courier-board-lists');
const SCHEMAS = path.join(ROOT, 'scripts/lib/report-schemas');
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const core = require('../vendor/courier/core/boardlist.js');

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? filesUnder(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

// The board-list schema the Engine already pins for version 2 (provenance-2.json), compiled with the same options.
function listValidator() {
  const bytes = fs.readFileSync(path.join(SCHEMAS, 'board-list.schema.json'));
  const record = readJson(path.join(SCHEMAS, 'provenance-2.json')).schemas.find(s => s.file === 'board-list.schema.json');
  assert.equal(sha256(bytes), record.sourceSha256);
  const Ajv2020 = require('ajv/dist/2020');
  const addFormats = require('ajv-formats');
  const ajv = new Ajv2020({ strictSchema: true, strictTypes: false, strictTuples: false, allErrors: false, ownProperties: true,
    coerceTypes: false, useDefaults: false, removeAdditional: false, validateFormats: true });
  ajv.addKeyword({ keyword: 'x-contract', schemaType: 'string', valid: true });
  addFormats(ajv, { mode: 'full', formats: ['date-time'] });
  const validate = ajv.compile(JSON.parse(bytes));
  return doc => validate(doc) === true;
}

test('the board-list fixtures are the courier\'s, byte for byte, and nothing else', () => {
  const prov = readJson(path.join(FIX, 'PROVENANCE.json'));
  assert.equal(prov.contract, 'piraiders-board-list/1');
  assert.match(prov.source, /^The courier repository \(tris10rouse\/piraiders-courier\) at [0-9a-f]{40}: /);
  const listed = new Set(prov.files.map(f => f.path));
  const onDisk = filesUnder(path.join(FIX, 'board-lists')).map(p => path.relative(FIX, p).split(path.sep).join('/'));
  assert.deepEqual(onDisk.sort(), [...listed].sort());
  for (const f of prov.files) {
    const bytes = fs.readFileSync(path.join(FIX, f.path));
    assert.equal(bytes.length, f.bytes, f.path);
    assert.equal(sha256(bytes), f.sha256, f.path);
  }
  assert.equal(new Set(onDisk.map(p => p.split('/')[1])).size, 31);
});

test('the copy needs nothing outside itself but Node\'s own modules', () => {
  for (const name of fs.readdirSync(VENDOR)) {
    const source = fs.readFileSync(path.join(VENDOR, name), 'utf8');
    for (const m of source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const target = m[1];
      if (target.startsWith('./')) assert.ok(fs.existsSync(path.join(VENDOR, target)), name + ' needs ' + target);
      else assert.ok(require('node:module').isBuiltin(target), name + ' needs ' + target);
    }
  }
  for (const name of fs.readdirSync(VENDOR)) assert.doesNotThrow(() => require(path.join(VENDOR, name)), name);
});

const valid = listValidator();
const cases = fs.readdirSync(path.join(FIX, 'board-lists')).sort();
for (const c of cases) {
  test('board list ' + c + ' through the copied core', () => {
    const exp = readJson(path.join(FIX, 'board-lists', c, 'expected.json'));
    const bytes = fs.readFileSync(path.join(FIX, 'board-lists', c, 'list.json'));
    const prior = exp.prior && Object.assign({}, exp.prior, { bytes: fs.readFileSync(path.join(FIX, exp.prior.bytes)) });
    const got = core.readList(bytes, exp.folder, prior, valid);
    assert.equal(got.result, exp.result);
    if (exp.result === 'applied') {
      assert.equal(got.clearsPrevious, exp.clearsPrevious);
      assert.deepEqual(got.entries, exp.entries);
    }
  });
}

test('the colours entry of the valid list goes to the School colours job on a stadium PC', () => {
  const jobs = require('../vendor/courier/core/jobs.js');
  const doc = JSON.parse(fs.readFileSync(path.join(FIX, 'board-lists/01-valid/list.json'), 'utf8'));
  const settings = jobs.defaultSettings('stadium_daktronics_pc');
  const colours = doc.files.find(f => f.kind === 'data');
  assert.equal(jobs.jobFor(colours, settings), 'school_colours');
  assert.equal(jobs.savedName(colours), 'colours.json');
});

test('issue #307: conflicting media is refused in every list order, also when the first entry has no sha256', () => {
  const a = 'a'.repeat(64), b = 'b'.repeat(64);
  const base = JSON.parse(fs.readFileSync(path.join(FIX, 'board-lists/01-valid/list.json'), 'utf8'));
  const source = base.files.find(f => f.kind === 'video' && f.button);
  const other = base.files.find(f => f.kind === 'data');
  const read = digests => {
    const files = digests.map((sha256, i) => ({ ...source, sha256, fileKey: 'EF700' + i }));
    const got = core.readList(Buffer.from(JSON.stringify({ ...base, files: [...files, other] })), base.boardKey, null, valid);
    assert.equal(got.result, 'applied');
    assert.ok(got.entries[other.fileKey].savedAs, 'an unrelated entry is still taken');
    return files.map(f => got.entries[f.fileKey].refused || 'taken');
  };
  for (const digests of [[a, b], [b, a]]) assert.deepEqual(read(digests), Array(2).fill('SEVERAL_FILES'));
  for (const digests of [[null, a, b], [null, b, a], [a, null, b], [b, null, a], [a, b, null], [b, a, null]])
    assert.deepEqual(read(digests), Array(3).fill('SEVERAL_FILES'), digests.map(d => d && d[0]).join());
  for (const digests of [[null, a, a], [a, null, a], [null, null, a], [null, null, null]])
    assert.deepEqual(read(digests), Array(3).fill('taken'));
});

test('issue #307: the videos job takes every video, tagged hype or not, as the courier does', () => {
  const jobs = require('../vendor/courier/core/jobs.js');
  const settings = { jobs: { hype_videos: { on: true, folder: null } } };
  const doc = JSON.parse(fs.readFileSync(path.join(FIX, 'board-lists/01-valid/list.json'), 'utf8'));
  const video = doc.files.find(f => f.kind === 'video');
  for (const tags of [['hype'], []]) assert.equal(jobs.jobFor({ ...video, tags }, settings), 'hype_videos');
  assert.equal(jobs.jobFor(video, { jobs: { hype_videos: { on: false, folder: null } } }), null);
});
