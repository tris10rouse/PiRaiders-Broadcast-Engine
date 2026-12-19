#!/usr/bin/env node
// ADR: docs/adr/coordination.md
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  acquireLease, assertLeaseHeld, renewLease, releaseLease, leaseBusy, LeaseError, recentHeartbeat
} from '../lib/agent-lease-state.mjs';

export const LOCK_BRANCH = 'coordination/agent-lease';
export const LOCK_FILE = 'agent/lease.json';

function gitIn(cwd, env) {
  return (args, input) => execFileSync('git', args, {
    cwd, input, env: { ...process.env, ...(env || {}) }, stdio: ['pipe', 'pipe', 'pipe']
  }).toString();
}

export function readLease(cwd, remote = 'origin') {
  const git = gitIn(cwd);
  git(['fetch', '-q', remote, '+refs/heads/' + LOCK_BRANCH + ':refs/builder/lease-head']);
  const head = git(['rev-parse', 'refs/builder/lease-head']).trim();
  let lease;
  try { lease = JSON.parse(git(['show', head + ':' + LOCK_FILE])); }
  catch (e) { throw new LeaseError('CORRUPT_LEASE', 'Lease file missing or unreadable; fail closed'); }
  return { head, lease };
}

export function writeLease(cwd, remote, head, next, message) {
  return writeCoordination(cwd, remote, head, { [LOCK_FILE]: next }, message);
}

export function writeCoordination(cwd, remote, head, files, message) {
  const git = gitIn(cwd);
  const index = path.join(git(['rev-parse', '--git-dir']).trim(), 'builder-lease.index');
  const absIndex = path.isAbsolute(index) ? index : path.join(cwd, index);
  const gi = gitIn(cwd, { GIT_INDEX_FILE: absIndex });
  gi(['read-tree', head]);
  for (const [file, value] of Object.entries(files)) {
    if (value === null) { gi(['update-index', '--force-remove', file]); continue; }
    const blob = git(['hash-object', '-w', '--stdin'], JSON.stringify(value, null, 2) + '\n').trim();
    gi(['update-index', '--add', '--cacheinfo', '100644,' + blob + ',' + file]);
  }
  const tree = gi(['write-tree']).trim();
  fs.rmSync(absIndex, { force: true });
  const commit = git(['commit-tree', tree, '-p', head, '-m', message]).trim();
  try {
    git(['push', '-q', remote, commit + ':refs/heads/' + LOCK_BRANCH]);
  } catch (e) {
    throw new LeaseError('RACE_LOST', 'The coordination branch moved since it was read: another agent won; stop writing');
  }
  return commit;
}

function localFile(cwd) {
  const gd = execFileSync('git', ['rev-parse', '--git-dir'], { cwd }).toString().trim();
  return path.join(path.isAbsolute(gd) ? gd : path.join(cwd, gd), 'builder-lease.json');
}
function mine(cwd) {
  try { return JSON.parse(fs.readFileSync(localFile(cwd), 'utf8')); }
  catch (e) { throw new LeaseError('LEASE_NOT_HELD', 'This clone holds no lease (no .git/builder-lease.json)'); }
}

export function newOwner(nowMs) {
  return 'claude-' + new Date(nowMs).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z') + '-' + randomBytes(3).toString('hex');
}

export function run(cmd, opts = {}) {
  const cwd = opts.cwd || process.cwd(), remote = opts.remote || 'origin';
  const nowMs = opts.now ? Date.parse(opts.now) : Date.now();
  try {
    const { head, lease } = readLease(cwd, remote);
    if (cmd === 'status') {
      return { code: 0, out: { ...lease, busy: leaseBusy(lease, nowMs) } };
    }
    if (cmd === 'acquire') {
      const owner = newOwner(nowMs);
      const prior = lease.status === 'active' ? { task: lease.task, workBranch: lease.workBranch, owner: lease.owner } : null;
      const next = acquireLease(lease, { owner, task: opts.task || 'builder run', workBranch: opts.branch || null, nowMs });
      writeLease(cwd, remote, head, next, 'lease: acquire ' + owner + ' fence ' + next.fence);
      fs.writeFileSync(localFile(cwd), JSON.stringify({ owner, fence: next.fence }) + '\n');
      return { code: 0, out: { owner, fence: next.fence, expiresAt: next.expiresAt, resume: prior && prior.workBranch ? prior : null } };
    }
    const { owner, fence } = mine(cwd);
    if (cmd === 'assert') {
      assertLeaseHeld(lease, { owner, fence, nowMs });
      return { code: 0, out: { owner, fence, expiresAt: lease.expiresAt, task: lease.task, workBranch: lease.workBranch } };
    }
    if (cmd === 'renew') {
      const next = renewLease(lease, { owner, fence, nowMs });
      if (opts.task) next.task = String(opts.task).slice(0, 180);
      if (opts.branch) next.workBranch = String(opts.branch).slice(0, 180);
      if (recentHeartbeat(lease, nowMs) && next.task === lease.task && next.workBranch === lease.workBranch) {
        return { code: 0, out: { owner, fence, expiresAt: lease.expiresAt, task: lease.task, workBranch: lease.workBranch, unchanged: true } };
      }
      writeLease(cwd, remote, head, next, 'lease: renew ' + owner + ' fence ' + fence);
      return { code: 0, out: { owner, fence, expiresAt: next.expiresAt, task: next.task, workBranch: next.workBranch } };
    }
    if (cmd === 'release') {
      const next = releaseLease(lease, { owner, fence, nowMs });
      writeLease(cwd, remote, head, next, 'lease: release ' + owner + ' fence ' + fence);
      fs.rmSync(localFile(cwd), { force: true });
      const todo = queueTodoCount(cwd);
      const out = { released: owner, fence };
      if (todo > 0) out.next = 'Step 12: queue/todo holds ' + todo + ' row(s): start the next builder run with create_session now, unless you are a subagent of the orchestrator';
      return { code: 0, out };
    }
    return { code: 1, out: { error: 'USAGE', message: 'status | acquire | renew | assert | release' } };
  } catch (e) {
    const busy = e instanceof LeaseError && ['LEASE_BUSY', 'LEASE_NOT_HELD', 'RACE_LOST'].includes(e.code);
    return { code: busy ? 3 : 1, out: { error: e.code || 'FAILED', message: String(e.message).split('\n')[0] } };
  }
}

export function queueTodoCount(cwd) {
  try { return fs.readdirSync(path.join(cwd, 'queue', 'todo')).filter(f => /\.md$/.test(f)).length; } catch (e) { return 0; }
}

function parse(argv) {
  const o = { cmd: argv[0] };
  for (let i = 1; i < argv.length; i += 2) o[String(argv[i]).replace(/^--/, '')] = argv[i + 1];
  return o;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const o = parse(process.argv.slice(2));
  const r = run(o.cmd, o);
  process.stdout.write(JSON.stringify(r.out) + '\n');
  process.exitCode = r.code;
}
