#!/usr/bin/env node
/**
 * Per-row claims over plain git (Q-094, part Q-101): a run claims the row it builds, two runs can hold
 * rows in different Areas at once, and `Builders: N` live claims is the most. State rules are in
 * scripts/lib/row-claims.mjs; the transport is the lease's (lease-git.mjs): read pinned to the
 * coordination branch's head, write one commit on that head and push it without force.
 *
 *   node scripts/builder/claims.mjs status
 *   node scripts/builder/claims.mjs pick                       (what to take: resume, row, full or none)
 *   node scripts/builder/claims.mjs claim <row> [--branch B]
 *   node scripts/builder/claims.mjs renew [--branch B]
 *   node scripts/builder/claims.mjs assert
 *   node scripts/builder/claims.mjs release
 *   node scripts/builder/claims.mjs repair <row or path>        (deletes one malformed file under agent/claims/)
 *
 * The queue (ORDER.md, each todo row's Area) and `Builders: N` are read from the remote's master, fetched
 * fresh by every command line (Q-102: a run's queue is current master when it picks, claims, renews or
 * releases), whatever branch the checkout is on. `--queue worktree` reads the checkout's files instead
 * (a fix-now row not on master yet; tests). Unreadable master: fail closed.
 *
 * The owner, fence and row of this checkout are kept in its git dir as builder-claim.json (never
 * committed; a worktree has its own). Exit 0 done · 3 busy, full, lost or race lost · 1 anything
 * else (fail closed). Options for tests: --remote NAME --now ISO --cwd DIR --builders N --queue worktree|master.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { LeaseError } from '../lib/agent-lease-state.mjs';
import { readLease, writeCoordination, newOwner } from './lease-git.mjs';
import {
  CLAIM_DIR, validRow, validateClaim, claimLive, leaseHeldByRun, pick, claimRow, assertClaim, renewClaim, releaseClaim
} from '../lib/row-claims.mjs';

const require = createRequire(import.meta.url);
const { readQueue, readQueueAt } = require('./queue.cjs');
const { builders: buildersOf, buildersIn } = require('./tracker.cjs');
export const QUEUE_REF = 'refs/builder/queue-head';
export const DEFAULT_BRANCH = 'master';
const RETRIES = 5;

/** The lease and every claim, pinned to one head of the coordination branch. */
export function readState(cwd, remote = 'origin', opts = {}) {
  const { head, lease } = readLease(cwd, remote);
  const git = args => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  const claims = {};
  let names;
  try { names = git(['ls-tree', '--name-only', head, CLAIM_DIR + '/']).split('\n').filter(Boolean); }
  catch (e) { throw new LeaseError('CORRUPT_LEASE', 'Claims unreadable; fail closed'); }
  const bad = [];
  for (const name of names) {
    try {
      const m = /^agent\/claims\/(.+)\.json$/.exec(name);
      if (!m || !validRow(m[1])) throw new LeaseError('CORRUPT_LEASE', 'Unexpected file in the claims folder; fail closed (see repair)');
      let c;
      try { c = JSON.parse(git(['show', head + ':' + name])); }
      catch (e) { throw new LeaseError('CORRUPT_LEASE', 'Claim ' + m[1] + ' unreadable; fail closed (see repair)'); }
      claims[m[1]] = validateClaim(c, m[1]);
    } catch (e) {
      if (!opts.lenient) throw e;
      bad.push(name);
    }
  }
  return { head, lease, claims, bad };
}

function write(cwd, remote, state, next, message) {
  const files = { 'agent/lease.json': next.lease };
  for (const row of Object.keys(state.claims)) if (!next.claims[row]) files[CLAIM_DIR + '/' + row + '.json'] = null;
  for (const [row, c] of Object.entries(next.claims)) {
    if (JSON.stringify(c) !== JSON.stringify(state.claims[row])) files[CLAIM_DIR + '/' + row + '.json'] = c;
  }
  return writeCoordination(cwd, remote, state.head, files, message);
}

function localFile(cwd) {
  const gd = execFileSync('git', ['rev-parse', '--git-dir'], { cwd }).toString().trim();
  return path.join(path.isAbsolute(gd) ? gd : path.join(cwd, gd), 'builder-claim.json');
}
function mine(cwd) {
  try { return JSON.parse(fs.readFileSync(localFile(cwd), 'utf8')); }
  catch (e) { throw new LeaseError('LEASE_NOT_HELD', 'This checkout holds no claim (no builder-claim.json)'); }
}

/**
 * Where this command reads the queue and Builders from: 'master' fetches the remote's default branch
 * into QUEUE_REF and reads that commit; 'worktree' (or nothing) reads the checkout's files.
 */
export function queueSource(cwd, remote, mode) {
  if (mode === undefined || mode === 'worktree') return { cwd, ref: null };
  if (mode !== 'master') throw new LeaseError('USAGE', '--queue is master or worktree');
  try {
    execFileSync('git', ['fetch', '-q', remote, '+refs/heads/' + DEFAULT_BRANCH + ':' + QUEUE_REF], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) { throw new LeaseError('QUEUE_UNREADABLE', 'Master could not be fetched for the queue; fail closed'); }
  return { cwd, ref: QUEUE_REF };
}

/** The queue as pick needs it: ORDER.md and each todo row's Area. `src` is a cwd or a queueSource(). */
export function queueOf(src) {
  const s = typeof src === 'string' ? { cwd: src, ref: null } : src;
  const { rows, order } = s.ref ? readQueueAt(s.cwd, s.ref) : readQueue(s.cwd);
  const todo = {};
  for (const r of rows.todo) todo[r.id] = r.fields.Area || null;
  return { order: order || [], todo };
}

/** Builders: N from the same place as the queue. */
export function buildersFrom(src) {
  if (!src.ref) return buildersOf(src.cwd);
  try { return buildersIn(execFileSync('git', ['show', src.ref + ':AGENTS.md'], { cwd: src.cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString()); }
  catch (e) { return null; }
}

/** After a lost race: does the branch now hold exactly this run's claim on the row? */
export function claimIsOurs(cwd, remote, row, owner, fence) {
  const c = readState(cwd, remote).claims[row];
  return !!c && c.owner === owner && c.fence === fence;
}

/** The todo rows for pruning; none readable means prune nothing. */
function todoOf(src) {
  const t = queueOf(src).todo;
  return Object.keys(t).length ? t : null;
}

/** Renew and release lose a race whenever another run wrote first; they re-read and try again. */
function retried(cwd, remote, step) {
  for (let i = 1; ; i++) {
    const state = readState(cwd, remote);
    try { return step(state); }
    catch (e) { if (!(e instanceof LeaseError && e.code === 'RACE_LOST') || i >= RETRIES) throw e; }
  }
}

/** One command. Returns { code, out } and never throws. */
export function run(cmd, opts = {}) {
  const cwd = opts.cwd || process.cwd(), remote = opts.remote || 'origin';
  const nowMs = opts.now ? Date.parse(opts.now) : Date.now();
  try {
    const src = cmd === 'repair' || cmd === 'assert' ? { cwd, ref: null } : queueSource(cwd, remote, opts.queue);
    const builders = opts.builders !== undefined ? Number(opts.builders) : buildersFrom(src);
    if (cmd === 'status') {
      const { lease, claims } = readState(cwd, remote);
      const list = Object.values(claims).map(c => ({ row: c.row, area: c.area, branch: c.branch, fence: c.fence,
        since: c.claimedAt, until: c.expiresAt, live: claimLive(c, nowMs) }));
      return { code: 0, out: { builders, live: list.filter(c => c.live).length, claims: list,
        lease: { status: lease.status, owner: lease.owner, fence: lease.fence, expiresAt: lease.expiresAt, heldByRun: leaseHeldByRun(lease, nowMs) } } };
    }
    if (cmd === 'pick') {
      const { lease, claims } = readState(cwd, remote);
      const out = pick({ lease, claims, queue: queueOf(src), builders, nowMs });
      return { code: out.lease || out.full ? 3 : 0, out };
    }
    if (cmd === 'repair') {
      // Deletes one malformed or stray file under agent/claims/ (named by row or by path); never a valid claim.
      const state = readState(cwd, remote, { lenient: true });
      const target = state.bad.find(n => n === opts.row || n === 'agent/claims/' + opts.row + '.json');
      if (!target) return { code: 1, out: { error: 'NOTHING_TO_REPAIR', message: 'No malformed claim file by that name', bad: state.bad } };
      writeCoordination(cwd, remote, state.head, { [target]: null }, 'claim: repair (malformed file removed)');
      return { code: 0, out: { removed: target } };
    }
    if (cmd === 'claim') {
      const row = opts.row;
      const q = queueOf(src);
      const area = q.todo[row];
      if (!area) return { code: 1, out: { error: 'BAD_ROW', message: 'Not a row in queue/todo with an Area: ' + row } };
      let held = null;
      try { held = mine(cwd); } catch (e) { held = null; }
      const state = readState(cwd, remote);
      if (held && state.claims[held.row] && state.claims[held.row].owner === held.owner && claimLive(state.claims[held.row], nowMs)) {
        return { code: 1, out: { error: 'ALREADY_CLAIMING', message: 'This checkout already holds a live claim on ' + held.row } };
      }
      const owner = newOwner(nowMs);
      const next = claimRow({ lease: state.lease, claims: state.claims, row, area, owner, branch: opts.branch, builders, nowMs, areas: q.todo });
      try { write(cwd, remote, state, next, 'claim: ' + row + ' ' + owner + ' fence ' + next.claim.fence); }
      catch (e) {
        // A push the server took but the client lost reads as a lost race: if the branch holds our claim, it is ours.
        if (!(e instanceof LeaseError && e.code === 'RACE_LOST' && claimIsOurs(cwd, remote, row, owner, next.claim.fence))) throw e;
      }
      fs.writeFileSync(localFile(cwd), JSON.stringify({ owner, fence: next.claim.fence, row }) + '\n');
      return { code: 0, out: { row, area, owner, fence: next.claim.fence, branch: next.claim.branch, expiresAt: next.claim.expiresAt, resume: next.resume } };
    }
    const { owner, fence, row } = mine(cwd);
    if (cmd === 'assert') {
      const { lease, claims } = readState(cwd, remote);
      const c = assertClaim({ lease, claims, row, owner, fence, nowMs });
      return { code: 0, out: { row, owner, fence, branch: c.branch, expiresAt: c.expiresAt } };
    }
    if (cmd === 'renew') {
      const c = retried(cwd, remote, state => {
        const next = renewClaim({ lease: state.lease, claims: state.claims, row, owner, fence, branch: opts.branch, nowMs, todo: todoOf(src) });
        write(cwd, remote, state, next, 'claim: renew ' + row + ' ' + owner + ' fence ' + fence);
        return next.claim;
      });
      return { code: 0, out: { row, owner, fence, branch: c.branch, expiresAt: c.expiresAt } };
    }
    if (cmd === 'release') {
      retried(cwd, remote, state => {
        const next = releaseClaim({ lease: state.lease, claims: state.claims, row, owner, fence, nowMs, todo: todoOf(src) });
        write(cwd, remote, state, next, 'claim: release ' + row + ' ' + owner + ' fence ' + fence);
      });
      fs.rmSync(localFile(cwd), { force: true });
      // A run, step 12: say what comes next, as the lease's release does (the chain stalled on Dec 1 without it).
      const left = Object.keys(queueOf(src).todo).length;
      const out = { released: row, owner, fence };
      if (left > 0) out.next = 'queue/todo holds ' + left + ' row(s): end the run; the orchestrator starts the next one (or, without one, start it with create_session)';
      return { code: 0, out };
    }
    return { code: 1, out: { error: 'USAGE', message: 'status | pick | claim <row> | renew | assert | release | repair <row>' } };
  } catch (e) {
    const busy = e instanceof LeaseError && ['LEASE_BUSY', 'LEASE_NOT_HELD', 'RACE_LOST', 'CLAIM_BUSY', 'AREA_BUSY', 'BUILDERS_FULL'].includes(e.code);
    return { code: busy ? 3 : 1, out: { error: e.code || 'FAILED', message: String(e.message).split('\n')[0] } };
  }
}

function parse(argv) {
  // The command line reads the queue from current master unless told otherwise (Q-102).
  const o = { cmd: argv[0], queue: 'master' };
  let i = 1;
  if ((o.cmd === 'claim' || o.cmd === 'repair') && argv[1] && !/^--/.test(argv[1])) { o.row = argv[1]; i = 2; }
  for (; i < argv.length; i += 2) o[String(argv[i]).replace(/^--/, '')] = argv[i + 1];
  return o;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const o = parse(process.argv.slice(2));
  const r = run(o.cmd, o);
  process.stdout.write(JSON.stringify(r.out) + '\n');
  process.exitCode = r.code;
}
