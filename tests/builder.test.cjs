'use strict';
// The builder workflow (AGENTS.md › A run): the queue's files, the tracker, the check waiter's verdict,
// the Claude Code hooks and the git transport of the exclusive agent lease.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const queue = require('../scripts/builder/queue.cjs');
const tracker = require('../scripts/builder/tracker.cjs');
const { summarize, readVerdict, renewTool, afterRenew, renewalDue, scopeFor, reader, RENEW_FAILURES } = require('../scripts/builder/wait-checks.cjs');
test('wait-checks: master by name or by its head commit gets the release check set, anything else the review set', () => {
  assert.equal(scopeFor('master', () => { throw new Error('not read'); }), 'master');
  assert.equal(scopeFor('a'.repeat(40), () => 'a'.repeat(40)), 'master');
  assert.equal(scopeFor('b'.repeat(40), () => 'a'.repeat(40)), 'review');
  assert.equal(scopeFor('b'.repeat(40), () => { throw new Error('offline'); }), 'review');
});

test('wait-checks: a wait on master\'s head keeps the release set when master moves mid-wait', () => {
  const sha = 'a'.repeat(40); let masterReads = 0;
  const api = p => {
    if (p.endsWith('/commits/master')) return { sha: masterReads++ ? 'c'.repeat(40) : sha };
    if (p.endsWith('/check-runs')) return { total_count: 0, check_runs: [] };
    return { total_count: 0, workflow_runs: [] };
  };
  const read = reader('o/r', sha, api);
  const first = read(), second = read();
  assert.equal(masterReads, 1);
  assert.deepEqual(second.pending, first.pending);
});

test('passive checks never renew a lock, active waits still heartbeat', () => {
  assert.equal(renewalDue(['sha', '--read-only'], 90 * 60000), false);
  assert.equal(renewalDue(['sha'], 11 * 60000), true);
  assert.equal(renewalDue(['sha'], 9 * 60000), false);
});
const guard = require('../.claude/hooks/push-guard.js');
const canary = require('../.claude/hooks/canary.js');

function tmp(name) { return fs.mkdtempSync(path.join(os.tmpdir(), 'builder-' + name + '-')); }
function write(dir, rel, text) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
const BODY = 'The words this row is built from, copied word for word from the backlog.\n';
const row = (extra = '') => 'Title: A part\nKind: Engine\nArea: Setup\nSize: S\nAdded: 2026-11-23\n' + extra + '---\n\n' + BODY;

test('the repository queue passes its own lint', () => {
  assert.deepEqual(queue.lint(root), []);
});

test('maintenance IDs stay out of the persistent queue', () => {
  const d = tmp('reserved');
  write(d, 'queue/ORDER.md', '0m-123\n');
  write(d, 'queue/todo/0m-123.md', row());
  assert.match(queue.lint(d).join('\n'), /reserved for maintenance/);
});

test('every queue row in ORDER.md is a todo file and the next row is the first of them', () => {
  const { rows, order } = queue.readQueue(root);
  const todo = rows.todo.map(r => r.id);
  // An empty queue is a legitimate state (AGENTS.md › A run, step 7): next is null.
  assert.equal(queue.next(root), order.find(id => todo.includes(id)) || null);
  for (const id of rows.todo.map(r => r.id)) assert.ok(order.includes(id), id + ' is not in ORDER.md');
});

test('an empty queue has no next row and passes lint', () => {
  const d = tmp('empty');
  write(d, 'queue/ORDER.md', '');
  write(d, 'queue/blocked/5f.md', row('Blocked: waits on a part\n'));
  assert.equal(queue.next(d), null);
  assert.deepEqual(queue.lint(d), []);
  assert.deepEqual(queue.FOLDERS, ['todo', 'needs-you', 'blocked']);
  write(d, 'queue/later/5g.md', row());
  write(d, 'queue/blocked/5h.md', row('Blocked: x\nLink: https://claude.ai/x\n'));
  const p = queue.lint(d).join('\n');
  assert.match(p, /queue\/later: not a queue folder \(todo, needs-you, blocked\)/);
  assert.match(p, /5h\.md: unknown header line "Link"/);
});

test('lint names a bad header, a missing rule line, a short body and an unordered todo file', () => {
  const d = tmp('lint');
  write(d, 'queue/ORDER.md', '5b\n');
  write(d, 'queue/todo/5b.md', row());
  write(d, 'queue/todo/5c.md', 'Title: x\nKind: Wish\nArea: Moon\nSize: XL\nAdded: soon\n');
  write(d, 'queue/needs-you/5d.md', row());
  write(d, 'queue/blocked/5e.md', row());
  const p = queue.lint(d).join('\n');
  assert.match(p, /5c\.md: no "---" line/);
  assert.match(p, /5c\.md: Kind must be/);
  assert.match(p, /5c\.md: Area must be/);
  assert.match(p, /5c\.md: Size must be/);
  assert.match(p, /5c\.md: Added must be/);
  assert.match(p, /5c\.md: below the "---" line/);
  assert.match(p, /5c\.md is not in ORDER\.md/);
  assert.match(p, /5d\.md: a needs-you file has a "Needs you:" sentence/);
  assert.match(p, /5e\.md: a blocked file has a "Blocked:" line/);
  assert.doesNotMatch(p, /todo\/5b\.md/);
});

test('a queue file checked out with CRLF line endings (Windows) reads the same', () => {
  const d = tmp('crlf');
  write(d, 'queue/ORDER.md', '5b\r\n');
  write(d, 'queue/todo/5b.md', row().replace(/\n/g, '\r\n'));
  assert.deepEqual(queue.lint(d), []);
  assert.equal(queue.readQueue(d).rows.todo[0].fields.Title, 'A part');
});

test('lint refuses anything private in a public queue', () => {
  const cases = {
    'an email address': 'Ask someone@example.org about it.',
    'an IP address': 'The board is at 10.1.2.3 on the LAN.',
    'a Google Drive or Docs link': 'See drive.google.com/drive/folders/x',
    'a link to example.com': 'See https://example.com/page',
    'an id like a Drive id': 'Folder 1AbCdEfGhIjKlMnOpQrStUvWxYz012345'
  };
  for (const [kind, text] of Object.entries(cases)) {
    assert.deepEqual(queue.privateHits(text).slice(0, 1), [kind], kind);
  }
  // What the queue legitimately holds stays allowed.
  for (const ok of ['merged as `8053f7db6898930af7786c712bb0dd70e1e0c075`', 'https://github.com/tris10rouse/x/pull/81',
    'https://claude.ai/artifact/abc', 'job 136463119504', 'RECEIVER_START_TIMEOUT', 'actual-exchange-activation-private-ndi',
    'scripts/smoke-exchange-activation-windows.cjs', 'Node 22.23.4', 'feature/be-081-exchange-activation-windows']) {
    assert.deepEqual(queue.privateHits(ok), [], ok);
  }
  const d = tmp('private');
  write(d, 'queue/ORDER.md', '5b\n');
  write(d, 'queue/todo/5b.md', row() + 'Mail a.student@example.org\n');
  assert.match(queue.lint(d).join('\n'), /holds an email address \(this repository is public\)/);
});

test('the tracker reports who is building, the queue, merged pull requests and Builders', () => {
  const d = tmp('tracker');
  write(d, 'AGENTS.md', '# x\n\nBuilders: 1\n');
  write(d, 'queue/ORDER.md', '5c\n5b\n');
  write(d, 'queue/todo/5b.md', row());
  write(d, 'queue/todo/5c.md', row().replace('A part', 'Another part'));
  write(d, 'queue/needs-you/Q-001.md', row('Needs you: Pick one of two designs.\nLink: https://claude.ai/artifact/abc\n'));
  const now = '2026-11-23T12:00:00Z';
  const log = 'Wait for late answers (#83)\t2026-11-20T19:44:00Z\nOld thing (#10)\t2026-11-01T00:00:00Z\nNo PR number\t2026-11-22T00:00:00Z';
  const lease = { status: 'active', task: '5b', workBranch: 'feature/5b-setup', acquiredAt: '2026-11-23T11:00:00Z', expiresAt: '2026-11-23T12:30:00Z' };
  const t = tracker.track({ root: d, now, lease, log });
  assert.deepEqual(t.building, [{ row: '5b', area: 'Setup', branch: 'feature/5b-setup', since: '2026-11-23T11:00:00Z', until: '2026-11-23T12:30:00Z', lease: true }]);
  assert.deepEqual(t.next.map(r => r.id), ['5c', '5b']);
  assert.equal(t.needsYou[0].sentence, 'Pick one of two designs.');
  assert.deepEqual(t.merged, [{ title: 'Wait for late answers', pr: 83, date: '2026-11-20' }]);
  assert.equal(t.builders, 1);
  assert.equal(t.counts.todo, 2);
  assert.deepEqual(tracker.track({ root: d, now, lease: { ...lease, expiresAt: '2026-11-23T11:59:00Z' }, log }).building, []);
});

test('the tracker lists every live row claim (row, Area, branch, since), never a dead or far-future one (Q-102)', () => {
  const d = tmp('tracker-claims');
  write(d, 'AGENTS.md', '# x\n\nBuilders: 2\n');
  write(d, 'queue/ORDER.md', '5b\n');
  write(d, 'queue/todo/5b.md', row());
  const now = '2026-11-23T12:00:00Z';
  const claim = (r, area, since, until) => ({ schemaVersion: 1, row: r, area, owner: 'claude-test-owner-' + r, fence: 3, branch: 'feature/' + r + '-x', claimedAt: since, lastHeartbeat: since, expiresAt: until });
  // While claims are live the lease file carries the claims' own marker: that is not a run's lease.
  const marker = { schemaVersion: 1, status: 'active', owner: 'row-claims', task: 'row claims: Q-001, Q-002', workBranch: null, acquiredAt: '2026-11-23T11:00:00Z', expiresAt: '2026-11-23T13:20:00Z' };
  const claims = [claim('Q-002', 'SPX', '2026-11-23T11:30:00Z', '2026-11-23T13:00:00Z'), claim('Q-001', 'Exchange', '2026-11-23T11:00:00Z', '2026-11-23T13:20:00Z'),
    claim('Q-003', 'Packaging', '2026-11-23T09:00:00Z', '2026-11-23T10:30:00Z'), claim('Q-004', 'Docs', '2026-11-23T11:00:00Z', '2026-11-24T12:00:00Z')];
  const t = tracker.track({ root: d, now, lease: marker, claims, log: '' });
  assert.deepEqual(t.building, [
    { row: 'Q-001', area: 'Exchange', branch: 'feature/Q-001-x', since: '2026-11-23T11:00:00Z', until: '2026-11-23T13:20:00Z' },
    { row: 'Q-002', area: 'SPX', branch: 'feature/Q-002-x', since: '2026-11-23T11:30:00Z', until: '2026-11-23T13:00:00Z' }
  ]);
  assert.equal(t.builders, 2);
});

test('AGENTS.md names Builders and the section A run', () => {
  const text = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  assert.match(text, /^Builders: \d+$/m);
  assert.match(text, /^## A run$/m);
  assert.equal(tracker.builders(root) >= 0, true);
});

const skill = name => fs.readFileSync(path.join(root, '.claude/skills', name, 'SKILL.md'), 'utf8');
function skillSection(name, heading) {
  const text = skill(name), at = text.indexOf(heading);
  assert.ok(at >= 0, name + ' skill has ' + heading);
  const next = text.indexOf('\n## ', at + heading.length);
  return text.slice(at, next < 0 ? text.length : next);
}

test('AGENTS.md: a subagent run never starts a session and leaves notifications to the orchestrator', () => {
  const text = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const run = text.slice(text.indexOf('## A run'), text.indexOf('## The orchestrator'));
  assert.match(run, /started as a subagent of the orchestrator: you never start another run or session and send no push notification yourself/);
  assert.match(run, /^11\. Release the claim and end: the orchestrator starts the next run\.$/m);
  assert.doesNotMatch(text, /create_session/);
  assert.match(run, /`Notify: <message>`/);
  assert.match(skillSection('builders', '## The orchestrator'), /send each `Notify: <message>` line as one push notification/);
});

test('AGENTS.md: the run picks and claims a row with claims.mjs and says what each answer means (Q-102)', () => {
  const text = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const run = text.slice(text.indexOf('## A run'), text.indexOf('## The orchestrator'));
  const orch = skillSection('builders', '## The orchestrator');
  { const n = tracker.builders(root); assert.ok(Number.isInteger(n) && n >= 0, "Builders: N is a whole number (0 stops the builders)"); }
  assert.match(run, /^4\. \*\*Pick:\*\* `node scripts\/builder\/claims\.mjs pick`/m);
  assert.match(run, /^5\. \*\*Claim it:\*\* `node scripts\/builder\/claims\.mjs claim <row> --branch feature\/<row>-<short-name>`/m);
  assert.match(run, /exit 3 `RACE_LOST`, `CLAIM_BUSY` or `AREA_BUSY` straight after your own pick[^\n]*Back to step 4 \(pick again\), at most 3 times; then end with one line/);
  assert.match(run, /exit 3 `BUILDERS_FULL`: end at once with one line/);
  assert.match(run, /renew the claim \*\*immediately before\*\* you end your turn with the one line `Review: #<n> <full sha>`/);
  assert.match(run, /a queue-only pull request lands without one/);
  assert.match(run, /exit 3 `\{"full": true\}`: N live claims already\. End at once with one line/);
  assert.match(run, /exit 1 `CORRUPT_LEASE`[^\n]*fail closed[^\n]*`claims\.mjs repair <row or path>`/);
  assert.match(run, /a run's queue must be current master/);
  assert.match(run, /\*\*Renew\*\* \(`node scripts\/builder\/claims\.mjs renew`\) at least every 15 minutes and before every push/);
  assert.match(run, /\*\*Release\*\* \(`node scripts\/builder\/claims\.mjs release`\) at the end of every run, also when the run fails/);
  assert.match(run, /own clone of origin in a new scratch folder/);
  assert.match(run, /`Review: #<n> <full sha>`/);
  assert.doesNotMatch(run, /lease-git\.mjs (acquire|renew)/, 'a run no longer takes the exclusive lease');
  // The orchestrator: up to N runs, each in its own clone, when a run ends or the owner speaks, never on a timer.
  assert.match(orch, /never on a timer/);
  assert.match(orch, /^1\. \*\*Start runs, up to N, one at a time:\*\*/m);
  assert.match(orch, /Start the next one only once `claims\.mjs status` shows the first one's claim, or the first one has ended/);
  assert.doesNotMatch(orch, /by themselves/);
  assert.match(orch, /Count live claims with `claims\.mjs status`/);
  assert.match(orch, /never two runs in the session's own checkout under `\/home\/user\/` or in one checkout/);
  assert.match(orch, /\*\*When a run ends with `Review: #<n> <sha>`\*\*/);
  assert.match(orch, /\*\*No watchdog\*\*/);
  assert.doesNotMatch(orch, /Count this chat's unfinished runs/);
  // The Builder run prompt stays exact.
  assert.ok(skill('builders').includes('then a new line and `You are a builder for this repository, started as a subagent of the orchestrator. Read AGENTS.md and follow its section "A run" exactly: one request, then stop. If AGENTS.md has no section "A run", do nothing and end.`'));
});

test('AGENTS.md stays small: the orchestrator lives in the builders skill and npm run check caps the file at 16 KB', () => {
  const text = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const docsSize = require('../scripts/builder/docs-size.cjs');
  assert.deepEqual(docsSize.check(root), []);
  assert.equal(docsSize.CAPS['AGENTS.md'], 16 * 1024);
  const d = tmp('docs-size');
  write(d, 'AGENTS.md', 'x'.repeat(16 * 1024 + 1));
  assert.match(docsSize.check(d).join('\n'), /^AGENTS\.md: 16385 bytes, over its cap of 16384/);
  assert.match(fs.readFileSync(path.join(root, 'scripts/validate.cjs'), 'utf8'), /scripts\/builder\/docs-size\.cjs/);
  const orch = text.slice(text.indexOf('## The orchestrator'));
  assert.match(orch, /\.claude\/skills\/builders\/SKILL\.md` › The orchestrator/);
  assert.doesNotMatch(orch, /^\d\. /m);
  assert.match(text, /never read whole a file over 40 KB/);
  assert.match(text, /scripts\/builder\/notes\.cjs/);
  for (const t of [text, skill('builders')]) assert.doesNotMatch(t, /hourly/i);
  assert.doesNotMatch(skill('builders'), /every 4 hours|watchdog turn/i);
});

test('builders skill: the orchestrator picks models, shares one diff and clone per round, and a Sonnet screen checker looks at pages', () => {
  const models = skillSection('builders', '## Models');
  assert.match(models, /a run never picks its own/i);
  assert.match(models, /`model` and `effort`/);
  assert.match(models, /`sonnet` \+ `medium` by default/);
  assert.match(models, /`sonnet` \+ `low`.*mechanical/);
  assert.match(models, /`opus` \+ `low`.*diagnosis/);
  assert.match(models, /`opus` \+ `medium`.*live playout/);
  assert.match(models, /`Model: opus` overrides/);
  assert.match(models, /one of the three reviewers.*`opus`/);
  assert.match(models, /re-pick.*before claiming/);
  assert.doesNotMatch(models, /every other row/);
  const round = skillSection('builders', '## Review round');
  assert.match(round, /to one file/);
  assert.match(round, /one read-only clone of origin at `<sha>`/);
  assert.match(round, /not an extra one\) is the \*\*screen checker\*\*, a Sonnet agent/);
  assert.match(skillSection('builders', '## The orchestrator'), /Its fixes get no second full round/);
  const run = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8').split('## A run')[1];
  assert.match(run, /Never escalate flaky checks or infrastructure failures/);
  assert.match(run, /retried once on Opus/);
  assert.match(run, /return for model selection before claiming/);
  assert.match(run, /^12\. [^\n]*"You run on Sonnet\." that still fails the same regression after one focused fix keeps the row in `queue\/todo\/` with `Model: opus`/m);
});

test('lint: a row may ask for Opus with "Model: opus", and nothing else', () => {
  const d = tmp('lint-model');
  write(d, 'queue/ORDER.md', 'Q-201\nQ-202\n');
  write(d, 'queue/todo/Q-201.md', row('Model: opus\n'));
  write(d, 'queue/todo/Q-202.md', row('Model: sonnet\n'));
  assert.deepEqual(queue.lint(d), ['queue/todo/Q-202.md: Model, when present, is opus']);
});

test('lint knows the claims: no building folder and no Claimed line in the queue (Q-102)', () => {
  const d = tmp('lint-claims');
  write(d, 'queue/ORDER.md', '5b\n');
  write(d, 'queue/todo/5b.md', 'Claimed: 2026-12-04T10:00:00Z some-session\n' + row());
  write(d, 'queue/building/5c.md', row());
  const p = queue.lint(d).join('\n');
  assert.match(p, /queue\/todo\/5b\.md: a claim is a file on the coordination branch \(claims\.mjs\), never a "Claimed:" line/);
  assert.match(p, /queue\/building: there is no building folder/);
  // The same queue read from a commit gives the same rows as read from the files.
  const r = tmp('lint-ref');
  sh(r, 'init', '-q');
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) sh(r, 'config', k, v);
  write(r, 'queue/ORDER.md', '5c\n5b\n');
  write(r, 'queue/todo/5b.md', row());
  write(r, 'queue/todo/5c.md', row().replace('Setup', 'SPX'));
  write(r, 'queue/blocked/5a.md', row('Blocked: later\n'));
  sh(r, 'add', '-f', '.'); sh(r, 'commit', '-qm', 'q');
  write(r, 'queue/todo/5d.md', row());
  const files = queue.readQueue(r), at = queue.readQueueAt(r, 'HEAD');
  assert.deepEqual(at.order, ['5c', '5b']);
  assert.deepEqual(at.rows.todo.map(x => [x.id, x.fields.Area]), [['5b', 'Setup'], ['5c', 'SPX']]);
  assert.deepEqual(at.rows.blocked.map(x => x.id), ['5a']);
  assert.deepEqual(files.rows.todo.map(x => x.id), ['5b', '5c', '5d'], 'the files hold the uncommitted row; the commit does not');
});

test('the check waiter renews the claim when the checkout holds one, else the lease (Q-102)', () => {
  const r = tmp('renew');
  sh(r, 'init', '-q');
  assert.equal(renewTool(r), 'lease-git.mjs');
  fs.writeFileSync(path.join(r, '.git', 'builder-claim.json'), '{"owner":"claude-test-owner-a","fence":5,"row":"Q-001"}\n');
  assert.equal(renewTool(r), 'claims.mjs');
  // Both files: the one the coordination branch still names wins (a stale claim file never hijacks a lease write).
  fs.writeFileSync(path.join(r, '.git', 'builder-lease.json'), '{"owner":"claude-test-owner-b","fence":9}\n');
  assert.equal(renewTool(r, () => ({ lease: { status: 'active', owner: 'claude-test-owner-b', fence: 9 } })), 'lease-git.mjs');
  assert.equal(renewTool(r, () => ({ lease: { status: 'active', owner: 'row-claims', fence: 9 } })), 'claims.mjs');
});

test('the check waiter never counts a failed renew as renewed, and stops after three in a row (review of #216)', () => {
  assert.deepEqual(afterRenew(0, 2), { action: 'renewed', failures: 0 });
  assert.deepEqual(afterRenew(3, 0), { action: 'lost', failures: 0 });
  assert.deepEqual(afterRenew(1, 0), { action: 'retry', failures: 1 });
  assert.deepEqual(afterRenew(1, 1), { action: 'retry', failures: 2 });
  assert.deepEqual(afterRenew(1, 2), { action: 'stop', failures: 3 });
  assert.equal(RENEW_FAILURES, 3);
  const src = fs.readFileSync(path.join(root, 'scripts', 'builder', 'wait-checks.cjs'), 'utf8');
  assert.match(src, /if \(r\.action === 'renewed'\) lastRenew = Date\.now\(\);/, 'only a renew that worked restarts the 10 minutes');
});

test('the check waiter is green only when every newest check finished well', () => {
  const run = (name, status, conclusion, started_at = '2026-11-23T00:00:00Z') => ({ name, status, conclusion, started_at });
  assert.equal(summarize([]).done, false);
  assert.equal(summarize([run('a', 'completed', 'success'), run('b', 'in_progress', null)]).done, false);
  const green = summarize([run('a', 'completed', 'success'), run('b', 'completed', 'skipped'), run('c', 'completed', 'neutral')]);
  assert.equal(green.green, true);
  const red = summarize([run('a', 'completed', 'success'), run('b', 'completed', 'failure'), run('c', 'completed', 'cancelled')]);
  assert.equal(red.green, false);
  assert.deepEqual(red.failed, ['b', 'c']);
  // A rerun replaces the older result of the same check only when it is newer.
  const rerun = summarize([run('a', 'completed', 'failure', '2026-11-23T00:00:00Z'), run('a', 'completed', 'success', '2026-11-23T01:00:00Z')]);
  assert.equal(rerun.green, true);
});

test('the check waiter never reads GREEN while a workflow run of the commit has not finished (Q-003)', () => {
  const SHA = 'a'.repeat(40);
  const check = (name, suite, status = 'completed', conclusion = 'success') => ({ name, status, conclusion, started_at: '2026-11-23T00:00:00Z', check_suite: { id: suite } });
  const wf = (name, suite, status, conclusion = null) => ({ name, status, conclusion, check_suite_id: suite });
  const stub = (checks, workflows) => p => {
    if (p.endsWith('/commits/' + SHA + '/check-runs')) return { check_runs: checks };
    if (p.endsWith('/actions/runs')) return { workflow_runs: workflows };
    throw new Error('unexpected ' + p);
  };
  const four = [check('a', 1), check('b', 1), check('c', 2), check('d', 2)];
  // Four finished green check runs, one workflow still queued with no jobs yet: RUNNING, not GREEN.
  const early = readVerdict('o/r', SHA, stub(four, [wf('One', 1, 'completed', 'success'), wf('Two', 2, 'completed', 'success'), wf('Slow', 3, 'queued')]));
  assert.equal(early.green, false);
  assert.equal(early.done, false);
  assert.deepEqual(early.pending, ['Slow']);
  // Every check run finished, but its workflow run still reports in progress: not done either.
  const finishing = readVerdict('o/r', SHA, stub(four, [wf('One', 1, 'completed', 'success'), wf('Two', 2, 'in_progress')]));
  assert.equal(finishing.done, false);
  // The same after the slow workflow's jobs finish green: GREEN.
  const later = readVerdict('o/r', SHA, stub(four.concat([check('e', 3)]), [wf('One', 1, 'completed', 'success'), wf('Two', 2, 'completed', 'success'), wf('Slow', 3, 'completed', 'success')]));
  assert.equal(later.green, true);
  assert.equal(later.count, 5);
  // A workflow that ended badly without creating any job is a failure, named by the workflow.
  const broken = readVerdict('o/r', SHA, stub(four, [wf('One', 1, 'completed', 'success'), wf('Two', 2, 'completed', 'success'), wf('Bad', 3, 'completed', 'startup_failure')]));
  assert.equal(broken.done, true);
  assert.equal(broken.green, false);
  assert.deepEqual(broken.failed, ['Bad']);
  // A run cancelled before any job and replaced by a newer run of the same workflow and event does not count.
  const replaced = readVerdict('o/r', SHA, stub(four.concat([check('e', 4)]), [wf('One', 1, 'completed', 'success'), wf('Two', 2, 'completed', 'success'),
    Object.assign(wf('Slow', 3, 'completed', 'cancelled'), { workflow_id: 9, event: 'push', run_number: 5 }),
    Object.assign(wf('Slow', 4, 'completed', 'success'), { workflow_id: 9, event: 'push', run_number: 6 })]));
  assert.equal(replaced.green, true);
  // A branch name is resolved to its commit before the workflow runs are read.
  const seen = [];
  const named = readVerdict('o/r', 'master', p => { seen.push(p); return p.endsWith('/commits/master') ? { sha: SHA } : stub(four, [wf('One', 1, 'completed', 'success'), wf('Two', 2, 'completed', 'success')])(p); });
  assert.equal(named.green, true);
  assert.ok(seen.some(p => p.endsWith('/commits/master')));
});

test('the push guard denies every force push and every push to the default branch', () => {
  const deny = (c, cur = 'feature/x') => assert.ok(guard.reason(c, cur), c);
  const allow = (c, cur = 'feature/x') => assert.equal(guard.reason(c, cur), '', c);
  deny('git push --force origin feature/x');
  deny('git push -f origin feature/x');
  deny('git push --force-with-lease origin feature/x');
  deny('git push origin +feature/x');
  deny('git push origin HEAD:master');
  deny('git push origin feature/x:refs/heads/main');
  deny('git -C /some/dir push origin master');
  deny('cd x && git push -u origin master');
  deny('git push --all origin');
  deny('git push', 'master');
  allow('git push -u origin feature/be-090-x');
  allow('git push', 'feature/x');
  allow('git commit -m "then push to master by PR"');
  const out = guard.decide({ tool_name: 'Bash', tool_input: { command: 'git push origin HEAD:master' } }, 'feature/x');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(guard.decide({ tool_name: 'Read', tool_input: {} }, 'master'), null);
});

test('the canary adds the line HOOKS ON and the settings load both hooks', () => {
  assert.equal(canary.output().hookSpecificOutput.additionalContext, 'HOOKS ON');
  const s = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
  assert.match(JSON.stringify(s.hooks.SessionStart), /canary\.js/);
  assert.match(JSON.stringify(s.hooks.PreToolUse), /push-guard\.js/);
  // The generic folders carry nothing specific to one project.
  for (const dir of ['.claude/hooks', '.claude/skills/run', '.claude/skills/builders']) {
    for (const f of fs.readdirSync(path.join(root, dir))) {
      assert.doesNotMatch(fs.readFileSync(path.join(root, dir, f), 'utf8'), /PiRaiders/i, dir + '/' + f);
    }
  }
});

// The lease over plain git, against a local bare repository standing in for GitHub.
function sh(cwd, ...args) { return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim(); }
function leaseRepo() {
  const d = tmp('lease'), origin = path.join(d, 'origin.git'), seed = path.join(d, 'seed');
  sh(d, 'init', '-q', '--bare', origin);
  sh(d, 'init', '-q', seed);
  for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) sh(seed, 'config', k, v);
  write(seed, 'agent/lease.json', JSON.stringify({ schemaVersion: 1, status: 'idle', owner: null, fence: 7, task: null, workBranch: null,
    acquiredAt: null, lastHeartbeat: null, expiresAt: null, releasedAt: null }, null, 2) + '\n');
  sh(seed, 'add', '.'); sh(seed, 'commit', '-q', '-m', 'seed');
  sh(seed, 'push', '-q', origin, 'HEAD:refs/heads/coordination/agent-lease');
  const clone = name => {
    const c = path.join(d, name);
    sh(d, 'clone', '-q', origin, c);
    for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) sh(c, 'config', k, v);
    return c;
  };
  return { origin, clone };
}

test('the git lease: one writer at a time, fence increases, renew carries the row, release frees it', async () => {
  const { run } = await import('../scripts/builder/lease-git.mjs');
  const { clone } = leaseRepo();
  const a = clone('a'), b = clone('b');
  const t0 = '2026-11-23T10:00:00.000Z';
  const first = run('acquire', { cwd: a, now: t0 });
  assert.equal(first.code, 0, JSON.stringify(first.out));
  assert.equal(first.out.fence, 8);
  assert.equal(first.out.resume, null);
  const second = run('acquire', { cwd: b, now: '2026-11-23T10:05:00.000Z' });
  assert.equal(second.code, 3);
  assert.equal(second.out.error, 'LEASE_BUSY');
  assert.equal(run('assert', { cwd: b }).code, 3, 'a clone without the lease cannot assert it');
  const claim = run('renew', { cwd: a, now: '2026-11-23T10:10:00.000Z', task: '5b', branch: 'feature/5b-setup' });
  assert.equal(claim.code, 0, JSON.stringify(claim.out));
  assert.equal(claim.out.task, '5b');
  assert.equal(claim.out.expiresAt, '2026-11-23T11:40:00.000Z');
  // The first run dies holding the row; after expiry the next run takes over with fence + 1 and is told to resume it.
  const taken = run('acquire', { cwd: b, now: '2026-11-23T12:00:00.000Z' });
  assert.equal(taken.code, 0, JSON.stringify(taken.out));
  assert.equal(taken.out.fence, 9);
  assert.deepEqual(taken.out.resume, { task: '5b', workBranch: 'feature/5b-setup', owner: first.out.owner });
  // The woken first owner has lost the lease and can neither renew nor release.
  assert.equal(run('renew', { cwd: a, now: '2026-11-23T12:01:00.000Z' }).code, 3);
  assert.equal(run('release', { cwd: a, now: '2026-11-23T12:01:00.000Z' }).code, 3);
  write(b, 'queue/todo/Q-999.md', 'Title: made up\n');
  const freed = run('release', { cwd: b, now: '2026-11-23T12:02:00.000Z' });
  assert.equal(freed.code, 0, JSON.stringify(freed.out));
  // Release reminds the run to start the next one while rows wait (the chain stalled three times on Dec 1 without it).
  assert.match(freed.out.next, /queue\/todo holds 1 row\(s\): start the next builder run with create_session/);
  const st = run('status', { cwd: a, now: '2026-11-23T12:03:00.000Z' });
  assert.equal(st.out.status, 'idle');
  assert.equal(st.out.fence, 9);
  assert.equal(st.out.busy, false);
});

test('the git lease loses a race instead of overwriting: the push is a fast-forward only', async () => {
  const { readLease, writeLease } = await import('../scripts/builder/lease-git.mjs');
  const { clone } = leaseRepo();
  const a = clone('a'), b = clone('b');
  const ra = readLease(a), rb = readLease(b);
  assert.equal(ra.head, rb.head);
  writeLease(a, 'origin', ra.head, { ...ra.lease, status: 'active', owner: 'claude-test-owner-a', fence: 8, expiresAt: '2099-01-01T00:00:00.000Z' }, 'a');
  assert.throws(() => writeLease(b, 'origin', rb.head, { ...rb.lease, status: 'active', owner: 'claude-test-owner-b', fence: 8, expiresAt: '2099-01-01T00:00:00.000Z' }, 'b'),
    e => e.code === 'RACE_LOST');
  assert.equal(readLease(b).lease.owner, 'claude-test-owner-a');
});

test('the git lease fails closed on a missing or corrupt lease file', async () => {
  const { run } = await import('../scripts/builder/lease-git.mjs');
  const { clone } = leaseRepo();
  const a = clone('a');
  sh(a, 'checkout', '-q', 'coordination/agent-lease');
  write(a, 'agent/lease.json', '{ not json');
  sh(a, 'commit', '-qam', 'corrupt'); sh(a, 'push', '-q', 'origin', 'HEAD:coordination/agent-lease');
  const r = run('acquire', { cwd: a });
  assert.equal(r.code, 1);
  assert.equal(r.out.error, 'CORRUPT_LEASE');
});

test('the archive check: the repository passes; an archived path that comes back or is named elsewhere fails', () => {
  const archive = require('../scripts/builder/archive-check.cjs');
  assert.deepEqual(archive.check(root), []);
  const listed = archive.archived(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'));
  assert.ok(listed.length >= 8, 'the Archive row lists the removed paths');
  const r = tmp('archive');
  sh(r, 'init', '-q');
  write(r, 'AGENTS.md', '# x\n\n| What | Where |\n|---|---|\n| Archive | Removed, last at commit abc: `docs/old/HANDOFF_NOTE.md`, `queue/shelf/` |\n');
  write(r, 'README.md', 'Plain text.\n');
  sh(r, 'add', '-f', '.');
  assert.deepEqual(archive.check(r), []);
  write(r, 'docs/guide.md', 'See HANDOFF_NOTE for history.\nOld rows sit in queue/shelf.\n');
  write(r, 'queue/shelf/Q-001.md', 'x\n');
  sh(r, 'add', '-f', '.');
  const p = archive.check(r).join('\n');
  assert.match(p, /queue\/shelf\/: archived, yet it is back in the tree/);
  assert.match(p, /docs\/guide\.md:1: names archived HANDOFF_NOTE/);
  assert.match(p, /docs\/guide\.md:2: names archived queue\/shelf/);
  write(r, 'AGENTS.md', '# x\n');
  assert.deepEqual(archive.check(r), ['AGENTS.md: no "| Archive |" row in Links']);
});
