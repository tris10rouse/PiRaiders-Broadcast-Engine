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
  const compared = api(base + '/compare/' + commit.parents[0].sha + '...' + head.sha);
  if (compared.behind_by !== 0) return no('REUSE_BEHIND');

  // The run must be this pull request's own: another one on the same commit can run another base's workflow files.
  const ref = 'refs/pull/' + number + '/merge';
  const run = listed(api(base + '/actions/runs', { head_sha: head.sha, per_page: 100 }), 'workflow_runs')
    .filter(w => w.path === REVIEW_WORKFLOW && w.event === 'pull_request' && w.head_sha === head.sha &&
      w.head_repository?.full_name === repo && w.referenced_workflows?.length && w.referenced_workflows.every(f => f.ref === ref))
    .sort((a, b) => b.run_number - a.run_number)[0];
  if (!run || run.status !== 'completed' || run.conclusion !== 'success') return no('REUSE_NOT_GREEN');
  for (const merge of new Set(run.referenced_workflows.map(f => f.sha)))
    if (api(base + '/git/commits/' + merge).tree.sha !== commit.tree.sha) return no('REUSE_WORKFLOW_DIFFERS');

  const merged = Date.parse(commit.committer.date);
  const checks = listed(api(base + '/commits/' + head.sha + '/check-runs', { per_page: 100 }), 'check_runs')
    .filter(c => c.check_suite?.id === run.check_suite_id && c.app?.slug === 'github-actions');
  for (const name of [...EXPECTED_CHECKS, 'verification']) {
    const named = checks.filter(c => c.name === name);
    if (!named.length || named.some(c => c.status !== 'completed' || c.conclusion !== 'success')) return no('REUSE_NOT_FULL');
    const ages = named.map(c => merged - Date.parse(c.completed_at));
    if (!ages.every(age => age >= 0 && age <= MAX_AGE_MS)) return no('REUSE_WRONG_TIME');
  }
  return { reused: true, code: 'REUSE_PROVEN', pull: number };
}

module.exports = { REVIEW_WORKFLOW, MAX_AGE_MS, listed, proveReuse };
