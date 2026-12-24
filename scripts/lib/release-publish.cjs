'use strict';
// Q-113 (part 3a of Q-105): whether CI publishes a release for a master
// commit, which of its own releases it removes so the newest 5 are kept, and
// the version a release names. Pure: the caller reads GitHub (read only) and
// passes what it read in; nothing here writes. Every answer is one fixed code.
// Design: docs/design/RELEASE_PARTS.md › Publishing (Q-105).
const { VERSION } = require('./release-parts.cjs');

// The workflow that runs on every push to master; it must have run on the
// commit and passed. A test reads .github/workflows/ and fails when a workflow
// that runs on master pushes is added or removed without updating this list.
const EXPECTED_WORKFLOWS = Object.freeze(['.github/workflows/master-checks.yml']);
// The full check runs, named the same on master and on a pull request. Each
// must have passed on the commit, or the commit's pull request must be proven
// to have passed them with the same code (check-reuse.cjs).
const EXPECTED_CHECKS = Object.freeze([
  'caspar-console-proof / actual-private-console',
  'caspar-software-proof / actual-caspar-cef-mixer',
  'ci / browser (ubuntu-latest)',
  'ci / browser (windows-latest)',
  'ci / exchange-schema-oracle',
  'ci / static-contracts (ubuntu-latest)',
  'ci / static-contracts (windows-latest)',
  'ci / windows-package',
  'full-app-proof / actual-exchange-activation-private-ndi',
  'full-app-proof / actual-extracted-full-app-private-ndi',
  'full-app-proof / actual-full-app-private-ndi',
  'ndi-software-proof / actual-ndi-sdk-receiver',
  'prepared-event-proof / actual-prepared-private-ndi'
]);
const GATES = Object.freeze(['reuse', 'verification']);
// The check runs GitHub makes instead when master skips the full checks.
const SKIPPED_CHECKS = Object.freeze([...new Set(EXPECTED_CHECKS.map(name => name.split(' / ')[0]))]);
// The publishing workflow itself (Q-115): its own runs and check runs on the
// commit are not checks of the build.
const PUBLISH_WORKFLOW = '.github/workflows/publish-release.yml';
const KEEP = 5;
const TAG_PREFIX = 'engine-';
// This job's own releases only: engine-<major.minor.patch>-build.<count>.
const OWN_TAG = /^engine-(\d{1,6}\.\d{1,6}\.\d{1,6})-build\.([1-9]\d{0,8})$/;
const SHA = /^[0-9a-f]{40}$/;
const AGREED = /^\*\*Status: format 1 is agreed\b/m;

const CODES = Object.freeze(['PUBLISH_GO', 'PUBLISH_NOT_MASTER_PUSH', 'PUBLISH_NOT_HEAD', 'PUBLISH_FORMAT_NOT_AGREED',
  'PUBLISH_CHECK_FAILED', 'PUBLISH_CHECK_RUNNING', 'PUBLISH_CHECK_MISSING', 'PUBLISH_ALREADY', 'PUBLISH_NEWER_EXISTS',
  'PUBLISH_REUSE_UNPROVEN', 'PUBLISH_INPUT_INVALID', 'PUBLISH_SHALLOW']);

function fail(code) { return Object.assign(Error(code), { code }); }
// A workflow run's `path`, without the `@refs/...` suffix GitHub adds to some runs (Q-115: the publishing
// workflow's own runs on a workflow_run event can carry `.github/workflows/publish-release.yml@refs/heads/master`).
function workflowPath(value) { return typeof value === 'string' ? value.replace(/@refs\/.*$/, '') : value; }

// `<package.json version>-build.<count of master commits>`, e.g. 1.4.1-build.912.
function releaseVersion(packageVersion, commitCount) {
  if (typeof packageVersion !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(packageVersion)) throw fail('PUBLISH_VERSION_INVALID');
  if (!Number.isSafeInteger(commitCount) || commitCount < 1 || commitCount > 999999999) throw fail('PUBLISH_COUNT_INVALID');
  const version = packageVersion + '-build.' + commitCount;
  if (!VERSION.test(version)) throw fail('PUBLISH_VERSION_INVALID');
  return version;
}
function releaseTag(version) { return TAG_PREFIX + version; }

// A release this job made → its build count, else null (never touched).
function ownBuild(release) {
  const m = release && typeof release.tag_name === 'string' ? OWN_TAG.exec(release.tag_name) : null;
  return m ? Number(m[2]) : null;
}

// Whether RELEASE_PARTS.md says format 1 is agreed by both sides.
function formatAgreed(documentText) { return typeof documentText === 'string' && AGREED.test(documentText); }

// Newest per key: check runs by name (newest start), workflow runs by path (highest run number).
function newestBy(list, key, order) {
  const out = new Map();
  for (const item of list) {
    const k = key(item), had = out.get(k);
    if (!had || order(item) >= order(had)) out.set(k, item);
  }
  return [...out.values()];
}

/**
 * The publish decision for one commit → { publish, code }.
 * event: the finished workflow's { name, branch, repository, sha } (GitHub's workflow_run: event, head_branch,
 * head_repository.full_name, head_sha); repository: this repository; masterHead: master's current head;
 * checkRuns / workflowRuns: GitHub's lists for the commit; releases: this repository's releases;
 * buildCount: the commit's count of master commits; agreed: formatAgreed() of RELEASE_PARTS.md;
 * reused: true only when the caller itself proved the commit's pull request passed the full checks with this code.
 */
function publishDecision({ event, repository, masterHead, checkRuns, workflowRuns, releases, buildCount, agreed, reused } = {}) {
  const answer = code => Object.freeze({ publish: code === 'PUBLISH_GO', code });
  if (!event || typeof repository !== 'string' || !Array.isArray(checkRuns) || !Array.isArray(workflowRuns) ||
      !Array.isArray(releases) || !Number.isSafeInteger(buildCount) || buildCount < 1) return answer('PUBLISH_INPUT_INVALID');
  // Only a push to master on this repository: a fork's branch named master also finishes workflows here.
  if (event.name !== 'push' || event.branch !== 'master' || event.repository !== repository) return answer('PUBLISH_NOT_MASTER_PUSH');
  // Only master's current head: an older commit finishing late never becomes the newest release.
  if (typeof event.sha !== 'string' || !SHA.test(event.sha) || event.sha !== masterHead) return answer('PUBLISH_NOT_HEAD');
  if (agreed !== true) return answer('PUBLISH_FORMAT_NOT_AGREED');

  // A run of the master push: a branch pushed at the same commit, or a pull request on it, is not.
  const masterPush = w => w.event === 'push' && w.head_branch === 'master' && w.head_sha === event.sha;
  // Check runs of the publishing workflow and of any other workflow run that is not this master push are left out.
  const notOurs = new Set(workflowRuns.filter(w => w && (workflowPath(w.path) === PUBLISH_WORKFLOW || !masterPush(w))).map(w => w.check_suite_id));
  const runs = newestBy(workflowRuns.filter(w => w && workflowPath(w.path) !== PUBLISH_WORKFLOW && masterPush(w)),
    w => workflowPath(w.path), w => (w.run_number || 0) * 1000 + (w.run_attempt || 0));
  // A check run not started yet (a queued rerun) counts as the newest of its name.
  const checks = newestBy(checkRuns.filter(c => c && !(c.check_suite && notOurs.has(c.check_suite.id))),
    c => c.name, c => (c.started_at ? Date.parse(c.started_at) || 0 : Infinity));
  const finished = item => item.status === 'completed';
  // Red or cancelled anywhere (a check run, or a workflow that failed without one) publishes nothing.
  const skipped = c => c.conclusion === 'skipped' && SKIPPED_CHECKS.includes(c.name);
  if (checks.some(c => finished(c) && c.conclusion !== 'success' && !skipped(c)) || runs.some(w => finished(w) && w.conclusion !== 'success')) {
    return answer('PUBLISH_CHECK_FAILED');
  }
  if (checks.some(c => !finished(c)) || runs.some(w => !finished(w))) return answer('PUBLISH_CHECK_RUNNING');
  const paths = new Set(runs.map(w => workflowPath(w.path))), names = new Set(checks.map(c => c.name));
  if (EXPECTED_WORKFLOWS.some(p => !paths.has(p)) || GATES.some(n => !names.has(n))) return answer('PUBLISH_CHECK_MISSING');
  // A rerun can leave both kinds on one commit: full checks that passed here need no proof.
  if (EXPECTED_CHECKS.some(n => !names.has(n))) {
    if (SKIPPED_CHECKS.some(n => !names.has(n))) return answer('PUBLISH_CHECK_MISSING');
    if (reused !== true) return answer('PUBLISH_REUSE_UNPROVEN');
  }

  const built = releases.map(ownBuild).filter(n => n !== null);
  if (built.includes(buildCount)) return answer('PUBLISH_ALREADY');
  if (built.some(n => n > buildCount)) return answer('PUBLISH_NEWER_EXISTS');
  return answer('PUBLISH_GO');
}

/**
 * Q-115: the last look before a draft goes live → { publish, code }. Master must still be at the built commit, and
 * no published release of this job may carry this build's count or a larger one (a draft, its own included, is
 * not published). The tag claim (only one run can create the tag) already keeps two runs off one commit.
 */
function liveDecision({ sha, masterHead, releases, buildCount } = {}) {
  const answer = code => Object.freeze({ publish: code === 'PUBLISH_GO', code });
  if (typeof sha !== 'string' || !SHA.test(sha) || !Array.isArray(releases) || !Number.isSafeInteger(buildCount) || buildCount < 1) {
    return answer('PUBLISH_INPUT_INVALID');
  }
  if (sha !== masterHead) return answer('PUBLISH_NOT_HEAD');
  const live = releases.filter(r => r && !r.draft).map(ownBuild).filter(n => n !== null);
  if (live.includes(buildCount)) return answer('PUBLISH_ALREADY');
  if (live.some(n => n > buildCount)) return answer('PUBLISH_NEWER_EXISTS');
  return answer('PUBLISH_GO');
}

/**
 * Which of this job's own releases to remove → their tag names, oldest last. Keeps the newest `keep`
 * published ones and any draft newer than all of them (a publish still under way); removes every other one of
 * its own. A release it did not make is never named.
 */
function releasesToRemove(releases, keep = KEEP) {
  if (!Array.isArray(releases) || !Number.isSafeInteger(keep) || keep < 1) throw fail('PUBLISH_INPUT_INVALID');
  const own = releases.filter(r => ownBuild(r) !== null).sort((a, b) => ownBuild(b) - ownBuild(a));
  const kept = own.filter(r => !r.draft).slice(0, keep);
  const newestKept = kept.length ? ownBuild(kept[0]) : 0;
  return own.filter(r => !kept.includes(r) && !(r.draft && ownBuild(r) > newestKept)).map(r => r.tag_name);
}

module.exports = { EXPECTED_WORKFLOWS, EXPECTED_CHECKS, SKIPPED_CHECKS, PUBLISH_WORKFLOW, KEEP, CODES, OWN_TAG, releaseVersion, releaseTag,
  ownBuild, formatAgreed, workflowPath, publishDecision, liveDecision, releasesToRemove };
