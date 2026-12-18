'use strict';
// Q-121 (part 1 of Q-086): the Engine's own log, fixed codes only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { formatEntry, createAppLog, appLogFor, bindAppLog, statusEntry, LOG_NAME, OLD_NAME, MAX_BYTES } = require('../scripts/lib/app-log.cjs');
const { remoteGameDayLogEntry } = require('../scripts/lib/remote-game-day.cjs');
const { main, startFailed, UPDATE_RESTART_EXIT, AT_SIGN_IN_BUSY_EXIT } = require('../scripts/piraiders-app.cjs');

const AT = Date.UTC(2026, 9, 9, 15, 0, 0);
function folder(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-log-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; }
const lines = file => fs.readFileSync(file, 'utf8').trim().split('\n').map(line => line.split(' ').slice(1).join(' '));

test('a line is the UTC time, one fixed code and allowed fields only', t => {
  const dir = folder(t), log = createAppLog({ dir, now: () => AT });
  assert.equal(log.write('APP_READY', { browserOpened: true, attempt: 2, reason: 'no-login' }), true);
  assert.equal(fs.readFileSync(path.join(dir, LOG_NAME), 'utf8'), '2026-10-09T15:00:00.000Z APP_READY browserOpened=true attempt=2 reason=no-login\n');
});

test('a path, address, name or free text handed to the log never reaches it', () => {
  const secrets = ['C:\\Users\\operator\\PiRaiders', '/home/someone/app', '198.51.100.20', 'http://192.0.2.1:5656/game-day', 'Some Name', 'ENOENT: no such file, open x'];
  for (const secret of secrets) {
    const asCode = formatEntry(secret), asField = formatEntry('APP_READY', { value: secret }), asKey = formatEntry('APP_READY', { [secret]: 1 });
    assert.equal(asCode, 'LOG_CODE_INVALID');
    assert.equal(asField, 'APP_READY dropped=1');
    assert.equal(asKey, 'APP_READY dropped=1');
  }
  assert.equal(formatEntry('APP_READY', 'free text'), 'APP_READY dropped=1');
  assert.equal(formatEntry('APP_READY', { a: 1, b: 2, c: 3, d: 4, e: 5 }), 'APP_READY a=1 b=2 c=3 d=4 dropped=1');
  assert.equal(formatEntry('APP_READY', { n: 1.5, o: {}, u: undefined }), 'APP_READY dropped=3');
});

test('a line break, or a code, key or word past its length, never reaches the log as given (#237 review)', () => {
  // A line break anywhere would let one write forge a second line.
  for (const bad of ['APP_READY\nAPP_CLOSED', 'APP_READY\n', '\nAPP_READY', 'APP_READY\r']) assert.equal(formatEntry(bad), 'LOG_CODE_INVALID');
  for (const bad of ['on\nAPP_CLOSED', 'on\n', '\non', 'on\r']) assert.equal(formatEntry('APP_READY', { reason: bad }), 'APP_READY dropped=1');
  for (const bad of ['a\nb', 'a\n', '\na']) assert.equal(formatEntry('APP_READY', { [bad]: 1 }), 'APP_READY dropped=1');
  // A code is 2 to 64 characters; a key and a word 1 to 32.
  assert.equal(formatEntry('A'), 'LOG_CODE_INVALID');
  assert.equal(formatEntry('AB'), 'AB');
  assert.equal(formatEntry('A'.repeat(64)), 'A'.repeat(64));
  assert.equal(formatEntry('A'.repeat(65)), 'LOG_CODE_INVALID');
  assert.equal(formatEntry('APP_READY', { ['k'.repeat(32)]: 1 }), 'APP_READY ' + 'k'.repeat(32) + '=1');
  assert.equal(formatEntry('APP_READY', { ['k'.repeat(33)]: 1 }), 'APP_READY dropped=1');
  assert.equal(formatEntry('APP_READY', { reason: 'w' }), 'APP_READY reason=w');
  assert.equal(formatEntry('APP_READY', { reason: 'w'.repeat(32) }), 'APP_READY reason=' + 'w'.repeat(32));
  assert.equal(formatEntry('APP_READY', { reason: 'w'.repeat(33) }), 'APP_READY dropped=1');
  assert.equal(formatEntry('APP_READY', { reason: '' }), 'APP_READY dropped=1');
});

test('with no bound given, the log turns over at 1 MiB', t => {
  assert.equal(MAX_BYTES, 1024 * 1024);
  const dir = folder(t), log = createAppLog({ dir, now: () => AT }), file = path.join(dir, LOG_NAME);
  const line = '2026-10-09T15:00:00.000Z APP_READY\n';
  fs.writeFileSync(file, 'x'.repeat(MAX_BYTES - line.length));
  assert.equal(log.write('APP_READY'), true);
  assert.equal(fs.statSync(file).size, MAX_BYTES, 'a line that just fits stays in the file');
  assert.equal(fs.existsSync(path.join(dir, OLD_NAME)), false);
  assert.equal(log.write('APP_READY'), true);
  assert.equal(fs.statSync(path.join(dir, OLD_NAME)).size, MAX_BYTES);
  assert.equal(fs.readFileSync(file, 'utf8'), line);
});

test('at its bound the log becomes .1 (one older file kept) and a new one starts', t => {
  const dir = folder(t), log = createAppLog({ dir, now: () => AT, maxBytes: 300 });
  for (let i = 0; i < 40; i++) log.write('SPX_RESTARTING', { attempt: i });
  const current = fs.statSync(path.join(dir, LOG_NAME)).size, older = fs.statSync(path.join(dir, OLD_NAME)).size;
  assert.ok(current <= 300 && older <= 300, 'both files within the bound');
  assert.deepEqual(fs.readdirSync(dir).sort(), [LOG_NAME, OLD_NAME].sort());
  assert.match(lines(path.join(dir, LOG_NAME)).at(-1), /^SPX_RESTARTING attempt=39$/);
});

test('a log that cannot be written never throws', t => {
  const dir = folder(t), blocker = path.join(dir, 'not-a-folder');
  fs.writeFileSync(blocker, 'x');
  const log = createAppLog({ dir: path.join(blocker, 'logs'), now: () => AT });
  assert.equal(log.write('APP_STARTING'), false);
  const failing = createAppLog({ dir, now: () => AT, fsImpl: { mkdirSync() {}, statSync() { throw Object.assign(Error('x'), { code: 'EACCES' }); }, renameSync() {}, appendFileSync() { throw Error('full'); } } });
  assert.equal(failing.write('APP_STARTING'), false);
  assert.throws(() => createAppLog({ dir: 'relative' }), { code: 'APP_LOG_OPTIONS_INVALID' });
});

test('every launcher status and fault is logged as a fixed code', t => {
  const dir = folder(t), log = createAppLog({ dir, now: () => AT }), app = new EventEmitter();
  bindAppLog(app, log);
  for (const event of ['starting', 'started', 'exited', 'restarting', 'fault', 'ready', 'browser-open-failed', 'something-new']) app.emit('status', { event, generation: 1, attempt: 2 });
  app.emit('fault', { code: 'APP_PROCESS_FAILED' });
  app.emit('fault', { code: 'C:\\a path' });
  assert.deepEqual(lines(path.join(dir, LOG_NAME)), ['SPX_STARTING generation=1 attempt=2', 'SPX_STARTED generation=1 attempt=2', 'SPX_EXITED generation=1 attempt=2',
    'SPX_RESTARTING generation=1 attempt=2', 'SPX_FAULT generation=1 attempt=2', 'SPX_READY generation=1 attempt=2', 'BROWSER_OPEN_FAILED generation=1 attempt=2',
    'APP_STATUS_UNKNOWN generation=1 attempt=2', 'APP_PROCESS_FAILED', 'LOG_CODE_INVALID']);
  assert.deepEqual(statusEntry(null), ['APP_STATUS_UNKNOWN', {}]);
});

test('the remote Game Day line is logged as on with a count, or off with a fixed reason, never an address', () => {
  const interfaces = { eth: [{ address: '198.51.100.7', family: 'IPv4', internal: false }] };
  assert.deepEqual(remoteGameDayLogEntry({ allowedAddresses: [], loginSet: true, interfaces }), ['REMOTE_GAME_DAY_OFF', { reason: 'no-list' }]);
  assert.deepEqual(remoteGameDayLogEntry({ allowedAddresses: ['198.51.100.20'], loginSet: false, interfaces }), ['REMOTE_GAME_DAY_OFF', { reason: 'no-login' }]);
  assert.deepEqual(remoteGameDayLogEntry({ allowedAddresses: ['198.51.100.20'], loginSet: true, interfaces: {} }), ['REMOTE_GAME_DAY_OFF', { reason: 'no-address' }]);
  assert.deepEqual(remoteGameDayLogEntry({ allowedAddresses: ['198.51.100.20'], loginSet: true, interfaces }), ['REMOTE_GAME_DAY_ON', { addresses: 1 }]);
});

// A stand-in launcher: the entry's own code runs; only the SPX process is not started.
function standIn({ startError = null } = {}) {
  return class extends EventEmitter {
    constructor(settings) { super(); this.settings = settings; this.closed = 0; standIn.last = this; }
    async start() {
      this.emit('status', { event: 'starting', generation: 1 });
      if (startError) throw startError;
      this.emit('status', { event: 'ready', generation: 1 });
      return { browserOpened: false };
    }
    async close() { this.closed++; }
  };
}
const settings = { url: 'http://127.0.0.1:5656/game-day', port: 5656, remote: { allowedAddresses: ['198.51.100.20'], loginSet: true } };
const quiet = { log() {}, error() {} };

test('the app entry logs its start, ready, remote Game Day and close; the console lines stay', async t => {
  const appRoot = folder(t), target = new EventEmitter(), printed = [];
  const out = { log: line => printed.push(line), error: line => printed.push(line) };
  const interfaces = () => ({ eth: [{ address: '198.51.100.7', family: 'IPv4', internal: false }] });
  await main({ argv: ['--no-browser'], appRoot, process: target, out, load: async () => settings, Launcher: standIn(), interfaces, jobHost() {} });
  target.emit('SIGTERM');
  await new Promise(resolve => setImmediate(resolve));
  const file = path.join(appRoot, 'logs', LOG_NAME);
  assert.deepEqual(lines(file), ['APP_STARTING browser=false atSignIn=false', 'SPX_STARTING generation=1', 'SPX_READY generation=1', 'APP_READY browserOpened=false',
    'REMOTE_GAME_DAY_ON addresses=1', 'APP_CLOSING', 'APP_CLOSED']);
  assert.equal(standIn.last.closed, 1);
  // The console lines the proofs read are unchanged, and only they carry an address.
  assert.ok(printed.some(line => line.includes('"event":"controller-available"')));
  assert.ok(printed.some(line => line.startsWith('Remote Game Day: on a listed computer, open http://198.51.100.7:5656/game-day')));
  const logged = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(logged, /198\.51|127\.0\.0\.1|game-day|[\\/]/);
});

test('the launcher\'s update restart ends the process with 75 after the app closes (Q-156)', async t => {
  const appRoot = folder(t), target = new EventEmitter();
  await main({ argv: ['--no-browser'], appRoot, process: target, out: quiet, load: async () => settings, Launcher: standIn(), interfaces: () => ({}), jobHost() {} });
  assert.equal(target.exitCode, undefined);
  standIn.last.emit('update-restart');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(target.exitCode, UPDATE_RESTART_EXIT);
  assert.equal(UPDATE_RESTART_EXIT, 75);
  assert.equal(standIn.last.closed, 1);
  assert.deepEqual(lines(path.join(appRoot, 'logs', LOG_NAME)).slice(-3), ['UPDATE_RESTARTING', 'APP_CLOSING', 'APP_CLOSED']);
});

test('a start that fails after the update restart keeps 75; any other keeps its own exit code (Q-156)', () => {
  const printed = [], out = { error: line => printed.push(line) };
  const restarting = { exitCode: UPDATE_RESTART_EXIT };
  assert.equal(startFailed(Object.assign(Error('C:\\x'), { code: 'APP_CLOSE_FAILED' }), { proc: restarting, out, atSignIn: false }), 75);
  assert.equal(restarting.exitCode, 75, 'the tray or Launch still starts it again');
  const busy = {};
  assert.equal(startFailed(Object.assign(Error('busy'), { code: 'APP_PORT_BUSY' }), { proc: busy, out, atSignIn: true }), AT_SIGN_IN_BUSY_EXIT);
  const other = { exitCode: 0 };
  assert.equal(startFailed(Error('C:\\Users\\x'), { proc: other, out, atSignIn: false }), 1);
  assert.deepEqual(printed, ['APP_CLOSE_FAILED', 'APP_PORT_BUSY', 'APP_START_FAILED'], 'fixed codes only');
});

test('with no arguments given, the entry reads the process\'s own arguments (the real start passes none)', async t => {
  const appRoot = folder(t), target = Object.assign(new EventEmitter(), { argv: ['node', 'piraiders-app.cjs', '--no-browser', '--at-sign-in'] });
  await main({ appRoot, process: target, out: quiet, load: async () => settings, Launcher: standIn(), interfaces: () => ({}), jobHost() {} });
  target.emit('SIGTERM');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(lines(path.join(appRoot, 'logs', LOG_NAME))[0], 'APP_STARTING browser=false atSignIn=true');
  assert.equal(standIn.last.closed, 1);
});

test('a start that fails is logged with its fixed code only', async t => {
  const appRoot = folder(t);
  await assert.rejects(main({ argv: ['--at-sign-in'], appRoot, process: new EventEmitter(), out: quiet, load: async () => settings,
    Launcher: standIn({ startError: Object.assign(Error('busy on C:\\x'), { code: 'APP_PORT_BUSY' }) }), jobHost() {} }), { code: 'APP_PORT_BUSY' });
  await assert.rejects(main({ argv: [], appRoot, process: new EventEmitter(), out: quiet, load: async () => { throw Error('C:\\Users\\x\\config.json'); }, jobHost() {} }),
    { code: 'APP_START_FAILED' });
  await assert.rejects(main({ argv: ['a', 'b'], appRoot, process: new EventEmitter(), out: quiet, jobHost() {} }), { code: 'APP_OPTIONS_INVALID' });
  assert.deepEqual(lines(path.join(appRoot, 'logs', LOG_NAME)), ['APP_STARTING browser=true atSignIn=true', 'SPX_STARTING generation=1', 'APP_PORT_BUSY',
    'APP_STARTING browser=true atSignIn=false', 'APP_START_FAILED', 'APP_OPTIONS_INVALID']);
});

test('the log lives in the app folder\'s logs folder', t => {
  const appRoot = folder(t);
  assert.equal(appLogFor(appRoot).file, path.join(appRoot, 'logs', LOG_NAME));
});
