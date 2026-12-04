'use strict';
// Q-110: the Engine says which catalog versions it reads, in a signed `capabilities.json` in its report folder
// (docs/design/EVENT_CATALOG_2.md section 5). Made-up keys and ids only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const report = require('../scripts/lib/exchange-report.cjs');
const {canonicalExchangeJSON} = require('../scripts/lib/exchange-fingerprints.cjs');
const {createExchangeReportWriter} = require('../scripts/lib/exchange-report-writer.cjs');

// The 8.7 pack README's code for k2 (made up), and a second made-up code.
const CODE = 'R45J YHJO JNPW A4MC SOSL LRWX 5D4Q UGZM HVHF 6YDR QKJ2 JNOG 27UA';
const SECRET = report.decodePairingCode(CODE);
const OTHER_SECRET = Buffer.alloc(32, 7);
const OTHER_CODE = (() => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, value = 0, out = '';
  for (const byte of OTHER_SECRET) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { bits -= 5; out += A[(value >> bits) & 31]; } value &= (1 << bits) - 1; }
  return out + A[(value << (5 - bits)) & 31]; })();
const INSTALLATION = '0f1e2d3c-4b5a-4968-a7b6-c5d4e3f2a1b0';
const FEED = '123e4567-e89b-42d3-a456-426614174000';
const ENGINE = {catalogSequence: 4, rebindRequired: false, waitingCount: 0};
const START = Date.UTC(2026, 11, 1, 18, 0, 0);
const SIX = ['contractVersion', 'installationId', 'engineVersion', 'writtenAt', 'catalogs', 'auth'];

async function fixture(t, {leafName = INSTALLATION} = {}) {
  const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders capabilities ')));
  t.after(() => fs.rm(parent, {recursive: true, force: true, maxRetries: 10, retryDelay: 50}));
  const folder = path.join(parent, 'Drive', 'From Engine', leafName), stateDirectory = path.join(parent, 'private', 'reports');
  await fs.mkdir(folder, {recursive: true});
  const clock = {now: START};
  const writer = createExchangeReportWriter({folder, stateDirectory, feedId: FEED, epoch: 1, engineVersion: '1.4.1'}, {
    nowMs: () => clock.now, offsetMinutes: () => -360,
    setTimeout: () => ({}), clearTimeout: () => {},
  });
  t.after(() => writer.close());
  const file = path.join(folder, 'capabilities.json');
  const bytes = async () => { try { return await fs.readFile(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
  return {folder, file, bytes, writer, clock};
}
function verifies(message, secret = SECRET) {
  const {auth, ...unsigned} = message;
  return auth.mac === crypto.createHmac('sha256', secret).update(canonicalExchangeJSON(unsigned), 'utf8').digest('hex');
}

test('a paired writer writes capabilities.json with the catalog versions it reads, signed with the pairing key', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.writer.pair({keyId: 'k2', code: CODE}), {ok: true, keyId: 'k2'});
  assert.equal((await f.writer.heartbeat(ENGINE)).ok, true);
  await f.writer.idle();
  const bytes = await f.bytes();
  assert.ok(bytes, 'capabilities.json is written at start');
  const message = JSON.parse(bytes.toString('utf8'));
  assert.deepEqual(Object.keys(message), SIX);
  assert.deepEqual(Object.keys(message.auth), ['alg', 'keyId', 'mac']);
  const unsigned = {contractVersion: 'piraiders-engine-capabilities/1', installationId: INSTALLATION, engineVersion: '1.4.1',
    writtenAt: '2026-12-01T12:00:00.000-06:00', catalogs: ['piraiders-event-catalog/1', 'piraiders-event-catalog/2']};
  const mac = crypto.createHmac('sha256', SECRET).update(canonicalExchangeJSON(unsigned), 'utf8').digest('hex');
  // The whole file, byte for byte: the report's own serialization, nothing else in it.
  assert.equal(bytes.toString('utf8'), JSON.stringify({...unsigned, auth: {alg: 'HMAC-SHA256', keyId: 'k2', mac}}, null, 2) + '\n');
  assert.ok(verifies(message));
  assert.ok(!verifies(message, OTHER_SECRET));
  // Whole, never in place: no temporary name is left in the leaf.
  assert.deepEqual((await fs.readdir(f.folder)).filter(name => name !== 'reports').sort(), ['capabilities.json']);
});

test('nothing is written without a paired key; pairing writes it', async t => {
  const f = await fixture(t);
  assert.equal((await f.writer.heartbeat(ENGINE)).code, 'REPORT_NOT_PAIRED');
  assert.equal((await f.writer.capabilities()).code, 'REPORT_NOT_PAIRED');
  await f.writer.idle();
  assert.equal(await f.bytes(), null);
  assert.deepEqual(await fs.readdir(f.folder), []);
  assert.equal((await f.writer.pair({keyId: 'k2', code: CODE})).ok, true);
  await f.writer.idle();
  const message = JSON.parse((await f.bytes()).toString('utf8'));
  assert.equal(message.auth.keyId, 'k2');
  assert.ok(verifies(message));
});

test('pairing without an engine state yet still writes it; a new key rewrites it whole', async t => {
  const f = await fixture(t);
  assert.equal((await f.writer.pair({keyId: 'k2', code: CODE})).ok, true);
  await f.writer.idle();
  assert.ok(verifies(JSON.parse((await f.bytes()).toString('utf8'))));
  f.clock.now += 60000;
  assert.equal((await f.writer.pair({keyId: 'k3', code: OTHER_CODE})).ok, true);
  await f.writer.idle();
  const message = JSON.parse((await f.bytes()).toString('utf8'));
  assert.equal(message.auth.keyId, 'k3');
  assert.equal(message.writtenAt, '2026-12-01T12:01:00.000-06:00');
  assert.ok(verifies(message, OTHER_SECRET));
});

test('written once per process and key; a failed write is tried again with the next heartbeat', async t => {
  const f = await fixture(t);
  assert.equal((await f.writer.pair({keyId: 'k2', code: CODE})).ok, true);
  await f.writer.idle();
  const first = await f.bytes();
  f.clock.now += 60000;
  assert.deepEqual(await f.writer.capabilities(), {ok: true, unchanged: true});
  assert.equal((await f.writer.heartbeat({...ENGINE, waitingCount: 1})).ok, true);
  await f.writer.idle();
  assert.deepEqual(await f.bytes(), first);

  // A new process, its leaf unavailable at start (a folder sits where the file goes): refused, then written once it clears.
  const g = await fixture(t);
  assert.equal((await g.writer.pair({keyId: 'k2', code: CODE})).ok, true);
  await g.writer.idle();
  await fs.rm(g.file);
  await fs.mkdir(g.file);
  const h = createExchangeReportWriter({folder: g.folder, stateDirectory: path.join(path.dirname(path.dirname(path.dirname(g.folder))), 'private', 'reports'),
    feedId: FEED, epoch: 1, engineVersion: '1.4.2'}, {nowMs: () => START, offsetMinutes: () => 0, setTimeout: () => ({}), clearTimeout: () => {}});
  t.after(() => h.close());
  assert.equal((await h.capabilities()).code, 'REPORT_WRITE_FAILED');
  assert.deepEqual((await fs.readdir(g.folder)).filter(name => name.startsWith('.')), []);
  await fs.rmdir(g.file);
  assert.equal((await h.heartbeat(ENGINE)).ok, true);
  await h.idle();
  const message = JSON.parse((await g.bytes()).toString('utf8'));
  assert.equal(message.engineVersion, '1.4.2');
  assert.equal(message.writtenAt, '2026-12-01T18:00:00.000+00:00');
});

test('an existing file with another member is replaced whole; a leaf that is no installation id writes nothing', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.file, JSON.stringify({contractVersion: 'piraiders-engine-capabilities/1', graphics: {contracts: []}, note: 'old'}));
  // A temporary file a crashed process left is removed; a file of another name is never touched.
  const left = '.capabilities.json-0b1c2d3e-4f50-4617-8899-aabbccddeeff.tmp';
  await fs.writeFile(path.join(f.folder, left), '{"cut');
  await fs.writeFile(path.join(f.folder, '.capabilities.json-theirs.tmp'), 'theirs');
  assert.equal((await f.writer.pair({keyId: 'k2', code: CODE})).ok, true);
  await f.writer.idle();
  assert.deepEqual(Object.keys(JSON.parse((await f.bytes()).toString('utf8'))), SIX);
  assert.deepEqual((await fs.readdir(f.folder)).sort(), ['.capabilities.json-theirs.tmp', 'capabilities.json']);

  const bad = await fixture(t, {leafName: 'Stadium'});
  assert.equal((await bad.writer.pair({keyId: 'k2', code: CODE})).ok, true);
  assert.equal((await bad.writer.capabilities()).code, 'REPORT_INSTALLATION_INVALID');
  await bad.writer.idle();
  assert.equal(await bad.bytes(), null);
});

test('buildCapabilities writes only its six members and refuses what the contract does not allow', () => {
  const key = {keyId: 'k2', secret: SECRET};
  const input = {installationId: INSTALLATION, engineVersion: '1.4.1', writtenAt: '2026-12-01T12:00:00.000-06:00', catalogs: ['piraiders-event-catalog/1']};
  const built = report.buildCapabilities({...input, note: 'free text', path: 'C:\\\\x', graphics: {}}, key);
  assert.deepEqual(Object.keys(built.message), SIX);
  assert.ok(verifies(built.message));
  const refused = (change, code = 'REPORT_INVALID') => assert.throws(() => report.buildCapabilities({...input, ...change}, key), {message: code});
  refused({catalogs: []});
  refused({catalogs: ['piraiders-event-catalog/1', 'piraiders-event-catalog/1']});
  refused({catalogs: Array.from({length: 9}, (_, i) => 'piraiders-event-catalog/' + (i + 1))});
  refused({catalogs: ['Stadium board']});
  refused({catalogs: 'piraiders-event-catalog/1'});
  refused({engineVersion: 'version one'});
  refused({writtenAt: 'today'});
  refused({installationId: 'Stadium'}, 'REPORT_INSTALLATION_INVALID');
  assert.throws(() => report.buildCapabilities(input, null), {message: 'REPORT_NOT_PAIRED'});
  assert.equal(report.buildCapabilities({...input, catalogs: Array.from({length: 8}, (_, i) => 'piraiders-event-catalog/' + (i + 1))}, key).message.catalogs.length, 8);
});
