#!/usr/bin/env node
'use strict';
// ADR: docs/adr/green-checks.md
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PASS = ['success', 'skipped', 'neutral'];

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

function ghApi(apiPath, fields = {}) {
  const args = ['api', '-X', 'GET', apiPath];
  for (const k of Object.keys(fields)) args.push('-f', k + '=' + fields[k]);
  return JSON.parse(execFileSync('gh', args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString());
}

function readVerdict(repo, ref, api = ghApi, scope) {
  const base = 'repos/' + repo;
  const sha = /^[0-9a-f]{40}$/i.test(ref) ? ref : api(base + '/commits/' + ref).sha;
  const page = api(base + '/commits/' + sha + '/check-runs', { per_page: 100 });
  const checks = page.check_runs || [];
  const actions = api(base + '/actions/runs', { head_sha: sha, per_page: 100 });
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

const RENEW_FAILURES = 3;
function afterRenew(code, failures) {
  if (code === 0) return { action: 'renewed', failures: 0 };
  if (code === 3) return { action: 'lost', failures };
  return failures + 1 >= RENEW_FAILURES ? { action: 'stop', failures: failures + 1 } : { action: 'retry', failures: failures + 1 };
}

const sleep = ms => new Promise(res => setTimeout(res, ms));

function scopeFor(sha, masterSha) {
  if (sha === 'master') return 'master';
  let head = null;
  try { head = masterSha(); } catch (e) { head = null; }
  return head && head === sha ? 'master' : 'review';
}

function renewalDue(args, elapsedMs) {
  return !args.includes('--read-only') && elapsedMs > 10 * 60000;
}

function reader(repo, sha, api) {
  const scope = scopeFor(sha, () => api('repos/' + repo + '/commits/master').sha);
  return () => readVerdict(repo, sha, api, scope);
}

async function main() {
  const a = process.argv.slice(2), get = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const cwd = path.resolve(__dirname, '..', '..');
  const sha = a[0];
  if (!sha || /^--/.test(sha)) { console.error('usage: wait-checks.cjs <sha> [--repo owner/name] [--timeout-min 75] [--once] [--read-only]'); process.exit(2); }
  const repo = get('--repo') || repoSlug(cwd, get('--remote') || 'origin');
  const read = reader(repo, sha, ghApi);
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
    if (renewalDue(a, Date.now() - lastRenew)) {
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

module.exports = { summarize, readVerdict, repoSlug, renewTool, afterRenew, renewalDue, scopeFor, reader, RENEW_FAILURES };
if (require.main === module) main();
