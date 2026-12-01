'use strict';
// Q-053: the report writer copying into a Drive for desktop-like folder while a reader polls
// it. On Windows, Drive for desktop is its own drive letter, so the writer's move into the
// leaf is a copy and Drive can see the file before the copy ends (E8). The rule this checks:
// a reader never sees a whole-looking file that is not the whole file, and every partial
// read is one the Scheduler waits on (R2), never one it refuses or applies.
//
// On Windows the leaf is under a `subst` drive letter (a drive of its own, as Drive for
// desktop's is) on another volume than the private state directory when the machine has
// one; elsewhere it is a separate folder. Hosted-CI evidence only: not Drive for desktop,
// not the stadium PC. Made-up keys and ids only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawn, spawnSync} = require('node:child_process');
const report = require('../scripts/lib/exchange-report.cjs');
const {createExchangeReportWriter} = require('../scripts/lib/exchange-report-writer.cjs');
const {createClassifier} = require('./fixtures/report-leaf-reader.cjs');

const ROOT = path.join(__dirname, '..');
const READER = path.join(__dirname, 'fixtures', 'report-leaf-reader.cjs');
// The 8.7 pack README's code for k2 (made up).
const CODE = 'R45J YHJO JNPW A4MC SOSL LRWX 5D4Q UGZM HVHF 6YDR QKJ2 JNOG 27UA';
const SECRET = report.decodePairingCode(CODE);
const INSTALLATION = '0f1e2d3c-4b5a-4968-a7b6-c5d4e3f2a1b0';
const FEED = '123e4567-e89b-42d3-a456-426614174000';
const SUBJECT = {selectionId: 'sel_' + 'b'.repeat(32), generation: 'e1-g0000000017-' + 'a'.repeat(12), generationSequence: 17, manifestSha256: '1'.repeat(64), playbackFingerprint: 'e'.repeat(64)};
const R2_GRACE_MS = 10 * 60 * 1000; // contract 8, R2: a file that is not yet whole waits up to 10 minutes
const REPORTS = 120;
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const classify = createClassifier(ROOT, SECRET);

// What the reader saw against the files as the writer left them. Fixed codes only.
function violations(seen, finalSha) {
  const found = [];
  if (seen.foreign) found.push('FOREIGN_NAME_IN_LEAF');
  for (const [name, item] of Object.entries(seen.files)) {
    if (!(name in finalSha)) { found.push('UNKNOWN_FILE'); continue; }
    if (item.notAuthorized) found.push('PARTIAL_REFUSED_NOT_WAITED');
    if (item.wholeSha.some(digest => digest !== finalSha[name])) found.push('WHOLE_LOOKING_NOT_WHOLE');
    if (item.waitAfterWhole) found.push('PARTIAL_AFTER_WHOLE');
    if (item.firstWholeMs === null) found.push('NEVER_WHOLE');
    else if (item.firstWholeMs - item.firstSeenMs >= R2_GRACE_MS) found.push('WHOLE_AFTER_R2_GRACE');
  }
  return [...new Set(found)].sort();
}

function sampleReport() {
  return report.buildReport({installationId: INSTALLATION, reportEpoch: 1, reportSequence: 1, messageId: crypto.randomUUID(),
    observedAt: '2026-12-01T12:00:00.000-06:00', engineVersion: '1.4.1', feedId: FEED, epoch: 1, kind: 'prepared', subject: {...SUBJECT}},
  {keyId: 'k2', secret: SECRET});
}

test('the reader waits on every partial copy and catches a whole-looking file that is not whole', () => {
  const {bytes, fileName} = sampleReport();
  assert.equal(classify(bytes), 'whole');
  // Every shorter prefix (a copy cut short) and a full-length file still zero at its tail (a
  // copy that set the size first, as Windows CopyFile does) is one the Scheduler waits on.
  // The one exception, the file without its last newline, parses and verifies: a reader
  // seeing it has a whole-looking file that is not the whole file, and the check says so.
  for (let length = 0; length < bytes.length - 1; length++) {
    assert.equal(classify(bytes.subarray(0, length)), 'wait', `prefix ${length}`);
    const padded = Buffer.alloc(bytes.length); bytes.copy(padded, 0, 0, length);
    assert.equal(classify(padded), 'wait', `zero tail after ${length}`);
  }
  const cut = bytes.subarray(0, bytes.length - 1);
  assert.equal(classify(cut), 'whole');
  const item = digests => ({firstSeenMs: 0, firstWholeMs: 1, wait: 1, whole: digests.length, notAuthorized: 0, busy: 0, vanished: 0, waitAfterWhole: false, wholeSha: digests});
  assert.deepEqual(violations({foreign: 0, files: {[fileName]: item([sha(bytes)])}}, {[fileName]: sha(bytes)}), []);
  assert.deepEqual(violations({foreign: 0, files: {[fileName]: item([sha(cut), sha(bytes)])}}, {[fileName]: sha(bytes)}), ['WHOLE_LOOKING_NOT_WHOLE']);
  // A wrong key on a schema-valid file is refused at once (R6), never waited on.
  assert.equal(createClassifier(ROOT, Buffer.alloc(32, 7))(bytes), 'not-authorized');
  assert.deepEqual(violations({foreign: 1, files: {[fileName]: {...item([sha(bytes)]), notAuthorized: 1, waitAfterWhole: true}}}, {[fileName]: sha(bytes)}),
    ['FOREIGN_NAME_IN_LEAF', 'PARTIAL_AFTER_WHOLE', 'PARTIAL_REFUSED_NOT_WAITED']);
  assert.deepEqual(violations({foreign: 0, files: {[fileName]: {...item([]), firstWholeMs: null}}}, {[fileName]: sha(bytes)}), ['NEVER_WHOLE']);
});

// A drive letter of its own for the leaf (Windows only), as Drive for desktop has.
function substDrive(target) {
  for (const letter of 'ZYXWVUTSRQPONMLKJIH') {
    const root = letter + ':\\';
    if (fs.existsSync(root)) continue;
    const made = spawnSync('subst', [letter + ':', target], {encoding: 'utf8', windowsHide: true, timeout: 30000});
    if (made.status === 0 && fs.existsSync(root)) return {root, remove: () => spawnSync('subst', [letter + ':', '/D'], {windowsHide: true, timeout: 30000})};
  }
  return null;
}

// The leaf's base: on another volume than the state directory when the machine has one.
function otherVolumeBase(stateBase) {
  const dev = fs.statSync(stateBase).dev;
  for (const candidate of [process.env.RUNNER_TEMP, process.env.GITHUB_WORKSPACE]) {
    if (!candidate) continue;
    try { if (fs.statSync(candidate).dev !== dev) return {base: candidate, otherVolume: true}; } catch {}
  }
  return {base: stateBase, otherVolume: false};
}

function startReader(reportsDir) {
  const child = spawn(process.execPath, [READER, ROOT, reportsDir, SECRET.toString('hex')], {stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true});
  let out = '', err = '';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { err += chunk; });
  const ready = new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => { out += chunk; if (out.startsWith('ready\n')) resolve(); });
    child.once('exit', code => reject(Error(`reader exited ${code} before ready: ${err.slice(0, 300)}`)));
  });
  const finished = new Promise((resolve, reject) => {
    child.once('exit', code => {
      if (code !== 0) return reject(Error(`reader exited ${code}: ${err.slice(0, 300)}`));
      try { resolve(JSON.parse(out.slice('ready\n'.length))); } catch { reject(Error('reader answer unreadable')); }
    });
  });
  finished.catch(() => {});
  return {ready, stop: () => { child.stdin.end(); return finished; }, kill: () => child.kill()};
}

test('reports copied into a Drive-like folder are never seen whole before they are whole', {timeout: 240000}, async t => {
  const windows = process.platform === 'win32';
  const stateBase = fs.mkdtempSync(path.join(os.tmpdir(), 'PiRaiders report state '));
  t.after(() => fs.rmSync(stateBase, {recursive: true, force: true, maxRetries: 10, retryDelay: 50}));
  const {base, otherVolume} = windows ? otherVolumeBase(stateBase) : {base: os.tmpdir(), otherVolume: false};
  const driveBase = fs.mkdtempSync(path.join(base, 'PiRaiders drive '));
  t.after(() => fs.rmSync(driveBase, {recursive: true, force: true, maxRetries: 10, retryDelay: 50}));
  let driveRoot = driveBase;
  if (windows) {
    const drive = substDrive(driveBase);
    // On hosted CI the drive letter is required: that is the point of this check there.
    if (!drive && process.env.GITHUB_ACTIONS) assert.fail('SUBST_DRIVE_UNAVAILABLE');
    if (drive) { driveRoot = drive.root; t.after(() => drive.remove()); }
  }
  const folder = path.join(driveRoot, 'My Drive', 'From Engine', INSTALLATION);
  fs.mkdirSync(folder, {recursive: true});
  const reportsDir = path.join(folder, 'reports');
  const stateDirectory = path.join(stateBase, 'private', 'reports');

  const writer = createExchangeReportWriter({folder, stateDirectory, feedId: FEED, epoch: 1, engineVersion: '1.4.1'});
  t.after(() => writer.close());
  assert.deepEqual(await writer.pair({keyId: 'k2', code: CODE}), {ok: true, keyId: 'k2'});

  const reader = startReader(reportsDir);
  t.after(() => reader.kill());
  await reader.ready;
  const answers = [await writer.heartbeat({catalogSequence: 4, rebindRequired: false, waitingCount: 0})];
  for (let index = 1; index < REPORTS; index++)
    answers.push(await writer.prepared({...SUBJECT, generationSequence: 17 + index, generation: `e1-g${String(17 + index).padStart(10, '0')}-${'a'.repeat(12)}`}));
  await writer.idle();
  const seen = await reader.stop();

  assert.deepEqual(answers.filter(answer => !answer.ok).map(answer => answer.code), []);
  const names = fs.readdirSync(reportsDir).sort();
  assert.deepEqual(names, answers.map(answer => answer.fileName).sort());
  // Nothing but whole report names ever reaches the leaf: the temporary file stays private.
  assert.equal(seen.foreign, 0);
  const finalSha = {};
  for (const name of names) {
    const bytes = fs.readFileSync(path.join(reportsDir, name));
    assert.equal(classify(bytes), 'whole', name);
    finalSha[name] = sha(bytes);
  }
  assert.deepEqual(Object.keys(seen.files).sort(), names);
  assert.deepEqual(violations(seen, finalSha), []);
  const totals = {wait: 0, whole: 0, busy: 0, vanished: 0, filesWithWait: 0};
  for (const item of Object.values(seen.files)) {
    totals.wait += item.wait; totals.whole += item.whole; totals.busy += item.busy; totals.vanished += item.vanished;
    if (item.wait) totals.filesWithWait++;
  }
  // Hosted-CI evidence line: how the leaf was laid out and what the reader saw (counts only).
  const evidence = {platform: process.platform, driveLetter: windows && driveRoot !== driveBase, otherVolume, reports: names.length, passes: seen.passes, ...totals};
  t.diagnostic('REPORT_DRIVE_COPY ' + JSON.stringify(evidence));
  console.log('REPORT_DRIVE_COPY ' + JSON.stringify(evidence));
  if (windows && process.env.GITHUB_ACTIONS) assert.equal(evidence.driveLetter, true);
});
