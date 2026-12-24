'use strict';
const { EXPECTED_CHECKS } = require('../../scripts/lib/release-publish.cjs');
const HEAD = 'a'.repeat(40), PARENT = 'c'.repeat(40), TREE = 'd'.repeat(40), MERGE = 'e'.repeat(40);

/** GitHub's answers, by path, for a master commit whose pull request proves it. */
function pullAnswers({ repo, sha }) {
  const suite = { id: 81 }, app = { slug: 'github-actions' };
  const names = ['select', ...EXPECTED_CHECKS, 'verification'];
  return {
    ['/git/commits/' + sha]: { sha, parents: [{ sha: PARENT }], tree: { sha: TREE }, committer: { date: '2026-12-04T10:00:00Z' } },
    ['/git/commits/' + HEAD]: { sha: HEAD, parents: [{ sha: PARENT }], tree: { sha: TREE } },
    ['/git/commits/' + MERGE]: { sha: MERGE, tree: { sha: TREE } },
    ['/commits/' + sha + '/pulls']: [{ number: 7, merged_at: '2026-12-04T10:00:00Z', merge_commit_sha: sha, base: { ref: 'master' },
      head: { sha: HEAD, ref: 'feature/x', repo: { full_name: repo } } }],
    ['/compare/' + PARENT + '...' + HEAD]: { behind_by: 0 },
    ['/commits/' + HEAD + '/check-runs']: { total_count: names.length + 1, check_runs: [
      ...names.map(name => ({ name, status: 'completed', conclusion: 'success', completed_at: '2026-12-04T09:00:00Z', check_suite: suite, app })),
      { name: 'soak-proof', status: 'completed', conclusion: 'skipped', check_suite: suite, app }] },
    runs: { total_count: 1, workflow_runs: [{ path: '.github/workflows/review.yml', event: 'pull_request', head_sha: HEAD, head_branch: 'feature/x',
      head_repository: { full_name: repo }, status: 'completed', conclusion: 'success', run_number: 5, check_suite_id: 81,
      referenced_workflows: ['ci', 'soak-proof'].map(name => ({ path: repo + '/.github/workflows/' + name + '.yml', sha: MERGE, ref: 'refs/pull/7/merge' })) }] }
  };
}
module.exports = { HEAD, PARENT, TREE, MERGE, pullAnswers };
