'use strict';
// Q-113 (part 3a of Q-105): the publish decision, the newest 5 kept and the
// version name. Stand-in GitHub answers; nothing is read from or written to
// GitHub. The workflow that acts on them is Q-115.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const publish = require('../scripts/lib/release-publish.cjs');
const cli = require('../scripts/release-publish.cjs');
const { pullAnswers, HEAD } = require('./fixtures/reuse-answers.cjs');
const { validManifest } = require('../scripts/lib/release-parts.cjs');

const ROOT = path.resolve(__dirname, '..');
const REPO = 'owner/engine';
const SHA = 'b'.repeat(40);
const suiteOf = file => 100 + publish.EXPECTED_WORKFLOWS.indexOf(file);
const GATES = ['reuse', 'verification'];
function green() {
  return {
    event: { name: 'push', branch: 'master', repository: REPO, sha: SHA },
    repository: REPO, masterHead: SHA, buildCount: 912, agreed: true, releases: [],
    workflowRuns: publish.EXPECTED_WORKFLOWS.map((file, i) => ({ path: file, event: 'push', head_branch: 'master', head_sha: SHA, status: 'completed',
      conclusion: 'success', check_suite_id: suiteOf(file), run_number: 50 + i, run_attempt: 1 })),
    checkRuns: [...GATES, ...publish.EXPECTED_CHECKS].map(name => ({ name, status: 'completed', conclusion: 'success',
      started_at: '2026-12-04T10:00:00Z', check_suite: { id: suiteOf(publish.EXPECTED_WORKFLOWS[0]) } }))
  };
}
// The same push when master skipped the full checks for its pull request's.
function reusing() {
  const g = green();
  g.checkRuns = [...g.checkRuns.filter(c => GATES.includes(c.name)),
    ...publish.SKIPPED_CHECKS.map(name => ({ ...g.checkRuns[0], name, conclusion: 'skipped' }))];
  return g;
}
const code = inputs => publish.publishDecision(inputs).code;
const withCheck = (name, change) => { const g = green(); Object.assign(g.checkRuns.find(c => c.name === name), change); return g; };
const own = (count, extra = {}) => ({ tag_name: 'engine-1.4.1-build.' + count, draft: false, prerelease: false, ...extra });

test('every check green on master\'s head: publish', () => {
  assert.deepEqual(publish.publishDecision(green()), { publish: true, code: 'PUBLISH_GO' });
});

test('one red check publishes nothing', () => {
  assert.equal(code(withCheck('ndi-software-proof / actual-ndi-sdk-receiver', { conclusion: 'failure' })), 'PUBLISH_CHECK_FAILED');
});

test('a cancelled, skipped or timed-out check publishes nothing', () => {
  for (const conclusion of ['cancelled', 'skipped', 'timed_out', 'neutral', 'action_required', null]) {
    assert.equal(code(withCheck('ci / exchange-schema-oracle', { conclusion })), 'PUBLISH_CHECK_FAILED', String(conclusion));
  }
});

test('a workflow that failed without any check run publishes nothing', () => {
  const g = green();
  g.workflowRuns.push({ path: '.github/workflows/new.yml', event: 'push', head_branch: 'master', head_sha: SHA, status: 'completed', conclusion: 'startup_failure', check_suite_id: 999, run_number: 1 });
  assert.equal(code(g), 'PUBLISH_CHECK_FAILED');
});

test('a check still running waits', () => {
  assert.equal(code(withCheck('caspar-console-proof / actual-private-console', { status: 'in_progress', conclusion: null })), 'PUBLISH_CHECK_RUNNING');
  const g = green();
  g.workflowRuns[0].status = 'queued'; g.workflowRuns[0].conclusion = null;
  assert.equal(code(g), 'PUBLISH_CHECK_RUNNING');
});

test('a missing check or a missing workflow publishes nothing', () => {
  for (const name of [...GATES, ...publish.EXPECTED_CHECKS]) {
    const missing = green();
    missing.checkRuns = missing.checkRuns.filter(c => c.name !== name);
    assert.equal(code(missing), 'PUBLISH_CHECK_MISSING', name);
  }
  const w = green();
  w.workflowRuns = [];
  assert.equal(code(w), 'PUBLISH_CHECK_MISSING');
  // A workflow run for a pull request or for another commit is not this push's run.
  const pr = green();
  pr.workflowRuns[0].event = 'pull_request';
  assert.equal(code(pr), 'PUBLISH_CHECK_MISSING');
  const other = green();
  other.workflowRuns[0].head_sha = 'c'.repeat(40);
  assert.equal(code(other), 'PUBLISH_CHECK_MISSING');
  const none = green();
  none.checkRuns = []; none.workflowRuns = [];
  assert.equal(code(none), 'PUBLISH_CHECK_MISSING');
});

test('only the newest run of a check or a workflow counts (a rerun that passed)', () => {
  const g = green();
  g.checkRuns.push({ name: 'ndi-software-proof / actual-ndi-sdk-receiver', status: 'completed', conclusion: 'failure', started_at: '2026-12-04T09:00:00Z', check_suite: { id: 100 } });
  assert.equal(code(g), 'PUBLISH_GO');
  g.checkRuns.push({ name: 'ndi-software-proof / actual-ndi-sdk-receiver', status: 'completed', conclusion: 'failure', started_at: '2026-12-04T11:00:00Z', check_suite: { id: 100 } });
  assert.equal(code(g), 'PUBLISH_CHECK_FAILED');
  const w = green();
  w.workflowRuns.push({ ...w.workflowRuns[0], run_attempt: 2, status: 'in_progress', conclusion: null });
  assert.equal(code(w), 'PUBLISH_CHECK_RUNNING');
});

test('a branch or a pull request at master\'s exact commit is not the master push', () => {
  // A feature branch pushed at the same commit: its runs never stand in for master's.
  const g = green();
  g.workflowRuns = g.workflowRuns.map(w => w.path.endsWith('master-checks.yml') ? { ...w, head_branch: 'feature/x' } : w);
  assert.equal(code(g), 'PUBLISH_CHECK_MISSING');
  // A pull request's suite on the same commit: its check runs do not count, red or green.
  const pr = green();
  pr.workflowRuns.push({ path: '.github/workflows/ci.yml', event: 'pull_request', head_branch: 'feature/x', head_sha: SHA, status: 'completed', conclusion: 'failure', check_suite_id: 555, run_number: 99 });
  pr.checkRuns.push({ name: 'ci / static-contracts (windows-latest)', status: 'completed', conclusion: 'failure', started_at: '2026-12-04T13:00:00Z', check_suite: { id: 555 } });
  assert.equal(code(pr), 'PUBLISH_GO');
});

test('a queued rerun with no start time is the newest run of its check', () => {
  const g = green();
  g.checkRuns.push({ name: 'ndi-software-proof / actual-ndi-sdk-receiver', status: 'queued', conclusion: null, started_at: null, check_suite: { id: 100 } });
  assert.equal(code(g), 'PUBLISH_CHECK_RUNNING');
});

test('the publishing workflow\'s own runs and check runs are not checks of the build', () => {
  const g = green();
  g.workflowRuns.push({ path: publish.PUBLISH_WORKFLOW, event: 'workflow_run', head_sha: SHA, status: 'in_progress', conclusion: null, check_suite_id: 777, run_number: 3 });
  g.checkRuns.push({ name: 'publish', status: 'in_progress', conclusion: null, started_at: '2026-12-04T12:00:00Z', check_suite: { id: 777 } });
  assert.equal(code(g), 'PUBLISH_GO');
  // A check run of any other suite still counts.
  g.checkRuns.push({ name: 'other', status: 'in_progress', conclusion: null, started_at: '2026-12-04T12:00:00Z', check_suite: { id: 778 } });
  assert.equal(code(g), 'PUBLISH_CHECK_RUNNING');
});

test('Q-115: a run path with an @refs suffix is still that workflow (its own runs left out, expected ones found)', () => {
  const g = green();
  g.workflowRuns.push({ path: publish.PUBLISH_WORKFLOW + '@refs/heads/master', event: 'push', head_branch: 'master', head_sha: SHA,
    status: 'completed', conclusion: 'failure', check_suite_id: 777, run_number: 4 });
  g.checkRuns.push({ name: 'write', status: 'completed', conclusion: 'failure', started_at: '2026-12-04T12:00:00Z', check_suite: { id: 777 } });
  assert.equal(code(g), 'PUBLISH_GO');
  const suffixed = green();
  suffixed.workflowRuns = suffixed.workflowRuns.map(w => ({ ...w, path: w.path + '@refs/heads/master' }));
  assert.equal(code(suffixed), 'PUBLISH_GO');
  assert.equal(publish.workflowPath('.github/workflows/ci.yml@refs/pull/3/merge'), '.github/workflows/ci.yml');
});

test('Q-115: the last look before going live (master moved, or a newer build already live)', () => {
  const live = change => publish.liveDecision({ sha: SHA, masterHead: SHA, releases: [], buildCount: 912, ...change }).code;
  assert.equal(live({}), 'PUBLISH_GO');
  // Its own draft (and any other draft) is not published.
  assert.equal(live({ releases: [own(912, { draft: true }), own(913, { draft: true }), own(911)] }), 'PUBLISH_GO');
  assert.equal(live({ masterHead: 'd'.repeat(40) }), 'PUBLISH_NOT_HEAD');
  assert.equal(live({ releases: [own(913)] }), 'PUBLISH_NEWER_EXISTS');
  assert.equal(live({ releases: [own(912)] }), 'PUBLISH_ALREADY');
  assert.equal(live({ releases: null }), 'PUBLISH_INPUT_INVALID');
  assert.equal(live({ sha: 'nope', masterHead: 'nope' }), 'PUBLISH_INPUT_INVALID');
});

test('only a push to master on this repository: never a fork\'s master, a branch or a pull request', () => {
  for (const change of [{ repository: 'someone/engine' }, { branch: 'feature/x' }, { name: 'pull_request' }, { name: 'workflow_dispatch' }]) {
    const g = green();
    Object.assign(g.event, change);
    assert.equal(code(g), 'PUBLISH_NOT_MASTER_PUSH', JSON.stringify(change));
  }
});

test('only master\'s current head: an older commit finishing late publishes nothing', () => {
  const g = green();
  g.masterHead = 'd'.repeat(40);
  assert.equal(code(g), 'PUBLISH_NOT_HEAD');
  const upper = green();
  upper.event.sha = upper.masterHead = 'B'.repeat(40);
  assert.equal(code(upper), 'PUBLISH_NOT_HEAD');
});

test('never twice for one commit, and never once a newer build is published', () => {
  const g = green();
  g.releases = [own(910), own(912)];
  assert.equal(code(g), 'PUBLISH_ALREADY');
  g.releases = [own(913, { draft: true })];
  assert.equal(code(g), 'PUBLISH_NEWER_EXISTS');
  // Releases this job did not make are not builds.
  g.releases = [{ tag_name: 'v9.9.9', draft: false }, { tag_name: 'engine-1.4.1-build.9999-x' }, own(911)];
  assert.equal(code(g), 'PUBLISH_GO');
});

test('nothing is published until format 1 is agreed in RELEASE_PARTS.md', () => {
  const g = green();
  g.agreed = false;
  assert.equal(code(g), 'PUBLISH_FORMAT_NOT_AGREED');
  assert.equal(publish.formatAgreed('**Status: format 1 is proposed, not agreed.**'), false);
  assert.equal(publish.formatAgreed('# x\n\n**Status: format 1 is agreed** (both sides).'), true);
  assert.equal(publish.formatAgreed(fs.readFileSync(path.join(ROOT, 'docs/design/RELEASE_PARTS.md'), 'utf8')), true);
});

test('broken inputs are refused, never a go', () => {
  assert.equal(code(undefined), 'PUBLISH_INPUT_INVALID');
  for (const key of ['checkRuns', 'workflowRuns', 'releases']) {
    const g = green(); g[key] = null;
    assert.equal(code(g), 'PUBLISH_INPUT_INVALID', key);
  }
  const g = green(); g.buildCount = 0;
  assert.equal(code(g), 'PUBLISH_INPUT_INVALID');
});

test('the newest 5 of this job\'s releases are kept; never another\'s', () => {
  const releases = [own(901), own(907), { tag_name: 'v1.0.0', draft: false }, own(903), own(906), own(902), own(905), own(904),
    { tag_name: 'engine-notes' }];
  assert.deepEqual(publish.releasesToRemove(releases), ['engine-1.4.1-build.902', 'engine-1.4.1-build.901']);
  assert.deepEqual(publish.releasesToRemove(releases.slice(0, 3)), []);
  // A draft newer than every published one is a publish under way: kept. An older draft is a leftover: removed.
  const drafts = [own(910, { draft: true }), own(909), own(908, { draft: true })];
  assert.deepEqual(publish.releasesToRemove(drafts), ['engine-1.4.1-build.908']);
  assert.throws(() => publish.releasesToRemove(null), /PUBLISH_INPUT_INVALID/);
});

test('the version is the package version and the count of master commits, accepted by the manifest', () => {
  const version = publish.releaseVersion('1.4.1', 912);
  assert.equal(version, '1.4.1-build.912');
  assert.equal(publish.releaseTag(version), 'engine-1.4.1-build.912');
  assert.equal(publish.ownBuild({ tag_name: publish.releaseTag(version) }), 912);
  const manifest = { format: 'piraiders-engine-release', formatVersion: 1, version, commit: SHA,
    build: { name: 'PiRaiders-Development-win-x64.zip', bytes: 10, sha256: 'e'.repeat(64) }, partBytesMax: 40000000,
    parts: [{ name: 'PiRaiders-' + version + '-win-x64.zip.001', bytes: 10, sha256: 'e'.repeat(64) }] };
  assert.ok(validManifest(manifest));
  for (const [v, n] of [['1.4', 1], ['1.4.1-rc', 1], ['1.4.1', 0], ['1.4.1', 1.5], ['1.4.1', -3], [141, 1]]) {
    assert.throws(() => publish.releaseVersion(v, n), /PUBLISH_(VERSION|COUNT)_INVALID/, String(v) + ' ' + n);
  }
});

// The workflows that run on master pushes, read from .github/workflows/ (no YAML library: the `on:` block's
// `push:` entry and its `branches:` line, as every workflow here writes them; a Windows checkout has CRLF).
function masterPushWorkflows() {
  const dir = path.join(ROOT, '.github/workflows');
  return fs.readdirSync(dir).filter(f => /\.ya?ml$/.test(f)).map(f => ({ f, text: fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n') }))
    .filter(({ text }) => {
      const on = /^on:\n((?:[ \t]+.*\n|\n)*)/m.exec(text);
      const push = on && /^ {2}push:\n((?: {4,}.*\n)*)/m.exec(on[1]);
      if (!push) return false;
      const branches = /^ {4}branches: \[(.*)\]$/m.exec(push[1]);
      return !branches || /(^|[\s,'"])master(['",\s]|$)/.test(branches[1]);
    });
}

test('the expected workflows are exactly those that run on every master push, with no path filter', () => {
  const found = masterPushWorkflows();
  assert.deepEqual(found.map(({ f }) => '.github/workflows/' + f).filter(f => f !== publish.PUBLISH_WORKFLOW).sort(),
    [...publish.EXPECTED_WORKFLOWS].sort());
  for (const { f, text } of found) {
    const push = /^ {2}push:\n((?: {4,}.*\n)*)/m.exec(text)[1];
    assert.doesNotMatch(push, /paths(-ignore)?:/, f + ' runs on only some master pushes');
  }
});

test('each expected check is a job master and a pull request both run through the same called workflow', () => {
  const read = file => fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8').replace(/\r\n/g, '\n');
  const called = file => [...read(file).matchAll(/^ {2}([\w-]+):\n(?: {4}.*\n)*? {4}uses: \.\/\.github\/workflows\/([\w-]+\.yml)$/gm)].map(m => [m[1], m[2]]);
  const master = called('master-checks.yml'), review = new Map(called('review.yml'));
  assert.deepEqual(master.map(([id]) => id).sort(), [...publish.SKIPPED_CHECKS].sort());
  const made = [];
  for (const [id, file] of master) {
    assert.equal(review.get(id), file);
    const jobs = read(file).split('\njobs:\n')[1].split(/^(?= {2}[\w-]+:$)/m).filter(Boolean);
    for (const body of jobs) {
      const name = id + ' / ' + /^ {2}([\w-]+):/.exec(body)[1], os = / os: \[(.*)\]/.exec(body);
      made.push(...(os ? os[1].split(', ').map(o => name + ' (' + o + ')') : [name]));
    }
  }
  assert.deepEqual(made.sort(), [...publish.EXPECTED_CHECKS].sort());
});

test('skipped full checks publish only with the reuse proven, and only when all of them were skipped', () => {
  assert.equal(code(reusing()), 'PUBLISH_REUSE_UNPROVEN');
  for (const reused of ['true', 1, false]) assert.equal(code({ ...reusing(), reused }), 'PUBLISH_REUSE_UNPROVEN');
  assert.equal(code({ ...reusing(), reused: true }), 'PUBLISH_GO');
  for (const name of [...GATES, ...publish.SKIPPED_CHECKS]) {
    const g = reusing();
    g.checkRuns = g.checkRuns.filter(c => c.name !== name);
    assert.equal(code({ ...g, reused: true }), 'PUBLISH_CHECK_MISSING', name);
  }
  for (const conclusion of ['failure', 'cancelled', 'skipped']) {
    const g = reusing();
    g.checkRuns.find(c => c.name === 'verification').conclusion = conclusion;
    assert.equal(code({ ...g, reused: true }), 'PUBLISH_CHECK_FAILED', conclusion);
  }
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    const g = reusing();
    g.checkRuns.find(c => c.name === 'ci').conclusion = conclusion;
    assert.equal(code({ ...g, reused: true }), 'PUBLISH_CHECK_FAILED', conclusion);
  }
  // A rerun that ran everything after a first attempt skipped it.
  const both = green();
  both.checkRuns.push(...reusing().checkRuns.filter(c => c.conclusion === 'skipped'));
  assert.equal(code(both), 'PUBLISH_GO');
  // A proven reuse never stands in for full checks that ran and are missing one.
  const missing = green();
  missing.checkRuns.pop();
  assert.equal(code({ ...missing, reused: true }), 'PUBLISH_CHECK_MISSING');
});

// The command, with a stand-in for `gh api` and the commit count.
function stubApi(inputs) {
  return (apiPath, fields = {}) => {
    if (apiPath === 'repos/' + REPO + '/commits/master') return { sha: inputs.masterHead };
    if (apiPath === 'repos/' + REPO + '/commits/' + SHA + '/check-runs') return { total_count: inputs.checkRuns.length, check_runs: inputs.checkRuns };
    if (apiPath === 'repos/' + REPO + '/actions/runs' && fields.head_sha === SHA) return { total_count: inputs.workflowRuns.length, workflow_runs: inputs.workflowRuns };
    if (apiPath === 'repos/' + REPO + '/releases') return inputs.releases;
    if (inputs.pull && inputs.pull[apiPath.slice(('repos/' + REPO).length)]) return inputs.pull[apiPath.slice(('repos/' + REPO).length)];
    if (apiPath === 'repos/' + REPO + '/actions/runs' && inputs.pull) return inputs.pull.runs;
    if (apiPath.startsWith('repos/' + REPO + '/git/matching-refs/tags/')) return (inputs.tags || []).map(t => ({ ref: 'refs/tags/' + t }));
    throw Error('unexpected ' + apiPath);
  };
}
// A stand-in for git: a full clone whose commit SHA holds this package.json version and an agreed RELEASE_PARTS.md;
// the working tree is never read.
const PKG = '9.8.7';
function gitAt({ shallow = false, files = {} } = {}) {
  const at = { 'package.json': JSON.stringify({ version: PKG }), 'docs/design/RELEASE_PARTS.md': '**Status: format 1 is agreed** x', ...files };
  return args => {
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') return shallow ? 'true\n' : 'false\n';
    if (args[0] === 'rev-list' && args[args.length - 1] === SHA) return '912\n';
    if (args[0] === 'show' && args[1].startsWith(SHA + ':')) return at[args[1].slice(41)];
    throw Error('unexpected git ' + args.join(' '));
  };
}
const ARGS = ['decide', '--sha', SHA, '--event', 'push', '--branch', 'master', '--head-repo', REPO, '--repo', REPO];

test('the command answers the decision with the version and tag, read at the commit, and writes nothing', () => {
  assert.deepEqual(cli.main(ARGS, { api: stubApi(green()), run: gitAt() }),
    { line: 'PUBLISH_GO version=' + PKG + '-build.912 tag=engine-' + PKG + '-build.912', exit: 0 });
  assert.deepEqual(cli.main(ARGS, { api: stubApi(withCheck('ci / exchange-schema-oracle', { conclusion: 'failure' })), run: gitAt() }),
    { line: 'PUBLISH_CHECK_FAILED', exit: 2 });
  const fork = ARGS.slice(); fork[fork.indexOf('--head-repo') + 1] = 'someone/engine';
  assert.equal(cli.main(fork, { api: stubApi(green()), run: gitAt() }).line, 'PUBLISH_NOT_MASTER_PUSH');
  // RELEASE_PARTS.md as the commit has it, not as the working tree has it.
  assert.equal(cli.main(ARGS, { api: stubApi(green()), run: gitAt({ files: { 'docs/design/RELEASE_PARTS.md': '**Status: format 1 is proposed' } }) }).line,
    'PUBLISH_FORMAT_NOT_AGREED');
});

test('decide proves a reuse itself: publishes on the proof, stops red without it', () => {
  const g = reusing();
  g.pull = pullAnswers({ repo: REPO, sha: SHA });
  assert.equal(cli.main(ARGS, { api: stubApi(g), run: gitAt() }).line, 'PUBLISH_GO version=' + PKG + '-build.912 tag=engine-' + PKG + '-build.912');
  g.pull['/git/commits/' + HEAD].tree.sha = 'f'.repeat(40);
  assert.deepEqual(cli.main(ARGS, { api: stubApi(g), run: gitAt() }), { line: 'PUBLISH_REUSE_UNPROVEN', exit: 1 });
  delete g.pull['/git/commits/' + HEAD];
  assert.throws(() => cli.main(ARGS, { api: stubApi(g), run: gitAt() }));
});

test('Q-115: a tag left with no release of it (a killed run) is said plainly, red, never a silent go or a silent skip', () => {
  const g = green();
  g.tags = ['engine-' + PKG + '-build.9120'];
  assert.equal(cli.main(ARGS, { api: stubApi(g), run: gitAt() }).exit, 0, 'a longer tag of the same prefix is another tag');
  g.tags.push('engine-' + PKG + '-build.912');
  assert.deepEqual(cli.main(ARGS, { api: stubApi(g), run: gitAt() }),
    { line: 'PUBLISH_TAG_ORPHANED tag=engine-' + PKG + '-build.912 (delete that tag, then rerun)', exit: 1 });
});

test('a shallow checkout is refused: its commit count would name a wrong version', () => {
  assert.throws(() => cli.main(ARGS, { api: stubApi(green()), run: gitAt({ shallow: true }) }), /PUBLISH_SHALLOW/);
});

test('the command refuses a list it could read only in part', () => {
  const g = green();
  const api = stubApi(g);
  const partial = (p, f) => { const a = api(p, f); return p.endsWith('/check-runs') ? { ...a, total_count: 140 } : a; };
  assert.throws(() => cli.main(ARGS, { api: partial, run: gitAt() }), /PUBLISH_INPUT_INVALID/);
  assert.throws(() => cli.main(['decide', '--sha', 'nope', '--repo', REPO], { api, run: gitAt() }), /PUBLISH_INPUT_INVALID/);
  assert.throws(() => cli.main(['publish'], {}), /PUBLISH_USAGE/);
});

test('prune names the releases to remove', () => {
  const g = green();
  g.releases = [own(1), own(2), own(3), own(4), own(5), own(6), own(7)];
  assert.deepEqual(cli.main(['prune', '--repo', REPO], { api: stubApi(g) }),
    { line: 'PUBLISH_PRUNE n=2 engine-1.4.1-build.2,engine-1.4.1-build.1', exit: 0 });
  g.releases = [own(1)];
  assert.deepEqual(cli.main(['prune', '--repo', REPO], { api: stubApi(g) }), { line: 'PUBLISH_PRUNE n=0', exit: 0 });
});
