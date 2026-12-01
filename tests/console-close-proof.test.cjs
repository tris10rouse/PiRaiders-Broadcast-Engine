'use strict';
// 5d-2: the Windows activation proof closes the application at its console,
// once by Ctrl+C and once by closing the console window. The Windows part runs
// only on GitHub; these Linux tests cover the proof's own rules and wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const close = require('../scripts/console-close-proof.cjs');

test('console close proof: each close method has one helper command', () => {
  assert.deepEqual(close.helperArgs('graceful', 42), ['ctrl-c', '42']);
  assert.deepEqual(close.helperArgs('console-close', 42), ['close', '42']);
  assert.throws(() => close.helperArgs('kill', 42), /CLOSE_METHOD_UNKNOWN/);
  assert.throws(() => close.helperArgs('__proto__', 42), /CLOSE_METHOD_UNKNOWN/);
  for (const pid of [0, -1, 1.5, '42', 2 ** 32]) assert.throws(() => close.helperArgs('graceful', pid), /CLOSE_PID_INVALID/);
  assert.deepEqual(close.startArgs('C:\\node\\node.exe', ['C:\\app\\scripts\\piraiders-app.cjs', '--no-browser']), ['start', 'C:\\node\\node.exe', 'C:\\app\\scripts\\piraiders-app.cjs', '--no-browser']);
  assert.throws(() => close.startArgs('node.exe', []), /CONSOLE_START_INVALID/);
  assert.throws(() => close.startArgs('C:\\node\\node.exe', ['a\0b']), /CONSOLE_START_INVALID/);
});

test('console close proof: a helper failure becomes a fixed failure name', async () => {
  const calls = [];
  const run = code => (file, args, options, done) => { calls.push({ file, args, options }); done(code === 0 ? null : Object.assign(Error('exit'), { code })); };
  await close.sendClose('graceful', 7, { helper: 'C:\\h.exe', run: run(0) });
  assert.deepEqual(calls[0].args, ['ctrl-c', '7']);
  assert.equal(calls[0].options.shell, false);
  assert.ok(calls[0].options.timeout > 0);
  for (const [code, name] of [[241, 'CONSOLE_ATTACH_FAILED'], [242, 'CONSOLE_CTRL_C_FAILED'], [243, 'CONSOLE_WINDOW_MISSING'], [244, 'CONSOLE_CLOSE_FAILED'], [1, 'CONSOLE_HELPER_FAILED'], ['ETIMEDOUT', 'CONSOLE_HELPER_FAILED']])
    await assert.rejects(close.sendClose('console-close', 7, { helper: 'C:\\h.exe', run: run(code) }), new RegExp('^Error: ' + name + '$'));
});

test('console close proof: the SPX port counts as free only when nothing holds it', async () => {
  const server = net.createServer(socket => socket.destroy());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await assert.rejects(close.portFree(port), /SPX_PORT_BUSY_AFTER_CLOSE/);
  await new Promise(resolve => server.close(resolve));
  assert.equal(await close.portFree(port), true);
});

test('console close proof: a close is kept only inside the bounds and with nothing left running', () => {
  const record = close.closeRecord({ method: 'console-close', exitCode: 3221225786, signal: null, signalToExitMs: 4200.4, signalToGoneMs: 4300.6 });
  assert.deepEqual({ ...record }, { method: 'console-close', exitCode: 3221225786, signal: null, signalToExitMs: 4200, signalToGoneMs: 4301,
    exitBoundMs: 10000, goneBoundMs: 10000, everyOwnedProcessGone: true, spxPortFree: true });
  assert.ok(Object.isFrozen(record));
  const base = { method: 'graceful', exitCode: 0, signal: null, signalToExitMs: 100, signalToGoneMs: 200 };
  assert.throws(() => close.closeRecord({ ...base, signalToExitMs: close.CLOSE_EXIT_BOUND_MS + 1, signalToGoneMs: close.CLOSE_EXIT_BOUND_MS + 2 }), /CLOSE_EXIT_OVER_BOUND/);
  assert.throws(() => close.closeRecord({ ...base, signalToGoneMs: 100 + close.CLOSE_GONE_BOUND_MS + 1 }), /CLOSE_GONE_OVER_BOUND/);
  assert.throws(() => close.closeRecord({ ...base, signalToGoneMs: 50 }), /CLOSE_TIME_ORDER/);
  assert.throws(() => close.closeRecord({ ...base, exitCode: close.OUTLIVED_EXIT_CODE }), /OWNED_PROCESS_OUTLIVED_APPLICATION/);
  assert.throws(() => close.closeRecord({ ...base, method: 'kill' }), /CLOSE_METHOD_UNKNOWN/);
  assert.throws(() => close.closeRecord({ ...base, signalToExitMs: NaN }), /CLOSE_TIME_INVALID/);
  // The helper's own start failure is not the application's exit.
  assert.throws(() => close.closeRecord({ ...base, exitCode: close.START_FAILED_EXIT_CODE }), /CONSOLE_START_FAILED/);
  // Ended by Windows' default Ctrl+C handling: the application did not close itself.
  assert.throws(() => close.closeRecord({ ...base, exitCode: close.CONTROL_C_EXIT_CODE }), /GRACEFUL_CLOSE_NOT_HANDLED/);
  assert.equal(close.closeRecord({ ...base, method: 'console-close', exitCode: close.CONTROL_C_EXIT_CODE }).exitCode, close.CONTROL_C_EXIT_CODE);
  // A failed rule names itself (not ERR_ASSERTION), so the proof's failure line can carry it.
  try { close.closeRecord({ ...base, signalToExitMs: 20000, signalToGoneMs: 20001 }); assert.fail('expected a throw'); }
  catch (error) { assert.equal(error.code, undefined); assert.equal(error.message, 'CLOSE_EXIT_OVER_BOUND'); }
});

test('console close proof: a failed close keeps its timings for the failure line', () => {
  const proof = fs.readFileSync(path.join(root, 'scripts/smoke-exchange-activation-windows.cjs'), 'utf8');
  assert.match(proof, /phase=tag\+'CLOSE_RECORD';closeAttempts\.push\(attempt\);closes\.push\(consoleClose\.closeRecord\(attempt\)\)/);
  assert.match(proof, /closes,closeAttempts,evidenceViolations/);
});

test('console close proof: the application is the console host\'s one direct Node child', () => {
  const { consoleApplication } = require('../scripts/smoke-full-app-windows.cjs');
  const row = (id, parent, ticks, image) => ({ ProcessId: id, ParentProcessId: parent, CreationUtcTicks: String(ticks), ExecutablePath: image });
  const node = 'C:\\Tools\\node.exe';
  const rows = [row(10, 1, 100, 'C:\\proof\\PiRaiders.ConsoleProof.exe'), row(11, 10, 101, 'C:\\Windows\\System32\\conhost.exe'),
    row(12, 10, 102, node), row(13, 12, 103, 'C:\\Windows\\System32\\conhost.exe'), row(14, 12, 104, node)];
  assert.equal(consoleApplication(rows, 10, node).ProcessId, 12);
  assert.throws(() => consoleApplication(rows.filter(r => r.ProcessId !== 12 && r.ProcessId !== 14 && r.ProcessId !== 13), 10, node), /CONSOLE_APP_PARENT/);
  assert.throws(() => consoleApplication([...rows, row(15, 10, 105, node)], 10, node), /CONSOLE_APP_PARENT/);
});

test('console close proof: the activation job closes once by Ctrl+C and once by the console window', () => {
  const proof = fs.readFileSync(path.join(root, 'scripts/smoke-exchange-activation-windows.cjs'), 'utf8');
  assert.match(proof, /closeApplication\('','graceful'\)/);
  assert.match(proof, /closeApplication\('CACHED_','console-close'\)/);
  // Every start of the application runs in a console of its own (5d-3 adds a third).
  const starts = proof.match(/full\.application\([^)]*\)/g) || [];
  assert.equal(starts.length, 3);
  for (const start of starts) assert.match(start, /consoleHost:consoleClose\.CONSOLE_PROOF/);
  assert.doesNotMatch(proof, /app\.child\.kill\(\)/);
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/full-app-proof.yml'), 'utf8');
  const job = workflow.slice(workflow.indexOf('actual-exchange-activation-private-ndi:'), workflow.indexOf('actual-extracted-full-app-private-ndi:'));
  assert.ok(job.indexOf('node scripts/build-console-proof.cjs') > 0 && job.indexOf('node scripts/build-console-proof.cjs') < job.indexOf('node scripts/smoke-exchange-activation-windows.cjs'));
});

test('console close proof: the helper keeps Ctrl+C reachable and stays out of the bundle', () => {
  const source = fs.readFileSync(path.join(root, 'native/windows/ConsoleProof.cs'), 'utf8');
  // A new process group would start the application with Ctrl+C disabled.
  assert.doesNotMatch(source, /CREATE_NEW_PROCESS_GROUP|0x00000200/i);
  assert.match(source, /CreateNewConsole = 0x00000010/);
  assert.match(source, /SetConsoleCtrlHandler\(IntPtr\.Zero, false\)/);
  const bundle = fs.readFileSync(path.join(root, 'scripts/lib/windows-bundle.cjs'), 'utf8');
  assert.doesNotMatch(bundle, /ConsoleProof/);
});

// Q-034 (recurred 2026-12-01, #171's 0b70b73): the host still waited for its job
// while the proof's own process table saw nothing left, and the proof could not
// tell when the application itself ended. The host now reports its job: one line
// when the application ends and one a second while it waits (image names and
// counts only, no ids or paths).
test('console close proof: the host\'s job report is read strictly', () => {
  assert.deepEqual(close.parseHostJobLine('CONSOLE_PROOF_JOB 1000 2 conhost.exe:1,unreadable:1 0'),
    { waitedMs: 1000, active: 2, images: [{ image: 'conhost.exe', count: 1 }, { image: 'unreadable', count: 1 }], moreImages: 0 });
  assert.deepEqual(close.parseHostJobLine('CONSOLE_PROOF_JOB 0 0 - 0'), { waitedMs: 0, active: 0, images: [], moreImages: 0 });
  assert.deepEqual(close.parseHostJobLine('CONSOLE_PROOF_JOB 300 12 unnamed:3 4\r').moreImages, 4);
  for (const line of ['CONSOLE_PROOF_JOB 1 1 C:\\x\\a.exe:1 0', 'CONSOLE_PROOF_JOB 1 1 a.exe 0', 'CONSOLE_PROOF_JOB 01 1 - 0', 'CONSOLE_PROOF_JOB -1 1 - 0',
    'CONSOLE_PROOF_JOB 1 1 a.exe:0 0', 'CONSOLE_PROOF_JOB 1 1 - 0 extra', 'x CONSOLE_PROOF_JOB 1 1 - 0', 'APP_FAILED', '', 'CONSOLE_PROOF_JOB 1 1 A.EXE:1 0',
    'CONSOLE_PROOF_JOB 1 1 ' + Array.from({ length: 9 }, (_, i) => 'a' + i + '.exe:1').join(',') + ' 0']) assert.equal(close.parseHostJobLine(line), null, line);
});

test('console close proof: the host\'s reports are collected across split output, bounded', () => {
  let clock = 100;
  const reader = close.hostJobReader({ now: () => clock });
  reader.write(Buffer.from('APP_LINE\nCONSOLE_PROOF_JOB 0 2 cmd'));
  clock = 150;
  reader.write(Buffer.from('.exe:1,conhost.exe:1 0\r\nnoise\n'));
  assert.deepEqual(reader.reports(), [{ atMs: 150, waitedMs: 0, active: 2, images: [{ image: 'cmd.exe', count: 1 }, { image: 'conhost.exe', count: 1 }], moreImages: 0 }]);
  for (let i = 1; i <= 40; i++) { clock = 150 + i; reader.write('CONSOLE_PROOF_JOB ' + i * 1000 + ' 1 conhost.exe:1 0\n'); }
  const kept = reader.reports();
  assert.ok(kept.length <= 16);
  assert.equal(kept[0].waitedMs, 0);
  assert.equal(kept.at(-1).waitedMs, 40000);
  // An overlong unfinished line is dropped, not kept growing.
  reader.write('x'.repeat(10000));
  reader.write('\nCONSOLE_PROOF_JOB 1 0 - 0\n');
  assert.equal(reader.reports().at(-1).waitedMs, 1);
});

test('console close proof: the close-wait record carries the host\'s report', () => {
  const reports = [
    { atMs: 900, waitedMs: 0, active: 0, images: [], moreImages: 0 }, // an earlier close of the same start: before the signal
    { atMs: 1200, waitedMs: 0, active: 2, images: [{ image: 'conhost.exe', count: 1 }, { image: 'unreadable', count: 1 }], moreImages: 0 },
    { atMs: 2200, waitedMs: 1000, active: 1, images: [{ image: 'conhost.exe', count: 1 }], moreImages: 0 }];
  const job = close.hostJobSummary(reports, 1000);
  assert.deepEqual(job, { reports: 2, appEndedAfterSignalMs: 200, last: { waitedMs: 1000, active: 1, images: [{ image: 'conhost.exe', count: 1 }], moreImages: 0 } });
  assert.deepEqual(close.hostJobSummary([], 1000), { reports: 0, appEndedAfterSignalMs: null, last: null });
  const record = close.closeWaitRecord({ waitedMs: 10418, hostExited: false, appProcess: { tracked: 1, surviving: 0, gone: 1, unknown: 0 }, hostJob: job });
  assert.deepEqual(record.hostJob, job);
  assert.equal(close.closeWaitRecord({ waitedMs: 1, hostExited: false }).hostJob, null);
  assert.throws(() => close.closeWaitRecord({ waitedMs: 1, hostExited: false, hostJob: { reports: 1, appEndedAfterSignalMs: null, last: { waitedMs: 1, active: 1, images: [{ image: 'C:\\a.exe', count: 1 }], moreImages: 0 } } }), /CLOSE_WAIT_INVALID/);
  assert.throws(() => close.closeWaitRecord({ waitedMs: 1, hostExited: false, hostJob: { reports: -1, appEndedAfterSignalMs: null, last: null } }), /CLOSE_WAIT_INVALID/);
  // The activation proof reads the host's report and puts it on its failure line.
  const full = fs.readFileSync(path.join(root, 'scripts/smoke-full-app-windows.cjs'), 'utf8');
  assert.match(full, /hostJob=consoleHost\?hostJobReader\(\):null/);
  assert.match(full, /if\(hostJob\)hostJob\.write\(chunk\)/);
  const proof = fs.readFileSync(path.join(root, 'scripts/smoke-exchange-activation-windows.cjs'), 'utf8');
  assert.match(proof, /hostJob:app\.hostJob\?consoleClose\.hostJobSummary\(app\.hostJob\.reports\(\),signalled\):null/);
});

test('console close proof: the host reports its job by image name, never by id or path', () => {
  const source = fs.readFileSync(path.join(root, 'native/windows/ConsoleProof.cs'), 'utf8');
  assert.match(source, /"CONSOLE_PROOF_JOB "/);
  // JobObjectBasicProcessIdList: the processes the job still holds.
  assert.match(source, /QueryInformationJobObject\(job, 3,/);
  assert.match(source, /QueryFullProcessImageNameW/);
  assert.match(source, /Path\.GetFileName/);
  // A report that cannot be written never changes the host's exit code.
  assert.match(source, /private static void Report\([^)]*\)\s*\{\s*try/);
});
