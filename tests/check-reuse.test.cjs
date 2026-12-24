'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EXPECTED_CHECKS } = require('../scripts/lib/release-publish.cjs');
const { proveReuse } = require('../scripts/lib/check-reuse.cjs');
const cli = require('../scripts/release-publish.cjs');
const { pullAnswers, HEAD, PARENT, TREE, MERGE } = require('./fixtures/reuse-answers.cjs');

const REPO = 'owner/engine', SHA = 'b'.repeat(40);
const COMMIT = '/git/commits/' + SHA, TESTED = '/git/commits/' + HEAD, PULLS = '/commits/' + SHA + '/pulls';
const COMPARE = '/compare/' + PARENT + '...' + HEAD, CHECKS = '/commits/' + HEAD + '/check-runs';
const apiOf = answers => (apiPath, fields = {}) => {
  const rest = apiPath.slice(('repos/' + REPO).length);
  const answer = rest === '/actions/runs' && fields.head_sha === HEAD ? answers.runs : answers[rest];
  if (!answer) throw Error('unexpected ' + apiPath);
  return answer;
};
const prove = change => {
  const answers = pullAnswers({ repo: REPO, sha: SHA });
  change?.(answers);
  return proveReuse({ repo: REPO, sha: SHA, api: apiOf(answers) });
};

test('the same code, fully checked in its own pull request, is reused', () => {
  assert.deepEqual(prove(), { reused: true, code: 'REUSE_PROVEN', pull: 7 });
});

test('anything that breaks the match runs the checks', () => {
  const run = change => a => Object.assign(a.runs.workflow_runs[0], change);
  const pull = change => a => Object.assign(a[PULLS][0], change);
  const cases = [
    ['REUSE_NOT_SQUASHED', a => a[COMMIT].parents.push({ sha: TREE })],
    ['REUSE_NOT_SQUASHED', a => { a[COMMIT].sha = HEAD; }],
    ['REUSE_NO_PULL', a => { a[PULLS] = []; }],
    ['REUSE_NO_PULL', a => a[PULLS].push(a[PULLS][0])],
    ['REUSE_NO_PULL', pull({ merged_at: null })],
    ['REUSE_NO_PULL', pull({ merge_commit_sha: PARENT })],
    ['REUSE_NO_PULL', pull({ base: { ref: 'feature/y' } })],
    ['REUSE_FORK', a => { a[PULLS][0].head.repo.full_name = 'someone/engine'; }],
    ['REUSE_FORK', a => { a[PULLS][0].head.repo = null; }],
    ['REUSE_CODE_DIFFERS', a => { a[TESTED].tree.sha = 'f'.repeat(40); }],
    ['REUSE_BEHIND', a => { a[COMPARE].behind_by = 1; }],
    ['REUSE_BEHIND', a => { delete a[COMPARE].behind_by; }],
    ['REUSE_NOT_GREEN', run({ conclusion: 'failure' })],
    ['REUSE_NOT_GREEN', run({ status: 'in_progress', conclusion: null })],
    ['REUSE_NOT_GREEN', run({ event: 'push' })],
    ['REUSE_NOT_GREEN', run({ path: '.github/workflows/other.yml' })],
    ['REUSE_NOT_GREEN', run({ referenced_workflows: [] })],
    ['REUSE_NOT_GREEN', run({ referenced_workflows: undefined })],
    ['REUSE_NOT_GREEN', a => { a.runs.workflow_runs[0].referenced_workflows[1].ref = 'refs/pull/8/merge'; }],
    ['REUSE_WORKFLOW_DIFFERS', a => { a['/git/commits/' + MERGE].tree.sha = 'f'.repeat(40); }],
    ['REUSE_NOT_GREEN', run({ head_repository: { full_name: 'someone/engine' } })],
    ['REUSE_NOT_GREEN', a => { a.runs.workflow_runs.push({ ...a.runs.workflow_runs[0], run_number: 6, conclusion: 'cancelled' }); a.runs.total_count++; }],
    ['REUSE_WRONG_TIME', a => { a[CHECKS].check_runs[3].completed_at = '2026-12-03T09:59:59Z'; }],
    ['REUSE_WRONG_TIME', a => { a[CHECKS].check_runs[3].completed_at = '2026-12-04T10:00:01Z'; }],
    ['REUSE_WRONG_TIME', a => { delete a[CHECKS].check_runs[3].completed_at; }],
    ['REUSE_NOT_FULL', a => { a[CHECKS].check_runs.push({ ...a[CHECKS].check_runs[3], conclusion: 'failure' }); a[CHECKS].total_count++; }]
  ];
  for (const [expected, change] of cases) assert.deepEqual(prove(change), { reused: false, code: expected }, String(change));
});

test('each full check must have passed in that very run', () => {
  for (const name of [...EXPECTED_CHECKS, 'verification']) {
    const at = a => a[CHECKS].check_runs.find(c => c.name === name);
    for (const change of [{ conclusion: 'skipped' }, { conclusion: 'failure' }, { status: 'queued', conclusion: null }, { name: 'other' },
      { check_suite: { id: 82 } }, { app: { slug: 'someone' } }])
      assert.equal(prove(a => Object.assign(at(a), change)).code, 'REUSE_NOT_FULL', name + JSON.stringify(change));
  }
});

test('another pull request on the same commit neither proves nor blocks this one', () => {
  const other = a => ({ ...a.runs.workflow_runs[0], run_number: 9, check_suite_id: 90, conclusion: 'failure',
    referenced_workflows: [{ sha: PARENT, ref: 'refs/pull/8/merge' }] });
  assert.equal(prove(a => { a.runs.workflow_runs.push(other(a)); a.runs.total_count++; }).reused, true);
  assert.equal(prove(a => { a.runs.workflow_runs = [{ ...other(a), conclusion: 'success', check_suite_id: 81 }]; }).code, 'REUSE_NOT_GREEN');
});

test('a list GitHub cut short is refused', () => {
  assert.throws(() => prove(a => { a[PULLS] = Array(100).fill(a[PULLS][0]); }), /PUBLISH_INPUT_INVALID/);
  assert.throws(() => prove(a => { a[CHECKS].total_count = 140; }), /PUBLISH_INPUT_INVALID/);
  assert.throws(() => prove(a => { a.runs.total_count = 2; }), /PUBLISH_INPUT_INVALID/);
});

test('the command writes its answer for the workflow; an unreadable GitHub runs every check', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reuse-')), output = path.join(dir, 'output'), before = process.env.GITHUB_OUTPUT;
  const ask = api => {
    fs.writeFileSync(output, '');
    let waits = 0;
    const got = cli.main(['reuse', '--sha', SHA, '--repo', REPO], { api, wait: () => { waits++; } });
    return [got.line, got.exit, waits, fs.readFileSync(output, 'utf8')];
  };
  process.env.GITHUB_OUTPUT = output;
  try {
    const good = pullAnswers({ repo: REPO, sha: SHA });
    assert.deepEqual(ask(apiOf(good)), ['REUSE_PROVEN pull=7', 0, 0, 'reused=true\n']);
    assert.deepEqual(ask(() => { throw Error('down'); }), ['REUSE_UNREADABLE (every check runs)', 0, 3, 'reused=false\n']);
    let asked = 0;
    const late = (p, f) => p.endsWith('/pulls') && !asked++ ? [] : apiOf(good)(p, f);
    assert.deepEqual(ask(late), ['REUSE_PROVEN pull=7', 0, 1, 'reused=true\n']);
    good[TESTED].tree.sha = 'f'.repeat(40);
    assert.deepEqual(ask(apiOf(good)), ['REUSE_CODE_DIFFERS (every check runs)', 0, 0, 'reused=false\n']);
  } finally {
    if (before === undefined) delete process.env.GITHUB_OUTPUT; else process.env.GITHUB_OUTPUT = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
