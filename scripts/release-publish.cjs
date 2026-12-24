#!/usr/bin/env node
'use strict';
// Q-113: whether CI publishes this master commit, and which of its own
// releases it removes. Reads GitHub with `gh api` (read only) and git; writes
// nothing. The workflow that acts on the answer is Q-115.
//   node scripts/release-publish.cjs decide --sha <sha> --event <name> --branch <name> --head-repo <owner/name> [--repo <owner/name>]
//   node scripts/release-publish.cjs reuse --sha <sha> [--repo <owner/name>]
//   node scripts/release-publish.cjs prune [--keep 5] [--repo <owner/name>]
// Prints one line of fixed codes, counts and tag names; never a path.
// decide: exit 0 publish (PUBLISH_GO version=<v> tag=<tag>), 2 do not (its code), 1 failed (PUBLISH_TAG_ORPHANED:
// the tag is there with no release of it; delete the tag, then rerun).
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const publish = require('./lib/release-publish.cjs');
const { listed, proveReuse } = require('./lib/check-reuse.cjs');

const ROOT = path.resolve(__dirname, '..');

function option(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}
function ghApi(apiPath, fields = {}) {
  const args = ['api', '-X', 'GET', apiPath];
  for (const k of Object.keys(fields)) args.push('-f', k + '=' + fields[k]);
  return JSON.parse(execFileSync('gh', args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString());
}
function bad() { return Object.assign(Error('PUBLISH_INPUT_INVALID'), { code: 'PUBLISH_INPUT_INVALID' }); }
/** What GitHub says about one commit → publishDecision()'s inputs (api injectable for tests). */
function readInputs({ repo, sha, api = ghApi }) {
  if (typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo) || typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) throw bad();
  const base = 'repos/' + repo;
  return {
    repository: repo,
    masterHead: api(base + '/commits/master').sha,
    checkRuns: listed(api(base + '/commits/' + sha + '/check-runs', { per_page: 100 }), 'check_runs'),
    workflowRuns: listed(api(base + '/actions/runs', { head_sha: sha, per_page: 100 }), 'workflow_runs'),
    releases: listed(api(base + '/releases', { per_page: 100 }))
  };
}

function git(args, cwd = ROOT) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }).toString();
}

// Everything the decision reads from git is read at the commit itself, never from the working tree; a shallow
// checkout (its commit count would be wrong) is refused.
function decide(args, { api = ghApi, root = ROOT, run = git } = {}) {
  const sha = option(args, '--sha');
  const repo = option(args, '--repo') || process.env.GITHUB_REPOSITORY;
  const inputs = readInputs({ repo, sha, api });
  if (run(['rev-parse', '--is-shallow-repository'], root).trim() !== 'false') {
    throw Object.assign(Error('PUBLISH_SHALLOW'), { code: 'PUBLISH_SHALLOW' });
  }
  const buildCount = Number(run(['rev-list', '--count', '--first-parent', sha], root).trim());
  const agreed = publish.formatAgreed(run(['show', sha + ':docs/design/RELEASE_PARTS.md'], root));
  const event = { name: option(args, '--event'), branch: option(args, '--branch'), repository: option(args, '--head-repo'), sha };
  let result = publish.publishDecision({ ...inputs, event, buildCount, agreed });
  if (result.code === 'PUBLISH_REUSE_UNPROVEN') {
    if (!proveReuse({ repo, sha, api }).reused) return { line: result.code, exit: 1 };
    result = publish.publishDecision({ ...inputs, event, buildCount, agreed, reused: true });
  }
  if (!result.publish) return { line: result.code, exit: 2 };
  const version = publish.releaseVersion(JSON.parse(run(['show', sha + ':package.json'], root)).version, buildCount);
  const tag = publish.releaseTag(version);
  // Q-115: the tag already there with no release of it (a run killed between claiming the tag and its cleanup)
  // would refuse every publish of this build with PUBLISH_TAG_EXISTS; said plainly instead (red), with its fix.
  const refs = api('repos/' + repo + '/git/matching-refs/tags/' + tag);
  if (!Array.isArray(refs)) throw bad();
  if (refs.some(r => r && r.ref === 'refs/tags/' + tag)) return { line: 'PUBLISH_TAG_ORPHANED tag=' + tag + ' (delete that tag, then rerun)', exit: 1 };
  return { line: 'PUBLISH_GO version=' + version + ' tag=' + tag, exit: 0 };
}

const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// GitHub can take a moment to link a new master commit to its pull request, so an unproven answer is asked again.
function reuse(args, { api = ghApi, wait = pause } = {}) {
  const sha = option(args, '--sha');
  const repo = option(args, '--repo') || process.env.GITHUB_REPOSITORY;
  let answer;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) wait(10000);
    try { answer = proveReuse({ repo, sha, api }); } catch { answer = { reused: false, code: 'REUSE_UNREADABLE' }; }
    if (!['REUSE_NO_PULL', 'REUSE_UNREADABLE'].includes(answer.code)) break;
  }
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'reused=' + answer.reused + '\n');
  return { line: answer.code + (answer.reused ? ' pull=' + answer.pull : ' (every check runs)'), exit: 0 };
}

function prune(args, { api = ghApi } = {}) {
  const repo = option(args, '--repo') || process.env.GITHUB_REPOSITORY;
  if (typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw bad();
  const keep = option(args, '--keep') === undefined ? publish.KEEP : Number(option(args, '--keep'));
  const tags = publish.releasesToRemove(listed(api('repos/' + repo + '/releases', { per_page: 100 })), keep);
  return { line: 'PUBLISH_PRUNE n=' + tags.length + (tags.length ? ' ' + tags.join(',') : ''), exit: 0 };
}

function main(args, trusted = {}) {
  if (args[0] === 'decide') return decide(args, trusted);
  if (args[0] === 'reuse') return reuse(args, trusted);
  if (args[0] === 'prune') return prune(args, trusted);
  throw Object.assign(Error('PUBLISH_USAGE'), { code: 'PUBLISH_USAGE' });
}

if (require.main === module) {
  try {
    const { line, exit } = main(process.argv.slice(2));
    process.stdout.write(line + '\n');
    process.exitCode = exit;
  } catch (error) {
    process.stdout.write((/^PUBLISH_[A-Z_]+$/.test(error.code || '') ? error.code : 'PUBLISH_FAILED') + '\n');
    process.exitCode = 1;
  }
}

module.exports = { readInputs, decide, reuse, prune, main };
