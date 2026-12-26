#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { auditEvidence, removeViolations } = require('./proof-evidence-privacy.cjs');

const TOP = 'PiRaiders-Development';
const ZIP_NAME = 'PiRaiders-Development-win-x64.zip';
const ID = '7c0d2f3e-91a4-4b6d-8e2f-150150150150';
const DAY = Date.parse('2026-12-17T20:00:00.000Z');
const NIGHT = Date.parse('2026-12-18T08:00:00.000Z');
const OFFSET = -360;
const PACK_MS_MAX = 120000;
const START_WAIT_MS = 180000;
const BROKEN_EXIT = 3;
const EVIDENCE_NAME = 'windows-update.json';
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

function fail(code, more = {}) { return Object.assign(Error(code), { code, ...more }); }
function expect(condition, code, more) { if (!condition) throw fail(code, more); }
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fixed = value => (typeof value === 'string' && CODE.test(value) ? value : null);
function quietly(work) { try { work(); } catch { return false; } return true; }
const file = (root, relative) => path.join(root, ...relative.split('/'));

function writeTree(root, files) {
  for (const [relative, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(file(root, relative)), { recursive: true });
    fs.writeFileSync(file(root, relative), content);
  }
}

function hashesOf(root, relatives) {
  return Object.fromEntries(relatives.map(relative => {
    try { return [relative, sha(fs.readFileSync(file(root, relative)))]; } catch { return [relative, null]; }
  }));
}

function stateFiles(key) {
  return {
    'app/config/piraiders-app.json': JSON.stringify({ schemaVersion: 1, spxConfigFile: 'config.json', output: { type: 'none' } }, null, 2) + '\n',
    'app/config/piraiders-machine.json': JSON.stringify({ madeUp: true }) + '\n',
    'app/data/exchange-reports/pairing.json': JSON.stringify({ keyId: key.keyId, secret: key.secret.toString('hex') }) + '\n',
    'app/data/exchange-reports/report-state.json': JSON.stringify({ sequence: 41 }) + '\n',
    'app/data/courier/report-counter.json': JSON.stringify({ counter: 17 }) + '\n',
    'app/data/courier/Previous/job-1/hype.mp4': crypto.randomBytes(65536),
    'app/event-runtime/prepared/slide-1.png': crypto.randomBytes(4096),
  };
}

function shipped(home) {
  const lib = name => require(path.join(home, 'app', 'scripts', 'lib', name));
  return {
    parts: lib('release-parts.cjs'), packs: lib('release-pack.cjs'), bundle: lib('windows-bundle.cjs'),
    fingerprints: lib('exchange-fingerprints.cjs'), check: lib('engine-update-check.cjs'), unpack: lib('engine-update-unpack.cjs'),
    switching: lib('engine-update-switch.cjs'), look: lib('engine-update-look.cjs'), words: lib('engine-update-words.cjs'),
    firewall: lib('windows-firewall.cjs'),
  };
}

function powershell() {
  return path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function extractWithWindows(archive, into) {
  execFileSync(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:PIRAIDERS_UPDATE_ARCHIVE, $env:PIRAIDERS_UPDATE_INTO)'], {
    env: { ...process.env, PIRAIDERS_UPDATE_ARCHIVE: archive, PIRAIDERS_UPDATE_INTO: into }, stdio: 'inherit', windowsHide: true, timeout: 900000 });
}

function zipWithWindows(folder, zipFile) {
  execFileSync(powershell(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory($env:PIRAIDERS_UPDATE_FOLDER, $env:PIRAIDERS_UPDATE_ZIP, [System.IO.Compression.CompressionLevel]::NoCompression, $true)'], {
    env: { ...process.env, PIRAIDERS_UPDATE_FOLDER: folder, PIRAIDERS_UPDATE_ZIP: zipFile }, stdio: 'inherit', windowsHide: true, timeout: 900000 });
}

function windowsAppEnv() {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^path$/i.test(key) && !/^node_(?:options|path)$/i.test(key) && !/^npm_/i.test(key) && key !== 'PIRAIDERS_ENGINE_HOME') env[key] = value;
  }
  env.Path = [path.join(systemRoot, 'System32'), systemRoot].join(';');
  return env;
}

function makeBuild(m, work, fromRoot, version, commit, changes) {
  const root = path.join(work, 'builds', version, TOP);
  const base = JSON.parse(fs.readFileSync(path.join(fromRoot, m.packs.BUILD_MANIFEST), 'utf8'));
  for (const item of base.files) {
    if (Object.hasOwn(changes, item.path)) continue;
    fs.mkdirSync(path.dirname(file(root, item.path)), { recursive: true });
    fs.linkSync(file(fromRoot, item.path), file(root, item.path));
  }
  writeTree(root, changes);
  const manifest = m.bundle.createManifest(root, { commitSHA: commit, spxVersion: base.spxVersion, node: base.node });
  fs.writeFileSync(path.join(root, m.packs.BUILD_MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  return root;
}

function createUpdateProof({ archive, work, extract = extractWithWindows, zipFolder = zipWithWindows, appEnv = windowsAppEnv, prepareRoot = () => {},
  realNow = () => Date.now(), log = () => {} }) {
  const machine = path.join(work, 'Engine');
  const home = path.join(machine, TOP);
  const exchange = path.join(work, 'Shared drive', 'PiRaiders exchange');
  const staged = path.join(work, 'Scheduler staging');
  const key = Object.freeze({ keyId: 'k3', secret: crypto.randomBytes(32) });
  const otherKey = Object.freeze({ keyId: 'k3', secret: crypto.randomBytes(32) });
  const steps = [];
  const timings = {};
  let m, updates, state, stateNames, original;

  // Updates take fixed folders in turn, so the record says which folder each version got.
  const folders = {};
  const nameOf = version => folders[version];
  const rootOf = version => path.join(machine, nameOf(version));
  const record = () => { try { return JSON.parse(fs.readFileSync(file(home, m.switching.RECORD_FILE), 'utf8')); } catch { return null; } };
  const step = (name, more) => { steps.push({ step: name, ...more }); log(name); };

  function noteFor(version, { kind = 'full', appliesTo = null, mode = 'fast', signWith = key, change = {}, unsigned = false } = {}) {
    const manifestBytes = fs.readFileSync(path.join(updates, version, m.parts.MANIFEST_NAME));
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    const note = { format: m.check.NOTE_FORMAT, formatVersion: m.check.NOTE_FORMAT_VERSION, installationId: ID, version, commit: manifest.commit,
      kind, buildSha256: manifest.build.sha256, manifestSha256: sha(manifestBytes), appliesTo, mode, now: false, completedAt: '2026-12-17T15:00:00Z', ...change };
    if (mode === null) delete note.mode;
    if (!unsigned) {
      const mac = crypto.createHmac('sha256', signWith.secret).update(m.fingerprints.canonicalExchangeJSON(note), 'utf8').digest('hex');
      note.auth = { alg: 'HMAC-SHA256', keyId: signWith.keyId, mac };
    }
    const target = path.join(updates, version, m.check.NOTE_PREFIX + ID + '.json');
    const temporary = target + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(note, null, 2) + '\n');
    fs.renameSync(temporary, target);
  }

  function publish(version, root, commit, into, pack = null) {
    const zipFile = path.join(work, 'zips', version, ZIP_NAME);
    fs.mkdirSync(path.dirname(zipFile), { recursive: true });
    const started = performance.now();
    zipFolder(root, zipFile);
    const dir = path.join(into, version);
    m.parts.splitBuild(zipFile, dir, { version, commit });
    fs.rmSync(zipFile, { force: true });
    if (pack) {
      const made = m.packs.makePack(path.join(pack.fromDir, m.parts.MANIFEST_NAME), path.join(pack.fromRoot, m.packs.BUILD_MANIFEST), root, dir);
      expect(made.pack, 'UPDATE_PROOF_PACK_NOT_MADE', { failedCode: fixed(made.reason) });
    }
    timings['publish' + version.replaceAll('.', '')] = Math.round(performance.now() - started);
    return dir;
  }

  function bringIn(version) {
    fs.renameSync(path.join(staged, version), path.join(updates, version));
  }

  function lookFrom(root, { clock, input = {} }) {
    const calls = { restart: 0, closed: 0, reopened: 0, order: [] };
    const look = m.look.createUpdateLook({
      home, root, now: () => clock,
      context: async () => ({ exchangeFolder: exchange, installationId: ID, key }),
      timingInput: async () => ({ utcOffsetMinutes: OFFSET, engineGames: [], courierGames: [], onOutput: false, loading: false, copying: false, courierPass: false, ...input }),
      courier: { close: async () => { calls.closed++; calls.order.push('courier'); }, reopen: async () => { calls.reopened++; calls.order.push('reopen'); } },
      restart: async () => { calls.restart++; calls.order.push('restart'); },
      setTimer: () => ({}), clearTimer: () => {},
    });
    return { look, calls };
  }

  async function held(name, version, options, code, more = {}) {
    const { look, calls } = lookFrom(home, options);
    const answer = await look.look();
    const refused = (answer.refused || []).find(item => item.version === version);
    if (more.refused) expect(answer.code === 'UPDATE_NONE' && refused && refused.code === more.refused, 'UPDATE_PROOF_NOT_REFUSED', { failedStep: name, failedCode: fixed(refused ? refused.code : answer.code) });
    else expect(answer.code === code && answer.offered === version, 'UPDATE_PROOF_NOT_HELD', { failedStep: name, failedCode: fixed(answer.code) });
    if (more.mode) expect(answer.mode === more.mode, 'UPDATE_PROOF_MODE', { failedStep: name });
    expect([...m.firewall.SLOTS, m.firewall.PREFIX + version].every(name => !fs.existsSync(path.join(machine, name))) && record() === null && calls.restart === 0 && calls.closed === 0, 'UPDATE_PROOF_HELD_BUT_MOVED', { failedStep: name });
    step(name, { code: more.refused || answer.code, installed: answer.installed, mode: answer.mode });
  }

  async function install(name, root, version, kind, clock) {
    const { look, calls } = lookFrom(root, { clock });
    const started = performance.now();
    const answer = await look.look();
    const ms = Math.round(performance.now() - started);
    expect(answer.code === 'UPDATE_RESTARTING' && answer.offered === version, 'UPDATE_PROOF_NOT_INSTALLED', { failedStep: name, failedCode: fixed(answer.code) });
    expect(calls.order.join() === 'courier,restart', 'UPDATE_PROOF_RESTART_ORDER', { failedStep: name });
    const pending = record();
    expect(pending && pending.state === 'pending' && m.firewall.SLOTS.includes(pending.target), 'UPDATE_PROOF_NOT_PENDING', { failedStep: name });
    folders[version] = pending.target;
    const installed = JSON.parse(fs.readFileSync(file(rootOf(version), m.unpack.INSTALLED_FILE), 'utf8'));
    expect(installed.version === version, 'UPDATE_PROOF_INSTALLED_FILE', { failedStep: name });
    prepareRoot(rootOf(version));
    step(name, { code: answer.code, installed: answer.installed, offered: answer.offered, mode: answer.mode, kind, lookMs: ms });
    return ms;
  }

  function stateKept(root, name) {
    const now = hashesOf(root, stateNames);
    const kept = stateNames.every(relative => now[relative] === original[relative]);
    expect(kept, 'UPDATE_PROOF_STATE_LOST', { failedStep: name, count: stateNames.filter(relative => now[relative] !== original[relative]).length });
    return kept;
  }

  async function switchIn(name, version, clock) {
    const plan = await m.switching.prepareStart({ home, now: clock });
    expect(plan.code === 'SWITCH_TRIAL' && plan.root === rootOf(version), 'UPDATE_PROOF_NOT_SWITCHED', { failedStep: name, failedCode: fixed(plan.code) });
    stateKept(plan.root, name);
    const settled = await m.switching.settle({ home, current: nameOf(version) });
    expect(settled.code === 'UPDATE_SWITCHED', 'UPDATE_PROOF_NOT_SETTLED', { failedStep: name, failedCode: fixed(settled.code) });
    step(name, { code: settled.code, stateKept: true });
  }

  function startEntry() {
    const node = path.join(home, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
    return new Promise((resolve, reject) => {
      const child = spawn(node, [path.join(home, 'app', 'scripts', 'piraiders-app.cjs'), path.join(home, 'app', 'config', 'piraiders-app.json'), '--no-browser'], {
        cwd: path.join(home, 'app'), env: appEnv(), stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });
      const timer = setTimeout(() => { quietly(() => child.kill()); reject(fail('UPDATE_PROOF_START_TIMEOUT')); }, START_WAIT_MS);
      child.once('error', error => { clearTimeout(timer); reject(fail('UPDATE_PROOF_START_FAILED', { syscall: error && error.syscall })); });
      child.once('exit', code => { clearTimeout(timer); resolve(code); });
    });
  }

  async function run() {
    fs.mkdirSync(machine, { recursive: true });
    let started = performance.now();
    extract(archive, machine);
    timings.extract = Math.round(performance.now() - started);
    m = shipped(home);
    updates = path.join(exchange, m.check.UPDATES_FOLDER);
    fs.mkdirSync(updates, { recursive: true });
    const own = JSON.parse(fs.readFileSync(path.join(home, m.packs.BUILD_MANIFEST), 'utf8'));
    const commits = { '1.4.2': crypto.randomBytes(20).toString('hex'), '1.4.3': crypto.randomBytes(20).toString('hex'), '1.4.4': crypto.randomBytes(20).toString('hex') };

    started = performance.now();
    m.parts.splitBuild(archive, path.join(updates, '1.4.1'), { version: '1.4.1', commit: own.commitSHA });
    noteFor('1.4.1');
    timings.publish141 = Math.round(performance.now() - started);
    const b142 = makeBuild(m, work, home, '1.4.2', commits['1.4.2'], { 'app/update-proof.json': '{"build":"1.4.2"}\n' });
    const b143 = makeBuild(m, work, b142, '1.4.3', commits['1.4.3'], { 'app/update-proof.json': '{"build":"1.4.3"}\n' });
    const b144 = makeBuild(m, work, b143, '1.4.4', commits['1.4.4'], { 'app/update-proof.json': '{"build":"1.4.4"}\n',
      'app/scripts/piraiders-app.cjs': 'process.exitCode = ' + BROKEN_EXIT + ';\n' });
    const d142 = publish('1.4.2', b142, commits['1.4.2'], updates);
    const d143 = publish('1.4.3', b143, commits['1.4.3'], staged, { fromDir: d142, fromRoot: b142 });
    publish('1.4.4', b144, commits['1.4.4'], staged, { fromDir: d143, fromRoot: b143 });

    state = stateFiles(key);
    stateNames = Object.keys(state);
    writeTree(home, state);
    original = hashesOf(home, stateNames);

    noteFor('1.4.2', { unsigned: true });
    await held('UNSIGNED_REFUSED', '1.4.2', { clock: DAY }, null, { refused: 'UPDATE_NOTE_UNSIGNED' });
    const byHand = await m.unpack.readInstalled(home);
    expect(byHand && byHand.version === '1.4.1' && byHand.buildSha256 === sha(fs.readFileSync(archive)), 'UPDATE_PROOF_BY_HAND_NOT_RECORDED');
    step('BY_HAND_RECORDED', { installed: byHand.version });
    noteFor('1.4.2', { signWith: otherKey });
    await held('OTHER_KEY_REFUSED', '1.4.2', { clock: DAY }, null, { refused: 'UPDATE_NOTE_MAC' });
    noteFor('1.4.2', { change: { buildSha256: sha(Buffer.from('not this build')) } });
    await held('SIGNED_WRONG_HASH_REFUSED', '1.4.2', { clock: DAY }, null, { refused: 'UPDATE_NOTE_MISMATCH' });
    noteFor('1.4.2');
    const part = path.join(updates, '1.4.2', JSON.parse(fs.readFileSync(path.join(updates, '1.4.2', m.parts.MANIFEST_NAME), 'utf8')).parts[0].name);
    const handle = fs.openSync(part, 'r+');
    const byte = Buffer.alloc(1);
    fs.readSync(handle, byte, 0, 1, 1000);
    fs.writeSync(handle, Buffer.from([byte[0] ^ 0xff]), 0, 1, 1000);
    fs.closeSync(handle);
    await held('PART_CHANGED_REFUSED', '1.4.2', { clock: DAY }, null, { refused: 'UPDATE_PART_MISMATCH' });
    const restore = fs.openSync(part, 'r+');
    fs.writeSync(restore, byte, 0, 1, 1000);
    fs.closeSync(restore);

    noteFor('1.4.2', { mode: null });
    await held('NO_MODE_IS_SAFE', '1.4.2', { clock: DAY }, 'UPDATE_WAIT_NIGHT', { mode: 'safe' });
    noteFor('1.4.2', { mode: 'safe' });
    await held('SAFE_WAITS_FOR_NIGHT', '1.4.2', { clock: DAY }, 'UPDATE_WAIT_NIGHT', { mode: 'safe' });
    const soon = { start: new Date(NIGHT + 90 * 60000).toISOString(), end: new Date(NIGHT + 270 * 60000).toISOString() };
    await held('GAME_SOON_HOLDS', '1.4.2', { clock: NIGHT, input: { engineGames: [soon] } }, 'UPDATE_WAIT_GAME_SOON');
    await held('COURIER_GAME_SOON_HOLDS', '1.4.2', { clock: NIGHT, input: { courierGames: [soon] } }, 'UPDATE_WAIT_GAME_SOON');
    noteFor('1.4.2', { mode: 'fast' });
    const daySoon = { start: new Date(DAY + 90 * 60000).toISOString(), end: new Date(DAY + 270 * 60000).toISOString() };
    await held('FAST_GAME_SOON_HOLDS', '1.4.2', { clock: DAY, input: { engineGames: [daySoon] } }, 'UPDATE_WAIT_GAME_SOON');
    await held('COURIER_PASS_HOLDS', '1.4.2', { clock: DAY, input: { courierPass: true } }, 'UPDATE_WAIT_COURIER_PASS');
    noteFor('1.4.2', { mode: 'safe' });

    timings.fullLook = await install('SAFE_INSTALLS_AT_NIGHT_FULL', home, '1.4.2', 'full', NIGHT);
    await switchIn('SWITCHED_TO_142', '1.4.2', NIGHT + 1000);

    bringIn('1.4.3');
    noteFor('1.4.3', { kind: 'pack', appliesTo: '1.4.2', mode: 'fast' });
    let clock = realNow();
    timings.packLook = await install('FAST_INSTALLS_PACK_AT_ONCE', rootOf('1.4.2'), '1.4.3', 'pack', clock);
    expect(timings.packLook <= PACK_MS_MAX, 'UPDATE_PROOF_PACK_SLOW', { count: timings.packLook });
    await switchIn('SWITCHED_TO_143', '1.4.3', realNow());

    bringIn('1.4.4');
    noteFor('1.4.4', { kind: 'pack', appliesTo: '1.4.3', mode: 'fast' });
    clock = realNow();
    await install('BROKEN_BUILD_INSTALLED', rootOf('1.4.3'), '1.4.4', 'pack', clock);
    expect(rootOf('1.4.4') === rootOf('1.4.2') && rootOf('1.4.3') !== rootOf('1.4.2') && fs.existsSync(rootOf('1.4.3')) && fs.existsSync(home), 'UPDATE_PROOF_OLD_NOT_TIDIED', { failedStep: 'BROKEN_BUILD_INSTALLED' });
    started = performance.now();
    const exit = await startEntry();
    timings.wentBack = Math.round(performance.now() - started);
    const back = record();
    expect(exit === BROKEN_EXIT, 'UPDATE_PROOF_BROKEN_DID_NOT_RUN', { exitCode: Number.isInteger(exit) ? exit : null });
    expect(back && back.state === 'settled' && back.current === nameOf('1.4.3') && back.wentBack && back.wentBack.code === 'UPDATE_DID_NOT_START' &&
      back.wentBack.from === '1.4.4' && back.wentBack.to === '1.4.3', 'UPDATE_PROOF_DID_NOT_GO_BACK', { state: back && /^[a-z]{1,16}$/.test(back.state) ? back.state : null });
    stateKept(rootOf('1.4.3'), 'WENT_BACK_TO_143');
    step('WENT_BACK_TO_143', { code: back.wentBack.code, exitCode: exit, stateKept: true });

    const after = lookFrom(rootOf('1.4.3'), { clock: realNow() });
    const answer = await after.look.look();
    expect(answer.code === 'UPDATE_WAIT_WENT_BACK' && answer.installed === '1.4.3' && answer.offered === '1.4.4', 'UPDATE_PROOF_RETRIED', { failedCode: fixed(answer.code) });
    const view = m.words.updateView(answer);
    expect(view && view.line === 'Went back to 1.4.3: the update did not start' && view.mode === m.words.MODE_WORDS.fast, 'UPDATE_PROOF_WORDS');
    step('WAITS_AFTER_GOING_BACK', { code: answer.code, line: view.line, mode: view.mode });
    return { steps, timings, sourceCommit: /^[0-9a-f]{40}$/.test(own.commitSHA) ? own.commitSHA : null };
  }

  return { run, home, machine, exchange };
}

async function smokeWindowsUpdate(archive, evidence, options = {}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'PiRaiders update 鷹 ! '));
  fs.mkdirSync(evidence, { recursive: true });
  let thrown = null;
  try {
    const proof = createUpdateProof({ archive: path.resolve(archive), work, ...options });
    const result = await proof.run();
    const report = { event: 'windows-update-proof-passed', sourceCommit: result.sourceCommit, steps: result.steps, timingsMs: result.timings,
      claims: 'hosted CI only; made-up Engine updates folder, pairing key and builds; no stadium PC, real Drive folder or real Scheduler' };
    fs.writeFileSync(path.join(evidence, EVIDENCE_NAME), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    const privatePaths = [work, proof.machine, proof.home, proof.exchange];
    for (const p of [...privatePaths]) quietly(() => { const real = fs.realpathSync.native(p); if (!privatePaths.includes(real)) privatePaths.push(real); });
    const audit = await auditEvidence(evidence, privatePaths);
    if (audit.violations.length) { await removeViolations(evidence, audit.violations); throw fail('EVIDENCE_NOT_PRIVATE'); }
    return report;
  } catch (error) { thrown = error; throw error; } finally {
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch (error) { if (!thrown) throw error; }
  }
}

function failureLine(error) {
  return { event: 'windows-update-proof-failed', code: fixed(error && error.code) || 'UNEXPECTED', failedStep: fixed(error && error.failedStep),
    failedCode: fixed(error && error.failedCode), exitCode: error && Number.isInteger(error.exitCode) ? error.exitCode : null,
    count: error && Number.isSafeInteger(error.count) ? error.count : null, syscall: error && typeof error.syscall === 'string' && /^[a-z]{1,32}$/.test(error.syscall) ? error.syscall : null };
}

if (require.main === module) {
  const [archive = 'build/windows/' + ZIP_NAME, evidence = 'build/windows-update-evidence'] = process.argv.slice(2);
  if (process.platform !== 'win32') { console.error(JSON.stringify({ event: 'windows-update-proof-failed', code: 'WINDOWS_REQUIRED' })); process.exitCode = 1; }
  else smokeWindowsUpdate(archive, path.resolve(evidence)).then(report => console.log(JSON.stringify(report)), error => {
    console.error(JSON.stringify(failureLine(error)));
    process.exitCode = 1;
  });
}

module.exports = { smokeWindowsUpdate, createUpdateProof, failureLine, EVIDENCE_NAME, PACK_MS_MAX };
