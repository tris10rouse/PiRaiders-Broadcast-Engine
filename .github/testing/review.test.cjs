'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readVerdict } = require('../../scripts/builder/wait-checks.cjs');
const { EXPECTED_CHECKS } = require('../../scripts/lib/release-publish.cjs');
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
test('master must have the full release check set', () => {
  const checks = EXPECTED_CHECKS.map((name) => ({ ...check, name }));
  assert.equal(verdict(checks, [], 'master').green, true);
  assert.equal(verdict(checks.slice(1), [], 'master').done, false);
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
