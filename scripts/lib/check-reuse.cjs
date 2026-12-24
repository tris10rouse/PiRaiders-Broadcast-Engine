'use strict';
// ADR: docs/adr/reuse-pr-checks.md
const { EXPECTED_CHECKS } = require('./release-publish.cjs');

const REVIEW_WORKFLOW = '.github/workflows/review.yml';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function bad() { return Object.assign(Error('PUBLISH_INPUT_INVALID'), { code: 'PUBLISH_INPUT_INVALID' }); }

/** GitHub's whole list; one that may be cut short is refused. */
function listed(answer, key) {
  const list = key ? answer && answer[key] : answer;
  if (!Array.isArray(list) || list.length >= 100 || (key && answer.total_count !== list.length)) throw bad();
  return list;
}

/**
 * Whether a master commit is exactly the code its own pull request already passed every full check with
 * → { reused, code, pull }. Throws when GitHub can't be read; the caller must then not reuse.
 */
function proveReuse({ repo, sha, api }) {
  const no = code => ({ reused: false, code });
  const base = 'repos/' + repo;
  const commit = api(base + '/git/commits/' + sha);
  if (commit.sha !== sha || commit.parents.length !== 1) return no('REUSE_NOT_SQUASHED');

  const pulls = listed(api(base + '/commits/' + sha + '/pulls', { per_page: 100 }))
    .filter(p => p.merged_at && p.merge_commit_sha === sha && p.base.ref === 'master');
  if (pulls.length !== 1) return no('REUSE_NO_PULL');
  const { number, head } = pulls[0];
  if (!head.repo || head.repo.full_name !== repo) return no('REUSE_FORK');

  const tested = api(base + '/git/commits/' + head.sha);
  if (!commit.tree.sha || tested.tree.sha !== commit.tree.sha) return no('REUSE_CODE_DIFFERS');
  // With master's previous commit inside the branch, the workflow files GitHub used for the pull request are these too.
  const compared = api(base + '/compare/' + commit.parents[0].sha + '...' + head.sha);
  if (compared.behind_by !== 0) return no('REUSE_BEHIND');

  const run = listed(api(base + '/actions/runs', { head_sha: head.sha, per_page: 100 }), 'workflow_runs')
    .filter(w => w.path === REVIEW_WORKFLOW && w.event === 'pull_request' && w.head_sha === head.sha &&
      w.head_branch === head.ref && w.head_repository?.full_name === repo)
    .sort((a, b) => b.run_number - a.run_number)[0];
  if (!run || run.status !== 'completed' || run.conclusion !== 'success') return no('REUSE_NOT_GREEN');
  const age = Date.parse(commit.committer.date) - Date.parse(run.updated_at);
  if (!(age <= MAX_AGE_MS)) return no('REUSE_TOO_OLD');

  const checks = listed(api(base + '/commits/' + head.sha + '/check-runs', { per_page: 100 }), 'check_runs')
    .filter(c => c.check_suite?.id === run.check_suite_id && c.app?.slug === 'github-actions');
  for (const name of [...EXPECTED_CHECKS, 'verification']) {
    const named = checks.filter(c => c.name === name);
    if (!named.length || named.some(c => c.status !== 'completed' || c.conclusion !== 'success')) return no('REUSE_NOT_FULL');
  }
  return { reused: true, code: 'REUSE_PROVEN', pull: number };
}

module.exports = { REVIEW_WORKFLOW, MAX_AGE_MS, listed, proveReuse };
