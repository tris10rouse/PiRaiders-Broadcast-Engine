/**
 * Pure state of the per-row claims (Q-094, part Q-101). No git, no network, no clock read:
 * every function takes the coordination state it was given and the time `nowMs`.
 *
 * The coordination branch holds the old exclusive lease (agent/lease.json) and one file per claimed
 * row (agent/claims/<row>.json). Both live on the one branch, so a single compare-and-swap commit
 * checks and changes the Area rule, the Builders count and the old lease together.
 *
 * Old and new never both own a row: while any claim is live, the lease file reads active with the
 * owner CLAIMS_OWNER and the latest live expiry, so the old `acquire` refuses; while the lease is
 * held by a run (any other owner, unexpired), every claim is refused here.
 */
import { LeaseError, DEFAULT_TTL_MINUTES, recentHeartbeat } from './agent-lease-state.mjs';

export const CLAIMS_OWNER = 'row-claims';
export const CLAIM_DIR = 'agent/claims';
const ROW = /^(?:[0-9]+[a-z]?(?:-[0-9]+)?|Q-[0-9]{3})$/;

/** Build and CI both change the rules every run follows, so they count as one Area. */
export function areaGroup(area) {
  return area === 'Build' || area === 'CI' ? 'Build/CI' : String(area || '');
}

function time(value, what) {
  const t = Date.parse(value);
  if (!Number.isFinite(t)) throw new LeaseError('CORRUPT_LEASE', 'Invalid ' + what + ' timestamp; fail closed');
  return t;
}
function iso(ms) {
  if (!Number.isFinite(ms)) throw new LeaseError('BAD_CLOCK', 'Invalid current time');
  return new Date(ms).toISOString();
}

export function validRow(row) { return typeof row === 'string' && ROW.test(row); }

/** A claim file as read; anything malformed fails closed. */
export function validateClaim(c, row) {
  if (!c || c.schemaVersion !== 1 || c.row !== row || !validRow(row) ||
      typeof c.owner !== 'string' || c.owner.length < 12 || c.owner.length > 160 ||
      !Number.isSafeInteger(c.fence) || c.fence < 1 || typeof c.area !== 'string' || !c.area) {
    throw new LeaseError('CORRUPT_LEASE', 'Claim ' + row + ' is malformed; fail closed');
  }
  time(c.expiresAt, 'claim');
  return c;
}

/** No claim is live further ahead than twice its expiry: a hand-edited far-future claim is dead. */
export const MAX_AHEAD_MS = 2 * DEFAULT_TTL_MINUTES * 60000;

export function claimLive(c, nowMs) {
  const t = time(c.expiresAt, 'claim');
  return t > nowMs && t <= nowMs + MAX_AHEAD_MS;
}

/**
 * Dead claims whose row has left queue/todo (landed, blocked, parked or needs-you) are dropped in the
 * same commit as the next write, so they never block a run. `todo` absent means: keep everything.
 */
export function pruned(claims, todo, nowMs) {
  if (!todo) return { ...claims };
  const out = {};
  for (const [row, c] of Object.entries(claims)) if (claimLive(c, nowMs) || todo[row]) out[row] = c;
  return out;
}

/** The old lease is held by a run (not the claims' own marker) and has not expired. */
export function leaseHeldByRun(lease, nowMs) {
  if (!lease || lease.schemaVersion !== 1 || !['active', 'idle'].includes(lease.status)) {
    throw new LeaseError('CORRUPT_LEASE', 'Unrecognized lease schema/state; fail closed');
  }
  return lease.status === 'active' && lease.owner !== CLAIMS_OWNER && time(lease.expiresAt, 'lease') > nowMs;
}

/** A run that held the old lease, died with a row and expired: offered for takeover like a dead claim. */
export function deadLeaseRow(lease, nowMs) {
  if (lease.status !== 'active' || lease.owner === CLAIMS_OWNER || leaseHeldByRun(lease, nowMs)) return null;
  return validRow(lease.task) && lease.workBranch ? { row: lease.task, branch: lease.workBranch, owner: lease.owner } : null;
}

/** The lease file that must stand beside these claims: the marker while one is live, else idle. */
export function leaseFor(lease, claims, nowMs, fence) {
  const live = Object.values(claims).filter(c => claimLive(c, nowMs));
  if (!live.length) {
    if (lease.status === 'idle') return { ...lease, fence };
    return { schemaVersion: 1, status: 'idle', owner: null, fence, task: null, workBranch: null,
      acquiredAt: lease.acquiredAt || null, lastHeartbeat: iso(nowMs), expiresAt: null, releasedAt: iso(nowMs) };
  }
  const until = Math.max(...live.map(c => Date.parse(c.expiresAt)));
  const rows = live.map(c => c.row).sort();
  return { schemaVersion: 1, status: 'active', owner: CLAIMS_OWNER, fence,
    task: ('row claims: ' + rows.join(', ')).slice(0, 180), workBranch: null,
    acquiredAt: lease.status === 'active' && lease.owner === CLAIMS_OWNER ? lease.acquiredAt : iso(nowMs),
    lastHeartbeat: iso(nowMs), expiresAt: iso(until), releasedAt: null };
}

function liveOthers(claims, nowMs, row) {
  return Object.values(claims).filter(c => c.row !== row && claimLive(c, nowMs));
}

function branchBusy(others, branch) {
  const canonical = name => String(name || '').replace(/^refs\/heads\//, '');
  return !!branch && others.some(c => canonical(c.branch) === canonical(branch));
}

function freeBranch(others, branch) {
  if (!branch) return null;
  if (typeof branch !== 'string' || branch.length > 180) throw new LeaseError('BAD_BRANCH', 'Invalid claim branch');
  if (branchBusy(others, branch)) {
    throw new LeaseError('BRANCH_BUSY', 'Another live claim holds this branch');
  }
  return branch;
}

/**
 * What a run should take next. `queue` is { order: [ids], todo: { id: area } }.
 * Answers one of: { lease: 'held' } · { full: true, live } · { resume: {row, area, branch, owner} } ·
 * { row, area } · { row: null }.
 */
export function pick({ lease, claims, queue, builders, nowMs }) {
  if (leaseHeldByRun(lease, nowMs)) return { lease: 'held', task: lease.task || null };
  const live = Object.values(claims).filter(c => claimLive(c, nowMs));
  if (!(Number.isSafeInteger(builders) && builders > 0) || live.length >= builders) return { full: true, live: live.length };
  const busy = new Set(live.map(c => areaGroup(c.area)));
  const dead = Object.values(claims).filter(c => !claimLive(c, nowMs))
    .map(c => ({ row: c.row, area: c.area, branch: c.branch || null, owner: c.owner }));
  const old = deadLeaseRow(lease, nowMs);
  if (old && !claims[old.row]) dead.unshift({ ...old, area: queue.todo[old.row] || null });
  for (const d of dead) {
    // Only a row still waiting in queue/todo is resumed, under its Area there.
    const area = queue.todo[d.row];
    if (area && !busy.has(areaGroup(area)) && !branchBusy(live, d.branch)) return { resume: { ...d, area } };
  }
  const held = new Set(Object.keys(claims));
  if (old) held.add(old.row);
  for (const id of queue.order) {
    const area = queue.todo[id];
    if (!area || held.has(id) || busy.has(areaGroup(area))) continue;
    return { row: id, area };
  }
  return { row: null };
}

/**
 * Claim `row` (Area `area`) for `owner`. Returns { claims, lease, claim, resume }.
 * Refuses with LEASE_BUSY (the old lease is held), CLAIM_BUSY (a live claim on the row),
 * AREA_BUSY (a live claim in the same Area) or BUILDERS_FULL (N live claims).
 */
export function claimRow({ lease, claims, row, area, owner, branch, builders, nowMs, areas = {}, ttlMinutes = DEFAULT_TTL_MINUTES }) {
  if (!validRow(row)) throw new LeaseError('BAD_ROW', 'Not a queue row id: ' + row);
  if (typeof area !== 'string' || !area) throw new LeaseError('BAD_ROW', 'The row has no Area');
  if (typeof owner !== 'string' || owner.length < 12 || owner.length > 160) throw new LeaseError('INVALID_OWNER', 'Owner ID must be 12-160 characters');
  if (leaseHeldByRun(lease, nowMs)) throw new LeaseError('LEASE_BUSY', 'A run holds the exclusive lease; no claim while it does');
  const prior = claims[row];
  if (prior && claimLive(prior, nowMs)) throw new LeaseError('CLAIM_BUSY', 'Another run holds a live claim on ' + row);
  const others = liveOthers(claims, nowMs, row);
  if (!(Number.isSafeInteger(builders) && builders > 0) || others.length >= builders) {
    throw new LeaseError('BUILDERS_FULL', 'Builders: ' + builders + ' and ' + others.length + ' live claim(s)');
  }
  const g = areaGroup(area);
  const clash = others.find(c => areaGroup(c.area) === g);
  if (clash) throw new LeaseError('AREA_BUSY', 'A live claim already holds the Area ' + g);
  const fence = (Number.isSafeInteger(lease.fence) ? lease.fence : 0) + 1;
  const started = iso(nowMs);
  const claim = { schemaVersion: 1, row, area, owner, fence,
    branch: freeBranch(others, branch || prior?.branch),
    claimedAt: started, lastHeartbeat: started, expiresAt: iso(nowMs + ttlMinutes * 60000) };
  const next = { ...pruned(claims, areas && Object.keys(areas).length ? areas : null, nowMs), [row]: claim };
  let resume = prior ? { row, branch: prior.branch || null, owner: prior.owner } : null;
  const old = deadLeaseRow(lease, nowMs);
  if (!resume && old && old.row === row) resume = old;
  // The marker is about to replace a dead run's lease: its row stays on offer as a dead claim.
  if (old && old.row !== row && !next[old.row] && areas[old.row]) {
    next[old.row] = { schemaVersion: 1, row: old.row, area: areas[old.row], owner: old.owner,
      fence: lease.fence, branch: old.branch, claimedAt: lease.acquiredAt || lease.expiresAt,
      lastHeartbeat: lease.lastHeartbeat || lease.expiresAt, expiresAt: lease.expiresAt };
  }
  return { claims: next, lease: leaseFor(lease, next, nowMs, fence), claim, resume };
}

function held(claims, row, owner, fence, nowMs, lease, expiredOk) {
  if (lease && leaseHeldByRun(lease, nowMs)) throw new LeaseError('LEASE_NOT_HELD', 'A run holds the exclusive lease beside a claim; stop all writes');
  const c = claims[row];
  if (!c || c.owner !== owner || c.fence !== fence || (!expiredOk && !claimLive(c, nowMs))) {
    throw new LeaseError('LEASE_NOT_HELD', 'This run no longer holds a live claim on ' + row + '; stop all writes');
  }
  return c;
}

export function assertClaim({ lease, claims, row, owner, fence, nowMs }) { return held(claims, row, owner, fence, nowMs, lease); }

export function renewClaim({ lease, claims, row, owner, fence, branch, nowMs, todo, ttlMinutes = DEFAULT_TTL_MINUTES }) {
  const c = held(claims, row, owner, fence, nowMs, lease);
  const claim = { ...c, lastHeartbeat: iso(nowMs), expiresAt: iso(nowMs + ttlMinutes * 60000) };
  claim.branch = freeBranch(liveOthers(claims, nowMs, row), branch || c.branch);
  if (row.startsWith('0m-') && claim.branch !== c.branch) throw new LeaseError('BAD_BRANCH', 'Maintenance is scoped to its original branch');
  const next = { ...pruned(claims, todo, nowMs), [row]: claim };
  if (ttlMinutes === DEFAULT_TTL_MINUTES && recentHeartbeat(c, nowMs) && claim.branch === c.branch &&
      Object.keys(next).length === Object.keys(claims).length) {
    const marker = leaseFor(lease, claims, nowMs, lease.fence);
    if (lease.status === 'active' && lease.owner === CLAIMS_OWNER &&
        lease.expiresAt === marker.expiresAt && lease.task === marker.task) {
      return { claims, lease, claim: c, unchanged: true };
    }
  }
  return { claims: next, lease: leaseFor(lease, next, nowMs, lease.fence), claim };
}

/**
 * Release by its owner. An expired claim that nobody has taken over (same owner and fence still on
 * the branch) may be released by its owner too: that only frees the row; renew and assert refuse it.
 */
export function releaseClaim({ lease, claims, row, owner, fence, nowMs, todo }) {
  held(claims, row, owner, fence, nowMs, lease, true);
  const next = pruned(claims, todo, nowMs);
  delete next[row];
  return { claims: next, lease: leaseFor(lease, next, nowMs, lease.fence) };
}
