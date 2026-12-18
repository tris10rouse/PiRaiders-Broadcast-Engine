#!/usr/bin/env node
// ADR: docs/adr/coordination.md
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
const { AREAS, readQueue, readQueueAt } = require('./queue.cjs');
const { builders: buildersOf, buildersIn } = require('./tracker.cjs');
export const QUEUE_REF = 'refs/builder/queue-head';
export const DEFAULT_BRANCH = 'master';
const RETRIES = 5;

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

export function queueSource(cwd, remote, mode = 'master') {
  if (mode === 'worktree') return { cwd, ref: null };
  if (mode !== 'master') throw new LeaseError('USAGE', '--queue is master or worktree');
  try {
    execFileSync('git', ['fetch', '-q', remote, '+refs/heads/' + DEFAULT_BRANCH + ':' + QUEUE_REF], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) { throw new LeaseError('QUEUE_UNREADABLE', 'Master could not be fetched for the queue; fail closed'); }
  return { cwd, ref: QUEUE_REF };
}

export function queueOf(src) {
  const s = typeof src === 'string' ? { cwd: src, ref: null } : src;
  const { rows, order } = s.ref ? readQueueAt(s.cwd, s.ref) : readQueue(s.cwd);
  if (!order) throw new LeaseError('QUEUE_UNREADABLE', 'No queue/ORDER.md ' + (s.ref ? 'on master' : 'in this checkout') + '; fail closed');
  const todo = {};
  for (const r of rows.todo) todo[r.id] = r.fields.Area || null;
  return { order, todo, ids: new Set(Object.values(rows).flat().map(r => r.id)) };
}

function maintenanceRow(cwd, { row, area, branch }) {
  if (row !== undefined || !AREAS.includes(area)) {
    throw new LeaseError('BAD_ROW', 'Maintenance needs a recognized --area and generates its own row');
  }
  if (!branch?.startsWith('feature/') || branch.length > 180) {
    throw new LeaseError('BAD_BRANCH', 'Maintenance needs a feature/ branch');
  }
  try { execFileSync('git', ['check-ref-format', 'refs/heads/' + branch], { cwd, stdio: 'ignore' }); }
  catch { throw new LeaseError('BAD_BRANCH', 'Invalid feature branch'); }
  return '0m-' + createHash('sha256').update(branch).digest().readBigUInt64BE();
}

function checkMaintenanceHead(cwd, remote, branch, expected) {
  const ref = 'refs/heads/' + branch;
  const result = execFileSync('git', ['ls-remote', '--refs', remote, ref], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  if (expected === undefined && result === '') return;
  if (/^[0-9a-f]{40}$/.test(expected) && result === expected + '\t' + ref) return;
  throw new LeaseError('HEAD_CHANGED', 'Inspect the branch and PR again. Existing work requires --expect-head <full SHA>.');
}

export function buildersFrom(src) {
  if (!src.ref) return buildersOf(src.cwd);
  try { return buildersIn(execFileSync('git', ['show', src.ref + ':AGENTS.md'], { cwd: src.cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString()); }
  catch (e) { return null; }
}

export function claimIsOurs(cwd, remote, row, owner, fence) {
  const c = readState(cwd, remote).claims[row];
  return !!c && c.owner === owner && c.fence === fence;
}

function todoOf(src) {
  if (!src) return null;
  const t = queueOf(src).todo;
  return Object.keys(t).length ? t : null;
}

function dropIfGone(cwd, remote, row, owner, fence) {
  try {
    const c = readState(cwd, remote).claims[row];
    if (!c || c.owner !== owner || c.fence !== fence) fs.rmSync(localFile(cwd), { force: true });
  } catch (e) { }
}

function retried(cwd, remote, step) {
  for (let i = 1; ; i++) {
    const state = readState(cwd, remote);
    try { return step(state); }
    catch (e) { if (!(e instanceof LeaseError && e.code === 'RACE_LOST') || i >= RETRIES) throw e; }
  }
}

export function run(cmd, opts = {}) {
  const cwd = opts.cwd || process.cwd(), remote = opts.remote || 'origin';
  const nowMs = opts.now ? Date.parse(opts.now) : Date.now();
  try {
    if (opts.usage) throw new LeaseError('USAGE', opts.usage);
    if (cmd === 'maintain' && opts.test) throw new LeaseError('USAGE', 'Maintenance always reads limits from master');
    if (cmd !== 'maintain' && (opts.area !== undefined || opts['expect-head'] !== undefined)) {
      throw new LeaseError('USAGE', '--area and --expect-head are only for maintain');
    }
    const mode = opts.queue === undefined ? 'master' : opts.queue;
    if (mode !== 'master' && mode !== 'worktree') throw new LeaseError('USAGE', '--queue is master or worktree');
    if (mode === 'worktree' && cmd !== 'claim' && !opts.test) throw new LeaseError('USAGE', '--queue worktree only with claim (a fix-now row)');
    if (opts.builders !== undefined && !opts.test) throw new LeaseError('USAGE', '--builders is for tests only: Builders: N comes from master');
    const warning = mode === 'worktree' && !opts.test ? 'QUEUE_WORKTREE: the queue was read from this checkout, not from master (a fix-now row only)' : null;
    let src, queueWarning = null;
    if (cmd === 'repair' || cmd === 'assert') src = { cwd, ref: null };
    else if (cmd === 'renew' || cmd === 'release') {
      // ADR: docs/adr/coordination.md
      try { src = queueSource(cwd, remote, mode); queueOf(src); }
      catch (e) { if (!(e instanceof LeaseError && e.code === 'QUEUE_UNREADABLE')) throw e; src = null; queueWarning = 'QUEUE_UNREADABLE: dead claims were not removed this time'; }
    } else src = queueSource(cwd, remote, mode);
    const localFix = mode === 'worktree' && !opts.test && cmd === 'claim';
    const master = localFix ? queueSource(cwd, remote) : src;
    const builders = opts.builders !== undefined ? Number(opts.builders) : master ? buildersFrom(master) : null;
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
      const state = readState(cwd, remote, { lenient: true });
      const target = state.bad.find(n => n === opts.row || n === 'agent/claims/' + opts.row + '.json');
      if (!target) return { code: 1, out: { error: 'NOTHING_TO_REPAIR', message: 'No malformed claim file by that name', bad: state.bad } };
      writeCoordination(cwd, remote, state.head, { [target]: null }, 'claim: repair (malformed file removed)');
      return { code: 0, out: { removed: target } };
    }
    if (cmd === 'claim' || cmd === 'maintain') {
      const maintenance = cmd === 'maintain';
      const row = maintenance ? maintenanceRow(cwd, opts) : opts.row;
      const q = queueOf(master);
      if (!maintenance && /^0m-/.test(row)) throw new LeaseError('BAD_ROW', 'Reserved maintenance ID');
      if ((localFix || maintenance) && (q.ids.has(row) || q.order.includes(row))) {
        throw new LeaseError('BAD_ROW', 'This row already exists on master. Use its queue state and Area.');
      }
      const area = maintenance ? opts.area : (localFix ? queueOf(src) : q).todo[row];
      if (!AREAS.includes(area)) throw new LeaseError('BAD_ROW', 'Missing row or unknown Area: ' + row);
      let held = null;
      try { held = mine(cwd); } catch (e) { held = null; }
      const state = readState(cwd, remote);
      if (held && state.claims[held.row] && state.claims[held.row].owner === held.owner && claimLive(state.claims[held.row], nowMs)) {
        return { code: 1, out: { error: 'ALREADY_CLAIMING', message: 'This checkout already holds a live claim on ' + held.row } };
      }
      const owner = newOwner(nowMs);
      const next = claimRow({ lease: state.lease, claims: state.claims, row, area, owner, branch: opts.branch, builders, nowMs, areas: q.todo });
      if (maintenance) checkMaintenanceHead(cwd, remote, opts.branch, opts['expect-head']);
      try { write(cwd, remote, state, next, 'claim: ' + row + ' ' + owner + ' fence ' + next.claim.fence); }
      catch (e) {
        // ADR: docs/adr/coordination.md
        if (!(e instanceof LeaseError && e.code === 'RACE_LOST' && claimIsOurs(cwd, remote, row, owner, next.claim.fence))) throw e;
      }
      fs.writeFileSync(localFile(cwd), JSON.stringify({ owner, fence: next.claim.fence, row }) + '\n');
      const out = { row, area, owner, fence: next.claim.fence, branch: next.claim.branch, expiresAt: next.claim.expiresAt, resume: next.resume };
      if (warning) out.warning = warning;
      return { code: 0, out };
    }
    if (!['assert', 'renew', 'release'].includes(cmd)) throw new LeaseError('USAGE', 'status | pick | claim <row> | maintain --area <Area> --branch feature/... [--expect-head <sha>] | renew | assert | release | repair <row>');
    const { owner, fence, row } = mine(cwd);
    try {
      if (cmd === 'assert') {
        const { lease, claims } = readState(cwd, remote);
        const c = assertClaim({ lease, claims, row, owner, fence, nowMs });
        return { code: 0, out: { row, owner, fence, branch: c.branch, expiresAt: c.expiresAt } };
      }
      if (cmd === 'renew') {
        const { claim: c, unchanged } = retried(cwd, remote, state => {
          const next = renewClaim({ lease: state.lease, claims: state.claims, row, owner, fence, branch: opts.branch, nowMs, todo: todoOf(src) });
          if (!next.unchanged) write(cwd, remote, state, next, 'claim: renew ' + row + ' ' + owner + ' fence ' + fence);
          return next;
        });
        const out = { row, owner, fence, branch: c.branch, expiresAt: c.expiresAt };
        if (unchanged) out.unchanged = true;
        if (queueWarning) out.warning = queueWarning;
        return { code: 0, out };
      }
      retried(cwd, remote, state => {
        const next = releaseClaim({ lease: state.lease, claims: state.claims, row, owner, fence, nowMs, todo: todoOf(src) });
        write(cwd, remote, state, next, 'claim: release ' + row + ' ' + owner + ' fence ' + fence);
      });
      fs.rmSync(localFile(cwd), { force: true });
      const out = { released: row, owner, fence };
      const left = src ? Object.keys(queueOf(src).todo).length : 0;
      if (left > 0) out.next = 'queue/todo holds ' + left + ' row(s): end the run; the orchestrator starts the next one (or, without one, start it with create_session)';
      if (queueWarning) out.warning = queueWarning;
      return { code: 0, out };
    } catch (e) {
      if (e instanceof LeaseError && e.code === 'LEASE_NOT_HELD') dropIfGone(cwd, remote, row, owner, fence);
      throw e;
    }
  } catch (e) {
    const busy = e instanceof LeaseError && ['LEASE_BUSY', 'LEASE_NOT_HELD', 'RACE_LOST', 'CLAIM_BUSY', 'AREA_BUSY', 'BRANCH_BUSY', 'BUILDERS_FULL'].includes(e.code);
    return { code: busy ? 3 : 1, out: { error: e.code || 'FAILED', message: String(e.message).split('\n')[0] } };
  }
}

const FLAGS = ['remote', 'now', 'cwd', 'builders', 'queue', 'branch', 'area', 'expect-head'];

export function parse(argv) {
  const o = { cmd: argv[0] };
  let i = 1;
  if (['claim', 'repair'].includes(o.cmd) && argv[1] && !/^--/.test(argv[1])) { o.row = argv[1]; i = 2; }
  for (; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a === '--test') { o.test = true; continue; }
    const k = a.replace(/^--/, ''), v = argv[i + 1];
    if (!/^--/.test(a) || FLAGS.indexOf(k) < 0) { o.usage = 'Unknown argument ' + a; break; }
    if (v === undefined || /^--/.test(String(v)) || v === '') { o.usage = a + ' needs a value'; break; }
    o[k] = v; i++;
  }
  return o;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const o = parse(process.argv.slice(2));
  const r = run(o.cmd, o);
  process.stdout.write(JSON.stringify(r.out) + '\n');
  process.exitCode = r.code;
}
