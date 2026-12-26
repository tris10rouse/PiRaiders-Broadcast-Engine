'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const packs = require('../scripts/lib/release-pack.cjs');
const { createManifest } = require('../scripts/lib/windows-bundle.cjs');
const { smokeWindowsUpdate, failureLine, EVIDENCE_NAME } = require('../scripts/smoke-windows-update.cjs');

const repo = path.resolve(__dirname, '..');
const TOP = 'PiRaiders-Development';
const made = [];
test.after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });
const scratch = prefix => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(dir); return dir; };

function filesOf(root, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(prefix ? path.join(root, prefix) : root, { withFileTypes: true })) {
    const relative = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) out.push(...filesOf(root, relative));
    else if (entry.isFile()) out.push(relative);
  }
  return out.sort();
}
function zipFolder(folder, zipFile) {
  const top = path.basename(folder);
  fs.writeFileSync(zipFile, packs.writeZip(filesOf(folder).map(relative => ({ name: top + '/' + relative, data: fs.readFileSync(path.join(folder, relative)) }))));
}
const runnable = root => fs.chmodSync(path.join(root, 'runtime', 'node'), 0o755);
function extract(archive, into) {
  for (const [name, read] of packs.readZip(fs.readFileSync(archive))) {
    const target = path.join(into, ...name.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, read());
  }
  runnable(path.join(into, TOP));
}
function madeUpBundle() {
  const root = path.join(scratch('update-proof-src-'), TOP);
  fs.mkdirSync(path.join(root, 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(root, 'runtime', 'node'), '#!/bin/sh\nexec "' + process.execPath + '" "$@"\n');
  fs.cpSync(path.join(repo, 'scripts', 'lib'), path.join(root, 'app', 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(repo, 'scripts', 'piraiders-app.cjs'), path.join(root, 'app', 'scripts', 'piraiders-app.cjs'));
  fs.mkdirSync(path.join(root, 'licenses'));
  fs.writeFileSync(path.join(root, 'licenses', 'MADE-UP.txt'), 'made up\n');
  const manifest = createManifest(root, { commitSHA: '1'.repeat(40), spxVersion: '1.3.0', node: { version: 'v22.0.0', platform: 'win32', arch: 'x64' } });
  fs.writeFileSync(path.join(root, packs.BUILD_MANIFEST), JSON.stringify(manifest, null, 2) + '\n');
  const archive = path.join(scratch('update-proof-zip-'), 'PiRaiders-Development-win-x64.zip');
  zipFolder(root, archive);
  return archive;
}

test('the update proof walks refusals, holds, a full and a pack install and a going back on a made-up bundle', { skip: process.platform === 'win32' && 'the Windows proof runs on the ZIP itself' }, async () => {
  const evidence = scratch('update-proof-evidence-');
  const appEnv = () => { const env = { ...process.env }; delete env.PIRAIDERS_ENGINE_HOME; return env; };
  const report = await smokeWindowsUpdate(madeUpBundle(), evidence, { extract, zipFolder, appEnv, prepareRoot: runnable });
  assert.deepEqual(report.steps.map(item => item.step), ['UNSIGNED_REFUSED', 'BY_HAND_RECORDED', 'OTHER_KEY_REFUSED', 'SIGNED_WRONG_HASH_REFUSED', 'PART_CHANGED_REFUSED',
    'NO_MODE_IS_SAFE', 'SAFE_WAITS_FOR_NIGHT', 'GAME_SOON_HOLDS', 'COURIER_GAME_SOON_HOLDS', 'FAST_GAME_SOON_HOLDS', 'COURIER_PASS_HOLDS',
    'SAFE_INSTALLS_AT_NIGHT_FULL', 'SWITCHED_TO_142', 'FAST_INSTALLS_PACK_AT_ONCE', 'SWITCHED_TO_143', 'BROKEN_BUILD_INSTALLED', 'WENT_BACK_TO_143', 'WAITS_AFTER_GOING_BACK']);
  const byName = Object.fromEntries(report.steps.map(item => [item.step, item]));
  assert.equal(byName.NO_MODE_IS_SAFE.mode, 'safe');
  assert.equal(byName.SAFE_INSTALLS_AT_NIGHT_FULL.installed, '1.4.1', 'the build installed by hand learns its version from its own published note');
  assert.equal(byName.FAST_INSTALLS_PACK_AT_ONCE.kind, 'pack');
  assert.equal(byName.WENT_BACK_TO_143.exitCode, 3, 'the broken build itself ran and failed');
  assert.equal(byName.WAITS_AFTER_GOING_BACK.line, 'Went back to 1.4.3: the update did not start');
  const written = JSON.parse(fs.readFileSync(path.join(evidence, EVIDENCE_NAME), 'utf8'));
  assert.equal(written.event, 'windows-update-proof-passed');
  assert.deepEqual(fs.readdirSync(evidence), [EVIDENCE_NAME]);
  assert.doesNotMatch(JSON.stringify(written), /PiRaiders update|Shared drive|Scheduler staging|PiRaiders exchange|\/tmp\/|\\\\/);
});

test('a failed proof says only fixed codes and numbers', () => {
  const line = failureLine(Object.assign(Error('C:\\Users\\someone\\x'), { code: 'UPDATE_PROOF_NOT_HELD', failedStep: 'GAME_SOON_HOLDS', failedCode: 'UPDATE_INSTALL',
    exitCode: 1, syscall: 'rename', count: 2, extra: 'C:\\private' }));
  assert.deepEqual(line, { event: 'windows-update-proof-failed', code: 'UPDATE_PROOF_NOT_HELD', failedStep: 'GAME_SOON_HOLDS', failedCode: 'UPDATE_INSTALL',
    exitCode: 1, count: 2, syscall: 'rename' });
  assert.equal(failureLine(Object.assign(Error('x'), { code: 'not fixed', failedStep: 'C:\\x' })).code, 'UNEXPECTED');
});
