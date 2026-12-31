'use strict';
// ADR: docs/adr/exchange-place.md
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'),
  os = require('node:os'), crypto = require('node:crypto');
const { loadGameDayMachineConfig } = require('../scripts/lib/game-day-catalog.cjs');
const { followMachine, atTop, splitExchange } = require('../scripts/lib/exchange-follow.cjs');
const { setupSourceMachine, pinOfflineApprovals } = require('../scripts/lib/exchange-setup.cjs');
const { diagnoseMachine } = require('../scripts/lib/game-day-diagnose.cjs');
const noApp = { get: async () => ({ answered: false }) };
const { compileMachinePolicyFingerprint } = require('../scripts/lib/exchange-approval-policy.cjs');
const { pairingContext } = require('../scripts/lib/engine-update-running.cjs');
const { createExchangeSourceService } = require('../scripts/lib/exchange-source-service.cjs');
const { exchangeDocuments } = require('../scripts/exchange-activation-fixture.cjs');

const EX = 'PiRaiders Broadcast Exchange', LEAF = '3a4b5c6d-7e8f-4a1b-9c2d-3e4f5a6b7c8d';
async function made(t) {
  const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'PiRaiders follow ')));
  t.after(() => fs.rm(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const drive = path.join(parent, 'PiRaiders'), top = path.join(drive, EX), appRoot = path.join(parent, 'app'), docs = exchangeDocuments();
  await fs.mkdir(path.join(appRoot, 'config'), { recursive: true }); await fs.writeFile(path.join(appRoot, 'config', 'spx.json'), '{}');
  for (const [relative, bytes] of docs.files) {
    const file = path.join(top, 'To Engine', ...relative.split('/')); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, bytes);
  }
  await fs.mkdir(path.join(top, 'To Boards'), { recursive: true }); await fs.mkdir(path.join(top, 'From Engine', LEAF), { recursive: true });
  for (const dir of ['cache', 'runtime', 'catalog']) await fs.mkdir(path.join(parent, dir));
  const toEngine = path.join(top, 'To Engine');
  const raw = { schemaVersion: 1, spxConfigFile: 'config/spx.json', catalogDirectory: path.join(parent, 'catalog'), mediaRoot: toEngine,
    cacheRoot: path.join(parent, 'cache'), runtimeRoot: path.join(parent, 'runtime'),
    caspar: { executable: path.join(appRoot, 'components', 'casparcg.exe'), cwd: path.join(appRoot, 'components') }, output: { type: 'none' },
    rossTalk: { host: '127.0.0.1', port: 7788, allowedSenders: ['127.0.0.1'], commandMap: { 1: 'launch', 8: 'stop' } },
    source: { providerId: 'follow-test', journalDirectory: path.join(parent, 'private', 'journal'), journalStoreId: crypto.randomUUID(),
      approvalDirectory: path.join(parent, 'private', 'approvals'), approvalStoreId: crypto.randomUUID(), expectedCanonicalRoot: toEngine,
      binding: { ...docs.binding }, reports: { folder: path.join(top, 'From Engine', LEAF), stateDirectory: path.join(parent, 'private', 'reports') } } };
  const file = path.join(parent, 'machine.json'); await fs.writeFile(file, JSON.stringify(raw));
  const machine = await loadGameDayMachineConfig(file, { appRoot, nodeExecutable: process.execPath });
  const inAppData = path.join(drive, 'AppData', EX);
  const toAppData = async () => { await fs.mkdir(path.join(drive, 'AppData'), { recursive: true }); await fs.rename(top, inAppData); };
  const back = () => fs.rename(inAppData, top);
  return { parent, drive, top, inAppData, machine, raw, toAppData, back };
}

test('splitExchange and atTop: only the Engine\'s own part, in either place; anything else stays as written', () => {
  const base = path.resolve('/made/PiRaiders');
  assert.deepEqual(splitExchange(path.join(base, EX, 'To Engine'), 'To Engine'), { base, place: EX, rest: ['To Engine'] });
  assert.deepEqual(splitExchange(path.join(base, 'AppData', EX, 'From Engine', LEAF), 'From Engine'), { base, place: 'AppData/' + EX, rest: ['From Engine', LEAF] });
  assert.equal(atTop(path.join(base, 'AppData', EX, 'To Engine')), path.join(base, EX, 'To Engine'));
  const written = path.join(base, EX, 'To Engine');
  assert.equal(atTop(written), written);
  for (const other of [path.join(base, 'AppData', 'Backups'), path.join(base, EX, 'To Boards'), path.join(base, 'AppData', EX, 'To Engine.'),
    path.join(base, 'AppData', EX, 'From Engine', 'ABCDEF~1'), path.join(base, 'Elsewhere')]) {
    assert.equal(splitExchange(other, 'To Engine') || splitExchange(other, 'From Engine'), null, other);
    assert.equal(atTop(other), other);
  }
});

test('a machine file written at the top works after a move to AppData and back; the policy fingerprint stays', async t => {
  const f = await made(t);
  const before = compileMachinePolicyFingerprint(f.machine);
  assert.equal(await followMachine(f.machine), f.machine, 'where it was written: the machine as loaded');
  assert.equal((await setupSourceMachine(f.machine)).ok, true);

  await f.toAppData();
  const moved = await followMachine(f.machine);
  assert.equal(moved.mediaRoot, path.join(f.inAppData, 'To Engine'));
  assert.equal(moved.source.expectedCanonicalRoot, path.join(f.inAppData, 'To Engine'));
  assert.equal(moved.source.reports.folder, path.join(f.inAppData, 'From Engine', LEAF));
  assert.equal(f.machine.mediaRoot, f.raw.mediaRoot, 'never saved: the loaded machine is unchanged');
  assert.equal(JSON.parse(await fs.readFile(path.join(f.parent, 'machine.json'), 'utf8')).mediaRoot, f.raw.mediaRoot, 'nor the machine file');
  assert.equal(compileMachinePolicyFingerprint(moved), before, 'approvals still match after the move');
  const setup = await setupSourceMachine(f.machine);
  assert.deepEqual([setup.ok, setup.done.source, setup.done.feed], [true, 'direct', 'checked']);
  const d = await diagnoseMachine(f.machine, noApp);
  assert.deepEqual([d.states.exchangeFolder.state, d.states.catalogSequence.state, d.reports.state], ['reachable', 'read', 'reachable']);
  const context = await pairingContext(f.machine)();
  assert.equal(context.exchangeFolder, f.inAppData);

  await f.back();
  assert.equal(await followMachine(f.machine), f.machine, 'moved back: the top again');
  assert.equal((await diagnoseMachine(f.machine, noApp)).states.exchangeFolder.state, 'reachable');
  assert.equal((await pairingContext(f.machine)()).exchangeFolder, f.top);
});

test('with neither place there yet (Google Drive has not started), a machine written in AppData stays as written', async t => {
  const f = await made(t); await f.toAppData();
  const raw = structuredClone(f.raw), to = v => v.replace(f.top, f.inAppData);
  raw.mediaRoot = to(raw.mediaRoot); raw.source.expectedCanonicalRoot = to(raw.source.expectedCanonicalRoot); raw.source.reports.folder = to(raw.source.reports.folder);
  const file = path.join(f.parent, 'in-appdata.json'); await fs.writeFile(file, JSON.stringify(raw));
  const machine = await loadGameDayMachineConfig(file, { appRoot: f.machine.appRoot, nodeExecutable: process.execPath });
  await fs.rename(f.drive, f.drive + ' away');
  assert.equal(await followMachine(machine), machine);
  await fs.rename(f.drive + ' away', f.drive);
  assert.equal(await followMachine(machine), machine);
  await f.back(); assert.equal((await followMachine(machine)).mediaRoot, path.join(f.top, 'To Engine'), 'a move is still followed');
});

test('an AppData shell beside a full top: the top wins; AppData\'s other folders are never touched', async t => {
  const f = await made(t);
  await fs.mkdir(path.join(f.drive, 'AppData', EX, 'To Engine'), { recursive: true });
  for (const other of ['Backups', 'Data exports', 'Bug reports']) await fs.mkdir(path.join(f.drive, 'AppData', other));
  const looked = [], spy = { stat: p => { looked.push(p); return fs.stat(p); } };
  assert.equal(await followMachine(f.machine, { fs: spy }), f.machine);
  assert.equal(looked.length, 4);
  for (const p of looked) assert.ok(p.includes(EX), 'only the exchange\'s two places');
  assert.equal((await setupSourceMachine(f.machine)).ok, true);
});

test('a moved exchange that would overlap a private folder is not followed', async t => {
  const f = await made(t);
  const machine = await (async () => {
    const raw = JSON.parse(JSON.stringify(f.raw));
    raw.cacheRoot = path.join(f.drive, 'AppData', EX, 'To Engine', 'cache');
    await fs.writeFile(path.join(f.parent, 'm2.json'), JSON.stringify(raw));
    return loadGameDayMachineConfig(path.join(f.parent, 'm2.json'), { appRoot: path.join(f.parent, 'app'), nodeExecutable: process.execPath });
  })();
  await f.toAppData();
  assert.equal(await followMachine(machine), machine);
});

test('reports land in the moved leaf', async t => {
  const f = await made(t);
  const state = f.raw.source.reports.stateDirectory;
  await fs.mkdir(state, { recursive: true });
  await fs.writeFile(path.join(state, 'pairing.json'), JSON.stringify({ keyId: 'k1', secret: 'ab'.repeat(32) }));
  await f.toAppData();
  const service = createExchangeSourceService(await followMachine(f.machine), { acceptance: false });
  t.after(() => service.close());
  const reports = path.join(f.inAppData, 'From Engine', LEAF, 'reports');
  let names = [];
  for (let i = 0; i < 100 && !names.length; i++) { await new Promise(r => setTimeout(r, 50)); try { names = await fs.readdir(reports); } catch {} }
  assert.ok(names.length > 0, 'a report in AppData\'s leaf');
  await assert.rejects(fs.lstat(f.top), { code: 'ENOENT' }, 'nothing made at the old place');
});

const WINDOW = { start: '2026-10-01T00:00:00Z', end: '2026-10-01T23:00:00Z', prewarmMinutes: 15 };
async function confirm(machine, tuple) {
  const service = createExchangeSourceService(await followMachine(machine), { acceptance: false, reports: false });
  try {
    const review = await service.reviewSelection(tuple); assert.equal(review.ok, true, review.code);
    const done = await service.confirmSelection({ identityTuple: tuple, inspectionRevision: review.inspection.revision, productionWindow: WINDOW });
    assert.equal(done.ok, true, done.code);
  } finally { service.close(); }
}
async function listed(machine) {
  const service = createExchangeSourceService(await followMachine(machine), { acceptance: false, reports: false });
  try { return (await service.playbackCatalog.list()).length; } finally { service.close(); }
}

test('an approval made at the top plays after a move to AppData, and the setup command pins there; the reverse also holds', async t => {
  const f = await made(t), tuple = [...exchangeDocuments().identityTuple];
  assert.equal((await setupSourceMachine(f.machine)).ok, true);
  await confirm(f.machine, tuple);
  await f.toAppData();
  assert.equal(await listed(f.machine), 1, 'the top\'s approval is read back after the move');
  const pinned = await pinOfflineApprovals(f.machine);
  assert.equal(pinned.ok, true, pinned.code);
  assert.deepEqual({ ...pinned.done.offline }, { pinned: 0, unchanged: 0, notPrepared: 1, ineligible: 0 }, 'the setup command reads the moved feed');

  const raw = JSON.parse(JSON.stringify(f.raw)), swap = v => v.replace(f.top, f.inAppData);
  raw.mediaRoot = swap(raw.mediaRoot); raw.source.expectedCanonicalRoot = swap(raw.source.expectedCanonicalRoot); raw.source.reports.folder = swap(raw.source.reports.folder);
  raw.source.approvalDirectory = path.join(f.parent, 'private', 'approvals-2'); raw.source.approvalStoreId = crypto.randomUUID();
  await fs.writeFile(path.join(f.parent, 'm2.json'), JSON.stringify(raw));
  const m2 = await loadGameDayMachineConfig(path.join(f.parent, 'm2.json'), { appRoot: path.join(f.parent, 'app'), nodeExecutable: process.execPath });
  assert.equal((await setupSourceMachine(m2)).ok, true);
  await confirm(m2, tuple);
  await f.back();
  assert.equal((await followMachine(m2)).source.expectedCanonicalRoot, path.join(f.top, 'To Engine'));
  assert.equal(await listed(m2), 1, 'AppData\'s approval is read back at the top');
  assert.equal((await pinOfflineApprovals(m2)).ok, true);
});

test('the live Game Day page reads the To Engine feed from AppData after a move', async t => {
  const f = await made(t);
  await f.toAppData();
  assert.equal((await setupSourceMachine(f.machine)).ok, true);
  const express = require('express'), session = require('express-session'), exphbs = require('express-handlebars'), http = require('node:http');
  const { createGameDayWeb } = require('../scripts/lib/game-day-web.cjs');
  const prior = global.config; global.config = { general: { username: '', password: '' } };
  const app = express(); app.engine('handlebars', exphbs.engine({ extname: '.handlebars' })); app.set('view engine', 'handlebars'); app.set('views', path.join(__dirname, '..', 'views'));
  const server = http.createServer(app); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port, origin = 'http://127.0.0.1:' + port, appRoot = path.join(f.parent, 'app');
  const web = createGameDayWeb({ port, appRoot, machineFile: path.join(f.parent, 'machine.json'), configFile: path.join(appRoot, 'config', 'spx.json') });
  app.use(web.guard); app.use(session({ secret: 'synthetic-follow', resave: false, saveUninitialized: false })); app.use(web.router);
  t.after(async () => { await web.close(); await new Promise(r => server.close(r)); global.config = prior; });
  const request = (url, { method = 'GET', headers = {}, json } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: url, method, agent: false,
      headers: { Host: '127.0.0.1:' + port, ...(json === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString(); let value; try { value = JSON.parse(text); } catch {} resolve({ status: res.statusCode, headers: res.headers, text, value }); });
    });
    req.on('error', reject); req.end(json === undefined ? undefined : JSON.stringify(json));
  });
  const page = await request('/game-day'), token = /name="piraiders-csrf" content="([a-f0-9]{64})"/.exec(page.text)?.[1], cookie = page.headers['set-cookie']?.[0].split(';')[0];
  assert.equal(page.status, 200); assert.ok(token);
  const refreshed = await request('/game-day/api/source/refresh', { method: 'POST', json: {},
    headers: { Origin: origin, Cookie: cookie, 'X-PiRaiders-CSRF': token, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' } });
  assert.equal(refreshed.status, 200, refreshed.text); assert.equal(refreshed.value.ok, true);
  assert.match(refreshed.value.catalog.revision, /^[a-f0-9]{64}$/, 'the feed was read in AppData');
  await assert.rejects(fs.lstat(f.top), { code: 'ENOENT' }, 'nothing made at the old place');
});
