'use strict';
// ADR: docs/adr/exchange-place.md
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'),
  os = require('node:os'), crypto = require('node:crypto');
const { loadGameDayMachineConfig } = require('../scripts/lib/game-day-catalog.cjs');
const { followMachine, atTop, splitExchange } = require('../scripts/lib/exchange-follow.cjs');
const { setupSourceMachine } = require('../scripts/lib/exchange-setup.cjs');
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
