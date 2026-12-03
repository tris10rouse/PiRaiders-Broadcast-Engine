'use strict';
// Q-073: piraiders-engine-report/3 (the courier's docs/contract/report-3.md, contract 1.1, frozen 2026-12-02). The
// producer builds `button_check`, checked against the pinned report-3 schema and B1, and rebuilds every applied case
// of the shared 1.1 fixtures, signature and all. Versions 1 and 2 are unchanged. Made-up data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const report = require('../scripts/lib/exchange-report.cjs');
const {canonicalExchangeJSON} = require('../scripts/lib/exchange-fingerprints.cjs');

const ROOT = path.join(__dirname, '..');
const SCHEMAS = path.join(ROOT, 'scripts', 'lib', 'report-schemas');
const FIXTURES = path.join(__dirname, 'fixtures', 'courier-report-3');
const CASES = path.join(FIXTURES, 'reports');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
// 1.1 uses 1.0's reports/context.json (its README), pinned with the version 2 pack.
const context = readJson(path.join(__dirname, 'fixtures', 'courier-report-2', 'reports', 'context.json'));
const KEY = {keyId: context.keys.current, secret: Buffer.from(context.keys.secretHex, 'hex')};
const COURIER = '6a1f0b2c-7d3e-4f5a-9b6c-1d2e3f4a5b6c';
const cases = () => fs.readdirSync(CASES).filter(name => fs.statSync(path.join(CASES, name)).isDirectory()).sort();
const caseFile = name => { const expected = readJson(path.join(CASES, name, 'expected.json')); return {expected, bytes: fs.readFileSync(path.join(CASES, name, expected.leaf, expected.file))}; };
const inputOf = message => { const {contractVersion, auth, ...input} = message; return input; };

const BASE = {messageId: '4b48777d-efa6-471b-ac10-3bb0a4b6dd3a', installationId: COURIER, reportEpoch: 1, reportSequence: 1,
  observedAt: '2026-12-04T16:02:11.250-06:00', engineVersion: '0.1.0', feedId: null, epoch: null};
const CHECK = (over = {}) => ({boardKey: 'BD0001', buttonCount: 2, missingCount: 1, uncheckedCount: 0, missing: ['BB0003'], ...over});

// The 1.1 reader's answer for a version 3 file (report-3.md R1, B1, B2; the mac as version 2), for the cases a
// writer could produce.
function read11(leaf, bytes) {
  if (bytes.length > report.MAX_REPORT_3_BYTES) return 'UNREADABLE';
  const message = JSON.parse(bytes.toString('utf8'));
  if (message.contractVersion !== report.REPORT_CONTRACT_3) return 'NOT_VERSION_3';
  if (!report.validateReport3(message)) return 'SCHEMA_INVALID';
  const check = message.buttonCheck;
  if (check.missingCount + check.uncheckedCount > check.buttonCount || check.missing.length > check.missingCount) return 'SCHEMA_INVALID';
  const {auth, ...unsigned} = message;
  if (auth.keyId !== context.keys.current || auth.mac !== crypto.createHmac('sha256', KEY.secret).update(canonicalExchangeJSON(unsigned), 'utf8').digest('hex')) return 'NOT_AUTHORIZED';
  if (message.installationId !== leaf) return 'NAME_MISMATCH';
  if (!context.installations[leaf].boards.includes(check.boardKey)) return 'NOT_PUBLISHED';
  return 'applied';
}

test('the report-3 schema and the shared 1.1 fixtures are the frozen bytes', () => {
  const pinned = readJson(path.join(SCHEMAS, 'provenance-3.json'));
  assert.equal(pinned.contract, report.REPORT_CONTRACT_3);
  assert.deepEqual(pinned.schemas.map(schema => schema.file), ['report-3.schema.json']);
  const bytes = fs.readFileSync(path.join(SCHEMAS, 'report-3.schema.json'));
  assert.equal(bytes.length, pinned.schemas[0].bytes);
  assert.equal(sha(bytes), pinned.schemas[0].sourceSha256);
  assert.equal(sha(bytes), '6f4087da111ab508f04dc3051597f60ae6a8f3ed1707f0c3235f19b2a7ac7b7e');
  const pack = readJson(path.join(FIXTURES, 'PROVENANCE.json'));
  assert.equal(pack.files.length, 36);
  for (const file of pack.files) {
    const fileBytes = fs.readFileSync(path.join(FIXTURES, ...file.path.split('/')));
    assert.equal(fileBytes.length, file.bytes, file.path);
    assert.equal(sha(fileBytes), file.sha256, file.path);
  }
  // Every case directory is in the pack, and nothing else is there.
  const listed = new Set(pack.files.map(file => file.path.split('/')[1]));
  assert.deepEqual([...listed].sort(), cases());
  const run = spawnSync('git', ['check-attr', 'text', '--', 'scripts/lib/report-schemas/report-3.schema.json', 'tests/fixtures/courier-report-3/reports/01-button-check/expected.json'], {cwd: ROOT, encoding: 'utf8'});
  if (!run.error && run.status === 0) assert.equal((run.stdout.match(/: text: unset/g) || []).length, 2, run.stdout);
});

test('every applied 1.1 fixture is rebuilt, signature and all, and read back as applied', () => {
  let count = 0;
  for (const name of cases()) {
    const {expected, bytes} = caseFile(name);
    if (expected.result !== 'applied') continue;
    const want = JSON.parse(bytes.toString('utf8'));
    const built = report.buildReport(inputOf(want), KEY);
    // Case 15: a 1.1 courier's heartbeat is a 1.0 heartbeat, version 2, unchanged.
    assert.equal(built.message.contractVersion, name.startsWith('15-') ? report.REPORT_CONTRACT_2 : report.REPORT_CONTRACT_3, name);
    assert.deepEqual(JSON.parse(JSON.stringify(built.message)), want, name);
    assert.equal(built.fileName, expected.file, name);
    if (!name.startsWith('15-')) assert.equal(read11(expected.leaf, built.bytes), 'applied', name);
    // Case 16 is printed as the Engine prints (two spaces): the very bytes, the biggest check the schema allows.
    if (name.startsWith('16-')) { assert.ok(built.bytes.equals(bytes), name); assert.ok(bytes.length < report.MAX_REPORT_3_BYTES); }
    count++;
  }
  assert.equal(count, 9);
});

test('every refused 1.1 fixture is refused, and the builder never builds one', () => {
  const seen = {};
  for (const name of cases()) {
    const {expected, bytes} = caseFile(name);
    if (expected.result === 'applied') continue;
    seen[expected.result] = (seen[expected.result] || 0) + 1;
    if (expected.result === 'UNREADABLE') { assert.ok(bytes.length > report.MAX_REPORT_3_BYTES, name); continue; }
    const message = JSON.parse(bytes.toString('utf8'));
    if (expected.result === 'SCHEMA_INVALID') {
      if (message.contractVersion === report.REPORT_CONTRACT_2) assert.equal(report.validateReport2(message), false, name);
      else assert.equal(read11(expected.leaf, bytes), 'SCHEMA_INVALID', name);
      // The version follows the kind: a heartbeat written as version 3 is built as version 2, a button check written
      // as version 2 is built as version 3; a refused button check part is never built.
      const kindVersion = message.kind === 'button_check' ? report.REPORT_CONTRACT_3 : report.REPORT_CONTRACT_2;
      if (message.contractVersion !== kindVersion) assert.equal(report.buildReport(inputOf(message), KEY).message.contractVersion, kindVersion, name);
      else assert.throws(() => report.buildReport(inputOf(message), KEY), {message: 'REPORT_INVALID'}, name);
    } else {
      assert.equal(read11(expected.leaf, bytes), expected.result, name);
      // Built afresh with the right key, the wrong mac is not reproduced; a board not served is the reader's call (B2).
      const built = report.buildReport(inputOf(message), KEY);
      if (expected.result === 'NOT_AUTHORIZED') assert.notEqual(built.message.auth.mac, message.auth.mac, name);
      else assert.equal(read11(expected.leaf, built.bytes), expected.result, name);
    }
  }
  assert.deepEqual(seen, {SCHEMA_INVALID: 6, NOT_PUBLISHED: 1, UNREADABLE: 1, NOT_AUTHORIZED: 1});
});

test('B1 and an exact part: counts over the buttons, more keys than missing, a name, a key twice or a field more are refused', () => {
  assert.equal(report.buildReport({...BASE, kind: 'button_check', buttonCheck: CHECK()}, KEY).message.contractVersion, report.REPORT_CONTRACT_3);
  const inherited = Object.assign(Object.create({note: 'x'}), CHECK());
  const hidden = CHECK(); Object.defineProperty(hidden, 'note', {value: 'x', enumerable: false});
  let reads = 0;
  const accessor = CHECK(); Object.defineProperty(accessor, 'buttonCount', {get() { reads++; return 2; }, enumerable: true});
  for (const [index, buttonCheck] of [
    CHECK({missingCount: 2, uncheckedCount: 1}),
    CHECK({missing: ['BB0003', 'BB0007']}),
    CHECK({missing: ['Opening hype']}),
    CHECK({missingCount: 2, missing: ['BB0003', 'BB0003']}),
    CHECK({missing: [3]}),
    CHECK({buttonCount: 101, missingCount: 0, missing: []}),
    CHECK({buttonCount: 2.5}),
    CHECK({boardKey: 'Stadium'}),
    {...CHECK(), note: 'C:\\clips'},
    {...CHECK(), buttonName: 'Opening hype'},
    inherited, hidden, accessor,
    Object.assign([], CHECK()),
    CHECK({missing: {length: 1, 0: 'BB0003'}}),
    CHECK({missingCount: 100, buttonCount: 100, missing: Array.from({length: 101}, (_, i) => 'BB' + String(i).padStart(4, '0'))}),
    null,
  ].entries()) assert.throws(() => report.buildReport({...BASE, kind: 'button_check', buttonCheck}, KEY), {message: 'REPORT_INVALID'}, 'case ' + index);
  assert.equal(reads, 0, 'no getter was read');
  // A field more in the envelope is refused too.
  assert.throws(() => report.buildReport({...BASE, epoch: 1, kind: 'button_check', buttonCheck: CHECK()}, KEY), {message: 'REPORT_INVALID'});
  assert.throws(() => report.buildReport({...BASE, kind: 'button_check', buttonCheck: CHECK()}, null), {message: 'REPORT_NOT_PAIRED'});
});

test('the missing keys are copied and sorted (B2: the writer sorts); the caller\'s list is untouched', () => {
  const missing = ['BB0100', 'BB00009', 'BB0003'];
  const built = report.buildReport({...BASE, kind: 'button_check', buttonCheck: CHECK({buttonCount: 5, missingCount: 4, missing})}, KEY);
  assert.deepEqual(built.message.buttonCheck.missing, ['BB00009', 'BB0003', 'BB0100']);
  assert.deepEqual(missing, ['BB0100', 'BB00009', 'BB0003']);
  assert.ok(Object.isFrozen(built.message.buttonCheck.missing));
  assert.deepEqual({...report.buttonCheckPart(CHECK({missing: []}))}, CHECK({missing: []}));
});

test('versions 1 and 2 are unchanged: their kinds stay theirs, and button_check is version 3 only', () => {
  const feed = {feedId: '123e4567-e89b-42d3-a456-426614174000', epoch: 1};
  assert.equal(report.buildReport({...BASE, ...feed, kind: 'heartbeat', engine: {catalogSequence: null, rebindRequired: false, waitingCount: 0}}, KEY).message.contractVersion, report.REPORT_CONTRACT);
  assert.equal(report.buildReport({...BASE, kind: 'no_space', space: {job: 'logos', neededBytes: 2, freeBytes: 1}}, KEY).message.contractVersion, report.REPORT_CONTRACT_2);
  assert.deepEqual([...report.KINDS_2], ['delivered', 'delivery_failed', 'no_space', 'button_map', 'courier_heartbeat']);
  assert.deepEqual([...report.KINDS_3], ['button_check']);
  // The Engine with its courier module checks with its feed (fixture 05).
  const engine = report.buildReport({...BASE, ...feed, kind: 'button_check', buttonCheck: CHECK({boardKey: 'BD0002'})}, KEY);
  assert.deepEqual([engine.message.feedId, engine.message.epoch], [feed.feedId, feed.epoch]);
  // A version 3 message is not a version 2 or version 1 message.
  assert.equal(report.validateReport2({...engine.message, contractVersion: report.REPORT_CONTRACT_2}), false);
  assert.equal(report.validateReport({...engine.message, contractVersion: report.REPORT_CONTRACT}), false);
  assert.equal(report.validateReport3({...engine.message, kind: 'courier_heartbeat'}), false);
});

test('a changed report-3 schema byte refuses version 3 with REPORT_SCHEMA_MISMATCH; versions 1 and 2 still build', () => {
  const script = `
    const fs=require('node:fs');
    const real=fs.readFileSync;
    fs.readFileSync=function(file,...rest){const bytes=real.call(this,file,...rest);if(String(file).endsWith('report-3.schema.json')){return typeof bytes==='string'?bytes+' ':Buffer.concat([bytes,Buffer.from(' ')]);}return bytes;};
    const report=require(${JSON.stringify(path.join(ROOT, 'scripts', 'lib', 'exchange-report.cjs'))});
    const key={keyId:'k2',secret:Buffer.alloc(32,7)};
    const base=${JSON.stringify(BASE)};
    let v3;try{report.buildReport({...base,kind:'button_check',buttonCheck:${JSON.stringify(CHECK())}},key);v3='built';}catch(error){v3=error.message;}
    const v2=report.buildReport({...base,kind:'no_space',space:{job:'logos',neededBytes:2,freeBytes:1}},key).message.contractVersion;
    const v1=report.buildReport({...base,feedId:'123e4567-e89b-42d3-a456-426614174000',epoch:1,kind:'heartbeat',engine:{catalogSequence:null,rebindRequired:false,waitingCount:0}},key).message.contractVersion;
    process.stdout.write(JSON.stringify({v3,v2,v1}));`;
  const run = spawnSync(process.execPath, ['-e', script], {encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), {v3: 'REPORT_SCHEMA_MISMATCH', v2: report.REPORT_CONTRACT_2, v1: report.REPORT_CONTRACT});
});

test('a report-3 schema byte changed in place (same length) is REPORT_SCHEMA_MISMATCH, by its SHA-256 alone', () => {
  // The title's text loses one letter's case: the length is the same, so only the pinned SHA-256 can tell.
  const script = `
    const fs=require('node:fs');
    const real=fs.readFileSync;
    fs.readFileSync=function(file,...rest){const bytes=real.call(this,file,...rest);if(String(file).endsWith('report-3.schema.json')){const text=bytes.toString('utf8').replace('"title": "From','"title": "from');if(text.length!==bytes.toString('utf8').length||text===bytes.toString('utf8'))throw Error('stub');return typeof bytes==='string'?text:Buffer.from(text,'utf8');}return bytes;};
    const report=require(${JSON.stringify(path.join(ROOT, 'scripts', 'lib', 'exchange-report.cjs'))});
    let v3;try{report.buildReport({...${JSON.stringify(BASE)},kind:'button_check',buttonCheck:${JSON.stringify(CHECK())}},{keyId:'k2',secret:Buffer.alloc(32,7)});v3='built';}catch(error){v3=error.message;}
    process.stdout.write(v3);`;
  const run = spawnSync(process.execPath, ['-e', script], {encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, 'REPORT_SCHEMA_MISMATCH');
});

test('a version 3 envelope is checked as version 2\'s: a bad observedAt, engineVersion or messageId is refused', () => {
  for (const [index, over] of [{observedAt: '2026-13-45T99:99:99Z'}, {observedAt: '2026-12-04 16:02:11'}, {observedAt: '2026-12-04T16:02:11.2500-06:00'},
    {engineVersion: 'v 1'}, {messageId: 'x'}, {feedId: 'x', epoch: 1}, {feedId: '123e4567-e89b-42d3-a456-426614174000', epoch: null}].entries())
    assert.throws(() => report.buildReport({...BASE, ...over, kind: 'button_check', buttonCheck: CHECK()}, KEY), {message: 'REPORT_INVALID'}, 'case ' + index);
});

test('a version 3 message over 16,384 bytes is REPORT_TOO_LARGE; exactly 16,384 is built', () => {
  // The schema keeps a real check near 3,000 bytes, so the size is stubbed at the one place it is made.
  const script = `
    const real=Buffer.from;
    Buffer.from=function(value,...rest){if(typeof value==='string'&&value.startsWith('{\\n  "contractVersion": "piraiders-engine-report/3"')&&process.env.PAD)return Buffer.alloc(Number(process.env.PAD),32);return real.call(Buffer,value,...rest);};
    const report=require(${JSON.stringify(path.join(ROOT, 'scripts', 'lib', 'exchange-report.cjs'))});
    try{process.stdout.write(String(report.buildReport({...${JSON.stringify(BASE)},kind:'button_check',buttonCheck:${JSON.stringify(CHECK())}},{keyId:'k2',secret:Buffer.alloc(32,7)}).bytes.length));}catch(error){process.stdout.write(error.message);}`;
  const run = pad => spawnSync(process.execPath, ['-e', script], {encoding: 'utf8', env: {...process.env, PAD: String(pad)}});
  assert.equal(run(16384).stdout, '16384', run(16384).stderr);
  assert.equal(run(16385).stdout, 'REPORT_TOO_LARGE');
});
