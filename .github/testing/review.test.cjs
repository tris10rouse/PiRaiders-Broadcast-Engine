'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readVerdict } = require('../../scripts/builder/wait-checks.cjs');
const sha = 'b'.repeat(40);
const run = {
  head_sha: sha,
  path: '.github/workflows/review.yml',
  name: 'Review checks',
  event: 'pull_request',
  check_suite_id: 81,
  status: 'completed',
  conclusion: 'success'
};
const check = {
  name: 'verification',
  head_sha: sha,
  check_suite: { id: 81 },
  app: { slug: 'github-actions' },
  status: 'completed',
  conclusion: 'success'
};
function verdict(checks, runs, scope = 'review', count = checks.length) {
  return readVerdict(
    'org/repo',
    sha,
    (url) =>
      url.endsWith('/check-runs')
        ? { check_runs: checks, total_count: count }
        : { workflow_runs: runs, total_count: runs.length },
    scope
  );
}
test('a quick green requires the successful gate from the PR workflow on this commit', () => {
  assert.equal(verdict([check], [run]).green, true);
  for (const change of [
    { name: 'other' },
    { check_suite: { id: 42 } },
    { app: { slug: 'other' } },
    { head_sha: 'x' },
    { conclusion: 'skipped' }
  ])
    assert.equal(verdict([{ ...check, ...change }], [run]).green, false);
  assert.equal(verdict([check], []).done, false);
  assert.equal(verdict([check], [run], 'review', 101).green, false);
  for (const change of [{ event: 'push' }, { status: 'queued' }, { head_sha: 'x' }, { path: 'other' }])
    assert.equal(verdict([check], [{ ...run, ...change }]).green, false);
  const red = verdict([check], [{ ...run, conclusion: 'cancelled' }]);
  assert.equal(red.done, true);
  assert.equal(red.green, false);
});
test('master is green only through the gate of its own checks workflow on this commit', () => {
  const master = { ...run, path: '.github/workflows/master-checks.yml', name: 'Master checks', event: 'push' };
  assert.equal(verdict([check], [master], 'master').green, true);
  assert.equal(verdict([check, { ...check, name: 'ci', conclusion: 'skipped' }], [master], 'master').green, true);
  assert.equal(verdict([check], [run], 'master').done, false);
  assert.equal(verdict([{ ...check, name: 'reuse' }], [master], 'master').done, false);
  const red = verdict([{ ...check, conclusion: 'failure' }], [{ ...master, conclusion: 'failure' }], 'master');
  assert.equal(red.done && !red.green, true);
});
test('the master gate accepts all passed, or all skipped for a proven match, and nothing between', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../workflows/master-checks.yml'), 'utf8').replace(/\r\n/g, '\n');
  const source = workflow.split("node <<'JS'")[1].split(/\n +JS\n/)[0];
  const ids = [...workflow.matchAll(/^    uses: .*\/([\w-]+)\.yml$/gm)].map((m) => m[1]);
  assert.equal(ids.length, 6);
  assert.equal(workflow.split("    needs: reuse\n    if: needs.reuse.outputs.reused != 'true'\n").length, 7);
  assert.ok(workflow.includes('needs: [reuse, ' + ids.join(', ') + ']'));
  assert.match(workflow, /  verification:\n    if: always\(\)\n/);
  const reuse = workflow.split('  reuse:\n')[1].split('\n  ci:')[0];
  assert.match(reuse, /      reused: \$\{\{ steps\.prove\.outputs\.reused \}\}\n/);
  assert.match(reuse, /          SHA: \$\{\{ github\.sha \}\}\n        run: node scripts\/release-publish\.cjs reuse --sha "\$SHA"$/);
  assert.equal(reuse.split(' run: ').length, 2);
  assert.doesNotMatch(reuse, /continue-on-error/);
  for (const scope of ['contents', 'actions', 'checks', 'pull-requests']) assert.ok(reuse.includes('      ' + scope + ': read\n'));
  const gate = (reused, result, change = {}) =>
    vm.runInNewContext(source, {
      process: {
        env: {
          RESULTS: JSON.stringify({
            reuse: { result: 'success', outputs: { reused } },
            ...Object.fromEntries(ids.map((id) => [id, { result }])),
            ...change
          })
        }
      }
    });
  gate('false', 'success');
  gate('true', 'skipped');
  for (const [reused, result] of [['true', 'success'], ['false', 'skipped'], [undefined, 'success'], ['', 'skipped']])
    assert.throws(() => gate(reused, result));
  assert.throws(() => gate('true', 'skipped', { reuse: { result: 'failure', outputs: { reused: 'true' } } }));
  for (const id of ids)
    for (const result of ['failure', 'cancelled']) {
      assert.throws(() => gate('false', 'success', { [id]: { result } }));
      assert.throws(() => gate('true', 'skipped', { [id]: { result } }));
    }
});
test('the workflow gate rejects missing outputs, cancellations and unexpected skips', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../workflows/review.yml'), 'utf8');
  const source = workflow.split("node <<'JS'")[1].split(/\n +JS\n/)[0];
  const verify = (results) =>
    vm.runInNewContext(source, {
      process: {
        env: { RESULTS: JSON.stringify(results) },
        exit() {
          throw Error('bad plan');
        }
      }
    });
  for (const level of ['0', '1', '2', '3']) {
    const results = { select: { result: 'success', outputs: { level, soak: 'false', update: 'false' } },
      'update-test': { result: 'skipped' } };
    for (const id of [
      'ci',
      'caspar-console-proof',
      'caspar-software-proof',
      'full-app-proof',
      'ndi-software-proof',
      'prepared-event-proof',
      'soak-proof'
    ])
      results[id] = { result: level === '3' && id !== 'soak-proof' ? 'success' : 'skipped' };
    verify(results);
    delete results.select.outputs.update;
    assert.throws(() => verify(results));
    results.select.outputs.update = 'true';
    assert.throws(() => verify(results));
    if (level === '1' || level === '2') {
      results['update-test'].result = 'success';
      verify(results);
      results['update-test'].result = 'skipped';
    }
    results.select.outputs.update = 'false';
    results.select.outputs.soak = 'true';
    assert.throws(() => verify(results));
    results['soak-proof'].result = 'success';
    verify(results);
    for (const result of ['cancelled', 'failure', level === '3' ? 'skipped' : 'success'])
      assert.throws(() => verify({ ...results, ci: { result } }));
    delete results.select.outputs.level;
    assert.throws(() => verify(results));
  }
});

test('Windows reselects changed suites from the same base, without a fixed test name', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../workflows/review.yml'), 'utf8');
  const job = workflow.replace(/\r\n/g, '\n').split('  update-test:\n')[1].split('\n  ci:')[0];
  assert.match(job, /fetch-depth: 0/);
  assert.match(job, /run: node .github\/testing\/run.cjs \S+ --update-ci/);
  assert.match(job, /github.event.pull_request.base.sha/);
});
