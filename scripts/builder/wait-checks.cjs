#!/usr/bin/env node
'use strict';
/**
 * Wait until every GitHub check on one commit has finished, renewing what this checkout holds while waiting
 * (at least every 15 minutes): its row claim (claims.mjs, which reads the queue from current master) when
 * the checkout's git dir has builder-claim.json, else the old exclusive lease (lease-git.mjs).
 * Reads check runs with `gh api` (read only).
 *
 *   node scripts/builder/wait-checks.cjs <sha> [--repo owner/name] [--remote NAME] [--timeout-min 75] [--once]
 *
 * Also reads the commit's workflow runs: while any of them has not finished (queued, waiting, in progress) the
 * verdict is RUNNING however many check runs already passed, because a slow workflow may not have created its
 * jobs yet (Q-003). A workflow run that finished badly without any check run counts as a failed check.
 *
 * Prints one line per check, then a verdict line. Exit 0 every check passed (success, skipped or
 * neutral) · 1 a check failed · 2 timed out or no check appeared · 3 the claim or lease was lost (stop writing).
 * --once reads once and prints, exit 0 green, 1 red, 2 still running or none.
 */
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PASS = ['success', 'skipped', 'neutral'];

/** Check runs → { done, green, lines }. A name seen twice counts only its newest run. */
function summarize(runs) {
  const newest = {};
  for (const r of runs || []) {
    const k = r.name;
    if (!newest[k] || Date.parse(r.started_at || 0) >= Date.parse(newest[k].started_at || 0)) newest[k] = r;
  }
  const list = Object.values(newest).sort((a, b) => a.name < b.name ? -1 : 1);
  const done = list.length > 0 && list.every(r => r.status === 'completed');
  const failed = list.filter(r => r.status === 'completed' && PASS.indexOf(r.conclusion) < 0);
  return {
    count: list.length, done, green: done && failed.length === 0, failed: failed.map(r => r.name),
    lines: list.map(r => r.name + '\t' + r.status + '\t' + (r.conclusion || '') + (r.html_url ? '\t' + r.html_url : ''))
  };
}

function repoSlug(cwd, remote = 'origin') {
  const url = execFileSync('git', ['remote', 'get-url', remote], { cwd }).toString().trim();
  const m = /[/:]([^/:]+)\/([^/]+?)(?:\.git)?$/.exec(url);
  return m ? m[1] + '/' + m[2] : '';
}

/** `gh api` GET of one path with query fields → parsed JSON. */
function ghApi(apiPath, fields = {}) {
  const args = ['api', '-X', 'GET', apiPath];
  for (const k of Object.keys(fields)) args.push('-f', k + '=' + fields[k]);
  return JSON.parse(execFileSync('gh', args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString());
}

/**
 * One read of a commit (sha or branch name) → summarize()'s fields plus `pending` (workflows not finished).
 * `api(path, fields)` is injectable for tests.
 */
function readVerdict(repo, ref, api = ghApi, scope) {
  const base = 'repos/' + repo;
  const sha = /^[0-9a-f]{40}$/i.test(ref) ? ref : api(base + '/commits/' + ref).sha;
  const page = api(base + '/commits/' + sha + '/check-runs', { per_page: 100 });
  const checks = page.check_runs || [];
  const actions = api(base + '/actions/runs', { head_sha: sha, per_page: 100 });
  // A workflow started twice for the same event (a run cancelled and replaced) counts only its newest run.
  const newestRun = {};
  for (const w of actions.workflow_runs || []) {
    const k = (w.workflow_id || w.name) + '\t' + (w.event || '');
    if (!newestRun[k] || (w.run_number || 0) >= (newestRun[k].run_number || 0)) newestRun[k] = w;
  }
  const workflows = Object.values(newestRun);
  const s = summarize(checks);
  const suites = new Set(checks.map(r => r.check_suite && r.check_suite.id));
  const pending = workflows.filter(w => w.status !== 'completed').map(w => w.name).sort();
  const silentFails = workflows.filter(w => w.status === 'completed' && PASS.indexOf(w.conclusion) < 0 && !suites.has(w.check_suite_id))
    .map(w => w.name).sort();
  const failed = s.failed.concat(silentFails);
  if (scope) {
    if (page.total_count !== checks.length || actions.total_count !== actions.workflow_runs?.length)
      pending.push('incomplete GitHub results');
    const passed = checks.filter(c => c.head_sha === sha && c.app?.slug === 'github-actions' &&
      c.status === 'completed' && c.conclusion === 'success');
    if (scope === 'master') {
      for (const name of require('../lib/release-publish.cjs').EXPECTED_CHECKS)
        if (!passed.some(c => c.name === name) && !failed.length) pending.push(name);
    } else {
      const run = workflows.find(w => w.head_sha === sha && w.event === 'pull_request' &&
        w.path === '.github/workflows/review.yml');
      if (run?.status === 'completed' && run.conclusion !== 'success' && !failed.length)
        failed.push(run.name);
      if (!failed.length && (!run?.check_suite_id || run.conclusion !== 'success' ||
        !passed.some(c => c.name === 'verification' && c.check_suite?.id === run.check_suite_id)))
        pending.push('PR verification');
    }
  }
  const lines = s.lines.concat(pending.map(n => n + '\tworkflow ' + 'not finished'), silentFails.map(n => n + '\tworkflow failed without a check run'));
  const anything = s.count + failed.length > 0;
  const done = anything && pending.length === 0 && (s.count === 0 || s.done);
  return { count: s.count, done, green: done && failed.length === 0, failed, pending, lines };
}

/**
 * What to renew in this checkout: its row claim (builder-claim.json) or the exclusive lease (builder-lease.json).
 * With both files (one is stale: a claim taken over, a lease lost), the one the coordination branch still names
 * as this checkout's wins; `coordination(cwd)` → { lease, claims: { row: claim } } is injectable for tests.
 */
function renewTool(cwd, coordination = readCoordination, remote = 'origin') {
  const gd = execFileSync('git', ['rev-parse', '--git-dir'], { cwd }).toString().trim();
  const dir = path.isAbsolute(gd) ? gd : path.join(cwd, gd);
  const read = n => { try { return JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch (e) { return null; } };
  const claim = read('builder-claim.json'), lease = read('builder-lease.json');
  if (!claim) return 'lease-git.mjs';
  if (!lease) return 'claims.mjs';
  let co = null;
  try { co = coordination(cwd, remote); } catch (e) { co = null; }
  if (co && co.lease && co.lease.owner === lease.owner && co.lease.fence === lease.fence) return 'lease-git.mjs';
  return 'claims.mjs';
}

function readCoordination(cwd, remote) {
  const git = args => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git(['fetch', '-q', remote, '+refs/heads/coordination/agent-lease:refs/builder/lease-head']);
  return { lease: JSON.parse(git(['show', 'refs/builder/lease-head:agent/lease.json'])) };
}

function renew(cwd, remote) {
  const r = spawnSync(process.execPath, [path.join(__dirname, renewTool(cwd, readCoordination, remote)), 'renew', '--remote', remote], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  return r.status;
}

/**
 * After one renew: exit 0 resets the failures; exit 3 means lost (stop); any other exit is a failure that is
 * retried at the next minute without counting as renewed, and RENEW_FAILURES of them in a row stop the wait.
 */
const RENEW_FAILURES = 3;
function afterRenew(code, failures) {
  if (code === 0) return { action: 'renewed', failures: 0 };
  if (code === 3) return { action: 'lost', failures };
  return failures + 1 >= RENEW_FAILURES ? { action: 'stop', failures: failures + 1 } : { action: 'retry', failures: failures + 1 };
}

const sleep = ms => new Promise(res => setTimeout(res, ms));

async function main() {
  const a = process.argv.slice(2), get = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const cwd = path.resolve(__dirname, '..', '..');
  const sha = a[0];
  if (!sha || /^--/.test(sha)) { console.error('usage: wait-checks.cjs <sha> [--repo owner/name] [--timeout-min 75] [--once]'); process.exit(2); }
  const repo = get('--repo') || repoSlug(cwd, get('--remote') || 'origin');
  const read = () => readVerdict(repo, sha, ghApi, sha === 'master' ? 'master' : 'review');
  if (a.indexOf('--once') >= 0) {
    const s = read();
    s.lines.forEach(l => console.log(l));
    console.log(s.green ? 'GREEN ' + s.count + ' checks' : s.done ? 'RED: ' + s.failed.join(', ') : 'RUNNING (' + s.count + ' so far' + (s.pending.length ? ', ' + s.pending.length + ' workflows not finished' : '') + ')');
    process.exit(s.green ? 0 : s.done ? 1 : 2);
  }
  const deadline = Date.now() + Number(get('--timeout-min') || 75) * 60000;
  const started = Date.now();
  const remote = get('--remote') || 'origin';
  let lastRenew = Date.now(), failures = 0, previous = null, stable = false, s = null;
  while (Date.now() < deadline) {
    if (Date.now() - lastRenew > 10 * 60000) {
      const r = afterRenew(renew(cwd, remote), failures);
      failures = r.failures;
      if (r.action === 'lost') { console.log('CLAIM OR LEASE LOST: stop writing'); process.exit(3); }
      if (r.action === 'stop') { console.log('RENEW FAILED ' + failures + ' times in a row: stop writing, the claim may lapse'); process.exit(3); }
      if (r.action === 'renewed') lastRenew = Date.now();
    }
    try { s = read(); } catch (e) { s = null; }
    const signature = s?.done ? JSON.stringify(s) : null;
    if (signature && signature === previous) { stable = true; break; }
    previous = signature;
    const delay = signature || Date.now() - started < 120000 ? 10000 : 30000;
    await sleep(Math.min(delay, Math.max(0, deadline - Date.now())));
  }
  if (!stable) { console.log('TIMEOUT: ' + (s ? s.count + ' checks, not all finished' : 'no checks read')); process.exit(2); }
  s.lines.forEach(l => console.log(l));
  console.log(s.green ? 'GREEN ' + s.count + ' checks' : 'RED: ' + s.failed.join(', '));
  process.exit(s.green ? 0 : 1);
}

module.exports = { summarize, readVerdict, repoSlug, renewTool, afterRenew, RENEW_FAILURES };
if (require.main === module) main();
