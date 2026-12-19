'use strict';
// Per-row claims (Q-094, part Q-101): two runs at once in different Areas, never two in one Area,
// at most Builders: N, a dead claim taken over, and the old exclusive lease and the claims refusing
// each other both ways. Against a local bare repository standing in for GitHub; clocks are given.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

// The tests read each checkout's own queue and may set Builders: the --test switch of the command line (Q-102 review).
const load = async () => {
  const claims = await import('../scripts/builder/claims.mjs');
  return {
    claims: { ...claims, run: (cmd, o = {}) => claims.run(cmd, { queue: 'worktree', test: true, ...o }), real: claims.run },
    lease: await import('../scripts/builder/lease-git.mjs'),
    state: await import('../scripts/lib/row-claims.mjs')
  };
};

function sh(cwd, ...args) { return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim(); }
function write(dir, rel, text) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
const BODY = 'The words this row is built from, copied word for word from the backlog.\n';
const ROWS = { 'Q-001': 'Exchange', 'Q-002': 'Exchange', 'Q-003': 'Packaging', 'Q-004': 'Build', 'Q-005': 'CI', 'Q-006': 'SPX' };

function repo() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'claims-')); made.push(d);
  const origin = path.join(d, 'origin.git'), seed = path.join(d, 'seed');
  const cfg = c => { for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) sh(c, 'config', k, v); };
  sh(d, 'init', '-q', '--bare', origin);
  sh(d, 'init', '-q', seed); cfg(seed);
  write(seed, 'agent/lease.json', JSON.stringify({ schemaVersion: 1, status: 'idle', owner: null, fence: 7, task: null, workBranch: null,
    acquiredAt: null, lastHeartbeat: null, expiresAt: null, releasedAt: null }, null, 2) + '\n');
  sh(seed, 'add', '.'); sh(seed, 'commit', '-q', '-m', 'seed');
  sh(seed, 'push', '-q', origin, 'HEAD:refs/heads/coordination/agent-lease');
  const clone = name => {
    const c = path.join(d, name);
    sh(d, 'clone', '-q', origin, c); cfg(c);
    // Each run's own checkout of the queue (as on master).
    write(c, 'queue/ORDER.md', Object.keys(ROWS).join('\n') + '\n');
    for (const [id, area] of Object.entries(ROWS)) write(c, 'queue/todo/' + id + '.md', 'Title: Row ' + id + '\nKind: Chore\nArea: ' + area + '\nSize: S\nAdded: 2026-12-04\n---\n\n' + BODY);
    return c;
  };
  return { origin, clone };
}
const CLI = path.resolve(__dirname, '..', 'scripts', 'builder', 'claims.mjs');
/** Runs the command line in a child process; resolves { code, out }. */
function cli(args) {
  return new Promise(resolve => {
    const p = spawn(process.execPath, [CLI, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', b => { out += b; });
    p.on('close', code => resolve({ code, out: JSON.parse(out || '{}') }));
  });
}
const T = m => new Date(Date.parse('2026-12-04T10:00:00.000Z') + m * 60000).toISOString();

test('two runs hold rows in different Areas at once; a third is refused that Area and picks the next free row', async () => {
  const { claims } = await load();
  const { clone } = repo();
  const a = clone('a'), b = clone('b'), c = clone('c');
  const o = (cwd, now) => ({ cwd, now, builders: 3 });
  assert.deepEqual(claims.run('pick', o(a, T(0))).out, { row: 'Q-001', area: 'Exchange' });
  const ca = claims.run('claim', { ...o(a, T(0)), row: 'Q-001', branch: 'feature/Q-001-x' });
  assert.equal(ca.code, 0, JSON.stringify(ca.out));
  assert.equal(ca.out.fence, 8);
  assert.equal(ca.out.resume, null);
  // b's pick skips Q-002 (same Area as a live claim) and takes Q-003.
  assert.deepEqual(claims.run('pick', o(b, T(1))).out, { row: 'Q-003', area: 'Packaging' });
  const refused = claims.run('claim', { ...o(b, T(1)), row: 'Q-002' });
  assert.equal(refused.code, 3);
  assert.equal(refused.out.error, 'AREA_BUSY');
  assert.equal(claims.run('claim', { ...o(b, T(1)), row: 'Q-001' }).out.error, 'CLAIM_BUSY');
  const cb = claims.run('claim', { ...o(b, T(1)), row: 'Q-003' });
  assert.equal(cb.code, 0, JSON.stringify(cb.out));
  assert.equal(cb.out.fence, 9);
  // Build and CI are one Area: a live Build claim keeps CI rows for later.
  assert.equal(claims.run('claim', { ...o(c, T(2)), row: 'Q-004' }).code, 0);
  assert.equal(claims.run('claim', { ...o(clone('d'), T(2)), builders: 4, row: 'Q-005' }).out.error, 'AREA_BUSY');
  const st = claims.run('status', o(a, T(3))).out;
  assert.equal(st.live, 3);
  assert.deepEqual(st.claims.map(x => x.row).sort(), ['Q-001', 'Q-003', 'Q-004']);
  assert.equal(st.lease.status, 'active');
  assert.equal(st.lease.heldByRun, false);
  // Both holders renew and assert; neither stops the other.
  assert.equal(claims.run('renew', { cwd: a, now: T(10) }).code, 0);
  assert.equal(claims.run('renew', { cwd: b, now: T(10) }).code, 0);
  assert.equal(claims.run('assert', { cwd: b, now: T(11) }).out.row, 'Q-003');
  // A release frees the row's Area for the next run (here the row was not landed, so it is first again).
  assert.equal(claims.run('release', { cwd: a, now: T(12) }).code, 0);
  assert.equal(claims.run('assert', { cwd: a, now: T(12) }).code, 3, 'released: the checkout holds nothing');
  const e = clone('e');
  assert.deepEqual(claims.run('pick', o(e, T(13))).out, { row: 'Q-001', area: 'Exchange' });
  fs.rmSync(path.join(e, 'queue/todo/Q-001.md'));
  assert.deepEqual(claims.run('pick', o(e, T(13))).out, { row: 'Q-002', area: 'Exchange' });
});

test('Builders: N is the most live claims; Builders: 1 lets exactly one run work, as today', async () => {
  const { claims } = await load();
  const { clone } = repo();
  const a = clone('a'), b = clone('b');
  write(a, 'AGENTS.md', '# x\n\nBuilders: 1\n');
  write(b, 'AGENTS.md', '# x\n\nBuilders: 1\n');
  assert.equal(claims.run('claim', { cwd: a, now: T(0), row: 'Q-001' }).code, 0);
  const full = claims.run('pick', { cwd: b, now: T(1) });
  assert.equal(full.code, 3);
  assert.deepEqual(full.out, { full: true, live: 1 });
  const refused = claims.run('claim', { cwd: b, now: T(1), row: 'Q-003' });
  assert.equal(refused.code, 3);
  assert.equal(refused.out.error, 'BUILDERS_FULL');
  assert.equal(claims.run('claim', { cwd: b, now: T(1), row: 'Q-003', builders: 2 }).code, 0);
  assert.equal(claims.run('claim', { cwd: clone('c'), now: T(1), row: 'Q-006', builders: 2 }).out.error, 'BUILDERS_FULL');
  // Builders: 0 (or none) means nobody claims.
  assert.equal(claims.run('pick', { cwd: clone('d'), now: T(1), builders: 0 }).out.full, true);
  // One checkout holds one claim at a time.
  assert.equal(claims.run('claim', { cwd: a, now: T(2), row: 'Q-006', builders: 5 }).out.error, 'ALREADY_CLAIMING');
});

test('a lost race changes nothing: the push is a fast-forward of what was read, or nothing', async () => {
  const { claims, lease } = await load();
  const { clone } = repo();
  const a = clone('a'), b = clone('b');
  const stale = claims.readState(b);
  assert.equal(claims.run('claim', { cwd: a, now: T(0), row: 'Q-001', builders: 2 }).code, 0);
  const claim = { schemaVersion: 1, row: 'Q-003', area: 'Packaging', owner: 'claude-test-owner-b', fence: 8, branch: null,
    claimedAt: T(0), lastHeartbeat: T(0), expiresAt: T(90) };
  assert.throws(() => lease.writeCoordination(b, 'origin', stale.head, { 'agent/claims/Q-003.json': claim }, 'b'), e => e.code === 'RACE_LOST');
  const now = claims.readState(b);
  assert.deepEqual(Object.keys(now.claims), ['Q-001']);
  assert.equal(now.lease.fence, 8);
});

test('a dead claim is taken over first, with a new fence, and names the branch to resume; its old owner is out', async () => {
  const { claims } = await load();
  const { clone } = repo();
  const a = clone('a'), b = clone('b');
  assert.equal(claims.run('claim', { cwd: a, now: T(0), row: 'Q-003', branch: 'feature/Q-003-x', builders: 2 }).code, 0);
  // Ninety minutes on, a's claim has expired: the next run is offered it before any free row.
  const p = claims.run('pick', { cwd: b, now: T(120), builders: 2 });
  assert.deepEqual({ row: p.out.resume.row, area: p.out.resume.area, branch: p.out.resume.branch }, { row: 'Q-003', area: 'Packaging', branch: 'feature/Q-003-x' });
  const taken = claims.run('claim', { cwd: b, now: T(120), row: 'Q-003', builders: 2 });
  assert.equal(taken.code, 0, JSON.stringify(taken.out));
  assert.equal(taken.out.fence, 9);
  assert.equal(taken.out.branch, 'feature/Q-003-x');
  assert.equal(taken.out.resume.branch, 'feature/Q-003-x');
  for (const cmd of ['assert', 'renew', 'release']) assert.equal(claims.run(cmd, { cwd: a, now: T(121) }).code, 3, cmd);
  assert.equal(claims.run('assert', { cwd: b, now: T(121) }).code, 0);
});

test('old lease and claims refuse each other both ways, and the fence only grows', async () => {
  const { claims, lease } = await load();
  const { clone } = repo();
  const a = clone('a'), b = clone('b'), c = clone('c');
  // A run under the old rules holds the lease: no claim, and pick says so.
  assert.equal(lease.run('acquire', { cwd: a, now: T(0) }).out.fence, 8);
  assert.equal(claims.run('claim', { cwd: b, now: T(1), row: 'Q-001', builders: 2 }).out.error, 'LEASE_BUSY');
  assert.deepEqual(claims.run('pick', { cwd: b, now: T(1), builders: 2 }).out, { lease: 'held', task: 'builder run' });
  assert.equal(lease.run('release', { cwd: a, now: T(2) }).code, 0);
  // Under the new rules a live claim makes the old acquire refuse.
  assert.equal(claims.run('claim', { cwd: b, now: T(3), row: 'Q-001', builders: 2 }).out.fence, 9);
  const old = lease.run('acquire', { cwd: c, now: T(4) });
  assert.equal(old.code, 3);
  assert.equal(old.out.error, 'LEASE_BUSY');
  // The marker lasts as long as the latest live claim, renewals included.
  assert.equal(claims.run('renew', { cwd: b, now: T(80) }).code, 0);
  assert.equal(lease.run('acquire', { cwd: c, now: T(120) }).code, 3, 'renewed claim still live at 120 min');
  // Released: the lease is idle again and the old acquire works, with the next fence.
  assert.equal(claims.run('release', { cwd: b, now: T(121) }).code, 0);
  assert.equal(lease.run('status', { cwd: c, now: T(122) }).out.status, 'idle');
  assert.equal(lease.run('acquire', { cwd: c, now: T(122) }).out.fence, 10);
});

test('a run that died holding the old lease with a row: that row is offered for takeover and kept on offer', async () => {
  const { claims, lease } = await load();
  const { clone } = repo();
  const a = clone('a'), b = clone('b');
  assert.equal(lease.run('acquire', { cwd: a, now: T(0) }).code, 0);
  assert.equal(lease.run('renew', { cwd: a, now: T(1), task: 'Q-003', branch: 'feature/Q-003-old' }).code, 0);
  const p = claims.run('pick', { cwd: b, now: T(200), builders: 2 }).out;
  assert.equal(p.resume.row, 'Q-003');
  assert.equal(p.resume.branch, 'feature/Q-003-old');
  // Another run claims a row in another Area first: the dead row becomes a dead claim, still offered.
  assert.equal(claims.run('claim', { cwd: b, now: T(200), row: 'Q-001', builders: 2 }).code, 0);
  const again = claims.run('pick', { cwd: clone('c'), now: T(201), builders: 2 }).out;
  assert.deepEqual({ row: again.resume.row, branch: again.resume.branch, area: again.resume.area }, { row: 'Q-003', branch: 'feature/Q-003-old', area: 'Packaging' });
  const taken = claims.run('claim', { cwd: clone('d'), now: T(201), row: 'Q-003', builders: 2 });
  assert.equal(taken.code, 0, JSON.stringify(taken.out));
  assert.equal(taken.out.branch, 'feature/Q-003-old');
  // The woken old owner has lost everything.
  assert.equal(lease.run('renew', { cwd: a, now: T(202) }).code, 3);
});

test('claims fail closed on a malformed claim, an unknown row, or a stray file', async () => {
  const { claims } = await load();
  const { clone } = repo();
  const a = clone('a');
  assert.equal(claims.run('claim', { cwd: a, now: T(0), row: 'Q-999', builders: 2 }).out.error, 'BAD_ROW');
  sh(a, 'checkout', '-q', 'coordination/agent-lease');
  write(a, 'agent/claims/Q-001.json', '{ "schemaVersion": 1, "row": "Q-001" }\n');
  sh(a, 'add', '.'); sh(a, 'commit', '-qm', 'bad'); sh(a, 'push', '-q', 'origin', 'HEAD:coordination/agent-lease');
  for (const cmd of ['status', 'pick']) {
    const r = claims.run(cmd, { cwd: a, now: T(1), builders: 2 });
    assert.equal(r.code, 1, cmd);
    assert.equal(r.out.error, 'CORRUPT_LEASE');
  }
  sh(a, 'rm', '-q', 'agent/claims/Q-001.json');
  write(a, 'agent/claims/notes.txt', 'x\n');
  sh(a, 'add', '-f', '.'); sh(a, 'commit', '-qm', 'stray'); sh(a, 'push', '-q', 'origin', 'HEAD:coordination/agent-lease');
  assert.equal(claims.run('pick', { cwd: a, now: T(1), builders: 2 }).code, 1);
  // repair removes one named malformed file, never a valid claim.
  assert.equal(claims.run('repair', { cwd: a, row: 'Q-001' }).out.error, 'NOTHING_TO_REPAIR');
  assert.deepEqual(claims.run('repair', { cwd: a, row: 'agent/claims/notes.txt' }).out, { removed: 'agent/claims/notes.txt' });
  assert.equal(claims.run('claim', { cwd: a, now: T(2), row: 'Q-001', builders: 2 }).code, 0);
  assert.equal(claims.run('repair', { cwd: a, row: 'Q-001' }).out.error, 'NOTHING_TO_REPAIR');
});

test('row claims: pure rules', async () => {
  const { state } = await load();
  assert.equal(state.areaGroup('Build'), state.areaGroup('CI'));
  assert.notEqual(state.areaGroup('Exchange'), state.areaGroup('SPX'));
  const lease = { schemaVersion: 1, status: 'idle', owner: null, fence: 3 };
  const queue = { order: ['Q-002', 'Q-001'], todo: { 'Q-001': 'SPX', 'Q-002': 'Exchange' } };
  assert.deepEqual(state.pick({ lease, claims: {}, queue, builders: 2, nowMs: 0 }), { row: 'Q-002', area: 'Exchange' });
  assert.deepEqual(state.pick({ lease, claims: {}, queue: { order: [], todo: {} }, builders: 2, nowMs: 0 }), { row: null });
  assert.throws(() => state.claimRow({ lease, claims: {}, row: 'not a row', area: 'SPX', owner: 'claude-test-owner', builders: 2, nowMs: 0 }), e => e.code === 'BAD_ROW');
  const r = state.claimRow({ lease, claims: {}, row: 'Q-001', area: 'SPX', owner: 'claude-test-owner', builders: 2, nowMs: 0 });
  assert.equal(r.lease.owner, state.CLAIMS_OWNER);
  assert.equal(r.lease.fence, 4);
  assert.equal(r.lease.expiresAt, r.claim.expiresAt);
});

for (const source of ['claim', 'lease']) {
  test('pick skips an expired ' + source + ' while maintenance holds its branch, then resumes it', async () => {
    const { state } = await load();
    const queue = { order: ['7', '8'], todo: { '7': 'Build', '8': 'Packaging' } };
    const branch = 'feature/7-x', owner = 'previous-builder';
    const maintenance = { row: '0m-1', area: 'Docs', branch, expiresAt: T(90) };
    const claims = { [maintenance.row]: maintenance };
    const lease = { schemaVersion: 1, status: 'active', owner: state.CLAIMS_OWNER, fence: 3, expiresAt: T(90) };
    if (source === 'claim') {
      claims['7'] = { row: '7', area: 'Build', owner, branch, expiresAt: T(0) };
    } else {
      Object.assign(lease, { owner, task: '7', workBranch: 'refs/heads/' + branch, expiresAt: T(0) });
    }
    const opts = { lease, claims, queue, builders: 2, nowMs: Date.parse(T(1)) };
    const next = state.pick(opts);
    assert.deepEqual(next, { row: '8', area: 'Packaging' });
    const taken = state.claimRow({ ...opts, ...next, owner: 'next-builder', branch: 'feature/8-x', areas: queue.todo });
    assert.equal(taken.claim.row, '8');
    assert.equal(taken.claims['7'].branch, source === 'lease' ? lease.workBranch : branch);
    assert.deepEqual(state.pick({ ...opts, queue: { order: ['7'], todo: { '7': 'Build' } } }), { row: null });
    const resumed = state.pick({ ...opts, nowMs: Date.parse(T(91)) });
    assert.equal(resumed.resume.row, '7');
  });
}

test('a dead claim whose row left queue/todo never blocks a run, and the next write removes it (review of #215)', async () => {
  const { claims } = await load();
  const { clone } = repo();
  const a = clone('a'), b = clone('b'), c = clone('c');
  assert.equal(claims.run('claim', { cwd: a, now: T(0), row: 'Q-003', branch: 'feature/Q-003-x', builders: 2 }).code, 0);
  // Q-003 lands (its file leaves todo), and its run dies before release.
  for (const d of [b, c]) fs.rmSync(path.join(d, 'queue/todo/Q-003.md'));
  assert.deepEqual(claims.run('pick', { cwd: b, now: T(120), builders: 2 }).out, { row: 'Q-001', area: 'Exchange' });
  assert.equal(claims.run('claim', { cwd: b, now: T(120), row: 'Q-001', builders: 2 }).code, 0);
  assert.deepEqual(claims.run('status', { cwd: b, now: T(121), builders: 2 }).out.claims.map(x => x.row), ['Q-001']);
  // Through claim and renew too: d's checkout no longer has Q-006 (then Q-001) in todo.
  assert.equal(claims.run('claim', { cwd: c, now: T(121), row: 'Q-006', builders: 2 }).code, 0);
  const d = clone('d');
  fs.rmSync(path.join(d, 'queue/todo/Q-006.md'));
  assert.equal(claims.run('claim', { cwd: d, now: T(250), row: 'Q-004', builders: 2 }).code, 0);
  assert.deepEqual(claims.run('status', { cwd: d, now: T(250), builders: 2 }).out.claims.map(x => x.row).sort(), ['Q-001', 'Q-004']);
  fs.rmSync(path.join(d, 'queue/todo/Q-001.md'));
  assert.equal(claims.run('renew', { cwd: d, now: T(260) }).code, 0);
  assert.deepEqual(claims.run('status', { cwd: d, now: T(261), builders: 2 }).out.claims.map(x => x.row), ['Q-004']);
});

test('an expired claim nobody took: renew and assert refuse it, its owner may still release it', async () => {
  const { claims } = await load();
  const { clone } = repo();
  const a = clone('a');
  assert.equal(claims.run('claim', { cwd: a, now: T(0), row: 'Q-001', builders: 2 }).code, 0);
  assert.equal(claims.run('renew', { cwd: a, now: T(91) }).code, 3);
  assert.equal(claims.run('assert', { cwd: a, now: T(91) }).code, 3);
  assert.equal(claims.run('release', { cwd: a, now: T(92) }).code, 0);
  const st = claims.run('status', { cwd: a, now: T(93), builders: 2 }).out;
  assert.deepEqual(st.claims, []);
  assert.equal(st.lease.status, 'idle');
});

test('row claims: only the owner with its fence, only while live, never beside a run-held lease', async () => {
  const { state } = await load();
  const lease = { schemaVersion: 1, status: 'idle', owner: null, fence: 3 };
  const now = Date.parse(T(0));
  const { claims, lease: marker } = state.claimRow({ lease, claims: {}, row: 'Q-001', area: 'SPX', owner: 'claude-test-owner-a', builders: 2, nowMs: now });
  const fence = claims['Q-001'].fence;
  const ok = { lease: marker, claims, row: 'Q-001', owner: 'claude-test-owner-a', fence, nowMs: now + 60000 };
  assert.equal(state.assertClaim(ok).row, 'Q-001');
  const refused = (fn, args) => assert.throws(() => fn(args), e => e.code === 'LEASE_NOT_HELD');
  for (const fn of [state.assertClaim, state.renewClaim, state.releaseClaim]) {
    refused(fn, { ...ok, owner: 'claude-test-owner-b' });
    refused(fn, { ...ok, fence: fence + 1 });
    // A run took the old lease while the claim still stands: stop.
    refused(fn, { ...ok, lease: { schemaVersion: 1, status: 'active', owner: 'claude-test-old-run', fence: 9, expiresAt: T(60) } });
  }
  refused(state.assertClaim, { ...ok, nowMs: now + 91 * 60000 });
  refused(state.renewClaim, { ...ok, nowMs: now + 91 * 60000 });
});

test('row claims: the marker lasts until the latest live claim; a far-future claim is dead', async () => {
  const { state } = await load();
  const lease = { schemaVersion: 1, status: 'idle', owner: null, fence: 3 };
  const now = Date.parse(T(0));
  const c = (row, area, exp) => ({ schemaVersion: 1, row, area, owner: 'claude-test-owner-' + row, fence: 2, branch: null, claimedAt: T(0), lastHeartbeat: T(0), expiresAt: exp });
  for (const order of [[T(30), T(80)], [T(80), T(30)]]) {
    const claims = { 'Q-001': c('Q-001', 'SPX', order[0]), 'Q-002': c('Q-002', 'Exchange', order[1]) };
    assert.equal(state.leaseFor(lease, claims, now, 4).expiresAt, T(80));
  }
  const far = { 'Q-001': c('Q-001', 'SPX', T(60 * 24 * 365)) };
  assert.equal(state.claimLive(far['Q-001'], now), false);
  const queue = { order: ['Q-001'], todo: { 'Q-001': 'SPX' } };
  assert.equal(state.pick({ lease, claims: far, queue, builders: 1, nowMs: now }).resume.row, 'Q-001');
  assert.equal(state.claimRow({ lease, claims: far, row: 'Q-001', area: 'SPX', owner: 'claude-test-owner-x', builders: 1, nowMs: now }).claim.fence, 4);
});

test('two runs racing for one row through the command line: exactly one holds it', async () => {
  const { claims } = await load();
  const { clone } = repo();
  const dirs = ['a', 'b', 'c', 'd'].map(clone);
  const res = await Promise.all(dirs.map(d => cli(['claim', 'Q-001', '--cwd', d, '--now', T(0), '--builders', '4', '--queue', 'worktree', '--test'])));
  assert.equal(res.filter(r => r.code === 0).length, 1, JSON.stringify(res.map(r => r.out)));
  for (const r of res.filter(r => r.code !== 0)) {
    assert.equal(r.code, 3);
    assert.ok(['RACE_LOST', 'CLAIM_BUSY'].includes(r.out.error), r.out.error);
  }
  const st = claims.run('status', { cwd: dirs[0], now: T(1), builders: 4 }).out;
  assert.equal(st.claims.length, 1);
  const winner = res.find(r => r.code === 0).out;
  assert.equal(st.claims[0].fence, winner.fence);
  // The adopt check after a lost race: only the run whose owner and fence are on the branch.
  const holder = dirs[res.findIndex(r => r.code === 0)];
  assert.equal(claims.claimIsOurs(holder, 'origin', 'Q-001', winner.owner, winner.fence), true);
  assert.equal(claims.claimIsOurs(holder, 'origin', 'Q-001', 'claude-test-owner-z', winner.fence), false);
});

test('runs renewing and releasing at the same moment never stop each other', async () => {
  const { claims } = await load();
  const { clone } = repo();
  const rows = ['Q-001', 'Q-003', 'Q-004', 'Q-006'];
  const dirs = rows.map((r, i) => clone('r' + i));
  rows.forEach((row, i) => assert.equal(claims.run('claim', { cwd: dirs[i], now: T(i), row, builders: 4 }).code, 0));
  const renewed = await Promise.all(dirs.map(d => cli(['renew', '--cwd', d, '--now', T(20), '--queue', 'worktree', '--test'])));
  assert.deepEqual(renewed.map(r => r.code), [0, 0, 0, 0], JSON.stringify(renewed.map(r => r.out)));
  const released = await Promise.all(dirs.map(d => cli(['release', '--cwd', d, '--now', T(21), '--queue', 'worktree', '--test'])));
  assert.deepEqual(released.map(r => r.code), [0, 0, 0, 0], JSON.stringify(released.map(r => r.out)));
  const st = claims.run('status', { cwd: dirs[0], now: T(22), builders: 4 }).out;
  assert.deepEqual(st.claims, []);
  assert.equal(st.lease.status, 'idle');
});

/** Pushes a master branch to the stand-in GitHub holding this queue and AGENTS.md (Q-102). */
function pushMaster(origin, rows, buildersN) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'claims-master-')); made.push(d);
  sh(d, 'init', '-q');
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) sh(d, 'config', k, v);
  write(d, 'AGENTS.md', '# x\n\nBuilders: ' + buildersN + '\n');
  write(d, 'queue/ORDER.md', Object.keys(rows).join('\n') + '\n');
  for (const [id, area] of Object.entries(rows)) write(d, 'queue/todo/' + id + '.md', 'Title: Row ' + id + '\nKind: Chore\nArea: ' + area + '\nSize: S\nAdded: 2026-12-04\n---\n\n' + BODY);
  sh(d, 'add', '-f', '.'); sh(d, 'commit', '-qm', 'master');
  sh(d, 'push', '-q', '-f', origin, 'HEAD:refs/heads/master');
}

test('maintenance shares a free slot, releases for review and must win a fresh fence to resume', async () => {
  const { claims, lease } = await load();
  const { origin, clone } = repo();
  const a = clone('a'), b = clone('b'), c = clone('c');
  pushMaster(origin, ROWS, 2);
  const args = ['maintain', '--area', 'CI', '--branch', 'feature/owner-fix'];
  const take = (cwd, m) => cli([...args, '--cwd', cwd, '--now', T(m)]);
  const first = await take(a, 0);
  assert.equal(first.code, 0, JSON.stringify(first.out));
  assert.match(first.out.row, /^0m-\d+$/);
  assert.equal(claims.real('claim', { cwd: b, row: 'Q-004', now: T(1) }).out.error, 'AREA_BUSY');
  assert.equal(claims.real('claim', { cwd: b, row: 'Q-003', now: T(1) }).code, 0);
  assert.equal(lease.run('acquire', { cwd: c, now: T(1) }).code, 3);
  assert.equal(claims.real('release', { cwd: a, now: T(2) }).code, 0);
  assert.equal(claims.real('assert', { cwd: a, now: T(2) }).code, 3);
  assert.equal(claims.real('claim', { cwd: c, row: 'Q-001', now: T(2) }).code, 0);
  assert.equal((await take(a, 3)).out.error, 'BUILDERS_FULL');
  assert.equal(claims.real('release', { cwd: c, now: T(4) }).code, 0);
  const resumed = await take(a, 5);
  assert.ok(resumed.out.fence > first.out.fence);
  assert.equal((await take(c, 6)).out.error, 'CLAIM_BUSY');
  const recovered = await take(c, 96);
  assert.equal(recovered.out.resume.branch, 'feature/owner-fix');
  assert.ok(recovered.out.fence > resumed.out.fence);
  assert.equal(claims.real('renew', { cwd: a, now: T(96) }).code, 3);
  assert.equal(claims.real('release', { cwd: a, now: T(96) }).code, 3);
  assert.equal(claims.real('assert', { cwd: c, now: T(96) }).code, 0);
});

test('maintenance requires a new row, known area, feature branch and capacity on master', async () => {
  const { claims, lease } = await load();
  const { origin, clone } = repo(), cwd = clone('a');
  const opts = { cwd, now: T(0), area: 'CI', branch: 'feature/owner' };
  assert.equal(claims.real('maintain', opts).out.error, 'QUEUE_UNREADABLE');
  pushMaster(origin, ROWS, 0);
  assert.equal(claims.real('maintain', opts).out.error, 'BUILDERS_FULL');
  pushMaster(origin, ROWS, 2);
  for (const change of [{ area: 'ci' }, { branch: '' }, { branch: 'master' }, { branch: 'feature/..' },
    { row: 'Q-001' }, { queue: 'worktree' }, { builders: 5 }, { test: true, builders: 5 }]) {
    assert.equal(claims.real('maintain', { ...opts, ...change }).code, 1, JSON.stringify(change));
  }
  assert.equal(claims.real('claim', { cwd, now: T(0), row: 'Q-001', queue: 'worktree' }).code, 1);
  assert.equal(lease.run('acquire', { cwd: clone('b'), now: T(1) }).code, 0);
  assert.equal(claims.real('maintain', { ...opts, now: T(2) }).out.error, 'LEASE_BUSY');
});

test('simultaneous independent requests can retry a lost race without displacing the winner', async () => {
  const { claims } = await load();
  const { origin, clone } = repo();
  pushMaster(origin, ROWS, 2);
  const dirs = [clone('a'), clone('b')];
  const take = i => cli(['maintain', '--area', ['CI', 'Packaging'][i], '--branch', 'feature/part-' + i,
    '--cwd', dirs[i], '--now', T(0)]);
  const results = await Promise.all([take(0), take(1)]);
  for (const [i, r] of results.entries()) {
    if (r.out.error === 'RACE_LOST') assert.equal((await take(i)).code, 0);
    else assert.equal(r.code, 0, JSON.stringify(r.out));
    assert.equal(claims.real('assert', { cwd: dirs[i], now: T(1) }).code, 0);
  }
  assert.equal(claims.real('status', { cwd: dirs[0], now: T(1) }).out.live, 2);
});

test('resuming maintenance checks the saved remote SHA and never follows a changed head silently', async () => {
  const { claims } = await load();
  const { origin, clone } = repo(), cwd = clone('a');
  pushMaster(origin, ROWS, 2);
  const opts = { cwd, now: T(0), area: 'CI', branch: 'feature/review' };
  const first = claims.real('maintain', opts);
  assert.equal(first.code, 0);
  assert.equal(claims.real('renew', { cwd, branch: 'feature/different', now: T(1) }).out.error, 'BAD_BRANCH');
  const head = sh(origin, 'rev-parse', 'master');
  sh(origin, 'update-ref', 'refs/heads/feature/review', head);
  assert.equal(claims.real('release', { cwd, now: T(2) }).code, 0);
  const resume = ['maintain', '--area', 'CI', '--branch', opts.branch, '--cwd', cwd, '--now', T(3)];
  assert.equal((await cli(resume)).out.error, 'HEAD_CHANGED');
  assert.equal((await cli([...resume, '--expect-head', head])).out.row, first.out.row);
  assert.equal(claims.real('release', { cwd, now: T(4) }).code, 0);
  sh(origin, 'update-ref', 'refs/heads/feature/review', sh(origin, 'rev-parse', 'coordination/agent-lease'));
  assert.equal((await cli([...resume, '--expect-head', head])).out.error, 'HEAD_CHANGED');
  assert.equal(claims.real('status', { cwd, now: T(5) }).out.live, 0);
});

test('competing claims cannot share a branch across areas, including on renewal', async () => {
  const { claims } = await load();
  const { origin, clone } = repo();
  pushMaster(origin, ROWS, 2);
  const dirs = [clone('a'), clone('b')], rows = ['Q-001', 'Q-003'];
  const results = await Promise.all(dirs.map((cwd, i) => cli(['claim', rows[i], '--cwd', cwd,
    '--branch', 'feature/shared', '--now', T(0)])));
  assert.deepEqual(results.map(r => r.code).sort(), [0, 3]);
  const i = results.findIndex(r => r.code === 3);
  const opts = { cwd: dirs[i], row: rows[i], now: T(0.2) };
  assert.equal(claims.real('claim', { ...opts, branch: 'refs/heads/feature/shared' }).out.error, 'BRANCH_BUSY');
  assert.equal(claims.real('claim', { ...opts, branch: 'feature/other' }).code, 0);
  assert.equal(claims.real('renew', { ...opts, branch: 'feature/shared' }).out.error, 'BRANCH_BUSY');
  assert.equal(claims.real('assert', opts).out.branch, 'feature/other');
});

test('a fresh heartbeat cannot bypass fencing, pruning or marker repair', async () => {
  const { state } = await load();
  const row = 'Q-001', owner = 'claude-test-owner-a';
  const start = state.claimRow({ row, owner, area: 'CI', claims: {}, builders: 1,
    lease: { schemaVersion: 1, status: 'idle', fence: 5 }, nowMs: Date.parse(T(0)) });
  const opts = { ...start, row, owner, fence: start.claim.fence, nowMs: Date.parse(T(0.1)) };
  assert.equal(state.renewClaim(opts).unchanged, true);
  assert.throws(() => state.renewClaim({ ...opts, fence: 5 }), { code: 'LEASE_NOT_HELD' });
  const short = { ...start.lease, expiresAt: T(2) };
  assert.equal(state.renewClaim({ ...opts, lease: short }).lease.expiresAt, T(90.1));
  const dead = { ...start.claim, row: 'Q-002', expiresAt: T(0) };
  const pruned = state.renewClaim({ ...opts, claims: { ...opts.claims, 'Q-002': dead }, todo: { [row]: 'CI' } });
  assert.equal(pruned.claims['Q-002'], undefined);
  assert.equal(pruned.claim.expiresAt, T(90.1));
});

test('short renewals verify remote ownership without extending the reported expiry or writing empty heartbeats', async () => {
  const { claims, lease } = await load();
  const { origin, clone } = repo(), cwd = clone('a');
  pushMaster(origin, ROWS, 2);
  const head = () => sh(origin, 'rev-parse', 'refs/heads/coordination/agent-lease');
  for (const [run, start] of [[claims.real, 'claim'], [lease.run, 'acquire']]) {
    const opts = { cwd, row: 'Q-001', branch: 'feature/a' };
    const first = run(start, { ...opts, now: T(0) });
    assert.equal(first.code, 0);
    const before = head();
    assert.equal(run('renew', { ...opts, now: T(0.5) }).out.expiresAt, first.out.expiresAt);
    assert.equal(head(), before);
    assert.equal(run('renew', { ...opts, branch: 'feature/b', now: T(0.6) }).code, 0);
    const changed = head();
    assert.notEqual(changed, before);
    assert.equal(run('renew', { cwd, now: T(2) }).out.expiresAt, T(92));
    assert.notEqual(head(), changed);
    assert.equal(run('release', { cwd, now: T(3) }).code, 0);
  }
});

test('the command line reads the queue and Builders from current master, never from a stale checkout (Q-102)', async () => {
  const { claims } = await load();
  const { origin, clone } = repo();
  const a = clone('a'), b = clone('b');
  // No master on the remote: the command line fails closed rather than trust the checkout.
  const none = await cli(['pick', '--cwd', a, '--now', T(0)]);
  assert.equal(none.code, 1);
  assert.equal(none.out.error, 'QUEUE_UNREADABLE');
  // Master holds Q-003 (Packaging) and Q-006 (SPX) with Builders: 1; the checkouts still list Q-001 first.
  pushMaster(origin, { 'Q-006': 'SPX', 'Q-003': 'Packaging' }, 1);
  assert.deepEqual((await cli(['pick', '--cwd', a, '--now', T(0)])).out, { row: 'Q-006', area: 'SPX' });
  assert.deepEqual((await cli(['pick', '--cwd', a, '--now', T(0), '--queue', 'worktree', '--builders', '1', '--test'])).out, { row: 'Q-001', area: 'Exchange' });
  const stale = await cli(['claim', 'Q-001', '--cwd', a, '--now', T(0)]);
  assert.equal(stale.code, 1);
  assert.equal(stale.out.error, 'BAD_ROW', 'a row not in master\'s queue/todo is not claimed');
  const ok = await cli(['claim', 'Q-006', '--cwd', a, '--now', T(0), '--branch', 'feature/Q-006-x']);
  assert.equal(ok.code, 0, JSON.stringify(ok.out));
  // Master's Builders: 1 holds, though the checkout has no AGENTS.md at all.
  const full = await cli(['pick', '--cwd', b, '--now', T(1)]);
  assert.equal(full.code, 3);
  assert.deepEqual(full.out, { full: true, live: 1 });
  assert.equal((await cli(['claim', 'Q-003', '--cwd', b, '--now', T(1)])).out.error, 'BUILDERS_FULL');
  // Master moves to Builders: 2: the second run claims the other Area.
  pushMaster(origin, { 'Q-006': 'SPX', 'Q-003': 'Packaging' }, 2);
  assert.equal((await cli(['claim', 'Q-003', '--cwd', b, '--now', T(2)])).code, 0);
  // Renew reads master too; release says what comes next while rows wait.
  assert.equal((await cli(['renew', '--cwd', a, '--now', T(10)])).code, 0);
  const rel = await cli(['release', '--cwd', a, '--now', T(11)]);
  assert.equal(rel.code, 0, JSON.stringify(rel.out));
  assert.match(rel.out.next, /queue\/todo holds 2 row\(s\): end the run; the orchestrator starts the next one/);
  assert.equal(claims.run('status', { cwd: b, now: T(12), builders: 2 }).out.live, 1);
  // An unknown --queue value is a usage error, fail closed.
  assert.equal(claims.run('pick', { cwd: b, now: T(12), queue: 'elsewhere' }).code, 1);
});

test('the master read cannot be bypassed: a bare --queue, worktree outside claim, or --builders is refused (review of #216)', async () => {
  const { claims } = await load();
  const { origin, clone } = repo();
  const a = clone('a');
  pushMaster(origin, { 'Q-006': 'SPX' }, 2);
  for (const args of [['pick', '--queue'], ['pick', '--queue', '--now', T(0)], ['pick', '--queue', 'worktree'], ['renew', '--queue', 'worktree'],
    ['pick', '--builders', '5'], ['pick', '--bogus', 'x'], ['claim', 'Q-006', '--branch']]) {
    const r = await cli([...args, '--cwd', a]);
    assert.equal(r.code, 1, args.join(' ') + ' ' + JSON.stringify(r.out));
    assert.equal(r.out.error, 'USAGE', args.join(' '));
  }
  assert.deepEqual(claims.parse(['pick', '--queue']).usage, '--queue needs a value');
  // No --queue at all means master, from the API too.
  assert.deepEqual(claims.real('pick', { cwd: a, now: T(0) }).out, { row: 'Q-006', area: 'SPX' });
  // claim --queue worktree (a fix-now row) works and says so loudly.
  const fix = await cli(['claim', 'Q-001', '--queue', 'worktree', '--cwd', a, '--now', T(0)]);
  assert.equal(fix.code, 0, JSON.stringify(fix.out));
  assert.match(fix.out.warning, /^QUEUE_WORKTREE/);
});

test('a master without a queue fails closed; renew and release still go, without pruning, and say so (review of #216)', async () => {
  const { origin, clone } = repo();
  const a = clone('a');
  pushMaster(origin, { 'Q-006': 'SPX' }, 2);
  assert.equal((await cli(['claim', 'Q-006', '--cwd', a, '--now', T(0)])).code, 0);
  // Master loses its queue folder.
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'claims-noq-')); made.push(d);
  sh(d, 'init', '-q');
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) sh(d, 'config', k, v);
  write(d, 'AGENTS.md', '# x\n\nBuilders: 2\n'); sh(d, 'add', '-f', '.'); sh(d, 'commit', '-qm', 'no queue');
  sh(d, 'push', '-q', '-f', origin, 'HEAD:refs/heads/master');
  const p = await cli(['pick', '--cwd', clone('b'), '--now', T(1)]);
  assert.equal(p.code, 1);
  assert.equal(p.out.error, 'QUEUE_UNREADABLE');
  const r = await cli(['renew', '--cwd', a, '--now', T(2)]);
  assert.equal(r.code, 0, JSON.stringify(r.out));
  assert.match(r.out.warning, /^QUEUE_UNREADABLE/);
  const rel = await cli(['release', '--cwd', a, '--now', T(3)]);
  assert.equal(rel.code, 0, JSON.stringify(rel.out));
  assert.match(rel.out.warning, /^QUEUE_UNREADABLE/);
});

test('a claim taken over leaves no stale owner file once renew, assert or release finds it gone (review of #216)', async () => {
  const { claims } = await load();
  const { clone } = repo();
  const a = clone('a'), b = clone('b');
  const file = path.join(a, '.git', 'builder-claim.json');
  assert.equal(claims.run('claim', { cwd: a, now: T(0), row: 'Q-003', builders: 2 }).code, 0);
  assert.equal(claims.run('claim', { cwd: b, now: T(120), row: 'Q-003', builders: 2 }).code, 0);
  assert.ok(fs.existsSync(file));
  assert.equal(claims.run('renew', { cwd: a, now: T(121) }).code, 3);
  assert.equal(fs.existsSync(file), false, 'the stale owner file is gone');
  // A claim still ours but merely expired keeps its file (its owner may still release it).
  const c = clone('c');
  assert.equal(claims.run('claim', { cwd: c, now: T(0), row: 'Q-006', builders: 2 }).code, 0);
  assert.equal(claims.run('renew', { cwd: c, now: T(200) }).code, 3);
  assert.ok(fs.existsSync(path.join(c, '.git', 'builder-claim.json')));
  assert.equal(claims.run('release', { cwd: c, now: T(201) }).code, 0);
});

test('the tracker and the claims agree on when a claim is live', async () => {
  const { state } = await load();
  const tracker = require('../scripts/builder/tracker.cjs');
  assert.equal(tracker.MAX_AHEAD_MS, state.MAX_AHEAD_MS);
  assert.equal(tracker.CLAIMS_OWNER, state.CLAIMS_OWNER);
});
