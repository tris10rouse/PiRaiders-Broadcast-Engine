'use strict';
// Q-145 (part 1 of Q-090): which version in `Engine updates` this PC may install. Made-up builds, a made-up
// pairing key and made-up installation ids; the note is signed exactly as the Scheduler's Core.engineUpdNote
// signs it (its row Q-079, section 3): HMAC-SHA256 over JCS of the note without `auth`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { canonicalExchangeJSON } = require('../scripts/lib/exchange-fingerprints.cjs');
const parts = require('../scripts/lib/release-parts.cjs');
const check = require('../scripts/lib/engine-update-check.cjs');

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const ME = '0f1e2d3c-4b5a-4697-8a8b-000000000001';
const OTHER = '0f1e2d3c-4b5a-4697-8a8b-000000000002';
const KEY = Object.freeze({ keyId: 'k2', secret: Buffer.alloc(32, 0x11) });
const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

function exchange() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q145-'));
  made.push(dir);
  fs.mkdirSync(path.join(dir, check.UPDATES_FOLDER));
  return dir;
}
/** The Scheduler's note (Core.engineUpdNote's keys and order), signed with `key`. */
function signedNote(o, key = KEY) {
  const note = { format: 'piraiders-engine-update', formatVersion: 1, installationId: o.installationId || ME, version: o.manifest.version,
    commit: o.manifest.commit, kind: o.kind || 'full', buildSha256: o.manifest.build.sha256, manifestSha256: o.manifestSha256,
    appliesTo: o.kind === 'pack' ? o.appliesTo : null, mode: o.mode === undefined ? 'fast' : o.mode, now: !!o.now, completedAt: '2026-12-12T15:00:00Z' };
  if (o.mode === null) delete note.mode;
  Object.assign(note, o.change || {});
  const mac = crypto.createHmac('sha256', key.secret).update(canonicalExchangeJSON(note), 'utf8').digest('hex');
  note.auth = { alg: 'HMAC-SHA256', keyId: key.keyId, mac };
  return note;
}
/** A full build copied into Engine updates/<version>, as the Scheduler leaves it. */
function fullVersion(ex, version, o = {}) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'q145-build-'));
  made.push(scratch);
  const build = path.join(scratch, 'PiRaiders-Development-win-x64.zip');
  fs.writeFileSync(build, o.bytes || crypto.randomBytes(2500));
  const dir = path.join(ex, check.UPDATES_FOLDER, version);
  const manifest = parts.splitBuild(build, dir, { version, commit: o.commit || 'a'.repeat(40), partBytes: 1000 });
  const manifestBytes = fs.readFileSync(path.join(dir, parts.MANIFEST_NAME));
  const note = signedNote({ manifest, manifestSha256: sha(manifestBytes), ...o.note }, o.key);
  if (o.writeNote !== false) fs.writeFileSync(path.join(dir, check.NOTE_PREFIX + (o.noteFor || ME) + '.json'), JSON.stringify(note, null, 2));
  return { dir, manifest, note };
}
/** A pack version: the manifest names a pack that turns `from` into this version. */
function packVersion(ex, version, from, o = {}) {
  const dir = path.join(ex, check.UPDATES_FOLDER, version);
  fs.mkdirSync(dir);
  const packBytes = crypto.randomBytes(700);
  const packName = 'PiRaiders-' + version + '-update-from-' + from.version + '.zip';
  fs.writeFileSync(path.join(dir, packName), packBytes);
  const manifest = { format: 'piraiders-engine-release', formatVersion: 1, version, commit: 'b'.repeat(40),
    build: { name: 'PiRaiders-Development-win-x64.zip', bytes: 3000, sha256: 'c'.repeat(64) }, partBytesMax: 40000000,
    parts: [{ name: 'PiRaiders-' + version + '-win-x64.zip.001', bytes: 3000, sha256: 'd'.repeat(64) }],
    pack: { name: packName, bytes: packBytes.length, sha256: sha(packBytes), appliesTo: from.version, appliesToBuildSha256: from.buildSha256 } };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, parts.MANIFEST_NAME), manifestBytes);
  const note = signedNote({ manifest, manifestSha256: sha(manifestBytes), kind: 'pack', appliesTo: from.version, ...o.note });
  fs.writeFileSync(path.join(dir, check.NOTE_PREFIX + ME + '.json'), JSON.stringify(note));
  return { dir, manifest, note, packName };
}
const ask = (ex, extra = {}) => check.checkEngineUpdates({ exchangeFolder: ex, installationId: ME, key: KEY, installed: null, ...extra });

test('a complete full build signed for this PC is offered, with its mode and Update now as the note says', async () => {
  const ex = exchange();
  const { manifest } = fullVersion(ex, '1.4.2-build.900', { note: { now: true } });
  const answer = await ask(ex);
  assert.equal(answer.code, 'UPDATE_READY');
  assert.deepEqual({ ...answer.update }, { version: '1.4.2-build.900', commit: 'a'.repeat(40), kind: 'full', appliesTo: null,
    buildSha256: manifest.build.sha256, manifestSha256: answer.update.manifestSha256, mode: 'fast', now: true, completedAt: '2026-12-12T15:00:00Z' });
  assert.deepEqual(answer.refused, []);
});

test('a note with no mode, or any mode but fast, is Safe', async () => {
  for (const mode of [null, 'safe', 'Fast', 'anything']) {
    const ex = exchange();
    fullVersion(ex, '1.4.2', { note: { mode } });
    const answer = await ask(ex);
    assert.equal(answer.code, 'UPDATE_READY', String(mode));
    assert.equal(answer.update.mode, 'safe', String(mode));
  }
});

test('each wrong note is refused with its own code and nothing is offered', async () => {
  const cases = [
    ['unsigned', ex => { const v = fullVersion(ex, '1.4.2'); const { auth, ...bare } = v.note; fs.writeFileSync(path.join(v.dir, check.NOTE_PREFIX + ME + '.json'), JSON.stringify(bare)); }, 'UPDATE_NOTE_UNSIGNED'],
    ['wrong mac', ex => { const v = fullVersion(ex, '1.4.2'); v.note.auth.mac = 'f'.repeat(64); fs.writeFileSync(path.join(v.dir, check.NOTE_PREFIX + ME + '.json'), JSON.stringify(v.note)); }, 'UPDATE_NOTE_MAC'],
    ['signed with another key', ex => fullVersion(ex, '1.4.2', { key: { keyId: 'k2', secret: Buffer.alloc(32, 0x22) } }), 'UPDATE_NOTE_MAC'],
    ['an old key id', ex => fullVersion(ex, '1.4.2', { key: { keyId: 'k1', secret: KEY.secret } }), 'UPDATE_NOTE_OLD_KEY'],
    ['another PC\'s note under this PC\'s name', ex => fullVersion(ex, '1.4.2', { note: { installationId: OTHER } }), 'UPDATE_NOTE_OTHER_MACHINE'],
    ['only another PC\'s note', ex => fullVersion(ex, '1.4.2', { noteFor: OTHER, note: { installationId: OTHER } }), 'UPDATE_NOTE_MISSING'],
    ['no note yet', ex => fullVersion(ex, '1.4.2', { writeNote: false }), 'UPDATE_NOTE_MISSING'],
    ['an extra key', ex => fullVersion(ex, '1.4.2', { note: { change: { extra: 1 } } }), 'UPDATE_NOTE_INVALID'],
    ['another format', ex => fullVersion(ex, '1.4.2', { note: { change: { formatVersion: 2 } } }), 'UPDATE_NOTE_INVALID'],
    ['not JSON', ex => { const v = fullVersion(ex, '1.4.2'); fs.writeFileSync(path.join(v.dir, check.NOTE_PREFIX + ME + '.json'), '{"format":'); }, 'UPDATE_NOTE_INVALID'],
    ['over 4096 bytes', ex => { const v = fullVersion(ex, '1.4.2'); fs.writeFileSync(path.join(v.dir, check.NOTE_PREFIX + ME + '.json'), ' '.repeat(4097)); }, 'UPDATE_NOTE_INVALID'],
    ['a version other than its folder', ex => fullVersion(ex, '1.4.2', { note: { change: { version: '1.4.3' } } }), 'UPDATE_NOTE_MISMATCH'],
    ['another commit', ex => fullVersion(ex, '1.4.2', { note: { change: { commit: 'e'.repeat(40) } } }), 'UPDATE_NOTE_MISMATCH'],
    ['another build SHA-256', ex => fullVersion(ex, '1.4.2', { note: { change: { buildSha256: 'e'.repeat(64) } } }), 'UPDATE_NOTE_MISMATCH'],
    ['a changed manifest', ex => { const v = fullVersion(ex, '1.4.2'); fs.appendFileSync(path.join(v.dir, parts.MANIFEST_NAME), ' '); }, 'UPDATE_MANIFEST_CHANGED'],
  ];
  for (const [name, make, code] of cases) {
    const ex = exchange();
    make(ex);
    const answer = await ask(ex);
    assert.equal(answer.code, 'UPDATE_NONE', name);
    assert.deepEqual(answer.refused.map(r => ({ ...r })), [{ version: '1.4.2', code }], name);
  }
});

test('a wrong part, a missing part and a wrong whole build are refused', async () => {
  {
    const ex = exchange();
    const v = fullVersion(ex, '1.4.2');
    const file = path.join(v.dir, v.manifest.parts[1].name);
    const bytes = fs.readFileSync(file); bytes[10] ^= 1; fs.writeFileSync(file, bytes);
    assert.deepEqual((await ask(ex)).refused.map(r => r.code), ['UPDATE_PART_MISMATCH']);
  }
  {
    const ex = exchange();
    const v = fullVersion(ex, '1.4.2');
    fs.truncateSync(path.join(v.dir, v.manifest.parts[2].name), 10);
    assert.deepEqual((await ask(ex)).refused.map(r => r.code), ['UPDATE_PART_MISMATCH']);
  }
  {
    const ex = exchange();
    const v = fullVersion(ex, '1.4.2');
    fs.rmSync(path.join(v.dir, v.manifest.parts[0].name));
    assert.deepEqual((await ask(ex)).refused.map(r => r.code), ['UPDATE_PART_MISSING']);
  }
  {
    // Every part matches its own record, but the manifest's whole-build SHA-256 (and the note's) is another build's.
    const ex = exchange();
    const v = fullVersion(ex, '1.4.2');
    const manifest = JSON.parse(fs.readFileSync(path.join(v.dir, parts.MANIFEST_NAME), 'utf8'));
    manifest.build.sha256 = 'e'.repeat(64);
    const bytes = Buffer.from(JSON.stringify(manifest));
    fs.writeFileSync(path.join(v.dir, parts.MANIFEST_NAME), bytes);
    fs.writeFileSync(path.join(v.dir, check.NOTE_PREFIX + ME + '.json'), JSON.stringify(signedNote({ manifest, manifestSha256: sha(bytes) })));
    assert.deepEqual((await ask(ex)).refused.map(r => r.code), ['UPDATE_BUILD_MISMATCH']);
  }
});

test('a pack is offered only to the exact installed build it applies to', async () => {
  const installed = { version: '1.4.2', buildSha256: '1'.repeat(64) };
  {
    const ex = exchange();
    packVersion(ex, '1.4.3', installed);
    const answer = await ask(ex, { installed });
    assert.equal(answer.code, 'UPDATE_READY');
    assert.equal(answer.update.kind, 'pack');
    assert.equal(answer.update.appliesTo, '1.4.2');
  }
  for (const [name, other] of [['another version', { version: '1.4.1', buildSha256: installed.buildSha256 }],
    ['another build of that version', { version: '1.4.2', buildSha256: '2'.repeat(64) }], ['a build installed by hand', null]]) {
    const ex = exchange();
    packVersion(ex, '1.4.3', installed);
    const answer = await ask(ex, { installed: other });
    assert.equal(answer.code, 'UPDATE_NONE', name);
    assert.deepEqual(answer.refused.map(r => r.code), ['UPDATE_PACK_NOT_FOR_THIS'], name);
  }
  {
    const ex = exchange();
    const v = packVersion(ex, '1.4.3', installed);
    const file = path.join(v.dir, v.packName);
    const bytes = fs.readFileSync(file); bytes[0] ^= 1; fs.writeFileSync(file, bytes);
    assert.deepEqual((await ask(ex, { installed })).refused.map(r => r.code), ['UPDATE_PACK_MISMATCH']);
  }
});

test('the newest valid version wins; a newer one that fails is listed, and nothing at or below the installed version is offered', async () => {
  const ex = exchange();
  fullVersion(ex, '1.4.2-build.9');
  fullVersion(ex, '1.4.2-build.10', { writeNote: false });
  fullVersion(ex, '1.4.1');
  const answer = await ask(ex, { installed: { version: '1.4.1', buildSha256: '1'.repeat(64) } });
  assert.equal(answer.code, 'UPDATE_READY');
  assert.equal(answer.update.version, '1.4.2-build.9', 'build 10 sorts above build 9 (numbers by value)');
  assert.deepEqual(answer.refused.map(r => ({ ...r })), [{ version: '1.4.2-build.10', code: 'UPDATE_NOTE_MISSING' }]);
  const none = await ask(ex, { installed: { version: '1.4.2-build.9', buildSha256: '1'.repeat(64) } });
  assert.equal(none.code, 'UPDATE_NONE');
  assert.deepEqual(none.refused.map(r => r.version), ['1.4.2-build.10']);
});

test('no folder, no pairing, links and odd names', async () => {
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'q145-'));
  made.push(bare);
  assert.equal((await ask(bare)).code, 'UPDATE_NONE', 'no Engine updates folder yet');
  const ex = exchange();
  fullVersion(ex, '1.4.2');
  assert.equal((await ask(ex, { key: null })).code, 'UPDATE_NOT_PAIRED');
  fs.mkdirSync(path.join(ex, check.UPDATES_FOLDER, 'not a version'));
  fs.writeFileSync(path.join(ex, check.UPDATES_FOLDER, '9.9.9'), 'a file, not a folder');
  if (process.platform !== 'win32') {
    const elsewhere = fullVersion(exchange(), '9.9.8');
    fs.symlinkSync(elsewhere.dir, path.join(ex, check.UPDATES_FOLDER, '9.9.8'));
  }
  const answer = await ask(ex);
  assert.equal(answer.update.version, '1.4.2', 'a link, a file and a non-version name are never read as versions');
  assert.deepEqual(answer.refused, []);
  await assert.rejects(check.checkEngineUpdates({ exchangeFolder: ex, installationId: 'not-an-id', key: KEY, installed: null }), { code: 'UPDATE_OPTIONS_INVALID' });
});

test('answers carry fixed codes and versions only, never a path, a key or a mac', async () => {
  const ex = exchange();
  const v = fullVersion(ex, '1.4.3', { note: { change: { commit: 'e'.repeat(40) } } });
  fullVersion(ex, '1.4.2');
  const text = JSON.stringify(await ask(ex));
  assert.ok(!text.includes(ex) && !text.includes(os.tmpdir()), 'no path');
  assert.ok(!text.includes(KEY.secret.toString('hex')) && !text.includes(v.note.auth.mac), 'no key, no mac');
  for (const code of JSON.parse(text).refused.map(r => r.code)) assert.ok(check.CODES.includes(code));
});

test('versions sort as the Scheduler sorts them', () => {
  const sorted = ['1.4.2', '1.4.10', '1.4.2-build.10', '1.4.2-build.9', '1.4.2-alpha', '2.0.0', '1.4.2-build.9.1'].sort(check.compareVersions);
  assert.deepEqual(sorted, ['1.4.2-alpha', '1.4.2-build.9', '1.4.2-build.9.1', '1.4.2-build.10', '1.4.2', '1.4.10', '2.0.0']);
});

test('only the versions asked for are read again; a list that is not versions is refused', async () => {
  const ex = exchange();
  fullVersion(ex, '1.4.4', { writeNote: false });
  fullVersion(ex, '1.4.3');
  const one = await ask(ex, { only: ['1.4.4'] });
  assert.equal(one.code, 'UPDATE_NONE', 'the complete 1.4.3 is not read');
  assert.deepEqual(one.refused.map(r => ({ ...r })), [{ version: '1.4.4', code: 'UPDATE_NOTE_MISSING' }]);
  assert.equal((await ask(ex, { only: ['1.4.3'] })).update.version, '1.4.3');
  assert.equal((await ask(ex, { only: null })).update.version, '1.4.3');
  for (const only of [['../1.4.3'], '1.4.3', [7], Array(65).fill('1.4.3')]) {
    await assert.rejects(ask(ex, { only }), { code: 'UPDATE_OPTIONS_INVALID' });
  }
});

test('Q-158: the installed version\'s own note says which mode this PC was told; anything else says nothing', async () => {
  const ex = exchange();
  const { manifest } = fullVersion(ex, '1.4.2', { note: { mode: 'fast' } });
  const installed = { version: '1.4.2', buildSha256: manifest.build.sha256 };
  const mode = extra => check.noteMode({ exchangeFolder: ex, installationId: ME, key: KEY, installed, ...extra });
  assert.equal(await mode(), 'fast');
  assert.equal(await mode({ installed: { ...installed, buildSha256: 'e'.repeat(64) } }), null, 'another build of that version');
  assert.equal(await mode({ key: { keyId: 'k2', secret: Buffer.alloc(32, 0x22) } }), null, 'not signed with this PC\'s key');
  assert.equal(await mode({ key: null }), null, 'not paired');
  assert.equal(await mode({ installed: null }), null, 'a build installed by hand');
  assert.equal(await mode({ installed: { version: '1.4.1', buildSha256: manifest.build.sha256 } }), null, 'no folder for it');
  assert.equal(await mode({ installationId: 'bad' }), null, 'options it cannot use');
  const safe = exchange();
  const other = fullVersion(safe, '1.4.2', { note: { mode: null } });
  assert.equal(await check.noteMode({ exchangeFolder: safe, installationId: ME, key: KEY, installed: { version: '1.4.2', buildSha256: other.manifest.build.sha256 } }), 'safe');
});

test('Q-159: a build installed by hand is offered only versions above the one whose note names its own commit', async () => {
  const MINE = 'e'.repeat(40);
  const ex = exchange();
  fullVersion(ex, '1.4.1-build.880', { commit: 'f'.repeat(40) });
  fullVersion(ex, '1.4.2-build.900', { commit: MINE });
  const same = await ask(ex, { ownCommit: MINE });
  assert.equal(same.code, 'UPDATE_NONE');
  assert.equal(same.own, '1.4.2-build.900');
  assert.deepEqual(same.refused, []);

  fullVersion(ex, '1.4.2-build.910', { commit: '9'.repeat(40) });
  const newer = await ask(ex, { ownCommit: MINE });
  assert.equal(newer.code, 'UPDATE_READY');
  assert.equal(newer.update.version, '1.4.2-build.910');
  assert.equal(newer.own, '1.4.2-build.900');
  assert.equal((await ask(ex, { ownCommit: MINE, only: ['1.4.2-build.910'] })).own, '1.4.2-build.900');

  const older = exchange();
  fullVersion(older, '1.4.1-build.880', { commit: 'f'.repeat(40) });
  fullVersion(older, '1.4.3-build.950', { commit: MINE });
  const none = await ask(older, { ownCommit: MINE });
  assert.equal(none.code, 'UPDATE_NONE');
  assert.equal(none.own, '1.4.3-build.950');
});

test('Q-159: two versions built from the same commit: the build is the newer of them', async () => {
  const MINE = 'e'.repeat(40);
  const ex = exchange();
  fullVersion(ex, '1.4.2-build.900', { commit: MINE });
  fullVersion(ex, '1.4.2-build.905', { commit: MINE });
  const answer = await ask(ex, { ownCommit: MINE });
  assert.equal(answer.own, '1.4.2-build.905');
  assert.equal(answer.code, 'UPDATE_NONE');
});

test('Q-159: only this PC\'s own signed note can name the build\'s version; none is null (the look then installs nothing)', async () => {
  const MINE = 'e'.repeat(40);
  const ex = exchange();
  fullVersion(ex, '1.4.1-build.880', { commit: 'f'.repeat(40) });
  fullVersion(ex, '1.4.2-build.900', { commit: MINE, key: { keyId: 'k2', secret: Buffer.alloc(32, 0x22) } });
  fullVersion(ex, '1.4.2-build.905', { commit: MINE, noteFor: OTHER, note: { installationId: OTHER } });
  const answer = await ask(ex, { ownCommit: MINE });
  assert.equal(answer.own, null);
  assert.equal(answer.code, 'UPDATE_READY');
  assert.equal(answer.update.version, '1.4.1-build.880');
  assert.equal((await ask(ex)).own, undefined);
  assert.equal((await ask(ex, { ownCommit: MINE, installed: { version: '1.4.0', buildSha256: 'c'.repeat(64) } })).own, undefined);
  await assert.rejects(ask(ex, { ownCommit: 'nope' }), { code: 'UPDATE_OPTIONS_INVALID' });
});
