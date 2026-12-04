#!/usr/bin/env node
'use strict';
// Q-113: whether CI publishes this master commit, and which of its own
// releases it removes. Reads GitHub with `gh api` (read only) and git; writes
// nothing. The workflow that acts on the answer is Q-115.
//   node scripts/release-publish.cjs decide --sha <sha> --event <name> --branch <name> --head-repo <owner/name> [--repo <owner/name>]
//   node scripts/release-publish.cjs prune [--keep 5] [--repo <owner/name>]
// Prints one line of fixed codes, counts and tag names; never a path.
// decide: exit 0 publish (PUBLISH_GO version=<v> tag=<tag>), 2 do not (its code), 1 failed.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const publish = require('./lib/release-publish.cjs');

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
// One page of at most 100; a longer list is refused rather than read in part.
function listed(answer, key) {
  const list = key ? answer && answer[key] : answer;
  if (!Array.isArray(list) || list.length >= 100 || (key && answer.total_count !== list.length)) throw bad();
  return list;
}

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

function commitCount(sha, cwd = ROOT) {
  return Number(execFileSync('git', ['rev-list', '--count', '--first-parent', sha], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim());
}

function decide(args, { api = ghApi, root = ROOT, count = commitCount } = {}) {
  const sha = option(args, '--sha');
  const repo = option(args, '--repo') || process.env.GITHUB_REPOSITORY;
  const inputs = readInputs({ repo, sha, api });
  const buildCount = count(sha, root);
  const agreed = publish.formatAgreed(fs.readFileSync(path.join(root, 'docs/design/RELEASE_PARTS.md'), 'utf8'));
  const event = { name: option(args, '--event'), branch: option(args, '--branch'), repository: option(args, '--head-repo'), sha };
  const result = publish.publishDecision({ ...inputs, event, buildCount, agreed });
  if (!result.publish) return { line: result.code, exit: 2 };
  const version = publish.releaseVersion(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version, buildCount);
  return { line: 'PUBLISH_GO version=' + version + ' tag=' + publish.releaseTag(version), exit: 0 };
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

module.exports = { readInputs, decide, prune, main };
