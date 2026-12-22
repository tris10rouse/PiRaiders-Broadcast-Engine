'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { choose, plan, key, execute } = require('./run.cjs');
const policy = require('./policy.cjs');
const change = (file) => ({ file, status: 'M' });
const levels = (...files) => choose(files.map(change)).level;
test('the roadmap is read by the baseline test, so an edit runs it', () => {
  const selection = choose([change('ROADMAP.md')]);
  assert.equal(selection.level, 1);
  assert.ok(policy.tasks(selection).some((t) => t.args.includes('tests/baseline.test.cjs')));
});
test('the whole diff sets the minimum, independent of order', () => {
  for (const f of ['README.md', 'queue/ORDER.md', 'docs/adr/why.md']) assert.equal(levels(f), 0);
  for (const f of [
    'unknown',
    'package-lock.json',
    'AGENTS.md',
    '.github/workflows/check.yml',
    'tests/runner.js',
    'docs/contract/README.md',
    'docs/engine/contract.md',
    'queue/tool.js',
    ...critical
  ]) {
    assert.equal(levels(f, 'README.md'), 3, f);
    assert.equal(levels('queue/ORDER.md', f), 3, f);
  }
  assert.equal(levels(), 3);
  assert.equal(plan('no-such-test-ref-for-selector').level, 3);
  assert.equal(plan('HEAD', true).level, 3);
});
test('mapped changes include their dependencies and may only escalate', () => {
  assert.equal(levels(small), 1);
  assert.equal(levels(feature, small), 2);
  assert.equal(choose([{ file: feature, status: 'D' }]).level, 3);
  const mixed = policy.tasks(choose([change(small), change(feature)]));
  for (const f of [small, feature]) {
    const check = JSON.stringify(mixed);
    for (const t of policy.tasks(choose([change(f)]))) {
      for (const arg of t.args) assert.ok(check.includes(arg), arg);
      if (t.only) assert.ok(mixed.some((v) => v.only === t.only));
    }
  }
});
test('input changes, test selection and environment invalidate a receipt', () => {
  const files = ['.github/testing/run.cjs'];
  const get = (t, e) => key(t, [...files], e);
  const hash = get('one', 'a');
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.notEqual(hash, get('two', 'a'));
  assert.notEqual(hash, get('one', 'b'));
  files.push('.github/testing/policy.cjs');
  assert.notEqual(hash, get('one', 'a'));
  assert.throws(
    () => execute({ name: 'expected failure', args: ['node', '-e', 'process.exit(7)'] }, false, false),
    /failed/
  );
});
test('real git diff includes committed, staged, unstaged and untracked work', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'selection-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  const write = (f, s) => {
    fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true });
    fs.writeFileSync(path.join(cwd, f), s);
  };
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'ci@example.invalid');
  for (const f of ['run.cjs', 'policy.cjs'])
    write('.github/testing/' + f, fs.readFileSync(path.join(__dirname, f)));
  for (const f of ['README.md', small, feature]) write(f, 'a');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('tag', 'baseline');
  const run = (level) =>
    assert.match(
      execFileSync(process.execPath, ['.github/testing/run.cjs', 'baseline', '--plan'], {
        cwd,
        encoding: 'utf8'
      }),
      new RegExp('^Level ' + level + ' ')
    );
  write('README.md', 'b');
  git('commit', '-qam', 'docs');
  run(0);
  write(small, 'b');
  git('add', small);
  run(1);
  write(feature, 'b');
  run(2);
  write('new-path', 'c');
  run(3);
});

test('a failed fresh run invalidates its previous receipt', (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'receipt-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd });
  const dir = path.join(cwd, '.github', 'testing');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['run.cjs', 'policy.cjs']) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  const task = {
    name: 'receipt check',
    args: ['node', '-e', 'if (require("fs").existsSync(".git/broken"))process.exit(1)'],
    cache: true
  };
  const go = (fresh) =>
    execFileSync(
      process.execPath,
      ['-e', "require('./.github/testing/run.cjs').execute(" + JSON.stringify(task) + ',true,' + fresh + ')'],
      { cwd, encoding: 'utf8', stdio: 'pipe' }
    );
  assert.match(go(false), /PASS/);
  assert.match(go(false), /REUSED/);
  fs.writeFileSync(path.join(cwd, 'change.js'), 'x');
  assert.match(go(false), /PASS/);
  fs.writeFileSync(path.join(cwd, '.git', 'broken'), 'x');
  assert.throws(() => go(true));
  assert.throws(() => go(false));
});
const small = 'scripts/builder/progress.cjs',
  feature = 'static/css/piraiders-game-day.css';
test('checks follow the affected area and mixed changes only add coverage', () => {
  const names = (...files) => policy.tasks(choose(files.map(change))).map(t => t.name);
  const args = (...files) => policy.tasks(choose(files.map(change))).flatMap(t => t.args);
  const updateTest = 'tests/engine-update-look.test.cjs';
  const guide = '.claude/skills/builders/SKILL.md';
  assert.deepEqual(names('README.md'), ['archive']);
  assert.deepEqual(names('queue/ORDER.md'), ['archive', 'queue']);
  assert.ok(args(guide).includes('tests/builder.test.cjs'));
  assert.ok(args(guide, 'AGENTS.md', 'tests/builder.test.cjs', 'queue/ORDER.md').includes('scripts/builder/docs-size.cjs'));
  assert.ok(args(small).includes('tests/builder-progress.test.cjs'));
  assert.ok(!args(feature).includes('tests/builder.test.cjs'));
  assert.ok(!names(feature).includes('syntax and pins'));
  assert.ok(names(feature).includes('browser'));
  assert.deepEqual(names(updateTest), ['archive', 'focused Engine tests']);
  assert.ok(args(updateTest).includes(updateTest));
  assert.equal(levels(updateTest), 1);
  assert.ok(args('queue/ORDER.md', updateTest, feature).includes(updateTest));
  assert.ok(names('queue/ORDER.md', updateTest, feature).includes('queue'));
  assert.equal(choose([{file: updateTest, status: 'D'}]).level, 3);
  for (const file of [...critical, 'vendor/courier/PIN.json', 'scripts/lib/engine-update-look.cjs',
    'scripts/builder/wait-checks.cjs', '.github/workflows/review.yml', '.github/testing/policy.cjs',
    'docs/agent/LOCKING_PROTOCOL.md', 'package-lock.json', 'unmapped']) {
    assert.equal(levels(file, updateTest), 3, file);
    assert.equal(levels(guide, file), 3, file);
  }
});
const critical = [
  'server.js',
  'scripts/builder/claims.mjs',
  'scripts/lib/game-day-manager.cjs',
  'static/js/spx_gc.js',
  'native/windows/NdiProbe.cs'
];

test('update regression edits select exact suites, with the same list on Windows', () => {
  const fixtures = fs.readdirSync(path.resolve(__dirname, '../../tests'))
    .filter(f => /^(engine-update-|windows-update-|release-|publish-release-decide)/.test(f) && f.endsWith('.test.cjs'))
    .map(f => 'tests/' + f);
  assert.ok(fixtures.length >= 14);
  for (const file of fixtures) {
    const p = choose([change(file)]);
    assert.equal(p.level, 1, file);
    assert.deepEqual(p.groups, ['update']);
    assert.deepEqual(policy.tasks(p).flatMap(t => t.args).filter(f => f.endsWith('.test.cjs')), [file]);
    assert.deepEqual(policy.updateTests(p.files), [file]);
    assert.equal(choose([{ file, status: 'D' }]).level, 3);
    assert.equal(levels(file, 'scripts/lib/release-upload.cjs'), 3);
  }
  const both = [fixtures[0], fixtures.at(-1)];
  const mixed = choose([...both, feature, 'queue/ORDER.md'].map(change));
  assert.equal(mixed.level, 2);
  assert.deepEqual(policy.updateTests(mixed.files), both);
  assert.deepEqual(policy.tasks(mixed).flatMap(t => t.args).filter(f => both.includes(f)), both);
  assert.equal(levels('tests/engine-update-unknown.test.cjs'), 3);
});

test('quick updater feedback maps code only during development', () => {
  const code = ['scripts/lib/engine-update-timing.cjs', 'scripts/lib/release-privacy.cjs',
    'scripts/release-upload.cjs', 'scripts/smoke-windows-update.cjs'];
  for (const file of code) {
    assert.equal(levels(file), 3);
    assert.deepEqual(policy.updateTests([file]), []);
  }
  assert.deepEqual(policy.updateTests([...code, 'tests/engine-update-timing.test.cjs'], true),
    ['tests/engine-update-timing.test.cjs', 'tests/release-upload.test.cjs', 'tests/windows-update-proof.test.cjs']);
  assert.deepEqual(policy.updateTests(['tests/unknown.test.cjs', 'bad', 'scripts/lib/engine-update-bad.cjs'], true), []);
});

test('quick feedback also finds paired tests for ordinary Engine modules', () => {
  const files = ['scripts/lib/game-day-manager.cjs', 'tests/game-day-manager.test.cjs',
    'scripts/lib/engine-update-check.cjs', 'scripts/lib/not-mapped.cjs', 'README.md'];
  assert.deepEqual(policy.focusTests(files), ['tests/engine-update-check.test.cjs', 'tests/game-day-manager.test.cjs']);
  assert.deepEqual(policy.focusTests(['unknown', '../tests/game-day-manager.test.cjs']), []);
});

test('local output preserves TAP counts and the first failure without flooding the caller', () => {
  const { summary } = require('./run.cjs');
  const log = 'ok 1 - ' + 'x'.repeat(50000) + '\nnot ok 2 - broken timing\n  error: bad\n' +
    '# tests 5\n# pass 1\n# fail 1\n# cancelled 0\n# skipped 3\n# todo 0\n';
  assert.match(summary(log, false), /pass 1.*fail 1.*skipped 3/);
  assert.match(summary(log, true), /broken timing/);
  assert.ok(summary(log, true).length < 1400);
  assert.match(summary('compiler failed', true), /compiler failed/);
});

test('the Windows command selects the Linux updates and refuses a source change', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'update-review-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const run = (cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: 'pipe',
    env: { ...process.env, GITHUB_ACTIONS: 'true' } });
  const dir = path.join(cwd, '.github', 'testing');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['run.cjs', 'policy.cjs']) fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  fs.mkdirSync(path.join(cwd, 'tests'));
  run('git', ['init', '-q']);
  run('git', ['add', '.']);
  run('git', ['-c', 'user.name=Test', '-c', 'user.email=ci@example.invalid', 'commit', '-qm', 'base']);
  const check = mode => run(process.execPath, ['.github/testing/run.cjs', 'HEAD', mode]);
  for (const suite of ['release-pack', 'engine-update-timing']) {
    fs.writeFileSync(path.join(cwd, 'tests', suite + '.test.cjs'), "console.log('ran " + suite + "');");
  }
  const output = check('--update-ci');
  for (const suite of ['release-pack', 'engine-update-timing']) assert.ok(output.includes('ran ' + suite));
  assert.throws(() => check('--focus'));
  fs.writeFileSync(path.join(cwd, 'server.js'), '');
  assert.throws(() => check('--update-ci'));
});
