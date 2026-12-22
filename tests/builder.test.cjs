'use strict';
// The development workflow: the check waiter's verdict, the push guard, the guide's size and the archive check.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const { summarize, readVerdict, scopeFor, reader } = require('../scripts/builder/wait-checks.cjs');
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

const guard = require('../.claude/hooks/push-guard.js');

function tmp(name) { return fs.mkdtempSync(path.join(os.tmpdir(), 'builder-' + name + '-')); }
function write(dir, rel, text) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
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

test('the settings load the push guard', () => {
  const s = JSON.parse(fs.readFileSync(path.join(root, '.claude/settings.json'), 'utf8'));
  assert.match(JSON.stringify(s.hooks.PreToolUse), /push-guard\.js/);
});

test('AGENTS.md stays under its size cap and names no removed queue or claim tool', () => {
  const text = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  const docsSize = require('../scripts/builder/docs-size.cjs');
  assert.deepEqual(docsSize.check(root), []);
  assert.equal(docsSize.CAPS['AGENTS.md'], 16 * 1024);
  const d = tmp('docs-size');
  write(d, 'AGENTS.md', 'x'.repeat(16 * 1024 + 1));
  assert.match(docsSize.check(d).join('\n'), /^AGENTS\.md: 16385 bytes, over its cap of 16384/);
  assert.match(fs.readFileSync(path.join(root, 'scripts/validate.cjs'), 'utf8'), /scripts\/builder\/docs-size\.cjs/);
  assert.match(text, /Never skip, loosen or delete a test to get green/);
  for (const file of ['AGENTS.md', 'CLAUDE.md', '.claude/skills/land/SKILL.md'])
    assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), /claims\.mjs|lease-git|queue\/ORDER|Builders: \d/, file);
  assert.match(text, /^## Review depth$/m);
  assert.equal(fs.existsSync(path.join(root, 'queue')), false);
});

function sh(cwd, ...args) { return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim(); }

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
