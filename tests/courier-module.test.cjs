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
const COLOURS = Buffer.from(JSON.stringify({contractVersion: 'piraiders-board-colours/1', boardKey: 'BD0001', schoolYear: '2026-2027', schools: {ROW: {primary: '#C8102E', secondary: null}, OTH: {primary: '#112233', secondary: '#445566'}}}));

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

function rawMachine(parent, {reports = true, courier, leaf = path.join(parent, 'Drive', EXCHANGE, 'From Engine', INSTALLATION), canonical = path.join(parent, 'source')} = {}) {
  const raw = {schemaVersion: 1, spxConfigFile: 'config/spx.json', catalogDirectory: path.join(parent, 'catalog'),
    mediaRoot: path.join(parent, 'source'), cacheRoot: path.join(parent, 'cache'), runtimeRoot: path.join(parent, 'runtime'),
    caspar: {executable: path.join(parent, 'components', 'casparcg.exe'), cwd: path.join(parent, 'components')}, output: {type: 'none'},
    rossTalk: {host: '127.0.0.1', port: 7788, allowedSenders: ['127.0.0.1'], commandMap: {1: 'launch', 8: 'stop'}},
    source: {providerId: 'approved-feed', journalDirectory: path.join(parent, 'journal'), journalStoreId: crypto.randomUUID(),
      approvalDirectory: path.join(parent, 'private', 'approvals'), approvalStoreId: crypto.randomUUID(),
      expectedCanonicalRoot: canonical, binding: {feedId: crypto.randomUUID(), epoch: 1},
      ...(reports ? {reports: {folder: leaf, stateDirectory: 'private/reports'}} : {})}};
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
    'a job folder in the media root': {...good, jobs: {logos: {on: true, folder: path.join(parent, 'source', 'x')}}},
    'a job folder in the report leaf': {...good, jobs: {logos: {on: true, folder: path.join(parent, 'Leaf', INSTALLATION, 'x')}}},
  };
  const leaf = path.join(parent, 'Leaf', INSTALLATION);
  for (const [name, courier] of Object.entries(bad)) {
    await assert.rejects(load(parent, rawMachine(parent, {courier, leaf})), {code: 'COURIER_CONFIG_INVALID'}, name);
  }
  await load(parent, rawMachine(parent, {courier: good, leaf})); // the good one loads with that leaf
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
function harness(t, f, {logs = [], free = () => 123456789, trusted = {}} = {}) {
  const clock = {now: START}, timers = fakeTimers(), moduleTimers = fakeTimers();
  const writer = createExchangeReportWriter({folder: f.leaf, stateDirectory: path.join(f.parent, 'private', 'reports'),
    feedId: '123e4567-e89b-42d3-a456-426614174000', epoch: 1, engineVersion: '1.4.1'},
  {nowMs: () => clock.now, offsetMinutes: () => -360, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout});
  t.after(() => writer.close());
  const {createCourierModule, PASS_MS} = require('../scripts/lib/courier-module.cjs');
  const module = createCourierModule({courier: f.courier, writer}, {nowMs: () => clock.now, setTimeout: moduleTimers.setTimeout,
    clearTimeout: moduleTimers.clearTimeout, log: (...args) => logs.push(args), freeBytes: free, ...trusted});
  t.after(() => module.close());
  let seen = 0;
  async function fresh() {
    await writer.idle();
    let names = [];
    try { names = (await fs.readdir(path.join(f.leaf, 'reports'))).sort(); } catch {}
    const out = [];
    for (const name of names.slice(seen)) {
      const message = JSON.parse(await fs.readFile(path.join(f.leaf, 'reports', name), 'utf8'));
      if (message.contractVersion === report.REPORT_CONTRACT_3) assert.equal(report.validateReport3(message), true, 'a valid version 3 report');
      else assert.equal(report.validateReport2(message), true, 'a valid version 2 report');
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
  assert.equal(pass.delivered, 1, 'Q-075: no game on, so it is copied');
  sent = await h.fresh();
  assert.deepEqual(sent.map(m => m.kind), ['delivery_failed', 'delivery_failed', 'delivery_failed', 'delivered', 'button_check', 'courier_heartbeat'],
    'the three entries no job here takes (NOT_TAKEN), the colours delivered, the board\'s button check (Q-076), then the heartbeat');
  assert.deepEqual(sent[4].buttonCheck, {boardKey: 'BD0001', buttonCount: 2, missingCount: 0, uncheckedCount: 2, missing: []},
    'both button jobs are off: their buttons are unchecked');
  assert.deepEqual(sent.at(-1).courier.boards, [{boardKey: 'BD0001', listSequence: 12}]);
  const jobs = Object.fromEntries(sent.at(-1).courier.jobs.map(j => [j.job, j]));
  assert.equal(jobs.school_colours.waitingCount, 0, 'delivered: nothing waits for School colours');
  assert.equal(jobs.logos.waitingCount, 1, 'the logo waits on its job with no folder');
  assert.equal(jobs.hype_videos.waitingCount, 0, 'a job that is off takes nothing');
  assert.equal((await courierJSON(f)).state.listReceived, true, 'boardListReceived through the one writer');
  assert.deepEqual(h.module.status().applied, [12]);
  assert.deepEqual(await fs.readFile(path.join(f.courier.stateDirectory, 'lists', 'BD0001.json')), listBytes('BD0001', 12), 'kept whole');
  assert.deepEqual(await fs.readdir(f.jobFolder), ['colours.json'], 'the colours file only: the write check leaves nothing');
  // For a rehearsal's matchups: each school by its code, with the colours that were copied.
  const schools = await h.module.schools(), listed = JSON.parse(COLOURS).schools;
  assert.deepEqual(Object.fromEntries(schools.filter(s => listed[s.code]).map(s => [s.code, {primary: s.primary, secondary: s.secondary}])), listed);
  assert.ok(schools.length && schools.every(s => s.name === null && s.mascot === null && s.logo === false), 'no names file, so no name; no logo folder, so no logo');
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
  const off = createExchangeSourceService(machine, {acceptance: false, reports: false});
  assert.equal(off.courier, null, 'the setup command runs no courier');
  off.close();
  const timers = fakeTimers();
  const service = createExchangeSourceService(machine, {acceptance: false, reports: {nowMs: () => START, offsetMinutes: () => -360, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout}});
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

// ---------- review round (fence 176): the safety rules, each with a test a mutation breaks ----------

const courierLib = require('../scripts/lib/courier-module.cjs');
const fsp = fs;

test('config: each overlap rule refuses on its own', async t => {
  const parent = await tempParent(t);
  const good = goodCourier(parent);
  const at = async (dir, raw) => {
    await fs.mkdir(dir, {recursive: true});
    const file = path.join(dir, 'machine-' + crypto.randomUUID() + '.json');
    await fs.writeFile(file, JSON.stringify(raw));
    return loadGameDayMachineConfig(file, {appRoot: parent, nodeExecutable: process.execPath});
  };
  const leaf = path.join(parent, 'Leaf', INSTALLATION), canonical = path.join(parent, 'canon', 'To Engine');
  const cases = {
    'the machine file in Drive': [path.join(parent, 'Drive', 'cfg'), good],
    'the SPX config in Drive': [parent, {...good, driveFolder: path.join(parent, 'config')}],
    'the machine file in the state folder': [path.join(parent, 'courierstate'), {...good, stateDirectory: path.join(parent, 'courierstate')}],
    'the state folder in the report leaf': [parent, {...good, stateDirectory: path.join(leaf, 'x')}],
    'the state folder holding the report leaf': [parent, {...good, stateDirectory: path.join(parent, 'Leaf')}],
    'the state folder in the exchange source': [parent, {...good, stateDirectory: path.join(canonical, 'x')}],
    'the state folder holding the exchange source': [parent, {...good, stateDirectory: path.join(parent, 'canon')}],
    'a job folder in the exchange source': [parent, {...good, jobs: {logos: {on: true, folder: path.join(canonical, 'x')}}}],
    'a job folder holding the machine file': [path.join(parent, 'jobcfg'), {...good, jobs: {logos: {on: true, folder: path.join(parent, 'jobcfg')}}}],
    'a job folder not as written': [parent, {...good, jobs: {logos: {on: true, folder: path.join(parent, 'a') + path.sep + '..' + path.sep + 'b'}}}],
    'a job folder in the media root (apart from the exchange source)': [parent, {...good, jobs: {logos: {on: true, folder: path.join(parent, 'source', 'x')}}}],
    'a job folder in the report state': [parent, {...good, jobs: {logos: {on: true, folder: path.join(parent, 'private', 'reports', 'x')}}}],
  };
  if (process.platform === 'win32') cases['a network job folder (UNC)'] = [parent, {...good, jobs: {logos: {on: true, folder: '\\\\server\\share\\Colours'}}}];
  for (const [name, [dir, courier]] of Object.entries(cases)) {
    await assert.rejects(at(dir, rawMachine(parent, {courier, leaf, canonical})), {code: 'COURIER_CONFIG_INVALID'}, name);
  }
  assert.ok((await at(parent, rawMachine(parent, {courier: good, leaf, canonical}))).courier, 'the good section loads beside them');
});

// The observer, directly.
async function driveTree(t) {
  const parent = await tempParent(t), root = path.join(parent, 'Drive');
  await fs.mkdir(path.join(root, 'A'), {recursive: true});
  await fs.writeFile(path.join(root, 'A', 'f.bin'), COLOURS);
  return {parent, root};
}
test('observer: links, unsafe segments, missing, placeholders, sizes and reads', async t => {
  const {parent, root} = await driveTree(t);
  const look = courierLib.createObserver();
  const read = await look(root, 'A/f.bin', COLOURS.length);
  assert.deepEqual(read, {kind: 'read', size: COLOURS.length, md5: md5(COLOURS), sha256: sha256(COLOURS)});
  for (const bad of ['A/../A/f.bin', 'A//f.bin', './A/f.bin', 'A\\f.bin', 'A/f:bin', 'A/f\u0001.bin']) assert.deepEqual(await look(root, bad, 1), {kind: 'unsafe'}, bad);
  assert.deepEqual(await look('relative', 'A/f.bin', 1), {kind: 'unsafe'});
  assert.deepEqual(await look(root, 'A/none.bin', 1), {kind: 'missing'});
  assert.deepEqual(await look(root, 'B/none.bin', 1), {kind: 'unsafe'}, 'its place in Drive is missing');
  assert.deepEqual(await look(root, 'A/f.bin', COLOURS.length + 1), {kind: 'stat', size: COLOURS.length});
  await fs.mkdir(path.join(root, 'A', 'dir.bin'));
  assert.deepEqual(await look(root, 'A/dir.bin', 1), {kind: 'unsafe'}, 'a folder is not a file');
  await fs.writeFile(path.join(root, 'A', 'is-a-file'), 'x');
  assert.deepEqual(await look(root, 'A/is-a-file/f.bin', 1), {kind: 'unsafe'}, 'a file on the way');
  // Links: the file, a folder on the way, the root.
  await fs.mkdir(path.join(parent, 'out'));
  await fs.writeFile(path.join(parent, 'out', 'f.bin'), COLOURS);
  await fs.symlink(path.join(parent, 'out', 'f.bin'), path.join(root, 'A', 'link.bin'));
  assert.deepEqual(await look(root, 'A/link.bin', COLOURS.length), {kind: 'unsafe'});
  await fs.symlink(path.join(parent, 'out'), path.join(root, 'L'), 'dir');
  assert.deepEqual(await look(root, 'L/f.bin', COLOURS.length), {kind: 'unsafe'});
  await fs.symlink(root, path.join(parent, 'DriveLink'), 'dir');
  assert.deepEqual(await look(path.join(parent, 'DriveLink'), 'A/f.bin', COLOURS.length), {kind: 'unsafe'});
  assert.deepEqual(await look(path.join(parent, 'none'), 'A/f.bin', 1), {kind: 'unsafe'}, 'no Drive folder');
  assert.deepEqual(await courierLib.createObserver({placeholder: () => true})(root, 'A/f.bin', COLOURS.length), {kind: 'placeholder'});
});
test('observer: a file resolving outside, a loop, a change while read, other errors, and the hash cache', async t => {
  const {parent, root} = await driveTree(t);
  const real = fs, file = path.join(root, 'A', 'f.bin');
  const outside = courierLib.createObserver({fs: {...real, realpath: async p => (p === file ? path.join(parent, 'elsewhere', 'f.bin') : real.realpath(p))}});
  assert.deepEqual(await outside(root, 'A/f.bin', COLOURS.length), {kind: 'unsafe'});
  const loop = courierLib.createObserver({fs: {...real, lstat: async (p, o) => { if (p === file) throw Object.assign(Error('loop'), {code: 'ELOOP'}); return real.lstat(p, o); }}});
  assert.deepEqual(await loop(root, 'A/f.bin', COLOURS.length), {kind: 'unsafe'});
  const busy = courierLib.createObserver({fs: {...real, lstat: async (p, o) => { if (p === file) throw Object.assign(Error('busy'), {code: 'EBUSY'}); return real.lstat(p, o); }}});
  assert.deepEqual(await busy(root, 'A/f.bin', COLOURS.length), {kind: 'changed'}, 'looked at again next pass');
  const opens = [];
  const writing = courierLib.createObserver({fs: {...real, open: async (p, flags) => {
    opens.push(flags);
    const h = await real.open(p, flags);
    await new Promise(r => setTimeout(r, 15));
    await real.appendFile(file, ''); await real.utimes(file, new Date(), new Date(Date.now() + 5000));
    return h;
  }}});
  assert.deepEqual(await writing(root, 'A/f.bin', COLOURS.length), {kind: 'changed'}, 'Drive still writing it');
  if (fsSync.constants.O_NOFOLLOW) assert.ok(opens[0] & fsSync.constants.O_NOFOLLOW, 'opened without following a link');
  // The hash cache: an unchanged file is not opened again; a changed one is.
  let count = 0;
  const cached = courierLib.createObserver({fs: {...real, open: async (...a) => { count++; return real.open(...a); }}});
  await fs.writeFile(file, COLOURS);
  assert.equal((await cached(root, 'A/f.bin', COLOURS.length)).kind, 'read');
  assert.equal((await cached(root, 'A/f.bin', COLOURS.length)).kind, 'read');
  assert.equal(count, 1);
  const other = Buffer.from(COLOURS.toString().replace('112233', '445566'));
  await fs.writeFile(file, other);
  await fs.utimes(file, new Date(), new Date(Date.now() + 60000));
  assert.equal((await cached(root, 'A/f.bin', other.length)).md5, md5(other));
  assert.equal(count, 2);
});

test('write probe: wx under a unique name, a folder only, local only, a refused write', async t => {
  const parent = await tempParent(t), folder = path.join(parent, 'Job');
  await fs.mkdir(folder);
  const flags = [];
  const spy = {...fs, writeFile: async (p, d, o) => { flags.push(o && o.flag); return fs.writeFile(p, d, o); }};
  assert.deepEqual(await courierLib.probeFolder(folder, spy), {exists: true, writable: true});
  assert.deepEqual(flags, ['wx']);
  assert.deepEqual(await fs.readdir(folder), [], 'nothing left behind');
  await fs.writeFile(path.join(parent, 'file'), 'x');
  assert.deepEqual(await courierLib.probeFolder(path.join(parent, 'file')), {exists: false, writable: false});
  assert.deepEqual(await courierLib.probeFolder(path.join(parent, 'none')), {exists: false, writable: false});
  assert.deepEqual(await courierLib.probeFolder('Job'), {exists: false, writable: false}, 'not a local folder');
  // A relative folder that exists where the app runs is still not a local folder: nothing is written there.
  assert.deepEqual(await courierLib.probeFolder('scripts'), {exists: false, writable: false});
  const refused = {...fs, writeFile: async () => { throw Object.assign(Error('no'), {code: 'EACCES'}); }};
  assert.deepEqual(await courierLib.probeFolder(folder, refused), {exists: true, writable: false});
  const taken = {...fs, writeFile: async () => { throw Object.assign(Error('taken'), {code: 'EEXIST'}); }};
  assert.deepEqual(await courierLib.probeFolder(folder, taken), {exists: true, writable: false}, 'two names taken');
});

test('the pinned board-list schema: a changed byte, sha256, id or contract is refused', async t => {
  const parent = await tempParent(t), real = path.join(__dirname, '..', 'scripts', 'lib', 'report-schemas');
  const prov = JSON.parse(await fs.readFile(path.join(real, 'provenance-2.json'), 'utf8'));
  const schema = await fs.readFile(path.join(real, 'board-list.schema.json'));
  const make = async (name, bytes, record) => {
    const dir = path.join(parent, name); await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, 'board-list.schema.json'), bytes);
    const p = copy(prov); p.schemas = p.schemas.map(s => (s.file === 'board-list.schema.json' ? {...s, ...record} : s));
    await fs.writeFile(path.join(dir, 'provenance-2.json'), JSON.stringify(p));
    return dir;
  };
  const ok = courierLib.boardListValidator(await make('ok', schema, {}));
  assert.equal(ok(JSON.parse(fsSync.readFileSync(VALID, 'utf8'))), true);
  const swapped = Buffer.from(schema); const i = swapped.indexOf('"type"'); swapped[i + 1] = 'T'.charCodeAt(0);
  const reschema = (edit) => { const o = JSON.parse(schema); edit(o); const b = Buffer.from(JSON.stringify(o)); return [b, {bytes: b.length, sourceSha256: sha256(b)}]; };
  const cases = {
    longer: [Buffer.concat([schema, Buffer.from(' ')]), {}],
    'same length, other byte': [swapped, {}],
    'record id': [schema, {id: 'https://other.invalid/x.json'}],
    'record contract': [schema, {contract: 'piraiders-board-list/2'}],
    'schema $id': reschema(o => { o.$id = 'https://other.invalid/x.json'; }),
    'schema x-contract': reschema(o => { o['x-contract'] = 'piraiders-board-list/2'; }),
  };
  for (const [name, [bytes, record]] of Object.entries(cases)) {
    const dir = await make(name.replace(/\W/g, '-'), bytes, record);
    assert.throws(() => courierLib.boardListValidator(dir), {code: 'COURIER_SCHEMA_MISMATCH'}, name);
  }
});

// A module on a writer stub, for what the reports cannot show.
function stubbed(t, f, over = {}) {
  const calls = [], logs = [], timers = fakeTimers(), clock = {now: START};
  const writer = {boardListReceived: async () => { calls.push('list'); return {ok: true}; },
    courierHeartbeat: async hb => { calls.push(hb); return {ok: true}; },
    delivered: async d => { calls.push(['delivered', d]); return {ok: true}; },
    deliveryFailed: async (d, code) => { calls.push(['failed', d, code]); return {ok: true}; },
    noSpace: async sp => { calls.push(['noSpace', sp]); return {ok: true}; },
    spaceRecovered: async job => { calls.push(['spaceRecovered', job]); return {ok: true}; },
    buttonCheck: async c => { calls.push(['buttonCheck', c]); return {ok: true}; }, ...over.writer};
  const module = courierLib.createCourierModule({courier: f.courier, writer}, {nowMs: () => clock.now, setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout, log: (...a) => logs.push(a), freeBytes: () => 1000, ...over.trusted});
  t.after(() => module.close());
  return {calls, logs, timers, clock, module};
}
const beats = calls => calls.filter(c => typeof c === 'object' && !Array.isArray(c));

test('the applied list: kept with fsync, a folder or an oversized kept file skipped, a failed save does not stop the pass', async t => {
  const f = await setup(t);
  await publish(f, 'BD0001', listBytes('BD0001', 12));
  const synced = [];
  const fsSpy = {...fs, open: async (...a) => { const h = await fs.open(...a); const sync = h.sync.bind(h); h.sync = async () => { synced.push(a[0]); return sync(); }; return h; }};
  let s = stubbed(t, f, {trusted: {fs: fsSpy}});
  await s.module.pass();
  assert.ok(synced.some(p => p.startsWith(path.join(f.courier.stateDirectory, 'lists'))), 'flushed before the rename');
  await s.module.close();
  // A kept "list" that is a folder, or one the size check says is too big, is never read; the pass carries on.
  await fs.rm(path.join(f.courier.stateDirectory, 'lists', 'BD0001.json'));
  await fs.mkdir(path.join(f.courier.stateDirectory, 'lists', 'BD0001.json'));
  await fs.rm(path.join(f.drive, EXCHANGE, 'To Boards', 'BD0001', 'list.json'));
  s = stubbed(t, f);
  assert.equal((await s.module.pass()).ran, true);
  assert.deepEqual(s.module.status().applied, [null]);
  await s.module.close();
  await fs.rmdir(path.join(f.courier.stateDirectory, 'lists', 'BD0001.json'));
  await fs.writeFile(path.join(f.courier.stateDirectory, 'lists', 'BD0001.json'), listBytes('BD0001', 12));
  const reads = [];
  const big = {...fs, lstat: async (p, o) => { const st = await fs.lstat(p, o); return p.endsWith('BD0001.json') ? Object.assign(Object.create(Object.getPrototypeOf(st)), st, {size: 2 * 1048576}) : st; },
    readFile: async (...a) => { reads.push(a[0]); return fs.readFile(...a); }};
  s = stubbed(t, f, {trusted: {fs: big}});
  await s.module.pass();
  assert.deepEqual(s.module.status().applied, [null]);
  assert.equal(reads.length, 0, 'an oversized kept list is not read');
  await s.module.close();
  // A save that fails: logged, not applied, the heartbeat still goes; it applies once it can be kept.
  await publish(f, 'BD0001', listBytes('BD0001', 14));
  let broken = true;
  const noSave = {...fs, mkdir: async (...a) => { if (broken) throw Object.assign(Error('full'), {code: 'ENOSPC'}); return fs.mkdir(...a); }};
  s = stubbed(t, f, {trusted: {fs: noSave}});
  await s.module.pass();
  assert.ok(s.logs.some(l => l[0] === 'COURIER_LIST_SAVE_FAILED' && l[1] === 0));
  assert.equal(beats(s.calls).length, 1, 'the heartbeat still went');
  assert.equal(beats(s.calls)[0].boards[0].listSequence, 12, 'the kept list stands');
  broken = false;
  await s.module.pass();
  assert.deepEqual(s.module.status().applied, [14]);
});

test('a failed boardListReceived still sends the heartbeat; a throwing heartbeat ends the pass cleanly', async t => {
  const f = await setup(t);
  await publish(f, 'BD0001', listBytes('BD0001', 12));
  let s = stubbed(t, f, {writer: {boardListReceived: async () => { throw Error('boom'); }}});
  const pass = await s.module.pass();
  assert.equal(pass.ran, true);
  assert.equal(beats(s.calls).length, 1);
  assert.equal(pass.reportsFailed, 1);
  s = stubbed(t, f, {writer: {courierHeartbeat: async () => { throw Error('boom'); }}});
  assert.equal((await s.module.pass()).reportsFailed, 1);
});

test('two boards wanting one saved name with other bytes: both refused (L10 across boards)', async t => {
  const f = await setup(t, {boards: ['BD0001', 'BD0002']});
  await publish(f, 'BD0001', listBytes('BD0001', 12));
  const other = JSON.parse(listBytes('BD0002', 5));
  for (const e of other.files) if (e.kind === 'data') e.md5 = 'f'.repeat(32);
  await publish(f, 'BD0002', Buffer.from(JSON.stringify(other)));
  const s = stubbed(t, f);
  const pass = await s.module.pass();
  assert.equal(pass.boardsApplied, 2);
  const colours = beats(s.calls)[0].jobs.find(j => j.job === 'school_colours');
  assert.equal(colours.waitingCount, 0, 'neither is taken: SEVERAL_FILES');
  assert.equal(pass.failed, 8, 'three untaken and the refused colours entry, on each board');
});

test('read codes: an unsafe list, one changing and a timeout are logged by their own codes', async t => {
  const f = await setup(t, {boards: ['BD0001', 'BD0002', 'BD0003', 'BD0004', 'BD0005']});
  const codes = ['UNSAFE_INPUT', 'INPUT_CHANGED', 'CAPTURE_TIMEOUT', 'INPUT_UNAVAILABLE', 'SOMETHING'];
  const s = stubbed(t, f, {trusted: {read: async ({relative}) => { throw Error(codes[Number(relative.match(/BD000(\d)/)[1]) - 1]); }}});
  await s.module.pass();
  s.clock.now += 10 * 60 * 1000;
  await s.module.pass();
  const got = Object.fromEntries(s.logs.filter(l => /^(LIST_|NO_)/.test(l[0])).map(l => [l[1], l[0]]));
  assert.deepEqual(got, {0: 'LIST_UNSAFE', 1: 'LIST_CHANGING', 2: 'LIST_CHANGING', 3: 'NO_LIST', 4: 'NO_LIST'});
});

test('lifecycle: one pass at a time, asked again runs once more, close stops reading, clears the timer and waits', async t => {
  const f = await setup(t, {boards: ['BD0001', 'BD0002']});
  let release, reads = 0;
  const gate = () => new Promise(r => { release = r; });
  let held = gate();
  const s = stubbed(t, f, {trusted: {read: async () => { reads++; await held; throw Error('INPUT_UNAVAILABLE'); }}});
  const first = s.module.start();
  await new Promise(r => setImmediate(r));
  const second = s.module.pass();
  assert.equal(second, first, 'the same run');
  held = Promise.resolve(); release();
  await first;
  assert.equal(reads, 4, 'two boards, then one more pass for the second ask');
  assert.equal(s.timers.live(courierLib.PASS_MS).length, 1);
  // close while a pass reads: the second board is not read, close waits for the pass, the timer is gone.
  held = gate();
  reads = 0;
  const beatsBefore = beats(s.calls).length;
  assert.equal(beatsBefore, 2, 'one heartbeat per pass');
  const run = s.module.pass();
  while (reads === 0) await new Promise(r => setImmediate(r));
  let closedAt = null;
  const closing = s.module.close().then(() => { closedAt = reads; });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(closedAt, null, 'close waits for the running pass');
  release();
  await closing; await run;
  assert.equal(reads, 1, 'no board read after close');
  assert.equal(s.timers.live(courierLib.PASS_MS).length, 0);
  assert.equal(beats(s.calls).length, beatsBefore, 'no heartbeat from a pass closed midway');
});

test('close with no pass running clears the next pass', async t => {
  const f = await setup(t);
  const s = stubbed(t, f);
  await s.module.pass();
  assert.equal(s.timers.live(courierLib.PASS_MS).length, 1);
  await s.module.close();
  assert.equal(s.timers.live(courierLib.PASS_MS).length, 0);
  assert.equal((await s.module.pass()).code, 'COURIER_CLOSED');
});

test('the source service starts the module by itself', async t => {
  const fx = await fixture(t);
  const drive = path.join(fx.parent, 'Drive'), leaf = path.join(drive, EXCHANGE, 'From Engine', INSTALLATION);
  await fs.mkdir(leaf, {recursive: true});
  const raw = {schemaVersion: 1, spxConfigFile: 'config/spx.json', catalogDirectory: path.join(fx.parent, 'catalog'),
    mediaRoot: fx.config.sourceRoot, cacheRoot: fx.config.cacheDir, runtimeRoot: path.join(fx.parent, 'runtime'),
    caspar: {executable: path.join(fx.parent, 'components', 'casparcg.exe'), cwd: path.join(fx.parent, 'components')}, output: {type: 'none'},
    rossTalk: {host: '127.0.0.1', port: 7788, allowedSenders: ['127.0.0.1'], commandMap: {1: 'launch', 8: 'stop'}},
    source: {providerId: 'approved-feed', journalDirectory: fx.config.journalDir, journalStoreId: fx.config.storeId,
      approvalDirectory: path.join(fx.parent, 'private', 'approvals'), approvalStoreId: crypto.randomUUID(),
      expectedCanonicalRoot: fx.config.sourceRoot, binding: copy(fx.config.binding), reports: {folder: leaf, stateDirectory: 'private/reports'}},
    courier: {driveFolder: drive, stateDirectory: 'private/courier', boards: ['BD0001'], jobs: {}}};
  await publish({drive}, 'BD0001', listBytes('BD0001', 9));
  const machine = await load(fx.parent, raw), timers = fakeTimers();
  const service = createExchangeSourceService(machine, {acceptance: false, reports: {nowMs: () => START, offsetMinutes: () => -360, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout}});
  t.after(() => service.close());
  await service.courier.idle();
  assert.deepEqual(service.courier.status().applied, [9], 'its first pass ran without being asked');
  assert.equal(timers.live(courierLib.PASS_MS).length, 1);
});

// ---------- Q-075: School colours delivered by the courier's safe copy, never in a game ----------

// EV0101 in the courier's 01-valid list: Fri 4 Dec 2026, 18:00 to 21:30 Central (START is noon Central that day).
const GAME_START = Date.parse('2026-12-04T18:00:00-06:00');
const GAME_END = Date.parse('2026-12-04T21:30:00-06:00');
const COLOURS_2 = Buffer.from(JSON.stringify({made: 'up', primary: '#445566', secondary: '#ffeedd'}));
// The list at `sequence` with its colours entry at `version`, pointing at `bytes`, and its own fields (eventKeys, sendNow).
function coloursList(sequence, {version = 5, bytes = COLOURS, entry = {}} = {}) {
  const doc = JSON.parse(listBytes('BD0001', sequence));
  for (const e of doc.files) if (e.kind === 'data') Object.assign(e, {version, size: bytes.length, md5: md5(bytes), sha256: sha256(bytes)}, entry);
  return Buffer.from(JSON.stringify(doc, null, 2));
}
const inFolder = f => fs.readFile(path.join(f.jobFolder, 'colours.json'));
const previousIndex = async f => JSON.parse(await fs.readFile(path.join(f.courier.stateDirectory, 'Previous', 'index.json'), 'utf8'));
const coloursOf = sent => sent.filter(m => m.delivery && m.delivery.fileKey === 'BD0001-COLOURS');
const coloursWaiting = sent => sent.at(-1).courier.jobs.find(j => j.job === 'school_colours').waitingCount;
async function paired(t, opts) {
  const f = await setup(t);
  const h = harness(t, f, opts);
  assert.equal((await h.writer.pair({keyId: 'k2', code: CODE})).ok, true);
  return {f, h};
}

test('outside a game the colours are delivered; a new version swaps in and the old one is kept in Previous', async t => {
  const {f, h} = await paired(t);
  await publish(f, 'BD0001', coloursList(12));
  await putColours(f, 'BD0001');
  let pass = await h.module.pass();
  assert.equal(pass.delivered, 1);
  assert.deepEqual(await inFolder(f), COLOURS);
  let sent = coloursOf(await h.fresh());
  assert.deepEqual(sent.map(m => [m.kind, m.delivery]), [['delivered', {boardKey: 'BD0001', listSequence: 12, fileKey: 'BD0001-COLOURS',
    version: 5, job: 'school_colours', size: COLOURS.length, md5: md5(COLOURS)}]]);
  // Once per outcome (D3): the next pass finds it already there and sends nothing new.
  pass = await h.module.pass();
  assert.equal(pass.delivered, 0);
  assert.deepEqual(await h.fresh(), []);
  // Version 6: copied beside it, checked, swapped; version 5 goes to the module's own Previous folder.
  await publish(f, 'BD0001', coloursList(13, {version: 6, bytes: COLOURS_2}));
  await putColours(f, 'BD0001', COLOURS_2);
  pass = await h.module.pass();
  assert.equal(pass.delivered, 1);
  assert.deepEqual(await inFolder(f), COLOURS_2);
  assert.deepEqual((await fs.readdir(f.jobFolder)).sort(), ['colours.json'], 'no temp or old file left beside it');
  const index = await previousIndex(f);
  assert.equal(index.records.length, 1);
  assert.equal(index.records[0].rel, 'school_colours/2026-12-04/colours.json');
  assert.equal(index.records[0].version, 5, 'kept with the version it was');
  assert.deepEqual(await fs.readFile(path.join(f.courier.stateDirectory, 'Previous', 'school_colours', '2026-12-04', 'colours.json')), COLOURS);
  sent = coloursOf(await h.fresh());
  assert.deepEqual(sent.map(m => [m.kind, m.delivery.version, m.delivery.md5]), [['delivered', 6, md5(COLOURS_2)]]);
});

test('a game holds the colours from its start until it ends; the version already there is still reported', async t => {
  const {f, h} = await paired(t);
  await publish(f, 'BD0001', coloursList(12, {entry: {eventKeys: ['EV0101']}}));
  await putColours(f, 'BD0001');
  await h.module.pass();                                 // noon: delivered before the game
  assert.deepEqual(await inFolder(f), COLOURS);
  await h.fresh();
  // At the game's start a new version arrives: held, the file in the folder untouched, it waits.
  h.clock.now = GAME_START;
  await publish(f, 'BD0001', coloursList(13, {version: 6, bytes: COLOURS_2, entry: {eventKeys: ['EV0101']}}));
  await putColours(f, 'BD0001', COLOURS_2);
  let pass = await h.module.pass();
  assert.equal(pass.delivered, 0);
  assert.deepEqual(await inFolder(f), COLOURS, 'never in a game');
  assert.deepEqual((await fs.readdir(f.jobFolder)).sort(), ['colours.json'], 'no temp file written either');
  let sent = await h.fresh();
  assert.deepEqual(coloursOf(sent), [], 'waiting is not a failure');
  assert.equal(coloursWaiting(sent), 1);
  h.clock.now = GAME_END - 1;
  assert.equal((await h.module.pass()).delivered, 0, 'still held a millisecond before the end');
  // The game ends: delivered.
  h.clock.now = GAME_END;
  pass = await h.module.pass();
  assert.equal(pass.delivered, 1);
  assert.deepEqual(await inFolder(f), COLOURS_2);
  sent = await h.fresh();
  assert.deepEqual(coloursOf(sent).map(m => [m.kind, m.delivery.version]), [['delivered', 6]]);
  assert.equal(coloursWaiting(sent), 0);
  // Held, but the list's version is already in the folder: reported as delivered, nothing copied.
  const g = await paired(t);
  await fs.writeFile(path.join(g.f.jobFolder, 'colours.json'), COLOURS);
  g.h.clock.now = GAME_START + 60000;
  await publish(g.f, 'BD0001', coloursList(12, {entry: {eventKeys: ['EV0101']}}));
  await putColours(g.f, 'BD0001');
  pass = await g.h.module.pass();
  assert.equal(pass.delivered, 0);
  assert.deepEqual(coloursOf(await g.h.fresh()).map(m => m.kind), ['delivered']);
});

test('Send now pressed in that game lifts its hold; one pressed before the game does not', async t => {
  const {f, h} = await paired(t);
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  h.clock.now = GAME_START + 30 * 60000;
  await putColours(f, 'BD0001', COLOURS_2);
  await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2, entry: {eventKeys: ['EV0101'], sendNow: '2026-12-04T17:00:00-06:00'}}));
  assert.equal((await h.module.pass()).delivered, 0, 'pressed before the game: still held');
  assert.deepEqual(await inFolder(f), COLOURS);
  await publish(f, 'BD0001', coloursList(13, {version: 6, bytes: COLOURS_2, entry: {eventKeys: ['EV0101'], sendNow: '2026-12-04T18:20:00-06:00'}}));
  assert.equal((await h.module.pass()).delivered, 1, 'pressed in this game: sent now');
  assert.deepEqual(await inFolder(f), COLOURS_2);
});

test('a game that starts while the copy runs: the temp file goes, the old file stays, it waits', async t => {
  let into = null;
  const {f, h} = await paired(t, {trusted: {copyHooks: {beforeSwap: () => { if (into !== null) h2.clock.now = into; }}}});
  const h2 = h;
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  h.clock.now = GAME_START - 1000;
  into = GAME_START;
  await putColours(f, 'BD0001', COLOURS_2);
  await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2, entry: {eventKeys: ['EV0101']}}));
  const pass = await h.module.pass();
  assert.equal(pass.delivered, 0);
  assert.deepEqual(await inFolder(f), COLOURS, 'asked again just before the swap');
  assert.deepEqual((await fs.readdir(f.jobFolder)).sort(), ['colours.json']);
  const sent = await h.fresh();
  assert.deepEqual(coloursOf(sent), []);
  assert.equal(coloursWaiting(sent), 1);
});

test('an open file is never replaced, even with Send now: FILE_IN_USE, once', async t => {
  let open = true;
  const {f, h} = await paired(t, {trusted: {copyHooks: {fileInUse: () => open}}});
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  h.clock.now = GAME_START + 60000;
  await putColours(f, 'BD0001', COLOURS_2);
  await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2, entry: {eventKeys: ['EV0101'], sendNow: '2026-12-04T18:00:30-06:00'}}));
  await h.module.pass();
  await h.module.pass();
  assert.deepEqual(await inFolder(f), COLOURS);
  assert.deepEqual((await fs.readdir(f.jobFolder)).sort(), ['colours.json']);
  const sent = coloursOf(await h.fresh());
  assert.deepEqual(sent.map(m => [m.kind, m.deliveryFailure]), [['delivery_failed', {code: 'FILE_IN_USE', willRetry: true}]], 'D3: once');
  open = false;
  assert.equal((await h.module.pass()).delivered, 1, 'closed: replaced at the next pass');
  assert.deepEqual(coloursOf(await h.fresh()).map(m => m.kind), ['delivered']);
});

test('not enough free space: no_space and nothing copied; room again: delivered', async t => {
  let free = 10;
  const {f, h} = await paired(t, {free: () => free});
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  await putColours(f, 'BD0001', COLOURS_2);
  await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2}));
  const pass = await h.module.pass();
  assert.equal(pass.delivered, 0);
  assert.deepEqual(await inFolder(f), COLOURS);
  assert.deepEqual((await fs.readdir(f.jobFolder)).sort(), ['colours.json'], 'nothing written');
  const needed = COLOURS_2.length + Math.ceil(COLOURS_2.length / 10) + COLOURS.length;   // the old one stays on this drive
  let sent = await h.fresh();
  assert.deepEqual(coloursOf(sent).map(m => [m.kind, m.deliveryFailure]), [['delivery_failed', {code: 'NO_SPACE', willRetry: true}]]);
  assert.deepEqual(sent.filter(m => m.kind === 'no_space').map(m => m.space), [{job: 'school_colours', neededBytes: needed, freeBytes: 10}]);
  assert.equal(coloursWaiting(sent), 1);
  await h.module.pass();
  assert.deepEqual((await h.fresh()).filter(m => m.kind === 'no_space'), [], 'the same shortage is not sent twice');
  free = 1 << 30;
  assert.equal((await h.module.pass()).delivered, 1);
  assert.deepEqual(await inFolder(f), COLOURS_2);
  free = 10;   // a later shortage of the same size is a new one, sent again
  await putColours(f, 'BD0001', COLOURS);
  await publish(f, 'BD0001', coloursList(13, {version: 5, bytes: COLOURS}));
  await h.module.pass();
  sent = await h.fresh();
  assert.equal(sent.filter(m => m.kind === 'no_space').length, 1);
});

test('a copy whose checksum does not match the list is thrown away and the old file stays', async t => {
  // Drive says the file matches when looked at; what the copy then reads is other bytes of the same size.
  const same = Buffer.from(COLOURS_2.toString().replace('445566', '445567'));
  const {f, h} = await paired(t, {trusted: {observe: async () => ({kind: 'read', size: COLOURS_2.length, md5: md5(COLOURS_2), sha256: sha256(COLOURS_2)})}});
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  await putColours(f, 'BD0001', same);
  await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2}));
  assert.equal((await h.module.pass()).delivered, 0);
  await h.module.pass();
  assert.deepEqual(await inFolder(f), COLOURS);
  assert.deepEqual((await fs.readdir(f.jobFolder)).sort(), ['colours.json'], 'the temp file is gone');
  let sent = await h.fresh();
  assert.deepEqual(coloursOf(sent).map(m => [m.kind, m.deliveryFailure]), [['delivery_failed', {code: 'CHECKSUM_MISMATCH', willRetry: true}]], 'once');
  await assert.rejects(fs.readdir(path.join(f.courier.stateDirectory, 'Previous', 'school_colours')), {code: 'ENOENT'}, 'nothing kept: nothing was replaced');
  await putColours(f, 'BD0001', COLOURS_2);
  assert.equal((await h.module.pass()).delivered, 1, 'the right bytes: delivered');
});

test('a kept version stays after its game, and through a rollover', async t => {
  const {f, h} = await paired(t);
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  await putColours(f, 'BD0001', COLOURS_2);
  await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2, entry: {eventKeys: ['EV0101']}}));
  assert.equal((await h.module.pass()).delivered, 1);
  const kept = path.join(f.courier.stateDirectory, 'Previous', 'school_colours', '2026-12-04', 'colours.json');
  assert.deepEqual(await fs.readFile(kept), COLOURS);
  h.clock.now = GAME_END;
  await h.module.pass();
  assert.deepEqual(await fs.readFile(kept), COLOURS, 'kept once it has ended');
  await publish(f, 'BD0001', Buffer.from(coloursList(13, {version: 6, bytes: COLOURS_2}).toString().replaceAll('2026-2027', '2027-2028')));
  h.clock.now = GAME_END + 1;
  await h.module.pass();
  assert.deepEqual(await fs.readFile(kept), COLOURS, 'kept in the next school year');
  assert.equal((await previousIndex(f)).records.length, 1);
});

test('reports and logs from a delivering pass carry no path or file name', async t => {
  const logs = [];
  const {f, h} = await paired(t, {logs, free: () => 10});
  await putColours(f, 'BD0001');
  await publish(f, 'BD0001', coloursList(12));
  await h.module.pass();
  const text = JSON.stringify(await h.fresh()) + JSON.stringify(logs) + JSON.stringify(h.module.status());
  for (const word of [f.parent, 'colours.json', 'Previous']) assert.equal(text.includes(word), false, word);
  for (const args of logs) for (const n of args.slice(1)) assert.ok(Number.isSafeInteger(n));
});

test('one colours file for two boards: a game on either board holds it for both', async t => {
  const f = await setup(t, {boards: ['BD0001', 'BD0002']});
  const h = harness(t, f);
  await h.writer.pair({keyId: 'k2', code: CODE});
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  h.clock.now = GAME_START + 60000;
  // The same file (same saved name and bytes) on both boards; only the second board's game uses it.
  const second = JSON.parse(coloursList(4, {version: 6, bytes: COLOURS_2, entry: {eventKeys: ['EV0101']}}));
  second.boardKey = 'BD0002';
  for (const e of second.files) e.fileKey = e.fileKey.replace('BD0001', 'BD0002');
  await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2}));
  await publish(f, 'BD0002', Buffer.from(JSON.stringify(second)));
  await putColours(f, 'BD0001', COLOURS_2);
  const pass = await h.module.pass();
  assert.equal(pass.boardsApplied, 2);
  assert.equal(pass.delivered, 0, 'held for both');
  assert.deepEqual(await inFolder(f), COLOURS);
  // The second board's game starts while the first board's copy runs: asked again before the swap, for both boards.
  const g = await setup(t, {boards: ['BD0001', 'BD0002']});
  const k = harness(t, g, {trusted: {copyHooks: {beforeSwap: () => { k.clock.now = GAME_START; }}}});
  await k.writer.pair({keyId: 'k2', code: CODE});
  await fs.writeFile(path.join(g.jobFolder, 'colours.json'), COLOURS);
  k.clock.now = GAME_START - 1000;
  await publish(g, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2}));
  await publish(g, 'BD0002', Buffer.from(JSON.stringify(second)));
  await putColours(g, 'BD0001', COLOURS_2);
  assert.equal((await k.module.pass()).delivered, 0);
  assert.deepEqual(await fs.readFile(path.join(g.jobFolder, 'colours.json')), COLOURS, 'the other board\'s game holds it too');
});

// ---------- Q-075 review round: what the first tests let through ----------

const HYPE = Buffer.from('made-up hype video bytes');
// Wraps the real observer: `after(count)` runs after each look at a file in Drive.
function observing(after) {
  const real = courierLib.createObserver();
  let n = 0;
  return async (...a) => { const got = await real(...a); after(++n); return got; };
}
const coloursCalls = (calls, kind) => calls.filter(c => Array.isArray(c) && c[0] === kind && (!c[1] || typeof c[1] !== 'object' || c[1].fileKey === 'BD0001-COLOURS'));

test('a job this module does not deliver, on and with a folder, keeps waiting', async t => {
  const f = await setup(t);
  const hype = path.join(f.parent, 'Hype');
  await fs.mkdir(hype);
  f.courier.jobs.hype_videos = {on: true, folder: hype};
  const h = harness(t, f);
  await h.writer.pair({keyId: 'k2', code: CODE});
  const doc = JSON.parse(coloursList(12));
  for (const e of doc.files) if (e.kind === 'video') {
    Object.assign(e, {size: HYPE.length, md5: md5(HYPE), sha256: sha256(HYPE)});
    await fs.mkdir(path.join(f.drive, ...e.drivePath.split('/').slice(0, -1)), {recursive: true});
    await fs.writeFile(path.join(f.drive, ...e.drivePath.split('/')), HYPE);
  }
  await publish(f, 'BD0001', Buffer.from(JSON.stringify(doc)));
  await putColours(f, 'BD0001');
  const pass = await h.module.pass();
  assert.equal(pass.delivered, 1, 'the colours only');
  assert.deepEqual(await fs.readdir(hype), [], 'no hype video copied');
  const sent = await h.fresh();
  assert.deepEqual(sent.filter(m => m.delivery && /^EF001[25]$/.test(m.delivery.fileKey)), [], 'nothing reported about them');
  assert.equal(sent.at(-1).courier.jobs.find(j => j.job === 'hype_videos').waitingCount, 2, 'they wait');
});

test('a saved name ending in the copy\'s own .courier-new or .courier-old copies and deletes nothing (the courier\'s C-028)', async t => {
  const {f, h} = await paired(t);
  await putColours(f, 'BD0001');
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS_2);   // beside it: never taken for its leftovers
  // Each a new version, so D3 sends its outcome.
  for (const [sequence, name] of [[12, 'colours.json.courier-new'], [13, 'Colours.JSON.Courier-Old']]) {
    await publish(f, 'BD0001', coloursList(sequence, {version: sequence - 7, entry: {suggestedFileName: name}}));
    const pass = await h.module.pass();
    assert.equal(pass.delivered, 0, name);
    assert.deepEqual(await fs.readdir(f.jobFolder), ['colours.json'], name);
    assert.deepEqual(await inFolder(f), COLOURS_2, name);
    const sent = coloursOf(await h.fresh());
    assert.deepEqual(sent.map(m => [m.kind, m.delivery.job, m.deliveryFailure]),
      [['delivery_failed', 'school_colours', {code: 'INTERNAL_ERROR', willRetry: true}]], name + ': as the courier reports it');
  }
});

test('a game that starts before the copy begins: nothing is written, not even a temp file', async t => {
  let swaps = 0, clock = null;
  const f = await setup(t);
  const h = harness(t, f, {trusted: {observe: observing(() => { clock.now = GAME_START; }), copyHooks: {beforeSwap: () => { swaps++; }}}});
  clock = h.clock;
  await h.writer.pair({keyId: 'k2', code: CODE});
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  h.clock.now = GAME_START - 1000;
  await putColours(f, 'BD0001', COLOURS_2);
  await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2, entry: {eventKeys: ['EV0101']}}));
  assert.equal((await h.module.pass()).delivered, 0);
  assert.equal(swaps, 0, 'asked by the clock before the copy, not only before the swap');
  assert.deepEqual(await inFolder(f), COLOURS);
});

// Two boards, one colours file; the second board's entry uses EV0101. `entry2`: more fields for the second board's entry.
function twoBoardLists(entry2 = {}) {
  const second = JSON.parse(coloursList(4, {version: 6, bytes: COLOURS_2, entry: {eventKeys: ['EV0101'], ...entry2}}));
  second.boardKey = 'BD0002';
  for (const e of second.files) e.fileKey = e.fileKey.replace('BD0001', 'BD0002');
  return {first: coloursList(12, {version: 6, bytes: COLOURS_2}), second: Buffer.from(JSON.stringify(second))};
}

test('held on one board when the pass decides: not copied for the other board in that pass, even if the game ends meanwhile', async t => {
  let clock = null;
  const f = await setup(t, {boards: ['BD0001', 'BD0002']});
  const h = harness(t, f, {trusted: {observe: observing(n => { if (n === 2) clock.now = GAME_END; })}});
  clock = h.clock;
  await h.writer.pair({keyId: 'k2', code: CODE});
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  h.clock.now = GAME_END - 60000;
  const lists = twoBoardLists();
  await publish(f, 'BD0001', lists.first); await publish(f, 'BD0002', lists.second);
  await putColours(f, 'BD0001', COLOURS_2);
  assert.equal((await h.module.pass()).delivered, 0, 'the pass\'s decision holds the name on both boards');
  assert.deepEqual(await inFolder(f), COLOURS);
  assert.equal((await h.module.pass()).delivered, 1, 'the next pass, after the game: delivered');
});

test('the same saved name in another case is one file: a game on one board holds it on the other', async t => {
  const f = await setup(t, {boards: ['BD0001', 'BD0002']});
  const h = harness(t, f);
  await h.writer.pair({keyId: 'k2', code: CODE});
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  h.clock.now = GAME_START + 60000;
  const lists = twoBoardLists({suggestedFileName: 'Colours.json'});
  await publish(f, 'BD0001', lists.first); await publish(f, 'BD0002', lists.second);
  await putColours(f, 'BD0001', COLOURS_2);
  assert.equal((await h.module.pass()).delivered, 0);
  assert.deepEqual(await inFolder(f), COLOURS);
});

test('a file opened while the copy runs is not replaced: FILE_IN_USE at the swap, the temp file goes', async t => {
  let asks = 0;
  const {f, h} = await paired(t, {trusted: {copyHooks: {fileInUse: () => ++asks > 1}}});
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  await putColours(f, 'BD0001', COLOURS_2);
  await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2}));
  assert.equal((await h.module.pass()).delivered, 0);
  assert.equal(asks, 2, 'asked before the copy and again before the swap');
  assert.deepEqual(await inFolder(f), COLOURS);
  assert.deepEqual(await fs.readdir(f.jobFolder), ['colours.json']);
  assert.deepEqual(coloursOf(await h.fresh()).map(m => m.deliveryFailure.code), ['FILE_IN_USE']);
});

test('held, the file in the folder is reported as delivered only when its md5 and sha256 both match the list', async t => {
  // md5 alone (the list has no sha256): other bytes of the same size are not the list's file.
  {
    const {f, h} = await paired(t);
    const other = Buffer.from(COLOURS_2.toString().replace('445566', '445567'));
    await fs.writeFile(path.join(f.jobFolder, 'colours.json'), other);
    h.clock.now = GAME_START + 60000;
    await putColours(f, 'BD0001', COLOURS_2);
    await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2, entry: {eventKeys: ['EV0101'], sha256: null}}));
    await h.module.pass();
    assert.deepEqual(coloursOf(await h.fresh()), [], 'md5 differs: it waits');
  }
  // The md5 matches but the list's sha256 does not (Drive is stood in for, saying the file matches the list).
  {
    const wrong = 'b'.repeat(64);
    const {f, h} = await paired(t, {trusted: {observe: async () => ({kind: 'read', size: COLOURS_2.length, md5: md5(COLOURS_2), sha256: wrong})}});
    await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS_2);
    h.clock.now = GAME_START + 60000;
    await putColours(f, 'BD0001', COLOURS_2);
    await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2, entry: {eventKeys: ['EV0101'], sha256: wrong}}));
    await h.module.pass();
    assert.deepEqual(coloursOf(await h.fresh()), [], 'sha256 differs: it waits');
  }
});

test('the copy is checked against the list\'s sha256 too', async t => {
  const wrong = 'c'.repeat(64);
  const {f, h} = await paired(t, {trusted: {observe: async () => ({kind: 'read', size: COLOURS_2.length, md5: md5(COLOURS_2), sha256: wrong})}});
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  await putColours(f, 'BD0001', COLOURS_2);
  await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2, entry: {sha256: wrong}}));
  assert.equal((await h.module.pass()).delivered, 0);
  assert.deepEqual(await inFolder(f), COLOURS);
  assert.deepEqual(coloursOf(await h.fresh()).map(m => m.deliveryFailure.code), ['CHECKSUM_MISMATCH']);
});

test('a delivery_failed is asked of the writer only when the sync step says to send it', async t => {
  const f = await setup(t);
  await publish(f, 'BD0001', coloursList(12));
  const s = stubbed(t, f);
  await s.module.pass();
  s.clock.now += 15 * 60 * 1000;
  await s.module.pass();
  s.clock.now += 60 * 1000;
  await s.module.pass();
  assert.deepEqual(coloursCalls(s.calls, 'failed').map(c => c[2]), ['SYNC_TIMEOUT'], 'once, not at every pass');
});

test('a throw while delivering is INTERNAL_ERROR, never a hold, and the pass carries on', async t => {
  const f = await setup(t);
  await publish(f, 'BD0001', coloursList(12));
  await putColours(f, 'BD0001');
  let s = null;
  s = stubbed(t, f, {trusted: {observe: observing(() => { s.clock.now = NaN; })}});
  const pass = await s.module.pass();
  assert.equal(pass.ran, true);
  assert.deepEqual(coloursCalls(s.calls, 'failed').map(c => c[2]), ['INTERNAL_ERROR']);
  assert.equal(beats(s.calls).length, 1, 'the heartbeat still goes');
});

test('room again: spaceRecovered after a shortage gone without a delivery, and after a delivery following a restart', async t => {
  // The writer remembers each job's last no_space across a restart; the module says when that shortage is over.
  const f = await setup(t);
  await fs.writeFile(path.join(f.jobFolder, 'colours.json'), COLOURS);
  await putColours(f, 'BD0001', COLOURS_2);
  await publish(f, 'BD0001', coloursList(12, {version: 6, bytes: COLOURS_2}));
  let free = 10, open = false;
  let s = stubbed(t, f, {trusted: {freeBytes: () => free, copyHooks: {fileInUse: () => open}}});
  await s.module.pass();
  assert.equal(s.calls.filter(c => Array.isArray(c) && c[0] === 'noSpace').length, 1);
  free = 1 << 30; open = true;   // room now, but the file is open: nothing delivered, the shortage is over
  await s.module.pass();
  assert.deepEqual(s.calls.filter(c => Array.isArray(c) && c[0] === 'spaceRecovered').map(c => c[1]), ['school_colours']);
  await s.module.close();
  // A restart: the new module never saw the shortage; its first delivery says so.
  free = 10; open = false;
  s = stubbed(t, f, {trusted: {freeBytes: () => free, copyHooks: {fileInUse: () => open}}});
  await s.module.pass();
  await s.module.close();
  free = 1 << 30;
  s = stubbed(t, f, {trusted: {freeBytes: () => free}});
  assert.equal((await s.module.pass()).delivered, 1);
  assert.deepEqual(s.calls.filter(c => Array.isArray(c) && c[0] === 'spaceRecovered').map(c => c[1]), ['school_colours']);
});

// ---------- Q-076: button checks for each board it serves (the courier's contract 1.1, report-3.md B1-B3) ----------

// Hype videos and Game-night stills on, each with its own folder (nothing is delivered to them yet: they only point).
async function buttonJobs(f) {
  const hype = path.join(f.parent, 'Hype'), stills = path.join(f.parent, 'Stills');
  await fs.mkdir(hype); await fs.mkdir(stills);
  f.courier.jobs.hype_videos = {on: true, folder: hype};
  f.courier.jobs.game_night_stills = {on: true, folder: stills};
  return {hype, stills};
}
const checks = calls => calls.filter(c => Array.isArray(c) && c[0] === 'buttonCheck').map(c => c[1]);

test('button checks: each served board with a list applied, asked at every pass, with the pointer checks on this PC', async t => {
  const f = await setup(t, {boards: ['BD0001', 'BD0002']});
  const {hype, stills} = await buttonJobs(f);
  await fs.writeFile(path.join(hype, 'HYPE-Opening.mp4'), 'x');          // Windows compares names without case
  await fs.writeFile(path.join(stills, 'welcome.png.courier-new'), 'x');  // the safe copy's temp file is not the file
  await fs.mkdir(path.join(stills, 'welcome.png'));                       // nor a folder of that name
  await publish(f, 'BD0001', listBytes('BD0001', 12));                    // BD0002 has no list yet
  const s = stubbed(t, f);
  await s.module.pass();
  const want = {boardKey: 'BD0001', buttonCount: 2, missingCount: 1, uncheckedCount: 0, missing: ['BB0007']};
  assert.deepEqual(checks(s.calls), [want], 'one check, for the board with a list only');
  const at = name => s.calls.findIndex(c => (name === 'beat' ? !Array.isArray(c) && typeof c === 'object' : Array.isArray(c) && c[0] === name));
  assert.ok(at('buttonCheck') > at('delivered') && at('buttonCheck') < at('beat'), 'after the deliveries, before the heartbeat');
  // Nothing changed: asked again all the same (the writer decides what is written, B3).
  await s.module.pass();
  assert.deepEqual(checks(s.calls), [want, want]);
  // The still arrives; the other board's list too; the stills job goes off (its buttons can no longer be checked).
  await fs.rm(path.join(stills, 'welcome.png'), {recursive: true});
  await fs.writeFile(path.join(stills, 'welcome.png'), 'x');
  await publish(f, 'BD0002', listBytes('BD0002', 3));
  await s.module.pass();
  assert.deepEqual(checks(s.calls).slice(2), [
    {boardKey: 'BD0001', buttonCount: 2, missingCount: 0, uncheckedCount: 0, missing: []},
    {boardKey: 'BD0002', buttonCount: 2, missingCount: 0, uncheckedCount: 0, missing: []}]);
  f.courier.jobs.game_night_stills = {on: false, folder: stills};
  const off = stubbed(t, f);
  await off.module.pass();
  assert.deepEqual(checks(off.calls).map(c => [c.uncheckedCount, c.missingCount]), [[1, 0], [1, 0]], 'a job not ok: unchecked, never missing');
  // Logs: codes and counts only; the missing count is logged when it changes.
  assert.deepEqual(s.logs.filter(l => l[0] === 'BUTTON_POINTERS_MISSING'), [['BUTTON_POINTERS_MISSING', 2]],
    'the still and the suggested new button\'s file; then the still came and BD0002\'s suggested file is missing: still 2, not logged again');
  for (const args of [...s.logs, ...off.logs]) for (const n of args.slice(1)) assert.ok(Number.isSafeInteger(n));
  assert.equal(JSON.stringify(s.logs).includes('BB0007'), false);
});

test('button checks: a failed or throwing writer never stops the pass or the heartbeat; a failed one is counted', async t => {
  const f = await setup(t);
  await publish(f, 'BD0001', listBytes('BD0001', 12));
  let s = stubbed(t, f, {writer: {buttonCheck: async () => { throw Error('boom'); }}});
  let pass = await s.module.pass();
  assert.equal(pass.ran, true); assert.equal(beats(s.calls).length, 1); assert.equal(pass.reportsFailed, 1);
  s = stubbed(t, f, {writer: {buttonCheck: async () => ({ok: false, code: 'REPORT_NOT_PAIRED'})}});
  pass = await s.module.pass();
  assert.equal(pass.reportsFailed, 1); assert.equal(s.logs.some(l => l[0] === 'BUTTON_CHECK_SENT'), false);
  assert.throws(() => courierLib.createCourierModule({courier: f.courier, writer: {
    boardListReceived() {}, courierHeartbeat() {}, delivered() {}, deliveryFailed() {}, noSpace() {}, spaceRecovered() {}}}),
  {code: 'COURIER_OPTIONS_INVALID'}, 'a writer without buttonCheck is refused');
});

test('button checks: asked at least hourly, so a board\'s check is written at start, on a change and at least once every 24 hours', async t => {
  const {f, h} = await paired(t);
  const {stills} = await buttonJobs(f);
  await fs.writeFile(path.join(stills, 'welcome.png'), 'x');
  await publish(f, 'BD0001', listBytes('BD0001', 12));
  await putColours(f, 'BD0001');
  assert.ok(h.PASS_MS <= 3600 * 1000, 'the module asks at least once an hour (Q-073\'s writer depends on it)');
  const written = [];
  const collect = async () => {
    for (const m of await h.fresh()) if (m.kind === 'button_check') written.push({at: h.clock.now, check: m.buttonCheck, contract: m.contractVersion});
  };
  await h.module.start();
  await collect();
  // Every next pass is the one the module itself schedules: the clock moves on by its delay, then it fires.
  const next = async () => {
    const armed = h.moduleTimers.timers.filter(x => !x.cleared && !x.fired);
    assert.equal(armed.length, 1, 'one pass armed');
    armed[0].fired = true;
    assert.ok(armed[0].ms <= 3600 * 1000);
    h.clock.now += armed[0].ms;
    armed[0].fn();
    await h.module.idle();
    await collect();
  };
  while (h.clock.now < START + 30 * 3600e3) await next();
  assert.deepEqual(written.map(w => w.at - START), [0, 23 * 3600e3], 'at start, then when the last is 23 hours old: never 24 hours apart');
  assert.ok(written.every(w => w.contract === report.REPORT_CONTRACT_3));
  assert.deepEqual(written[0].check, {boardKey: 'BD0001', buttonCount: 2, missingCount: 1, uncheckedCount: 0, missing: ['BB0003']});
  // A change (the still is gone, the hype video arrives) is written at the next pass.
  await fs.rm(path.join(stills, 'welcome.png'));
  await fs.writeFile(path.join(f.courier.jobs.hype_videos.folder, 'hype-opening.mp4'), 'x');
  const before = h.clock.now;
  await next();
  assert.equal(written.length, 3);
  assert.equal(written[2].at - before, h.PASS_MS, 'at the next pass');
  assert.deepEqual(written[2].check, {boardKey: 'BD0001', buttonCount: 2, missingCount: 1, uncheckedCount: 0, missing: ['BB0007']});
  // A restart writes it again at start, unchanged (the writer's "at start").
  await h.module.close(); await h.writer.close();
  const again = harness(t, f);
  again.clock.now = h.clock.now + 60 * 1000;
  await again.module.pass();
  const sent = (await again.fresh()).filter(m => m.kind === 'button_check' && Date.parse(m.observedAt) >= again.clock.now);
  assert.deepEqual(sent.map(m => m.buttonCheck), [written[2].check], 'written at start though unchanged');
  for (const m of sent) assert.equal(JSON.stringify(m).includes('welcome'), false, 'keys and counts only');
});

test('button checks: a button job that is not ok counts its buttons unchecked, whatever its folder holds', async t => {
  const f = await setup(t);
  const {hype, stills} = await buttonJobs(f);
  await fs.writeFile(path.join(hype, 'hype-opening.mp4'), 'x');
  await fs.writeFile(path.join(stills, 'welcome.png'), 'x');
  await publish(f, 'BD0001', listBytes('BD0001', 12));
  const listed = [];
  const counts = async (jobs, trusted = {}) => {
    Object.assign(f.courier.jobs, jobs);
    const s = stubbed(t, f, {trusted: {listFiles: async folder => { listed.push(folder); return [path.basename(folder) === 'Hype' ? 'hype-opening.mp4' : 'welcome.png']; }, ...trusted}});
    await s.module.pass();
    const c = checks(s.calls)[0];
    return [c.uncheckedCount, c.missingCount];
  };
  assert.deepEqual(await counts({}), [0, 0], 'both ok: both there');
  assert.deepEqual(await counts({game_night_stills: {on: false, folder: stills}}), [1, 0], 'off, its folder holding the file');
  assert.deepEqual(await counts({game_night_stills: {on: true, folder: null}}), [1, 0], 'no folder');
  assert.deepEqual(await counts({game_night_stills: {on: true, folder: path.join(f.parent, 'Gone')}}), [1, 0], 'its folder missing');
  assert.deepEqual(await counts({game_night_stills: {on: true, folder: stills}}, {probe: async folder => ({exists: true, writable: folder !== stills})}),
    [1, 0], 'its folder not writable');
  assert.equal(listed.filter(x => x === stills).length, 1, 'a job not ok: its folder is never listed');
});

test('button checks: a throw while checking logs BUTTONS_FAILED; the heartbeat and the next pass still run', async t => {
  const f = await setup(t);
  await buttonJobs(f);
  await publish(f, 'BD0001', listBytes('BD0001', 12));
  let fail = true;
  const s = stubbed(t, f, {trusted: {listFiles: async () => { if (fail) throw Error('boom'); return []; }}});
  const first = await s.module.pass();
  assert.equal(first.ran, true);
  assert.ok(s.logs.some(l => l[0] === 'BUTTONS_FAILED' && l.length === 1));
  assert.equal(checks(s.calls).length, 0); assert.equal(beats(s.calls).length, 1, 'the heartbeat still goes');
  assert.equal(s.timers.live(courierLib.PASS_MS).length, 1, 'the next pass is armed');
  fail = false;
  s.timers.live(courierLib.PASS_MS)[0].fn();
  await s.module.idle();
  assert.equal(checks(s.calls).length, 1, 'the next pass checks again'); assert.equal(beats(s.calls).length, 2);
});

test('button checks: close while checking stops at that board, no heartbeat, the pass did not run', async t => {
  const f = await setup(t, {boards: ['BD0001', 'BD0002']});
  await publish(f, 'BD0001', listBytes('BD0001', 12));
  await publish(f, 'BD0002', listBytes('BD0002', 3));
  let module;
  const s = stubbed(t, f, {writer: {buttonCheck: async c => { s.calls.push(['buttonCheck', c]); void module.close(); return {ok: true}; }}});
  module = s.module;
  const pass = await s.module.pass();
  assert.equal(pass.ran, false);
  assert.deepEqual(checks(s.calls).map(c => c.boardKey), ['BD0001'], 'no check for the next board');
  assert.equal(beats(s.calls).length, 0, 'no heartbeat');
});

test('button checks: BUTTON_CHECK_SENT counts only the checks written, not the unchanged or refused ones', async t => {
  const f = await setup(t, {boards: ['BD0001', 'BD0002', 'BD0003']});
  for (const [b, n] of [['BD0001', 12], ['BD0002', 3], ['BD0003', 4]]) await publish(f, b, listBytes(b, n));
  const answers = {BD0001: {ok: true, unchanged: true}, BD0002: {ok: true, fileName: 'x'}, BD0003: {ok: false, code: 'REPORT_NOT_PAIRED'}};
  const s = stubbed(t, f, {writer: {buttonCheck: async c => answers[c.boardKey]}});
  await s.module.pass();
  assert.deepEqual(s.logs.filter(l => l[0] === 'BUTTON_CHECK_SENT'), [['BUTTON_CHECK_SENT', 1]]);
  answers.BD0002 = {ok: true, unchanged: true};
  await s.module.pass();
  assert.equal(s.logs.filter(l => l[0] === 'BUTTON_CHECK_SENT').length, 1, 'nothing written: not logged');
});

// The counts the courier's own pass gives (piraiders-courier src/machine/pass.js with src/core/buttons.js at
// 3256748) for the same lists and folders, worked out from its rules: names compared without case, no buttons is zero.
test('button checks: a file named in another case, and a board with no buttons, as the courier counts them', async t => {
  const f = await setup(t, {boards: ['BD0001', 'BD0002']});
  const {hype, stills} = await buttonJobs(f);
  await fs.writeFile(path.join(hype, 'Hype-Opening.MP4'), 'x');
  await fs.writeFile(path.join(stills, 'Welcome.PNG'), 'x');
  await publish(f, 'BD0001', listBytes('BD0001', 12));
  const none = JSON.parse(listBytes('BD0002', 3));
  none.files = none.files.filter(e => !e.button);
  await publish(f, 'BD0002', Buffer.from(JSON.stringify(none)));
  const s = stubbed(t, f);
  assert.equal((await s.module.pass()).boardsApplied, 2);
  assert.deepEqual(checks(s.calls), [
    {boardKey: 'BD0001', buttonCount: 2, missingCount: 0, uncheckedCount: 0, missing: []},
    {boardKey: 'BD0002', buttonCount: 0, missingCount: 0, uncheckedCount: 0, missing: []}]);
});

test('the update closes the courier module only after its pass, opens it again with its lists, and the counter goes on (Q-156)', async t => {
  const fx = await fixture(t);
  const drive = path.join(fx.parent, 'Drive'), leaf = path.join(drive, EXCHANGE, 'From Engine', INSTALLATION);
  await fs.mkdir(leaf, {recursive: true});
  const raw = {schemaVersion: 1, spxConfigFile: 'config/spx.json', catalogDirectory: path.join(fx.parent, 'catalog'),
    mediaRoot: fx.config.sourceRoot, cacheRoot: fx.config.cacheDir, runtimeRoot: path.join(fx.parent, 'runtime'),
    caspar: {executable: path.join(fx.parent, 'components', 'casparcg.exe'), cwd: path.join(fx.parent, 'components')}, output: {type: 'none'},
    rossTalk: {host: '127.0.0.1', port: 7788, allowedSenders: ['127.0.0.1'], commandMap: {1: 'launch', 8: 'stop'}},
    source: {providerId: 'approved-feed', journalDirectory: fx.config.journalDir, journalStoreId: fx.config.storeId,
      approvalDirectory: path.join(fx.parent, 'private', 'approvals'), approvalStoreId: crypto.randomUUID(),
      expectedCanonicalRoot: fx.config.sourceRoot, binding: copy(fx.config.binding), reports: {folder: leaf, stateDirectory: 'private/reports'}},
    courier: {driveFolder: drive, stateDirectory: 'private/courier', boards: ['BD0001'], jobs: {}}};
  await publish({drive}, 'BD0001', listBytes('BD0001', 9));
  const machine = await load(fx.parent, raw), timers = fakeTimers();
  const service = createExchangeSourceService(machine, {acceptance: false, reports: {nowMs: () => START, offsetMinutes: () => -360, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout}});
  t.after(() => service.close());
  const running = require('../scripts/lib/engine-update-running.cjs');
  assert.equal((await service.reports.writer.pair({keyId: 'k2', code: CODE})).ok, true);
  const context = await running.pairingContext(machine)();
  assert.equal(context.installationId, INSTALLATION);
  assert.equal(context.exchangeFolder, path.join(drive, EXCHANGE));
  assert.equal(context.key.keyId, 'k2', 'the key the writer keeps after a pairing');
  assert.deepEqual([...context.key.secret], [...report.decodePairingCode(CODE)]);
  await service.courier.idle();
  const first = service.courier;
  const pass = first.pass();
  assert.equal((await running.timingInputOf({source: service})).courierPass, true, 'a pass under way holds the update');
  let passed = false;
  void pass.then(() => { passed = true; });
  await service.courierControl.close();
  assert.equal(passed, true, 'closed only once its pass ended');
  assert.equal((await first.pass()).code, 'COURIER_CLOSED');
  assert.equal((await running.timingInputOf({source: service})).courierPass, false);
  await service.courierControl.reopen();
  assert.notEqual(service.courier, first, 'made again');
  await service.courier.idle();
  assert.deepEqual(service.courier.status().applied, [9], 'the list applied before is still applied');
  await service.courier.pass();
  await service.reports.idle();
  const names = await fs.readdir(path.join(leaf, 'reports'));
  const seqs = (await Promise.all(names.map(async name => JSON.parse(await fs.readFile(path.join(leaf, 'reports', name), 'utf8'))))).map(m => m.reportSequence);
  assert.equal(new Set(seqs).size, seqs.length, 'no report number used twice across the close and the reopen');
  assert.deepEqual(service.gameWindows(), [], 'acceptance off: no game of its own');
  service.close();
  await assert.rejects(service.courierControl.reopen(), {code: 'SOURCE_SERVICE_CLOSED'});
});

const APPDATA = 'AppData/' + EXCHANGE;
async function publishAt(f, place, board, sequence) {
  const dir = path.join(f.drive, ...place.split('/'), 'To Boards', board);
  await fs.mkdir(dir, {recursive: true});
  const bytes = listBytes(board, sequence);
  const doc = JSON.parse(bytes);
  for (const e of doc.files) if (e.kind === 'data') e.drivePath = place + '/To Boards/' + board + '/colours.json';
  await fs.writeFile(path.join(dir, 'list.json'), JSON.stringify(doc, null, 2));
  await fs.writeFile(path.join(dir, 'colours.json'), COLOURS);
}

test('Q-168: a list only in AppData is read there and its colours delivered', async t => {
  const f = await setup(t);
  await fs.rm(path.join(f.drive, EXCHANGE), {recursive: true});
  await publishAt(f, APPDATA, 'BD0001', 12);
  const h = harness(t, f);
  const pass = await h.module.pass();
  assert.equal(pass.boardsApplied, 1);
  assert.equal(pass.delivered, 1);
  assert.deepEqual(h.module.status().applied, [12]);
});

test('Q-168: an AppData shell beside a full exchange at the top: the top wins, and the reverse', async t => {
  const f = await setup(t);
  await fs.mkdir(path.join(f.drive, 'AppData', EXCHANGE, 'From Engine'), {recursive: true});
  await publishAt(f, EXCHANGE, 'BD0001', 12);
  const h = harness(t, f);
  assert.equal((await h.module.pass()).boardsApplied, 1);
  assert.deepEqual(h.module.status().applied, [12]);

  const g = await setup(t);
  await publishAt(g, APPDATA, 'BD0001', 14);
  const k = harness(t, g);
  assert.equal((await k.module.pass()).boardsApplied, 1, 'the top has only From Engine: AppData has To Boards');
  assert.deepEqual(k.module.status().applied, [14]);
});

test('Q-168: a move between passes is followed both ways, nothing saved', async t => {
  const f = await setup(t);
  await publishAt(f, EXCHANGE, 'BD0001', 12);
  const h = harness(t, f);
  await h.module.pass();
  assert.deepEqual(h.module.status().applied, [12]);
  await fs.mkdir(path.join(f.drive, 'AppData'));
  await fs.rename(path.join(f.drive, EXCHANGE), path.join(f.drive, 'AppData', EXCHANGE));
  await publishAt(f, APPDATA, 'BD0001', 13);
  await h.module.pass();
  assert.deepEqual(h.module.status().applied, [13], 'moved into AppData');
  await fs.rename(path.join(f.drive, 'AppData', EXCHANGE), path.join(f.drive, EXCHANGE));
  await publishAt(f, EXCHANGE, 'BD0001', 14);
  await h.module.pass();
  assert.deepEqual(h.module.status().applied, [14], 'and back to the top');
  const kept = await fs.readdir(f.courier.stateDirectory);
  assert.equal(kept.some(n => /place|exchange/i.test(n)), false, 'no saved place');
});

test('Q-168: AppData\'s other folders are never opened, nor the Engine\'s part of the exchange', async t => {
  const f = await setup(t);
  const touched = [];
  const spy = new Proxy(fs, {get: (target, name) => typeof target[name] !== 'function' ? target[name]
    : (...args) => { if (typeof args[0] === 'string') touched.push(args[0]); return target[name](...args); }});
  for (const dir of ['Backups', 'Data exports', 'Bug reports']) {
    await fs.mkdir(path.join(f.drive, 'AppData', dir), {recursive: true});
    await fs.writeFile(path.join(f.drive, 'AppData', dir, 'x.json'), COLOURS);
  }
  await fs.mkdir(path.join(f.drive, EXCHANGE, 'To Engine'), {recursive: true});
  await fs.writeFile(path.join(f.drive, EXCHANGE, 'To Engine', 'x.json'), COLOURS);
  await publishAt(f, APPDATA, 'BD0001', 12);
  const {createObserver} = require('../scripts/lib/courier-module.cjs');
  const observe = createObserver({fs: spy});
  for (const p of ['AppData/Backups/x.json', 'AppData/Data exports/x.json', 'appdata/bug reports/x.json', EXCHANGE + '/To Engine/x.json'])
    assert.deepEqual(await observe(f.drive, p, COLOURS.length), {kind: 'unsafe'}, p);
  const short = {'piraid~1': EXCHANGE, 'appdat~1': 'AppData'};
  const winPath = p => p.split(path.sep).map(s => { const t = s.replace(/[. ]+$/, ''); return short[t.toLowerCase()] || (t || s); }).join(path.sep);
  const win = new Proxy(spy, {get: (target, name) => typeof target[name] !== 'function' ? target[name]
    : (...args) => target[name](...args.map(a => typeof a === 'string' ? winPath(a) : a))});
  const observeWin = createObserver({fs: win});
  assert.equal((await observeWin(f.drive, APPDATA + '/To Boards/BD0001/colours.json', COLOURS.length)).kind, 'read', 'the fake fs still reads the exchange');
  for (const p of ['AppData./Backups/x.json', 'AppData /Backups/x.json', 'AppData../Backups/x.json', EXCHANGE + './To Engine/x.json',
    EXCHANGE + ' /To Engine/x.json', 'PIRAID~1/To Engine/x.json', 'AppData/PIRAID~1/To Engine/x.json', 'APPDAT~1/Backups/x.json',
    APPDATA + '/To Boards./BD0001/colours.json', 'Media/clip.mp4.', 'Media/clip.mp4 ', 'Media/c?ip.mp4', 'Media/c*.mp4', ' AppData/Backups/x.json'])
    assert.deepEqual(await observeWin(f.drive, p, COLOURS.length), {kind: 'unsafe'}, p);
  await fs.mkdir(path.join(f.drive, 'Media'), {recursive: true});
  await fs.writeFile(path.join(f.drive, 'Media', 'Hype~cut.mp4'), COLOURS);
  assert.equal((await observeWin(f.drive, 'Media/Hype~cut.mp4', COLOURS.length)).kind, 'read', 'a ~ that is no short name is a media name');
  for (const n of ['Hype~1.mp4', 'Take ~5.mp4']) {
    await fs.writeFile(path.join(f.drive, 'Media', n), COLOURS);
    assert.equal((await observeWin(f.drive, 'Media/' + n, COLOURS.length)).kind, 'read', 'a file name like a short name is still delivered: ' + n);
  }
  assert.deepEqual(await observeWin(f.drive, 'PIRAID~1/To Engine/x.json', COLOURS.length), {kind: 'unsafe'}, 'a short-name folder is still refused');
  assert.equal((await observe(f.drive, APPDATA + '/To Boards/BD0001/colours.json', COLOURS.length)).kind, 'read');
  const h = harness(t, f, {trusted: {fs: spy}});
  assert.equal((await h.module.pass()).boardsApplied, 1);
  const outside = touched.filter(p => /Backups|Data exports|Bug reports|To Engine/i.test(p));
  assert.deepEqual(outside, [], 'nothing opened in AppData but the exchange');
});

// ---------- logos by team code (docs/design/COURIER_MODULE.md › Logos) ----------

const png = text => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(text)]);
const logoEntry = (fileKey, teamCode, bytes, over = {}) => ({fileKey, version: 1, kind: 'logo', tags: [], button: null, suggestedFileName: null, teamCode,
  drivePath: 'Logos/' + fileKey + '.png', size: bytes.length, md5: md5(bytes), sha256: sha256(bytes), eventKeys: [], sendNow: null, ...over});
async function logoSetup(t, boards = ['BD0001']) {
  const f = await setup(t, {boards});
  f.logos = path.join(f.parent, 'Logos');
  await fs.mkdir(f.logos);
  await fs.mkdir(path.join(f.drive, 'Logos'));
  f.courier.jobs.logos = {on: true, folder: f.logos};
  f.put = (fileKey, bytes) => fs.writeFile(path.join(f.drive, 'Logos', fileKey + '.png'), bytes);
  f.list = (sequence, entries, board = 'BD0001') => publish(f, board, listBytes(board, sequence, {files: entries}));
  return f;
}

test('the Scheduler\'s school names come with the colours, under the same job, and only a proper name counts', async t => {
  const f = await setup(t), h = harness(t, f); await h.writer.pair({keyId: 'k2', code: CODE});
  const names = schools => Buffer.from(JSON.stringify({contractVersion: 'piraiders-board-schools/1', boardKey: 'BD0001', schoolYear: '2026-2027', schools}));
  const send = async (sequence, bytes) => {
    const doc = JSON.parse(listBytes('BD0001', sequence)), colours = doc.files.find(e => e.kind === 'data');
    doc.files.push({...colours, fileKey: 'BD0001-SCHOOLS', version: sequence, tags: ['colours', 'schools'], suggestedFileName: 'schools-BD0001.json',
      drivePath: EXCHANGE + '/To Boards/BD0001/schools.json', size: bytes.length, md5: md5(bytes), sha256: sha256(bytes)});
    await publish(f, 'BD0001', Buffer.from(JSON.stringify(doc))); await putColours(f, 'BD0001');
    await fs.writeFile(path.join(f.drive, EXCHANGE, 'To Boards', 'BD0001', 'schools.json'), bytes); return h.module.pass();
  };
  const of = async code => { const {name, mascot, primary} = (await h.module.schools()).find(s => s.code === code); return [name, mascot, primary]; };
  assert.equal((await send(12, names({ROW: {name: 'Synthetic Hawks', mascot: 'Hawks'}, OTH: {name: 'Synthetic Owls', mascot: null}}))).delivered, 2);
  assert.deepEqual((await fs.readdir(f.jobFolder)).sort(), ['colours.json', 'schools-BD0001.json']);
  assert.deepEqual([await of('ROW'), await of('OTH')], [['Synthetic Hawks', 'Hawks', '#C8102E'], ['Synthetic Owls', null, '#112233']]);
  assert.equal((await h.fresh()).at(-1).courier.jobs.find(j => j.job === 'school_colours').state, 'ok');
  await send(13, names({ROW: {name: ' ', mascot: 'Hawks'}, OTH: {name: 'N'.repeat(101), mascot: 7}, CCC: {name: 'Synthetic Bears', mascot: 'Bears'}, bad: {name: 'x', mascot: null}, DDD: null}));
  assert.deepEqual([(await of('ROW'))[0], await of('OTH'), await of('CCC')], [null, [null, null, '#112233'], ['Synthetic Bears', 'Bears', null]]);
  assert.ok(!(await h.module.schools()).some(s => ['bad', 'DDD'].includes(s.code)));
  await send(14, Buffer.from('not json')); assert.deepEqual(await of('ROW'), [null, null, '#C8102E'], 'the colours stay');
});

test('a PC that reads two lists has the school names of both', async t => {
  const f = await setup(t, {boards: ['BD0001', 'BD0002']}), h = harness(t, f); await h.writer.pair({keyId: 'k2', code: CODE});
  for (const [board, name] of [['BD0001', 'Synthetic Hawks'], ['BD0002', 'Synthetic Bears']]) {
    const bytes = Buffer.from(JSON.stringify({contractVersion: 'piraiders-board-schools/1', boardKey: board, schoolYear: '2026-2027', schools: {ROW: {name, mascot: null}, ['T' + board.slice(-1)]: {name, mascot: null}}}));
    const doc = JSON.parse(listBytes(board, 12)), data = doc.files.find(e => e.kind === 'data');
    doc.files = [{...data, fileKey: board + '-SCHOOLS', tags: ['colours', 'schools'], suggestedFileName: 'schools-' + board + '.json', drivePath: EXCHANGE + '/To Boards/' + board + '/schools.json', size: bytes.length, md5: md5(bytes), sha256: sha256(bytes)}];
    await publish(f, board, Buffer.from(JSON.stringify(doc))); await fs.writeFile(path.join(f.drive, EXCHANGE, 'To Boards', board, 'schools.json'), bytes);
  }
  assert.equal((await h.module.pass()).delivered, 2);
  assert.deepEqual((await h.module.schools()).map(s => [s.code, s.name]).sort(), [['ROW', 'Synthetic Hawks'], ['T1', 'Synthetic Hawks'], ['T2', 'Synthetic Bears']]);
});

test('logos: two entries leave two files named by code, the same list copies nothing, a new version keeps the old one', async t => {
  const f = await logoSetup(t), logs = [], h = harness(t, f, {logs});
  await h.writer.pair({keyId: 'k2', code: CODE});
  const a = png('AAA one'), b = png('BBB one'), a2 = png('AAA two, longer');
  await f.put('SC0001', a); await f.put('SC0002', b);
  await f.list(12, [logoEntry('SC0001', 'AAA', a, {drivePath: 'Logos/Synthetic Hawks (AAA).png'}), logoEntry('SC0002', 'BBB', b)]);
  await fs.writeFile(path.join(f.drive, 'Logos', 'Synthetic Hawks (AAA).png'), a);
  assert.equal((await h.module.pass()).delivered, 2);
  assert.deepEqual((await fs.readdir(f.logos)).sort(), ['AAA.png', 'BBB.png']);
  assert.deepEqual((await h.module.readLogo('AAA')).bytes, a);
  assert.deepEqual((await h.module.schools()).map(s => [s.code, s.name, s.logo]), [['AAA', null, true], ['BBB', null, true]], 'neither the code nor the file’s name in Drive is a name');
  let sent = await h.fresh();
  assert.deepEqual(sent.filter(m => m.kind === 'delivered').map(m => [m.delivery.job, m.delivery.fileKey]), [['logos', 'SC0001'], ['logos', 'SC0002']]);
  assert.equal(sent.at(-1).courier.jobs.find(j => j.job === 'logos').state, 'ok');
  const before = await fs.stat(path.join(f.logos, 'AAA.png'), {bigint: true});
  assert.equal((await h.module.pass()).delivered, 0, 'the same list copies nothing');
  const after = await fs.stat(path.join(f.logos, 'AAA.png'), {bigint: true});
  assert.deepEqual([after.ino, after.mtimeNs], [before.ino, before.mtimeNs]);
  // A new version that Drive has not finished yet: the old one of the same school is still good.
  await f.list(13, [logoEntry('SC0001', 'AAA', a2, {version: 2}), logoEntry('SC0002', 'BBB', b)]);
  await h.module.pass();
  assert.deepEqual((await h.module.readLogo('AAA')).bytes, a);
  await f.put('SC0001', a2);
  assert.equal((await h.module.pass()).delivered, 1);
  assert.deepEqual((await h.module.readLogo('AAA')).bytes, a2);
  // After a restart, before the first pass, from the kept list.
  assert.deepEqual((await harness(t, f).module.readLogo('AAA')).bytes, a2);
  assert.equal(await harness(t, f).module.hasLogo('BBB'), true);
  assert.deepEqual(await fs.readFile(path.join(f.courier.stateDirectory, 'Previous', 'logos', '2026-12-04', 'AAA.png')), a);
  assert.equal(/AAA|BBB/.test(JSON.stringify(logs)), false, 'logs stay codes and counts');
});

test('logos: a missing logo is named by code for coming games only, and a game already over is not', async t => {
  const f = await logoSetup(t), h = harness(t, f);
  assert.deepEqual(copy(await h.module.logoState()), {state: 'not-read', code: 'NO_LIST', missingCount: 0, missing: []});
  const a = png('AAA'), b = png('BBB'), c = png('CCC');
  await f.put('SC0001', a);
  await f.list(12, [logoEntry('SC0001', 'AAA', a, {eventKeys: ['EV0101']}), logoEntry('SC0002', 'BBB', b, {eventKeys: ['EV0101']}), logoEntry('SC0003', 'CCC', c)]);
  await h.module.pass();
  assert.deepEqual(copy(await h.module.logoState()), {state: 'missing', code: 'LOGO_MISSING', missingCount: 1, missing: ['BBB']}, 'CCC plays no coming game');
  assert.equal(await h.module.hasLogo('BBB'), false);
  await fs.rm(path.join(f.logos, 'AAA.png'));
  assert.deepEqual((await h.module.logoState()).missing, ['AAA', 'BBB'], 'a file taken away is noticed');
  h.clock.now = Date.parse('2026-12-04T21:30:00-06:00');
  assert.deepEqual(copy(await h.module.logoState()), {state: 'ready', code: null, missingCount: 0, missing: []});
  await h.module.close();
  h.clock.now = START;
  await fs.rm(f.logos, {recursive: true});
  const again = harness(t, f);
  assert.deepEqual(copy(await again.module.logoState()), {state: 'missing', code: 'FOLDER_MISSING', missingCount: 2, missing: ['AAA', 'BBB']}, 'from the kept list, before any pass');
  f.courier.jobs.logos = {on: false, folder: null};
  assert.equal((await harness(t, f).module.logoState()).code, 'LOGOS_OFF');
});

test('logos: a code never shows another school\'s logo', async t => {
  const f = await logoSetup(t, ['BD0001', 'BD0002']), h = harness(t, f);
  const a = png('AAA'), other = png('another school');
  await f.put('SC0001', a);
  await f.list(12, [logoEntry('SC0001', 'AAA', a)]);
  await h.module.pass();
  assert.equal(await h.module.hasLogo('AAA'), true);
  // The code moves to another school whose file is not in Drive yet: the old school's file is there, and not used.
  await f.list(13, [logoEntry('SC0009', 'AAA', other, {eventKeys: ['EV0101']})]);
  await h.module.pass();
  assert.deepEqual(await fs.readFile(path.join(f.logos, 'AAA.png')), a);
  assert.equal(await h.module.readLogo('AAA'), null);
  assert.deepEqual((await h.module.logoState()).missing, ['AAA']);
  await f.put('SC0009', other);
  await h.module.pass();
  assert.deepEqual((await h.module.readLogo('AAA')).bytes, other);
  // Two boards name two schools with one code: neither is shown.
  await f.list(3, [logoEntry('SC0001', 'AAA', a)], 'BD0002');
  await h.module.pass();
  assert.equal(await h.module.readLogo('AAA'), null);
  // One school whose new version is on one board's list and not yet on the other's: its older logo stays.
  await f.list(14, [logoEntry('SC0009', 'AAA', other)]);
  await f.list(4, [logoEntry('SC0009', 'AAA', other)], 'BD0002');
  await h.module.pass();
  const newer = png('another school, newer');
  await f.put('SC0009', newer);
  await f.list(15, [logoEntry('SC0009', 'AAA', newer, {version: 2})]);
  await h.module.pass();
  assert.deepEqual((await h.module.readLogo('AAA')).bytes, other);
  // Two schools with one code and the very same picture still share it.
  await f.list(5, [logoEntry('SC0001', 'AAA', other)], 'BD0002');
  await h.module.pass();
  assert.equal(await h.module.hasLogo('AAA'), false);
  // No list names the code any more, or the file is not one the module put there, or not a picture.
  await f.list(6, [], 'BD0002');
  await f.list(16, [logoEntry('SC0002', 'BBB', png('BBB')), logoEntry('SC0003', 'CCC', Buffer.from('not a picture'))]);
  await f.put('SC0003', Buffer.from('not a picture'));
  await h.module.pass();
  await f.put('SC0002', png('BBB'));
  await h.module.pass();
  assert.equal(await h.module.hasLogo('BBB'), true);
  await fs.writeFile(path.join(f.logos, 'BBB.png'), png('put there by hand'));
  assert.equal(await h.module.hasLogo('BBB'), false, 'a changed file is looked at again');
  assert.ok((await fs.readdir(f.logos)).includes('CCC.png'));
  for (const code of ['AAA', 'BBB', 'CCC', '../BBB', 'bbb', '', null]) assert.equal(await h.module.readLogo(code), null, String(code));
});
