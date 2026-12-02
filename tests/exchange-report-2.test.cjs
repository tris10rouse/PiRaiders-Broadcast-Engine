'use strict';
// Q-069: piraiders-engine-report/2 (the courier's docs/contract/report-2.md, 1.0, frozen 2026-12-02). The producer
// builds the five new kinds, checked against the pinned report-2 and board-list schemas, and rebuilds every applied
// case of the shared fixtures byte for byte, signature and all. Version 1 is unchanged (E-d). Made-up data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const report = require('../scripts/lib/exchange-report.cjs');

const ROOT = path.join(__dirname, '..');
const SCHEMAS = path.join(ROOT, 'scripts', 'lib', 'report-schemas');
const FIXTURES = path.join(__dirname, 'fixtures', 'courier-report-2');
const CASES = path.join(FIXTURES, 'reports');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const context = readJson(path.join(CASES, 'context.json'));
const KEY = {keyId: context.keys.current, secret: Buffer.from(context.keys.secretHex, 'hex')};
const COURIER = '6a1f0b2c-7d3e-4f5a-9b6c-1d2e3f4a5b6c';
const cases = () => fs.readdirSync(CASES).filter(name => fs.statSync(path.join(CASES, name)).isDirectory()).sort();
const caseFile = name => { const expected = readJson(path.join(CASES, name, 'expected.json')); return {expected, bytes: fs.readFileSync(path.join(CASES, name, expected.leaf, expected.file))}; };

const BASE = {messageId: '4b48777d-efa6-471b-ac10-3bb0a4b6dd3a', installationId: COURIER, reportEpoch: 1, reportSequence: 1,
 observedAt: '2026-12-04T16:02:11.250-06:00', engineVersion: '0.1.0', feedId: null, epoch: null};
const DELIVERY = {boardKey: 'BD0001', listSequence: 12, fileKey: 'EF0012', version: 3, job: 'hype_videos'};
const HEART = () => ({paused: false, boards: [{boardKey: 'BD0001', listSequence: 12}],
 jobs: [{job: 'hype_videos', state: 'ok', waitingCount: 1, folderFreeBytes: 402653184}, {job: 'logos', state: 'FOLDER_MISSING', waitingCount: 1, folderFreeBytes: null}]});

test('the report-2 and board-list schemas and the shared fixtures are the frozen 1.0 bytes', () => {
 const pinned = readJson(path.join(SCHEMAS, 'provenance-2.json'));
 assert.equal(pinned.contract, report.REPORT_CONTRACT_2);
 const want = {'report-2.schema.json': '834f73e1b27a6db1c1e7ed4fa498aba858a9b9395d4f63f4ad147347aa9af22a', 'board-list.schema.json': 'c1fa270d0f2b1e8293464033df0c5b68144de5490814098e3b9f29f22017b27f'};
 assert.deepEqual(pinned.schemas.map(schema => schema.file), Object.keys(want));
 for (const schema of pinned.schemas) {
  const bytes = fs.readFileSync(path.join(SCHEMAS, schema.file));
  assert.equal(bytes.length, schema.bytes, schema.file);
  assert.equal(sha(bytes), schema.sourceSha256, schema.file);
  assert.equal(sha(bytes), want[schema.file], schema.file);
 }
 const pack = readJson(path.join(FIXTURES, 'PROVENANCE.json'));
 assert.equal(pack.files.length, 71);
 for (const file of pack.files) {
  const bytes = fs.readFileSync(path.join(FIXTURES, ...file.path.split('/')));
  assert.equal(bytes.length, file.bytes, file.path);
  assert.equal(sha(bytes), file.sha256, file.path);
 }
 const run = spawnSync('git', ['check-attr', 'text', '--', 'scripts/lib/report-schemas/report-2.schema.json', 'scripts/lib/report-schemas/board-list.schema.json', 'tests/fixtures/courier-report-2/reports/01-delivered/expected.json'], {cwd: ROOT, encoding: 'utf8'});
 if (!run.error && run.status === 0) assert.equal((run.stdout.match(/: text: unset/g) || []).length, 3, run.stdout);
});

test('every applied shared fixture is rebuilt byte for byte, signature and all', () => {
 let count = 0;
 for (const name of cases()) {
  const {expected, bytes} = caseFile(name);
  if (expected.result !== 'applied') continue;
  const want = JSON.parse(bytes.toString('utf8'));
  const {contractVersion, auth, ...input} = want;
  assert.equal(contractVersion, report.REPORT_CONTRACT_2, name);
  const built = report.buildReport(input, KEY);
  assert.deepEqual(JSON.parse(JSON.stringify(built.message)), want, name);
  assert.equal(built.fileName, expected.file, name);
  assert.ok(built.bytes.length <= report.MAX_REPORT_2_BYTES, name);
  // Fixture 28 is printed as the Engine prints (two spaces): the very bytes.
  if (name.startsWith('28-')) assert.ok(built.bytes.equals(bytes), name);
  count++;
 }
 assert.equal(count, 11);
});

test('every SCHEMA_INVALID shared fixture is refused, and the builder never writes one', () => {
 let count = 0;
 for (const name of cases()) {
  const {expected, bytes} = caseFile(name);
  if (expected.result !== 'SCHEMA_INVALID') continue;
  const message = JSON.parse(bytes.toString('utf8'));
  if (name.startsWith('24-')) {
   // D6, a rule the schema can't express: the builder refuses the job twice.
   const {contractVersion, auth, ...input} = message;
   assert.throws(() => report.buildReport(input, KEY), {message: 'REPORT_INVALID'}, name);
  } else {
   assert.equal(report.validateReport2(message), false, name);
  }
  count++;
 }
 assert.equal(count, 10);
});

test('a lone surrogate and a message over 131,072 bytes are never built (fixtures 19 and 29)', () => {
 const lone = JSON.parse(caseFile('19-lone-surrogate-in-a-name').bytes.toString('utf8'));
 const {contractVersion, auth, ...input} = lone;
 assert.throws(() => report.buildReport(input, KEY), {message: 'REPORT_INVALID'});
 const big = {...BASE, kind: 'button_map', buttonMap: {boardKey: 'BD0001', buttons: Array.from({length: 100}, (_, i) => ({buttonKey: 'BB' + String(i + 1).padStart(4, '0'), buttonName: '\u{1F3C8}'.repeat(64), fileName: '\u{1F3C8}'.repeat(116) + '.mp4'}))}};
 const built = report.buildReport(big, KEY);
 assert.ok(built.bytes.length > report.MAX_REPORT_BYTES && built.bytes.length <= report.MAX_REPORT_2_BYTES, String(built.bytes.length));
});

test('the four version 1 kinds stay version 1; no version 2 message carries one (E-d)', () => {
 const feed = {feedId: '123e4567-e89b-42d3-a456-426614174000', epoch: 1};
 const heartbeat = report.buildReport({...BASE, ...feed, kind: 'heartbeat', engine: {catalogSequence: null, rebindRequired: false, waitingCount: 0}}, KEY);
 assert.equal(heartbeat.message.contractVersion, report.REPORT_CONTRACT);
 assert.equal(report.validateReport2({...heartbeat.message, contractVersion: report.REPORT_CONTRACT_2}), false);
 assert.throws(() => report.buildReport({...BASE, kind: 'heartbeat', engine: {catalogSequence: null, rebindRequired: false, waitingCount: 0}}, KEY), {message: 'REPORT_INVALID'});
 assert.deepEqual([...report.KINDS_2], ['delivered', 'delivery_failed', 'no_space', 'button_map', 'courier_heartbeat']);
 // The Engine with its courier module reports its feed in version 2 too (fixture 08).
 const delivered = report.buildReport({...BASE, ...feed, kind: 'no_space', space: {job: 'logos', neededBytes: 2, freeBytes: 1}}, KEY);
 assert.equal(delivered.message.contractVersion, report.REPORT_CONTRACT_2);
 assert.equal(delivered.message.feedId, feed.feedId);
});

test('a version 2 part holds exactly its fields: free text, a duplicate board or job, a path or a bad name is refused', () => {
 const ok = {...BASE, kind: 'delivered', delivery: {...DELIVERY, size: 734003200, md5: '452510c4b015175eb4cdb7398c3299b0'}};
 assert.equal(report.buildReport(ok, KEY).message.kind, 'delivered');
 const inherited = Object.create({note: 'x'}); Object.assign(inherited, ok.delivery);
 const bad = [
  {...ok, delivery: {...ok.delivery, note: 'C:\\Users\\someone'}},
  {...ok, delivery: inherited},
  {...BASE, kind: 'delivery_failed', delivery: DELIVERY, deliveryFailure: {code: 'FILE_IN_USE', willRetry: true, detail: 'x'}},
  {...BASE, kind: 'delivery_failed', delivery: {...DELIVERY, size: 1, md5: '0'.repeat(32)}, deliveryFailure: {code: 'FILE_IN_USE', willRetry: true}},
  {...BASE, kind: 'delivery_failed', delivery: DELIVERY, deliveryFailure: {code: 'SYNC_TIMEOUT', willRetry: false}},
  {...BASE, kind: 'delivery_failed', delivery: DELIVERY, deliveryFailure: {code: 'NOT_TAKEN', willRetry: false}},
  {...BASE, kind: 'courier_heartbeat', courier: {...HEART(), jobs: [...HEART().jobs, HEART().jobs[0]]}},
  {...BASE, kind: 'courier_heartbeat', courier: {...HEART(), boards: [HEART().boards[0], HEART().boards[0]]}},
  {...BASE, kind: 'courier_heartbeat', courier: {...HEART(), note: 'x'}},
  {...BASE, kind: 'button_map', buttonMap: {boardKey: 'BD0001', buttons: [{buttonKey: null, buttonName: 'a\ud800', fileName: 'a.mp4'}]}},
  {...BASE, kind: 'button_map', buttonMap: {boardKey: 'BD0001', buttons: [{buttonKey: null, buttonName: 'a', fileName: 'C:\\clips\\a.mp4'}]}},
  {...BASE, kind: 'button_map', buttonMap: {boardKey: 'BD0001', buttons: Array.from({length: 101}, () => ({buttonKey: null, buttonName: 'a', fileName: 'a.mp4'}))}},
  {...BASE, kind: 'no_space', space: {job: 'recordings_up', neededBytes: 1, freeBytes: 0}},
  {...BASE, epoch: 1, kind: 'no_space', space: {job: 'logos', neededBytes: 1, freeBytes: 0}},
  {...BASE, observedAt: '2026-13-45T99:99:99Z', kind: 'no_space', space: {job: 'logos', neededBytes: 1, freeBytes: 0}},
 ];
 for (const [index, input] of bad.entries()) assert.throws(() => report.buildReport(input, KEY), {message: 'REPORT_INVALID'}, 'case ' + index);
 // A button name as he typed it in Daktronics may hold / : \ (contract 1.0, item 2; fixture 34).
 assert.equal(report.buildReport({...BASE, kind: 'button_map', buttonMap: {boardKey: 'BD0001', buttons: [{buttonKey: null, buttonName: 'Rowlett 10/15 hype', fileName: 'Rowlett hype.mp4'}]}}, KEY).message.buttonMap.buttons.length, 1);
 assert.throws(() => report.buildReport(ok, null), {message: 'REPORT_NOT_PAIRED'});
 assert.throws(() => report.buildReport({...ok, installationId: 'x'}, KEY), {message: 'REPORT_INSTALLATION_INVALID'});
 assert.throws(() => report.buildReport({...ok, reportSequence: 0}, KEY), {message: 'REPORT_COUNTER_INVALID'});
});

test('the closed delivery failure table; any other code is INTERNAL_ERROR', () => {
 assert.deepEqual({...report.deliveryFailure('FILE_IN_USE')}, {code: 'FILE_IN_USE', willRetry: true, namesJob: true});
 assert.deepEqual({...report.deliveryFailure('NOT_TAKEN')}, {code: 'NOT_TAKEN', willRetry: false, namesJob: false});
 assert.deepEqual({...report.deliveryFailure('SEVERAL_FILES')}, {code: 'SEVERAL_FILES', willRetry: false, namesJob: false});
 for (const code of ['SYNC_TIMEOUT', 'CHECKSUM_MISMATCH', 'FOLDER_MISSING', 'FOLDER_NOT_WRITABLE', 'NO_SPACE', 'INTERNAL_ERROR'])
  assert.deepEqual({...report.deliveryFailure(code)}, {code, willRetry: true, namesJob: true}, code);
 for (const other of ['BAD_NAME', undefined, null, 'C:\\x', 'toString', '__proto__', 'constructor'])
  assert.deepEqual({...report.deliveryFailure(other)}, {code: 'INTERNAL_ERROR', willRetry: true, namesJob: true}, String(other));
 // Every code the table answers is one the schema takes.
 for (const code of ['SYNC_TIMEOUT', 'NOT_TAKEN', 'SEVERAL_FILES', 'INTERNAL_ERROR']) {
  const failure = report.deliveryFailure(code);
  const built = report.buildReport({...BASE, kind: 'delivery_failed', delivery: {...DELIVERY, job: failure.namesJob ? 'hype_videos' : null}, deliveryFailure: {code: failure.code, willRetry: failure.willRetry}}, KEY);
  assert.equal(built.message.deliveryFailure.code, code);
 }
});

test('a changed schema byte refuses version 2 with REPORT_SCHEMA_MISMATCH, version 1 still builds', () => {
 const script = `
  const fs=require('node:fs'),path=require('node:path');
  const real=fs.readFileSync;
  fs.readFileSync=function(file,...rest){const bytes=real.call(this,file,...rest);if(String(file).endsWith('board-list.schema.json')){return typeof bytes==='string'?bytes+' ':Buffer.concat([bytes,Buffer.from(' ')]);}return bytes;};
  const report=require(${JSON.stringify(path.join(ROOT, 'scripts', 'lib', 'exchange-report.cjs'))});
  const key={keyId:'k2',secret:Buffer.alloc(32,7)};
  const base=${JSON.stringify(BASE)};
  let v2;try{report.buildReport({...base,kind:'no_space',space:{job:'logos',neededBytes:2,freeBytes:1}},key);v2='built';}catch(error){v2=error.message;}
  const v1=report.buildReport({...base,feedId:'123e4567-e89b-42d3-a456-426614174000',epoch:1,kind:'heartbeat',engine:{catalogSequence:null,rebindRequired:false,waitingCount:0}},key).message.contractVersion;
  process.stdout.write(JSON.stringify({v2,v1}));`;
 const run = spawnSync(process.execPath, ['-e', script], {encoding: 'utf8'});
 assert.equal(run.status, 0, run.stderr);
 assert.deepEqual(JSON.parse(run.stdout), {v2: 'REPORT_SCHEMA_MISMATCH', v1: report.REPORT_CONTRACT});
});

test('a version 2 message is deep-frozen', () => {
 const built = report.buildReport({...BASE, kind: 'courier_heartbeat', courier: HEART()}, KEY);
 const walk = value => { if (value && typeof value === 'object') { assert.ok(Object.isFrozen(value)); Object.values(value).forEach(walk); } };
 assert.ok(Object.isFrozen(built));
 walk(built.message);
 assert.ok(Object.isFrozen(built.message.courier.jobs[0]));
});

test('a part is read before the schema without running a getter: hidden, inherited, accessor and over-long fields refused', () => {
 let reads = 0;
 const hidden = {...DELIVERY, size: 1, md5: '0'.repeat(32)}; Object.defineProperty(hidden, 'note', {value: 'x', enumerable: false});
 const accessor = {...DELIVERY, md5: '0'.repeat(32)}; Object.defineProperty(accessor, 'size', {get() { reads++; return 1; }, enumerable: true});
 const proto = Object.assign(Object.create({size: 1}), DELIVERY, {md5: '0'.repeat(32)});
 const button = {buttonKey: null, buttonName: 'a', fileName: 'a.mp4'};
 const counted = new Proxy(Array.from({length: 101}, () => button), {get(target, key) { if (typeof key === 'string' && /^[0-9]+$/.test(key)) reads++; return target[key]; }});
 const boards = new Proxy(Array.from({length: 9}, (_, i) => ({boardKey: 'BD000' + i, listSequence: 1})), {get(target, key) { if (typeof key === 'string' && /^[0-9]+$/.test(key)) reads++; return target[key]; }});
 for (const input of [
  {...BASE, kind: 'delivered', delivery: hidden},
  {...BASE, kind: 'delivered', delivery: accessor},
  {...BASE, kind: 'delivered', delivery: proto},
  {...BASE, kind: 'delivered', delivery: Object.assign([], DELIVERY)},
  {...BASE, kind: 'button_map', buttonMap: {boardKey: 'BD0001', buttons: counted}},
  {...BASE, kind: 'button_map', buttonMap: {boardKey: 'BD0001', buttons: {length: 1, 0: button}}},
  {...BASE, kind: 'courier_heartbeat', courier: {...HEART(), boards}},
 ]) assert.throws(() => report.buildReport(input, KEY), {message: 'REPORT_INVALID'});
 assert.equal(reads, 0, 'no getter or list entry was read');
 // A non-enumerable extra field is a key not asked for: refused, never dropped.
 const quiet = {...DELIVERY, size: 734003200, md5: '452510c4b015175eb4cdb7398c3299b0'}; Object.defineProperty(quiet, 'note', {value: 'x', enumerable: false});
 assert.throws(() => report.buildReport({...BASE, kind: 'delivered', delivery: quiet}, KEY), {message: 'REPORT_INVALID'});
});

test('a version 2 message over 131,072 bytes is REPORT_TOO_LARGE; exactly 131,072 is written', () => {
 // The schema's bounds keep a real message near 83,000 bytes, so the size is stubbed at the one place it is made.
 const script = `
  const real=Buffer.from;
  Buffer.from=function(value,...rest){if(typeof value==='string'&&value.startsWith('{\\n  "contractVersion": "piraiders-engine-report/2"')&&process.env.PAD)return Buffer.alloc(Number(process.env.PAD),32);return real.call(Buffer,value,...rest);};
  const report=require(${JSON.stringify(path.join(ROOT, 'scripts', 'lib', 'exchange-report.cjs'))});
  try{process.stdout.write(String(report.buildReport({...${JSON.stringify(BASE)},kind:'no_space',space:{job:'logos',neededBytes:2,freeBytes:1}},{keyId:'k2',secret:Buffer.alloc(32,7)}).bytes.length));}catch(error){process.stdout.write(error.message);}`;
 const run = pad => spawnSync(process.execPath, ['-e', script], {encoding: 'utf8', env: {...process.env, PAD: String(pad)}});
 assert.equal(run(131072).stdout, '131072', run(131072).stderr);
 assert.equal(run(131073).stdout, 'REPORT_TOO_LARGE');
});
