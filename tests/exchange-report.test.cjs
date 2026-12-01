'use strict';
// Q-051: the piraiders-engine-report/1 producer against the Scheduler's report schema,
// its probes and its 8.7 fixture pack (all copied byte-identical, made-up data only).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const report = require('../scripts/lib/exchange-report.cjs');
const {parseExchangeJSON} = require('../scripts/lib/exchange-json.cjs');

const ROOT = path.join(__dirname, '..');
const CONTRACT = path.join(__dirname, 'fixtures', 'scheduler-report-contract');
const PACK = path.join(CONTRACT, 'engine-reports');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
// The pack's README: the current key k2 as the owner would type it, and the old secret.
const CODE = 'R45J YHJO JNPW A4MC SOSL LRWX 5D4Q UGZM HVHF 6YDR QKJ2 JNOG 27UA';
const K2 = {keyId: 'k2', secret: report.decodePairingCode(CODE)};
const OLD_SECRET = Buffer.from('00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff', 'hex');
const INSTALLATION = '0f1e2d3c-4b5a-4968-a7b6-c5d4e3f2a1b0';
const SUBJECT = {selectionId: 'sel_' + 'b'.repeat(32), generation: 'e1-g0000000017-' + 'a'.repeat(12), generationSequence: 17, manifestSha256: '1'.repeat(64), playbackFingerprint: 'e'.repeat(64)};
const BASE = {installationId: INSTALLATION, reportEpoch: 1, reportSequence: 1, messageId: '9b2f6c1e-3d4a-4f5b-8c6d-000000000001', observedAt: '2026-11-20T11:58:10.120-06:00', engineVersion: '1.4.1', feedId: '123e4567-e89b-42d3-a456-426614174000', epoch: 1};
const prepared = extra => Object.assign(clone(BASE), {kind: 'prepared', subject: clone(SUBJECT)}, extra);
const failed = failure => Object.assign(clone(BASE), {kind: 'preparation_failed', subject: clone(SUBJECT), failure});

// Every file of the 8.7 pack, and how the Engine stands to it. A file added to the pack
// without a line here fails the coverage test.
const SAME_BYTES = 'the Engine writes these exact bytes under this name';
const PACK_FILES = {
 '01-prepared/read1/r1-s0000000001.json': SAME_BYTES,
 '02-preparation-failed/read1/r1-s0000000001.json': SAME_BYTES,
 '03-update-available/read1/r1-s0000000001.json': SAME_BYTES,
 '04-heartbeat/read1/r1-s0000000001.json': SAME_BYTES,
 '10-unreadable/read1/r1-s0000000001.json': 'not producible: a duplicate key (the Engine serializes one object; every output parses strictly)',
 '10-unreadable/read2/r1-s0000000001.json': 'not producible: a duplicate key (the Engine serializes one object; every output parses strictly)',
 '11-unknown-version/read1/r1-s0000000001.json': 'not producible: the Engine always writes piraiders-engine-report/1, and always signs',
 '12-schema-invalid/read1/r1-s0000000001.json': 'not producible: free text in an extra field (the Engine picks fields by name), and unsigned',
 '13-name-mismatch/read1/r1-s0000000002.json': 'same bytes, but the Engine names them from the message (r1-s0000000001.json), so R3 never fires',
 '14-feed-mismatch/read1/r1-s0000000001.json': SAME_BYTES,
 '15-not-published/read1/r1-s0000000001.json': SAME_BYTES,
 '16-not-authorized/read1/r1-s0000000001.json': 'not producible: its mac is not the HMAC of the message under k2',
 '17-message-conflict/read1/r1-s0000000001.json': SAME_BYTES,
 '17-message-conflict/read2/r1-s0000000001.json': SAME_BYTES,
 '17-message-conflict/read2/r1-s0000000002.json': 'same bytes for the same inputs; a reused messageId is the caller\'s (a new random UUID per message, Q-052)',
 '18-sequence-conflict/read1/r1-s0000000001.json': SAME_BYTES,
 '18-sequence-conflict/read2/r1-s0000000001.json': 'same bytes for the same inputs; a repeated sequence is ruled out by nextReportCounter',
 '19-stale/read1/r1-s0000000003.json': SAME_BYTES,
 '19-stale/read2/r1-s0000000002.json': SAME_BYTES,
 '20-partial-then-whole/read1/r1-s0000000001.json': 'not producible: half a file (Drive for desktop still copying; Q-053)',
 '20-partial-then-whole/read2/r1-s0000000001.json': 'compact JSON: the Engine writes it two-space indented, with the same mac',
 '21-partial-never-whole/read1/r1-s0000000001.json': 'not producible: half a file (Drive for desktop still copying; Q-053)',
 '21-partial-never-whole/read2/r1-s0000000001.json': 'not producible: half a file (Drive for desktop still copying; Q-053)',
 '22-new-report-epoch/read1/r1-s0000000040.json': SAME_BYTES,
 '22-new-report-epoch/read2/r2-s0000000001.json': SAME_BYTES,
 '23-mode-b-keys/read1/r1-s0000000001.json': SAME_BYTES,
 '23-mode-b-keys/read1/r1-s0000000002.json': 'same bytes only when signed with the current secret under the retired name k1; the Engine keeps one key',
 '23-mode-b-keys/read1/r1-s0000000003.json': 'same bytes only when signed with the old secret as k1; re-pairing replaces it',
 '24-shared-with-a-third-account/read1/r1-s0000000001.json': 'not producible: unsigned (mode A); the Engine is mode B only',
 '25-newest-revision-by-the-owner/read1/r1-s0000000001.json': 'not producible: unsigned (mode A); the Engine is mode B only',
 '25-newest-revision-by-the-owner/read1/r1-s0000000002.json': 'not producible: unsigned (mode A); the Engine is mode B only',
 '26-heartbeat-old-feed/read1/r1-s0000000001.json': SAME_BYTES,
 '27-validation-failed-null/read1/r1-s0000000001.json': SAME_BYTES,
 '28-second-heartbeat-replaces/read1/r1-s0000000001.json': SAME_BYTES,
 '28-second-heartbeat-replaces/read2/r1-s0000000002.json': SAME_BYTES,
};
const packBytes = name => fs.readFileSync(path.join(PACK, ...name.split('/')));
const packMessage = name => JSON.parse(packBytes(name));
const rebuild = (name, key = K2) => report.buildReport(packMessage(name), key);

test('the copied report schema, probes and 8.7 pack match their pinned SHA-256s', () => {
 const schemaBytes = fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'report-schemas', 'report.schema.json'));
 const pinned = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'report-schemas', 'provenance.json'), 'utf8'));
 assert.equal(pinned.contract, report.REPORT_CONTRACT);
 assert.equal(sha(schemaBytes), pinned.schemas[0].sourceSha256);
 assert.equal(sha(schemaBytes), 'b028199a642c59891037df1634fcf4fcac0359c0a83032a3ec6e05e447c032dd');
 const pack = JSON.parse(fs.readFileSync(path.join(CONTRACT, 'PROVENANCE.json'), 'utf8'));
 assert.equal(pack.files.length, 83);
 for (const file of pack.files) {
  const bytes = fs.readFileSync(path.join(CONTRACT, ...file.path.split('/')));
  assert.equal(bytes.length, file.bytes, file.path);
  assert.equal(sha(bytes), file.sha256, file.path);
 }
 assert.equal(pack.files.find(file => file.path === 'report-probes.js').sha256, 'a66d77353c18871feefa00d07454c264b32f3d255aff8617a786a8675a54261e');
});

test('the referenced selection $defs are the same in the Engine and the Scheduler copies', () => {
 const engine = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'exchange-schemas', 'selection.schema.json'), 'utf8'));
 const pinned = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'report-schemas', 'provenance.json'), 'utf8'));
 const schema = fs.readFileSync(path.join(ROOT, 'scripts', 'lib', 'report-schemas', 'report.schema.json'), 'utf8');
 const used = [...new Set([...schema.matchAll(/selection\.schema\.json#\/\$defs\/([A-Za-z0-9]+)/g)].map(match => match[1]))].sort();
 assert.deepEqual(used, [...pinned.selectionDefs].sort());
 assert.deepEqual(engine.$defs.feedId, {type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'});
 assert.deepEqual(engine.$defs.epoch, {type: 'integer', minimum: 1, maximum: 999999});
 assert.deepEqual(engine.$defs.seq, {type: 'integer', minimum: 1, maximum: 9999999999});
 assert.deepEqual(engine.$defs.selectionId, {type: 'string', pattern: '^sel_[0-9a-f]{32}$'});
 assert.deepEqual(engine.$defs.generation, {type: 'string', pattern: '^e[0-9]{1,6}-g[0-9]{10}-[0-9a-f]{12}$'});
 assert.deepEqual(engine.$defs.sha256, {type: 'string', pattern: '^[0-9a-f]{64}$'});
});

test('the Scheduler\'s report probes pass against the Engine\'s copies', () => {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-probes-'));
 try {
  fs.copyFileSync(path.join(CONTRACT, 'report-probes.js'), path.join(dir, 'report-probes.js'));
  fs.copyFileSync(path.join(ROOT, 'scripts', 'lib', 'report-schemas', 'report.schema.json'), path.join(dir, 'report.schema.json'));
  fs.copyFileSync(path.join(ROOT, 'scripts', 'lib', 'exchange-schemas', 'selection.schema.json'), path.join(dir, 'selection.schema.json'));
  const run = spawnSync(process.execPath, [path.join(dir, 'report-probes.js'), path.join(ROOT, 'node_modules')], {encoding: 'utf8', timeout: 60000});
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /all as expected/);
  assert.equal((run.stdout.match(/^PASS /gm) || []).length, 30);
 } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('every file of the 8.7 pack is accounted for', () => {
 const found = [];
 for (const name of fs.readdirSync(PACK).filter(entry => /^\d\d-/.test(entry)))
  for (const read of fs.readdirSync(path.join(PACK, name)).filter(entry => entry.startsWith('read')))
   for (const file of fs.readdirSync(path.join(PACK, name, read))) found.push(`${name}/${read}/${file}`);
 assert.deepEqual(found.sort(), Object.keys(PACK_FILES).sort());
 assert.equal(new Set(found.map(file => file.split('/')[0])).size, 23);
});

test('the Engine writes byte-identical files for every pack file it can produce', () => {
 const same = Object.keys(PACK_FILES).filter(name => PACK_FILES[name] === SAME_BYTES);
 assert.equal(same.length, 18);
 for (const name of same) {
  const out = rebuild(name);
  assert.ok(out.bytes.equals(packBytes(name)), name);
  assert.equal(out.fileName, name.split('/').pop(), name);
  assert.ok(report.validateReport(out.message), name);
 }
});

test('the Engine reproduces the signed pack files it would name or lay out differently', () => {
 const named = rebuild('13-name-mismatch/read1/r1-s0000000002.json');
 assert.ok(named.bytes.equals(packBytes('13-name-mismatch/read1/r1-s0000000002.json')));
 assert.equal(named.fileName, 'r1-s0000000001.json');
 for (const name of ['17-message-conflict/read2/r1-s0000000002.json', '18-sequence-conflict/read2/r1-s0000000001.json'])
  assert.ok(rebuild(name).bytes.equals(packBytes(name)), name);
 const compact = '20-partial-then-whole/read2/r1-s0000000001.json', out = rebuild(compact);
 assert.equal(out.message.auth.mac, packMessage(compact).auth.mac);
 assert.deepEqual(clone(out.message), packMessage(compact));
 assert.ok(!out.bytes.equals(packBytes(compact)));
 // Case 23: the Engine's signing gives the same mac with the key each file names.
 assert.ok(rebuild('23-mode-b-keys/read1/r1-s0000000002.json', {keyId: 'k1', secret: K2.secret}).bytes.equals(packBytes('23-mode-b-keys/read1/r1-s0000000002.json')));
 assert.ok(rebuild('23-mode-b-keys/read1/r1-s0000000003.json', {keyId: 'k1', secret: OLD_SECRET}).bytes.equals(packBytes('23-mode-b-keys/read1/r1-s0000000003.json')));
});

test('the pack files the Engine cannot produce are not what it writes', () => {
 assert.notEqual(rebuild('16-not-authorized/read1/r1-s0000000001.json').message.auth.mac, packMessage('16-not-authorized/read1/r1-s0000000001.json').auth.mac);
 const version = rebuild('11-unknown-version/read1/r1-s0000000001.json');
 assert.equal(packMessage('11-unknown-version/read1/r1-s0000000001.json').contractVersion, 'piraiders-engine-report/2');
 assert.equal(version.message.contractVersion, 'piraiders-engine-report/1');
 const text = rebuild('12-schema-invalid/read1/r1-s0000000001.json');
 assert.equal(Object.hasOwn(text.message, 'note'), false);
 assert.ok(!text.bytes.toString('utf8').includes('Coach'));
 for (const name of ['24-shared-with-a-third-account/read1/r1-s0000000001.json', '25-newest-revision-by-the-owner/read1/r1-s0000000001.json']) {
  assert.equal(Object.hasOwn(packMessage(name), 'auth'), false);
  assert.throws(() => report.buildReport(packMessage(name), null), {message: 'REPORT_NOT_PAIRED'});
  assert.ok(Object.hasOwn(rebuild(name).message, 'auth'));
 }
 for (const name of ['10-unreadable/read1/r1-s0000000001.json', '20-partial-then-whole/read1/r1-s0000000001.json', '21-partial-never-whole/read2/r1-s0000000001.json'])
  assert.throws(() => parseExchangeJSON(packBytes(name)), {message: 'METADATA_INVALID'}, name);
 for (const name of Object.keys(PACK_FILES).filter(name => PACK_FILES[name] === SAME_BYTES)) parseExchangeJSON(rebuild(name).bytes);
});

test('the pairing code decodes as 8.2 says and anything else is refused', () => {
 assert.equal(K2.secret.toString('hex'), '8f3a9c1d2e4b5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8');
 const plain = CODE.replace(/ /g, '');
 for (const typed of [plain, plain.toLowerCase(), CODE.replace(/ /g, '-'), ' ' + CODE.toLowerCase() + '\n'])
  assert.ok(report.decodePairingCode(typed).equals(K2.secret), typed);
 for (const bad of ['', plain.slice(0, 51), plain + 'A', plain.slice(0, 51) + '1', plain.slice(0, 51) + '0', plain.slice(0, 51) + 'B', plain.slice(0, 51) + '=', plain + '====', null, 42])
  assert.throws(() => report.decodePairingCode(bad), {message: 'REPORT_PAIRING_CODE_INVALID'}, String(bad));
});

test('nothing is built without a lowercase UUID v4 installation id and a paired key (E7)', () => {
 for (const id of [INSTALLATION.toUpperCase(), '0f1e2d3c-4b5a-1968-a7b6-c5d4e3f2a1b0', '0f1e2d3c-4b5a-4968-c7b6-c5d4e3f2a1b0', 'reports', '', undefined])
  assert.throws(() => report.buildReport(prepared({installationId: id}), K2), {message: 'REPORT_INSTALLATION_INVALID'}, String(id));
 for (const key of [null, {}, {keyId: 'k2'}, {keyId: 'k2', secret: K2.secret.subarray(0, 31)}, {keyId: 'key2', secret: K2.secret}, {keyId: 'k2', secret: K2.secret.toString('hex')}])
  assert.throws(() => report.buildReport(prepared(), key), {message: 'REPORT_NOT_PAIRED'});
 assert.equal(report.isInstallationId(INSTALLATION), true);
});

test('messages carry only the contract\'s fields, signed over JCS without auth, and pass the schema', () => {
 const out = report.buildReport(prepared({note: 'Coach said hi', path: 'C:\\x', contractVersion: 'other'}), K2);
 assert.deepEqual(Object.keys(out.message), ['contractVersion', 'messageId', 'installationId', 'reportEpoch', 'reportSequence', 'observedAt', 'engineVersion', 'feedId', 'epoch', 'kind', 'subject', 'auth']);
 const {auth, ...unsigned} = clone(out.message);
 const keys = value => value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + keys(value[key])).join(',') + '}' : JSON.stringify(value);
 assert.equal(auth.mac, crypto.createHmac('sha256', K2.secret).update(keys(unsigned)).digest('hex'));
 assert.equal(auth.alg, 'HMAC-SHA256');
 assert.equal(out.bytes.toString('utf8'), JSON.stringify(out.message, null, 2) + '\n');
 assert.ok(out.bytes.length <= report.MAX_REPORT_BYTES);
 assert.ok(Object.isFrozen(out.message.subject));
 const subject = Object.assign(clone(SUBJECT), {label: 'Senior Night'});
 assert.deepEqual(Object.keys(report.buildReport(prepared({subject}), K2).message.subject), Object.keys(SUBJECT));
 const beat = report.buildReport(Object.assign(clone(BASE), {kind: 'heartbeat', subject: clone(SUBJECT), engine: {catalogSequence: null, rebindRequired: true, waitingCount: 3, crew: 'x'}}), K2).message;
 assert.equal(Object.hasOwn(beat, 'subject'), false);
 assert.deepEqual(clone(beat.engine), {catalogSequence: null, rebindRequired: true, waitingCount: 3});
 for (const bad of [failed({code: 'TIMEOUT', detail: 'took ages', willRetry: true}), failed({code: 'ON_FIRE', detail: null, willRetry: false}), prepared({observedAt: '2026-11-20 18:52:10'}),
  prepared({messageId: 'not-a-uuid'}), prepared({engineVersion: 'version one'}), Object.assign(clone(BASE), {kind: 'update_available', subject: clone(SUBJECT)}), Object.assign(clone(BASE), {kind: 'heartbeat'}), prepared({kind: 'launched'})])
  assert.throws(() => report.buildReport(bad, K2), {message: /^REPORT_INVALID$/});
 for (const counter of [{reportEpoch: 0}, {reportSequence: 0}, {reportSequence: 10000000000}, {reportEpoch: 1000000}, {reportSequence: 1.5}])
  assert.throws(() => report.buildReport(prepared(counter), K2), {message: 'REPORT_COUNTER_INVALID'});
});

test('the closed failure map of 8.4a, one row at a time', () => {
 const asset = 'a'.repeat(64), map = report.reportFailure;
 const rows = [
  [{condition: 'wait-timeout'}, {code: 'TIMEOUT', detail: null, willRetry: true}],
  [{condition: 'wait-timeout', willRetry: false}, {code: 'TIMEOUT', detail: null, willRetry: true}],
  [{condition: 'manifest-gone'}, {code: 'MANIFEST_MISSING', detail: null, willRetry: false}],
  [{condition: 'manifest-mismatch'}, {code: 'MANIFEST_MISMATCH', detail: null, willRetry: false}],
  [{condition: 'asset-missing', assetSha256: asset}, {code: 'ASSET_MISSING', detail: asset, willRetry: false}],
  [{condition: 'asset-mismatch', assetSha256: asset, willRetry: true}, {code: 'ASSET_MISMATCH', detail: asset, willRetry: true}],
  [{condition: 'gate-refused', rule: 'V12'}, {code: 'VALIDATION_FAILED', detail: 'V12', willRetry: false}],
  [{condition: 'gate-refused', rule: 'V20'}, {code: 'VALIDATION_FAILED', detail: 'V20', willRetry: false}],
  [{condition: 'gate-refused'}, {code: 'VALIDATION_FAILED', detail: null, willRetry: false}],
  [{condition: 'gate-refused', rule: 'SELECTION_REFERENCES_INVALID'}, {code: 'VALIDATION_FAILED', detail: null, willRetry: false}],
  [{condition: 'gate-refused', rule: 'V21'}, {code: 'VALIDATION_FAILED', detail: null, willRetry: false}],
  [{condition: 'decode-failed', assetSha256: asset}, {code: 'DECODE_FAILED', detail: asset, willRetry: false}],
  ...['bytes', 'dimensions', 'pixels', 'occurrences', 'assets', 'total_bytes'].map(bound => [{condition: 'limit', bound}, {code: 'LIMIT_EXCEEDED', detail: bound, willRetry: false}]),
  [{condition: 'time-budget', budget: 'decode'}, {code: 'LIMIT_EXCEEDED', detail: 'decode_time', willRetry: false}],
  [{condition: 'time-budget', budget: 'prepare'}, {code: 'LIMIT_EXCEEDED', detail: 'prepare_time', willRetry: false}],
  [{condition: 'storage-full'}, {code: 'STORAGE_FULL', detail: null, willRetry: false}],
  [{condition: 'PREPARE_FAILED'}, {code: 'INTERNAL_ERROR', detail: null, willRetry: false}],
  [{condition: 'asset-missing', assetSha256: 'Senior Night slide 01.png'}, {code: 'INTERNAL_ERROR', detail: null, willRetry: false}],
  [{condition: 'decode-failed'}, {code: 'INTERNAL_ERROR', detail: null, willRetry: false}],
  [{condition: 'limit', bound: 'decode_time'}, {code: 'INTERNAL_ERROR', detail: null, willRetry: false}],
  [{condition: 'time-budget', budget: 'forever'}, {code: 'INTERNAL_ERROR', detail: null, willRetry: false}],
  [undefined, {code: 'INTERNAL_ERROR', detail: null, willRetry: false}],
  [{condition: 'toString'}, {code: 'INTERNAL_ERROR', detail: null, willRetry: false}],
 ];
 for (const [condition, expected] of rows) {
  const failure = map(condition);
  assert.deepEqual({...failure}, expected, JSON.stringify(condition));
  assert.ok(report.validateReport(clone(report.buildReport(failed(failure), K2).message)), JSON.stringify(condition));
 }
});

test('a wait clock sends one TIMEOUT per descriptor after 15 minutes, never a second (E4)', () => {
 const minute = 60000, t0 = Date.UTC(2026, 10, 20, 18), other = Object.assign(clone(SUBJECT), {generation: 'e1-g0000000018-' + 'd'.repeat(12), generationSequence: 18});
 const clock = report.createWaitClock();
 assert.equal(clock.observe(SUBJECT, t0), 'waiting');
 assert.equal(clock.observe(SUBJECT, t0 + 15 * minute - 1), 'waiting');
 assert.equal(clock.observe(other, t0 + 10 * minute), 'waiting');
 assert.equal(clock.observe(Object.assign(clone(SUBJECT), {extra: 'ignored'}), t0 + 15 * minute), 'timeout');
 assert.equal(clock.observe(SUBJECT, t0 + 16 * minute), 'waiting');
 assert.equal(clock.observe(SUBJECT, t0 + 120 * minute), 'waiting');
 clock.ended(SUBJECT);
 assert.equal(clock.observe(SUBJECT, t0 + 200 * minute), 'waiting');
 assert.equal(clock.observe(SUBJECT, t0 + 300 * minute), 'waiting');
 assert.equal(clock.observe(other, t0 + 24 * minute), 'waiting');
 clock.ended(other);
 assert.equal(clock.observe(other, t0 + 30 * minute), 'waiting');
 const restored = report.createWaitClock(JSON.parse(JSON.stringify(clock.snapshot())));
 assert.equal(restored.observe(SUBJECT, t0 + 999 * minute), 'waiting');
 assert.equal(restored.observe(other, t0 + 45 * minute), 'timeout');
 assert.throws(() => clock.observe(SUBJECT, NaN), {message: 'REPORT_TIME_INVALID'});
});

test('counters only go up and E6 recovers a lost epoch without reusing one', () => {
 assert.deepEqual(report.nextReportCounter({reportEpoch: 3, reportSequence: 0}), {reportEpoch: 3, reportSequence: 1});
 assert.deepEqual(report.nextReportCounter({reportEpoch: 3, reportSequence: 41}), {reportEpoch: 3, reportSequence: 42});
 assert.deepEqual(report.nextReportCounter({reportEpoch: 3, reportSequence: 9999999999}), {reportEpoch: 4, reportSequence: 1});
 assert.throws(() => report.nextReportCounter({reportEpoch: 999999, reportSequence: 9999999999}), {message: 'REPORT_COUNTER_EXHAUSTED'});
 for (const bad of [null, {reportEpoch: 0, reportSequence: 1}, {reportEpoch: 1, reportSequence: -1}, {reportEpoch: 1.5, reportSequence: 1}])
  assert.throws(() => report.nextReportCounter(bad), {message: 'REPORT_COUNTER_INVALID'});
 const nowMs = Date.UTC(2026, 10, 20, 18, 30); // 19 days and 18 hours after 2026-11-01T00:00Z
 assert.equal(report.recoverReportEpoch({leafNames: [], nowMs}), 474);
 assert.equal(report.recoverReportEpoch({leafNames: ['r1-s0000000040.json', 'r2-s0000000001.json'], nowMs}), 474);
 assert.equal(report.recoverReportEpoch({leafNames: ['r500-s0000000001.json', 'r9-s0000000003.json', 'desktop.ini', 'r600-s1.json', 'r0-s0000000001.json', 'r0700-s0000000001.json'], nowMs}), 501);
 assert.equal(report.recoverReportEpoch({leafNames: [], nowMs: Date.UTC(2026, 9, 1)}), 1);
 assert.equal(report.recoverReportEpoch({leafNames: [], nowMs: Date.UTC(2200, 0, 1)}), 999999);
 assert.throws(() => report.recoverReportEpoch({leafNames: ['r999999-s0000000001.json'], nowMs}), {message: 'REPORT_COUNTER_EXHAUSTED'});
 assert.throws(() => report.recoverReportEpoch({leafNames: [], nowMs: NaN}), {message: 'REPORT_COUNTER_INVALID'});
});

test('file names are r<epoch>-s<10 digits>.json and observedAt carries the PC\'s offset', () => {
 assert.equal(report.reportFileName(1, 42), 'r1-s0000000042.json');
 assert.equal(report.reportFileName(999999, 9999999999), 'r999999-s9999999999.json');
 for (const [epoch, sequence] of [[0, 1], [1, 0], [1000000, 1], [1, 10000000000], ['1', 1]])
  assert.throws(() => report.reportFileName(epoch, sequence), {message: 'REPORT_COUNTER_INVALID'});
 assert.deepEqual(report.parseReportFileName('r2-s0000000001.json'), {reportEpoch: 2, reportSequence: 1});
 for (const name of ['r2-s1.json', 'r2-s0000000000.json', 'R2-s0000000001.json', 'r2-s0000000001.json.tmp', 'x/r2-s0000000001.json']) assert.equal(report.parseReportFileName(name), null, name);
 assert.equal(report.observedAtFrom(Date.UTC(2026, 10, 20, 17, 58, 10, 120), -360), '2026-11-20T11:58:10.120-06:00');
 assert.equal(report.observedAtFrom(Date.UTC(2026, 10, 20, 17, 58, 10), 330), '2026-11-20T23:28:10.000+05:30');
 assert.equal(report.observedAtFrom(Date.UTC(2026, 10, 20, 17, 58, 10), 0), '2026-11-20T17:58:10.000+00:00');
 assert.throws(() => report.observedAtFrom(Date.UTC(2026, 10, 20), 1.5), {message: 'REPORT_TIME_INVALID'});
 assert.ok(report.validateReport(clone(report.buildReport(prepared({observedAt: report.observedAtFrom(Date.UTC(2026, 10, 20, 17, 58, 10), -360)}), K2).message)));
});

test('a wait clock refuses a descriptor it cannot key, with the report code', () => {
 const clock = report.createWaitClock();
 for (const bad of [null, {}, Object.assign(clone(SUBJECT), {generationSequence: 1.5})])
  assert.throws(() => clock.observe(bad, Date.UTC(2026, 10, 20)), {message: 'REPORT_INVALID'});
 assert.throws(() => clock.ended({}), {message: 'REPORT_INVALID'});
});

test('git keeps the pinned report files byte for byte on every checkout (no CRLF on Windows)', () => {
 const files = ['scripts/lib/report-schemas/report.schema.json', 'scripts/lib/report-schemas/provenance.json',
  'tests/fixtures/scheduler-report-contract/report-probes.js', 'tests/fixtures/scheduler-report-contract/PROVENANCE.json',
  'tests/fixtures/scheduler-report-contract/engine-reports/README.md', 'tests/fixtures/scheduler-report-contract/engine-reports/01-prepared/read1/r1-s0000000001.json',
  'tests/fixtures/scheduler-report-contract/engine-reports/20-partial-then-whole/read2/r1-s0000000001.json'];
 const run = spawnSync('git', ['check-attr', 'text', '--', ...files], {cwd: ROOT, encoding: 'utf8'});
 if (run.error || run.status !== 0) return; // not a git checkout (an extracted ZIP): nothing to convert
 for (const file of files) assert.ok(run.stdout.includes(file + ': text: unset'), file);
});

test('a wait clock keeps its newest 256 descriptors and says when a wait began (Q-060)', () => {
  const clock = report.createWaitClock();
  const d = n => ({selectionId: 'sel_' + String(n).padStart(32, '0'), generation: 'e1-g0000000001-' + 'a'.repeat(12), generationSequence: 1, manifestSha256: '1'.repeat(64), playbackFingerprint: 'e'.repeat(64)});
  for (let n = 0; n < 300; n++) clock.observe(d(n), 1000 + n);
  const saved = clock.snapshot();
  assert.equal(Object.keys(saved.started).length, report.WAIT_CLOCK_LIMIT);
  assert.equal(clock.startedAt(d(0)), null, 'the oldest dropped');
  assert.equal(clock.startedAt(d(299)), 1299);
  for (let n = 300 - report.WAIT_CLOCK_LIMIT; n < 300; n++) assert.equal(clock.observe(d(n), 1000 + n + report.WAIT_TIMEOUT_MS), 'timeout');
  assert.equal(Object.keys(clock.snapshot().timedOut).length, report.WAIT_CLOCK_LIMIT);
  assert.equal(clock.timedOut(d(299)), true);
  const tooMany = {started: Object.fromEntries(Array.from({length: 300}, (_, n) => ['k' + n, n])), timedOut: {}};
  assert.equal(Object.keys(report.createWaitClock(tooMany).snapshot().started).length, report.WAIT_CLOCK_LIMIT, 'a restored state is bounded too');
});
