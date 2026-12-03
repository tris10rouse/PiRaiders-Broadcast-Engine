'use strict';
// Q-074: the courier module, part 3: the machine file's `courier` section (its boards and jobs) and the module that
// reads each served board's list with the Engine's safe read and the courier's pinned core (L1-L11), keeps the last
// applied list per board across a restart, and reports boardListReceived and courier_heartbeat through the Engine's
// one writer. Synthetic lists (the courier's 01-valid case, adjusted), made-up keys and ids only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const report = require('../scripts/lib/exchange-report.cjs');
const {createExchangeReportWriter, HEARTBEAT_MS} = require('../scripts/lib/exchange-report-writer.cjs');
const {loadGameDayMachineConfig} = require('../scripts/lib/game-day-catalog.cjs');
const {createExchangeSourceService} = require('../scripts/lib/exchange-source-service.cjs');
const {fixture, copy} = require('./exchange-provider-fixtures.cjs');

const CODE = 'R45J YHJO JNPW A4MC SOSL LRWX 5D4Q UGZM HVHF 6YDR QKJ2 JNOG 27UA'; // the 8.7 pack's made-up k2
const INSTALLATION = '0f1e2d3c-4b5a-4968-a7b6-c5d4e3f2a1b0';
const START = Date.UTC(2026, 11, 4, 18, 0, 0);
const EXCHANGE = 'PiRaiders Broadcast Exchange';
const VALID = path.join(__dirname, 'fixtures', 'courier-board-lists', 'board-lists', '01-valid', 'list.json');
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const COLOURS = Buffer.from(JSON.stringify({made: 'up', primary: '#112233', secondary: '#ddeeff'}));

function fakeTimers() {
  const timers = [];
  return {
    timers,
    setTimeout: (fn, ms) => { const timer = {fn, ms, cleared: false}; timers.push(timer); return timer; },
    clearTimeout: timer => { if (timer) timer.cleared = true; },
    live: ms => timers.filter(timer => !timer.cleared && timer.ms === ms),
  };
}

// The courier's 01-valid list for `board` at `sequence`, its colours entry pointing at COLOURS.
function listBytes(board = 'BD0001', sequence = 12, over = {}) {
  const doc = JSON.parse(fsSync.readFileSync(VALID, 'utf8'));
  doc.boardKey = board; doc.listSequence = sequence;
  for (const e of doc.files) if (e.kind === 'data') Object.assign(e, {fileKey: board + '-COLOURS',
    drivePath: EXCHANGE + '/To Boards/' + board + '/colours.json', size: COLOURS.length, md5: md5(COLOURS), sha256: sha256(COLOURS)});
  return Buffer.from(JSON.stringify(Object.assign(doc, over), null, 2));
}

async function tempParent(t) {
  const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders courier module ')));
  t.after(() => fs.rm(parent, {recursive: true, force: true, maxRetries: 10, retryDelay: 50}));
  return parent;
}

// ---------- the machine file's courier section ----------

function rawMachine(parent, {reports = true, courier} = {}) {
  const raw = {schemaVersion: 1, spxConfigFile: 'config/spx.json', catalogDirectory: path.join(parent, 'catalog'),
    mediaRoot: path.join(parent, 'source'), cacheRoot: path.join(parent, 'cache'), runtimeRoot: path.join(parent, 'runtime'),
    caspar: {executable: path.join(parent, 'components', 'casparcg.exe'), cwd: path.join(parent, 'components')}, output: {type: 'none'},
    rossTalk: {host: '127.0.0.1', port: 7788, allowedSenders: ['127.0.0.1'], commandMap: {1: 'launch', 8: 'stop'}},
    source: {providerId: 'approved-feed', journalDirectory: path.join(parent, 'journal'), journalStoreId: crypto.randomUUID(),
      approvalDirectory: path.join(parent, 'private', 'approvals'), approvalStoreId: crypto.randomUUID(),
      expectedCanonicalRoot: path.join(parent, 'source'), binding: {feedId: crypto.randomUUID(), epoch: 1},
      ...(reports ? {reports: {folder: path.join(parent, 'Drive', EXCHANGE, 'From Engine', INSTALLATION), stateDirectory: 'private/reports'}} : {})}};
  if (courier !== undefined) raw.courier = courier;
  return raw;
}
const goodCourier = parent => ({driveFolder: path.join(parent, 'Drive'), stateDirectory: 'private/courier', boards: ['BD0001', 'BD0002'],
  jobs: {school_colours: {on: true, folder: path.join(parent, 'Colours')}, logos: {on: false, folder: null}}});
async function load(parent, raw) {
  const file = path.join(parent, 'machine-' + crypto.randomUUID() + '.json');
  await fs.writeFile(file, JSON.stringify(raw));
  return loadGameDayMachineConfig(file, {appRoot: parent, nodeExecutable: process.execPath});
}

test('a machine file with a courier section loads it, checked; without one nothing changes', async t => {
  const parent = await tempParent(t);
  const machine = await load(parent, rawMachine(parent, {courier: goodCourier(parent)}));
  assert.deepEqual(copy(machine.courier), {driveFolder: path.join(parent, 'Drive'), stateDirectory: path.join(parent, 'private', 'courier'),
    boards: ['BD0001', 'BD0002'], jobs: {hype_videos: {on: false, folder: null}, game_night_stills: {on: false, folder: null},
      logos: {on: false, folder: null}, school_colours: {on: true, folder: path.join(parent, 'Colours')}}});
  assert.ok(Object.isFrozen(machine.courier.jobs.school_colours));
  const none = await load(parent, rawMachine(parent));
  assert.equal(Object.hasOwn(none, 'courier'), false, 'absent: the module is off');
  const empty = await load(parent, rawMachine(parent, {courier: {...goodCourier(parent), boards: [], jobs: {}}}));
  assert.deepEqual(copy(empty.courier.boards), [], 'a PC not set up yet serves none');
});

test('a bad courier section refuses the machine file with COURIER_CONFIG_INVALID', async t => {
  const parent = await tempParent(t);
  const good = goodCourier(parent);
  const bad = {
    'an unknown key': {...good, extra: 1},
    'no driveFolder': (({driveFolder, ...rest}) => rest)(good),
    'a relative driveFolder': {...good, driveFolder: 'Drive'},
    'a driveFolder not as written': {...good, driveFolder: path.join(parent, 'Drive') + path.sep + '.'},
    'no jobs': (({jobs, ...rest}) => rest)(good),
    'boards not a list': {...good, boards: 'BD0001'},
    'a board key the contract does not allow': {...good, boards: ['bd0001']},
    'a board twice': {...good, boards: ['BD0001', 'BD0001']},
    'nine boards': {...good, boards: Array.from({length: 9}, (_, i) => 'BD000' + (i + 1))},
    'an unknown job': {...good, jobs: {...good.jobs, recordings_up: {on: true, folder: null}}},
    'a job without its folder': {...good, jobs: {school_colours: {on: true}}},
    'a job with an extra field': {...good, jobs: {school_colours: {on: true, folder: null, name: 'x'}}},
    'a job on that is not a boolean': {...good, jobs: {school_colours: {on: 'yes', folder: null}}},
    'a relative job folder': {...good, jobs: {school_colours: {on: true, folder: 'Colours'}}},
    'a network job folder': {...good, jobs: {school_colours: {on: true, folder: '//server/share'}}},
    'a job folder in Drive': {...good, jobs: {school_colours: {on: true, folder: path.join(parent, 'Drive', 'Colours')}}},
    'a job folder in a private root': {...good, jobs: {school_colours: {on: true, folder: path.join(parent, 'journal', 'x')}}},
    'a job folder holding the state folder': {...good, jobs: {school_colours: {on: true, folder: path.join(parent, 'private')}}},
    'the state folder in the journal': {...good, stateDirectory: path.join(parent, 'journal', 'courier')},
    'the state folder in Drive': {...good, stateDirectory: path.join(parent, 'Drive', 'courier')},
    'the state folder in the media root': {...good, stateDirectory: path.join(parent, 'source', 'courier')},
    'Drive inside a private root': {...good, driveFolder: path.join(parent, 'cache', 'Drive')},
    'Drive holding a private root': {...good, driveFolder: parent},
  };
  for (const [name, courier] of Object.entries(bad)) {
    await assert.rejects(load(parent, rawMachine(parent, {courier})), {code: 'COURIER_CONFIG_INVALID'}, name);
  }
  await assert.rejects(load(parent, rawMachine(parent, {reports: false, courier: good})), {code: 'COURIER_CONFIG_INVALID'}, 'no source.reports');
  const noSource = rawMachine(parent, {courier: good}); delete noSource.source;
  await assert.rejects(load(parent, noSource), {code: 'COURIER_CONFIG_INVALID'}, 'no source');
  const other = rawMachine(parent, {courier: good}); other.source.binding.epoch = 0;
  await assert.rejects(load(parent, other), {code: 'MACHINE_CONFIG_INVALID'}, 'anything else keeps its own code');
});

// ---------- the module, with a real paired writer and a synthetic Drive folder ----------

async function setup(t, {boards = ['BD0001'], colours = true, parent} = {}) {
  parent = parent || await tempParent(t);
  const drive = path.join(parent, 'Drive'), leaf = path.join(drive, EXCHANGE, 'From Engine', INSTALLATION);
  const jobFolder = path.join(parent, 'Colours');
  await fs.mkdir(leaf, {recursive: true}); await fs.mkdir(jobFolder, {recursive: true});
  const courier = {driveFolder: drive, stateDirectory: path.join(parent, 'private', 'courier'), boards,
    jobs: {hype_videos: {on: false, folder: null}, game_night_stills: {on: false, folder: null}, logos: {on: true, folder: null},
      school_colours: {on: colours, folder: jobFolder}}};
  return {parent, drive, leaf, jobFolder, courier};
}
function harness(t, f, {logs = [], free = () => 123456789} = {}) {
  const clock = {now: START}, timers = fakeTimers(), moduleTimers = fakeTimers();
  const writer = createExchangeReportWriter({folder: f.leaf, stateDirectory: path.join(f.parent, 'private', 'reports'),
    feedId: '123e4567-e89b-42d3-a456-426614174000', epoch: 1, engineVersion: '1.4.1'},
  {nowMs: () => clock.now, offsetMinutes: () => -360, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout});
  t.after(() => writer.close());
  const {createCourierModule, PASS_MS} = require('../scripts/lib/courier-module.cjs');
  const module = createCourierModule({courier: f.courier, writer}, {nowMs: () => clock.now, setTimeout: moduleTimers.setTimeout,
    clearTimeout: moduleTimers.clearTimeout, log: (...args) => logs.push(args), freeBytes: free});
  t.after(() => module.close());
  let seen = 0;
  async function fresh() {
    await writer.idle();
    let names = [];
    try { names = (await fs.readdir(path.join(f.leaf, 'reports'))).sort(); } catch {}
    const out = [];
    for (const name of names.slice(seen)) {
      const message = JSON.parse(await fs.readFile(path.join(f.leaf, 'reports', name), 'utf8'));
      assert.equal(report.validateReport2(message), true, 'a valid version 2 report');
      out.push(message);
    }
    seen = names.length;
    return out;
  }
  return {clock, timers, moduleTimers, writer, module, fresh, PASS_MS, logs};
}
async function publish(f, board, bytes) {
  const dir = path.join(f.drive, EXCHANGE, 'To Boards', board);
  await fs.mkdir(dir, {recursive: true});
  await fs.writeFile(path.join(dir, 'list.json'), bytes);
}
async function putColours(f, board, bytes = COLOURS) {
  const dir = path.join(f.drive, EXCHANGE, 'To Boards', board);
  await fs.mkdir(dir, {recursive: true});
  await fs.writeFile(path.join(dir, 'colours.json'), bytes);
}
const courierJSON = async f => JSON.parse(await fs.readFile(path.join(f.parent, 'private', 'reports', 'courier.json'), 'utf8'));

test('a pass reads the served board\'s list, says a list was received and sends the courier heartbeat', async t => {
  const f = await setup(t), logs = [];
  const h = harness(t, f, {logs});
  assert.equal((await h.writer.pair({keyId: 'k2', code: CODE})).ok, true);
  // Before any list: the heartbeat still goes (E-f exempts it), the board with no sequence, nothing waiting.
  let pass = await h.module.pass();
  assert.equal(pass.ran, true); assert.equal(pass.boardsApplied, 0);
  let sent = await h.fresh();
  assert.deepEqual(sent.map(m => m.kind), ['courier_heartbeat']);
  assert.equal(sent[0].contractVersion, report.REPORT_CONTRACT_2);
  assert.deepEqual(sent[0].courier, {paused: false, boards: [{boardKey: 'BD0001', listSequence: null}], jobs: [
    {job: 'hype_videos', state: 'off', waitingCount: 0, folderFreeBytes: null},
    {job: 'game_night_stills', state: 'off', waitingCount: 0, folderFreeBytes: null},
    {job: 'logos', state: 'NO_FOLDER', waitingCount: 0, folderFreeBytes: null},
    {job: 'school_colours', state: 'ok', waitingCount: 0, folderFreeBytes: 123456789}]});
  assert.equal((await courierJSON(f)).state.listReceived, false);
  // The list arrives: applied, kept, the flag set, and the heartbeat names the sequence and what waits.
  await publish(f, 'BD0001', listBytes('BD0001', 12));
  await putColours(f, 'BD0001');
  pass = await h.module.pass();
  assert.equal(pass.boardsApplied, 1);
  assert.equal(pass.ready, 1, 'the colours file is in Drive, whole and matching');
  sent = await h.fresh();
  assert.deepEqual(sent.map(m => m.kind), ['courier_heartbeat']);
  assert.deepEqual(sent[0].courier.boards, [{boardKey: 'BD0001', listSequence: 12}]);
  const jobs = Object.fromEntries(sent[0].courier.jobs.map(j => [j.job, j]));
  assert.equal(jobs.school_colours.waitingCount, 1, 'nothing is copied yet: the colours file waits');
  assert.equal(jobs.logos.waitingCount, 1, 'the logo waits on its job with no folder');
  assert.equal(jobs.hype_videos.waitingCount, 0, 'a job that is off takes nothing');
  assert.equal((await courierJSON(f)).state.listReceived, true, 'boardListReceived through the one writer');
  assert.deepEqual(h.module.status().applied, [12]);
  assert.deepEqual(await fs.readFile(path.join(f.courier.stateDirectory, 'lists', 'BD0001.json')), listBytes('BD0001', 12), 'kept whole');
  assert.equal((await fs.readdir(f.jobFolder)).length, 0, 'no file is copied, the write check leaves nothing');
  // Nothing changed: no new heartbeat (the writer's own 15 minutes resend it).
  await h.module.pass();
  assert.deepEqual(await h.fresh(), []);
  assert.equal(h.timers.live(HEARTBEAT_MS).length, 1, 'the writer\'s 15-minute heartbeat is armed');
  assert.equal(h.moduleTimers.live(h.PASS_MS).length, 1, 'the next pass in 10 minutes');
  // Logs: fixed codes and counts only.
  for (const args of logs) {
    assert.match(args[0], /^[A-Z][A-Z0-9_]*$/);
    for (const n of args.slice(1)) assert.ok(Number.isSafeInteger(n), 'a count, never a name or a path');
  }
  assert.ok(logs.some(a => a[0] === 'LIST_APPLIED' && a[1] === 0));
  const text = JSON.stringify(logs) + JSON.stringify(h.module.status());
  for (const word of [f.parent, 'East gym', 'colours.json', 'BD0001']) assert.equal(text.includes(word), false, 'no path or name');
});

test('the last applied list is kept across a restart: an older or conflicting list is refused, a newer one applied', async t => {
  const f = await setup(t);
  {
    const h = harness(t, f);
    await h.writer.pair({keyId: 'k2', code: CODE});
    await publish(f, 'BD0001', listBytes('BD0001', 12));
    await h.module.pass();
    await h.module.close(); await h.writer.close();
  }
  // Drive now shows an older list (STALE), then one with the same sequence and other bytes (LIST_CONFLICT).
  await publish(f, 'BD0001', listBytes('BD0001', 11));
  const h = harness(t, f);
  await h.module.pass();
  assert.deepEqual(h.module.status().applied, [12], 'the list from before the restart still stands');
  assert.equal(h.module.lists()[0].listSequence, 12);
  let sent = await h.fresh();
  assert.deepEqual(sent.at(-1).courier.boards, [{boardKey: 'BD0001', listSequence: 12}], 'at start, the kept sequence');
  await publish(f, 'BD0001', listBytes('BD0001', 12, {boardName: 'West gym'}));
  await h.module.pass();
  assert.deepEqual(h.module.status().applied, [12]);
  await publish(f, 'BD0001', listBytes('BD0001', 13));
  await h.module.pass();
  assert.deepEqual(h.module.status().applied, [13]);
  sent = await h.fresh();
  assert.deepEqual(sent.at(-1).courier.boards, [{boardKey: 'BD0001', listSequence: 13}], 'a change sends the heartbeat');
  // A kept list that no longer reads is dropped at the next start (the next list is taken as the first).
  await fs.writeFile(path.join(f.courier.stateDirectory, 'lists', 'BD0001.json'), '{broken');
  await fs.rm(path.join(f.drive, EXCHANGE, 'To Boards', 'BD0001', 'list.json'));
  const again = harness(t, f);
  await again.module.pass();
  assert.deepEqual(again.module.status().applied, [null]);
});

test('broken, unsafe and wrong-board lists are refused, logged by code after ten minutes, and the board waits', async t => {
  const f = await setup(t, {boards: ['BD0001', 'BD0002']}), logs = [];
  const h = harness(t, f, {logs});
  await h.writer.pair({keyId: 'k2', code: CODE});
  await publish(f, 'BD0001', Buffer.from('{"contractVersion":'));
  await publish(f, 'BD0002', listBytes('BD0001', 4));
  await h.module.pass();
  assert.deepEqual(h.module.status().applied, [null, null]);
  assert.equal(logs.some(a => /^LIST_(UNREADABLE|NAME_MISMATCH)$/.test(a[0])), false, 'not before ten minutes (L4)');
  h.clock.now += 10 * 60 * 1000;
  await h.module.pass();
  assert.ok(logs.some(a => a[0] === 'LIST_UNREADABLE' && a[1] === 0));
  assert.ok(logs.some(a => a[0] === 'LIST_NAME_MISMATCH' && a[1] === 1), 'a list whose board key is not its folder');
  const count = logs.length;
  h.clock.now += 10 * 60 * 1000;
  await h.module.pass();
  assert.equal(logs.filter(a => /^LIST_/.test(a[0])).length, logs.slice(0, count).filter(a => /^LIST_/.test(a[0])).length, 'logged once per bytes');
  // A link on the way is never followed (the Engine's safe read).
  const elsewhere = path.join(f.parent, 'elsewhere');
  await fs.mkdir(elsewhere);
  await fs.writeFile(path.join(elsewhere, 'list.json'), listBytes('BD0001', 30));
  await fs.rm(path.join(f.drive, EXCHANGE, 'To Boards', 'BD0001'), {recursive: true});
  await fs.symlink(elsewhere, path.join(f.drive, EXCHANGE, 'To Boards', 'BD0001'), 'dir');
  h.clock.now += 10 * 60 * 1000;
  await h.module.pass();
  assert.deepEqual(h.module.status().applied, [null, null], 'a list behind a link is not read');
  const sent = await h.fresh();
  assert.ok(sent.every(m => m.kind === 'courier_heartbeat'));
  assert.equal((await courierJSON(f)).state.listReceived, false, 'no list was received');
});

test('waiting while Drive syncs: the colours file missing waits, then fails after 15 minutes, a matching one is ready', async t => {
  const f = await setup(t);
  const h = harness(t, f);
  await h.writer.pair({keyId: 'k2', code: CODE});
  await publish(f, 'BD0001', listBytes('BD0001', 12));
  // The list's two hype videos and its still: no job here takes them (NOT_TAKEN, never read), 3 every pass.
  let pass = await h.module.pass();
  assert.equal(pass.ready, 0); assert.equal(pass.failed, 3);
  assert.equal(pass.waiting, 2, 'the colours file not there yet, and the logo waiting on its job');
  await putColours(f, 'BD0001', Buffer.from('other bytes of the same kind'));
  h.clock.now += 15 * 60 * 1000;
  pass = await h.module.pass();
  assert.equal(pass.failed, 4, 'SYNC_TIMEOUT: still not matching 15 minutes after first sight (L11)');
  await putColours(f, 'BD0001');
  pass = await h.module.pass();
  assert.equal(pass.ready, 1); assert.equal(pass.failed, 3);
});

test('the source service runs the courier module through its one writer, and closes it', async t => {
  const fx = await fixture(t);
  const drive = path.join(fx.parent, 'Drive'), leaf = path.join(drive, EXCHANGE, 'From Engine', INSTALLATION);
  await fs.mkdir(leaf, {recursive: true});
  const raw = {schemaVersion: 1, spxConfigFile: 'config/spx.json', catalogDirectory: path.join(fx.parent, 'catalog'),
    mediaRoot: fx.config.sourceRoot, cacheRoot: fx.config.cacheDir, runtimeRoot: path.join(fx.parent, 'runtime'),
    caspar: {executable: path.join(fx.parent, 'components', 'casparcg.exe'), cwd: path.join(fx.parent, 'components')}, output: {type: 'none'},
    rossTalk: {host: '127.0.0.1', port: 7788, allowedSenders: ['127.0.0.1'], commandMap: {1: 'launch', 8: 'stop'}},
    source: {providerId: 'approved-feed', journalDirectory: fx.config.journalDir, journalStoreId: fx.config.storeId,
      approvalDirectory: path.join(fx.parent, 'private', 'approvals'), approvalStoreId: crypto.randomUUID(),
      expectedCanonicalRoot: fx.config.sourceRoot, binding: copy(fx.config.binding),
      reports: {folder: leaf, stateDirectory: 'private/reports'}},
    courier: {driveFolder: drive, stateDirectory: 'private/courier', boards: ['BD0001'], jobs: {}}};
  const machine = await load(fx.parent, raw);
  const off = createExchangeSourceService(machine, {reports: false});
  assert.equal(off.courier, null, 'the setup command runs no courier');
  off.close();
  const timers = fakeTimers();
  const service = createExchangeSourceService(machine, {reports: {nowMs: () => START, offsetMinutes: () => -360, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout}});
  t.after(() => service.close());
  assert.ok(service.courier, 'started with the service');
  assert.equal((await service.reports.writer.pair({keyId: 'k2', code: CODE})).ok, true);
  await publish({drive}, 'BD0001', listBytes('BD0001', 7));
  await service.courier.idle();
  await service.courier.pass();
  await service.reports.idle();
  const names = (await fs.readdir(path.join(leaf, 'reports'))).sort();
  const messages = await Promise.all(names.map(async name => JSON.parse(await fs.readFile(path.join(leaf, 'reports', name), 'utf8'))));
  const beats = messages.filter(m => m.kind === 'courier_heartbeat');
  assert.ok(beats.length >= 1);
  assert.deepEqual(beats.at(-1).courier.boards, [{boardKey: 'BD0001', listSequence: 7}]);
  assert.ok(messages.every(m => m.installationId === INSTALLATION), 'one installation, one writer');
  // One counter across both modules' reports.
  const seqs = messages.map(m => m.reportSequence);
  assert.deepEqual(seqs, [...new Set(seqs)].sort((a, b) => a - b));
  service.close();
  assert.equal((await service.courier.pass()).code, 'COURIER_CLOSED');
});
