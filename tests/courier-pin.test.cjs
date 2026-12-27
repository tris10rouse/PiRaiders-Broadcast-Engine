'use strict';
// Q-072: the courier's core copy (vendor/courier/) and its pin. A changed byte, a file not pinned, a pinned file
// missing or a pin without its fields fails `npm run check`; a courier checkout shows which originals changed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { checkCourierPin } = require('../scripts/lib/courier-pin.cjs');

const ROOT = path.resolve(__dirname, '..');
// Q-075 adds the courier's safe copy (src/machine/copy.js) and the on-disk record it needs (src/machine/ondisk.js);
// Q-076 its job-folder listing for the button checks (src/machine/buttons.js).
// core/stay.js reads the marks of files that stay after a season.
const CORE = [...['boardlist', 'buttons', 'copy', 'hold', 'jobs', 'pass', 'restore', 'stay'].map(n => 'core/' + n + '.js'),
  ...['buttons', 'copy', 'ondisk'].map(n => 'machine/' + n + '.js')];
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');

// A throwaway Engine root holding a copy of vendor/courier/.
function copyRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-pin-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.join(ROOT, 'vendor', 'courier'), path.join(root, 'vendor', 'courier'), { recursive: true });
  return root;
}
const pinOf = root => JSON.parse(fs.readFileSync(path.join(root, 'vendor/courier/PIN.json'), 'utf8'));
const writePin = (root, pin) => fs.writeFileSync(path.join(root, 'vendor/courier/PIN.json'), JSON.stringify(pin, null, 2));
const runCli = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/check-courier-pin.cjs'), ...args], { encoding: 'utf8' });

test('the repository: the courier’s core and machine files are pinned, copied as is from the courier, and match', () => {
  const result = checkCourierPin(ROOT);
  assert.deepEqual(result.problems, []);
  assert.equal(result.count, CORE.length);
  const pin = pinOf(ROOT);
  assert.equal(pin.courier, 'tris10rouse/piraiders-courier-public');
  assert.deepEqual(Object.keys(pin.files).sort(), CORE);
  for (const name of CORE) {
    const entry = pin.files[name];
    assert.equal(entry.from, 'src/' + name);
    assert.match(entry.commit, /^[0-9a-f]{40}$/);
    assert.equal(entry.changed, null);
    assert.equal(entry.sha256, entry.originalSha256);
    assert.equal(sha256(fs.readFileSync(path.join(ROOT, 'vendor/courier', name))), entry.sha256);
  }
  const cli = runCli();
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.equal(cli.stdout.trim(), 'courier pin: ok (11 files)');
});

test('npm run check runs the courier pin check and syntax-checks vendor/', () => {
  const source = fs.readFileSync(path.join(ROOT, 'scripts/validate.cjs'), 'utf8');
  assert.match(source, /run\(\['scripts\/check-courier-pin\.cjs'\]\)/);
  assert.match(source, /filesIn\('vendor'\)/);
});

test('a changed byte in a copy fails the check', t => {
  const root = copyRoot(t);
  const file = path.join(root, 'vendor/courier/core/hold.js');
  fs.appendFileSync(file, '\n');
  assert.deepEqual(checkCourierPin(root).problems, ['core/hold.js: changed since pinned (pin it again with its reason)']);
  const cli = spawnSync(process.execPath, ['-e', `const {checkCourierPin}=require(${JSON.stringify(path.join(ROOT, 'scripts/lib/courier-pin.cjs'))});const r=checkCourierPin(${JSON.stringify(root)});process.exit(r.problems.length?1:0)`]);
  assert.equal(cli.status, 1);
});

test('a file not in PIN.json fails the check, in a subfolder too', t => {
  const root = copyRoot(t);
  fs.writeFileSync(path.join(root, 'vendor/courier/core/extra.js'), "'use strict';\n");
  fs.mkdirSync(path.join(root, 'vendor/courier/machine/more'), { recursive: true });
  fs.writeFileSync(path.join(root, 'vendor/courier/machine/more/extra.js'), "'use strict';\n");
  assert.deepEqual(checkCourierPin(root).problems.sort(), ['core/extra.js: not in PIN.json', 'machine/more/extra.js: not in PIN.json']);
});

test('a pinned file missing, or a link in its place, fails the check', t => {
  const root = copyRoot(t);
  fs.rmSync(path.join(root, 'vendor/courier/core/pass.js'));
  assert.deepEqual(checkCourierPin(root).problems, ['core/pass.js: in PIN.json but missing']);
  const link = path.join(root, 'vendor/courier/core/pass.js');
  try { fs.symlinkSync(path.join(ROOT, 'vendor/courier/core/pass.js'), link); } catch { return; } // no links on this runner
  assert.deepEqual(checkCourierPin(root).problems, ['core/pass.js: not a regular file']);
});

test('a pin without its fields, or "copied as is" with another hash, fails the check', t => {
  const root = copyRoot(t);
  const base = pinOf(root);
  const cases = [
    pin => { delete pin.files['core/jobs.js'].from; },
    pin => { pin.files['core/jobs.js'].commit = 'abc'; },
    pin => { pin.files['core/jobs.js'].originalSha256 = 'nothex'; },
    pin => { delete pin.files['core/jobs.js'].changed; },
    pin => { pin.files['core/jobs.js'].changed = ''; },
  ];
  for (const change of cases) {
    const pin = structuredClone(base);
    change(pin);
    writePin(root, pin);
    assert.deepEqual(checkCourierPin(root).problems, ['core/jobs.js: pin needs from, commit, originalSha256, sha256 and changed']);
  }
  const pin = structuredClone(base);
  pin.files['core/jobs.js'].originalSha256 = '0'.repeat(64);
  writePin(root, pin);
  assert.deepEqual(checkCourierPin(root).problems, ['core/jobs.js: copied as is, but sha256 differs from originalSha256']);
  pin.files['core/jobs.js'].changed = 'Q-000: adapted for a test';
  writePin(root, pin);
  assert.deepEqual(checkCourierPin(root).problems, []);
  fs.writeFileSync(path.join(root, 'vendor/courier/PIN.json'), '{');
  assert.deepEqual(checkCourierPin(root).problems, ['PIN.json: missing or unreadable']);
  writePin(root, { files: base.files });
  assert.deepEqual(checkCourierPin(root).problems, ['PIN.json: needs courier and files']);
});

test('with a courier checkout: an original the courier changed or removed is listed, and only reported', t => {
  const courier = fs.mkdtempSync(path.join(os.tmpdir(), 'courier-checkout-'));
  t.after(() => fs.rmSync(courier, { recursive: true, force: true }));
  fs.mkdirSync(path.join(courier, 'src/core'), { recursive: true });
  fs.mkdirSync(path.join(courier, 'src/machine'), { recursive: true });
  for (const name of CORE) fs.copyFileSync(path.join(ROOT, 'vendor/courier', name), path.join(courier, 'src', name));
  let cli = runCli('--courier', courier);
  assert.equal(cli.status, 0, cli.stdout);
  fs.appendFileSync(path.join(courier, 'src/core/copy.js'), '// later\n');
  fs.rmSync(path.join(courier, 'src/core/buttons.js'));
  const result = checkCourierPin(ROOT, courier);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.changed.sort(), ['core/buttons.js: the courier no longer has src/core/buttons.js', 'core/copy.js: the courier changed src/core/copy.js']);
  cli = runCli('--courier', courier);
  assert.equal(cli.status, 4);
  assert.match(cli.stdout, /courier pin: ok \(11 files\), 2 changed in the courier/);
  assert.doesNotMatch(cli.stdout, new RegExp(courier.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')));
});
