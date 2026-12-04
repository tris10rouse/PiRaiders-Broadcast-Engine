#!/usr/bin/env node
'use strict';
/**
 * Status of the builders as one JSON object (the "status" answer of the builders skill):
 * building (every live row claim on the coordination branch, and a run holding the old exclusive lease),
 * needs-you, the next 5 rows, pull requests merged in 7 days, counts per folder and Builders: N from
 * AGENTS.md. Reads only the repository and git.
 *   node scripts/builder/tracker.cjs [--now ISO] [--ref origin/master] [--remote origin]
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { readQueue, FOLDERS } = require('./queue.cjs');

function buildersIn(text) {
  const m = /^Builders:\s*(\d+)\s*$/m.exec(String(text || ''));
  return m ? Number(m[1]) : null;
}
function builders(root) {
  const f = path.join(root, 'AGENTS.md');
  return fs.existsSync(f) ? buildersIn(fs.readFileSync(f, 'utf8')) : null;
}

/** As scripts/lib/row-claims.mjs: the claims' own lease owner, and no claim live further ahead than 180 minutes. */
const CLAIMS_OWNER = 'row-claims';
const MAX_AHEAD_MS = 180 * 60000;
function live(expiresAt, now) {
  const t = Date.parse(expiresAt);
  return Number.isFinite(t) && t > now && t <= now + MAX_AHEAD_MS;
}

/** Who is building: each live claim (row, Area, branch, since, until), and a run holding the old lease. */
function building(lease, claims, now) {
  const out = [];
  if (lease && lease.status === 'active' && lease.owner !== CLAIMS_OWNER && Date.parse(lease.expiresAt) > now) {
    out.push({ row: lease.task, area: null, branch: lease.workBranch, since: lease.acquiredAt, until: lease.expiresAt, lease: true });
  }
  for (const c of claims || []) {
    if (c && live(c.expiresAt, now)) out.push({ row: c.row, area: c.area, branch: c.branch || null, since: c.claimedAt, until: c.expiresAt });
  }
  return out.sort((a, b) => String(a.since) < String(b.since) ? -1 : 1);
}

/** "subject\tISO date" lines of first-parent commits → merged pull requests in the 7 days to now. */
function merged(lines, now) {
  const from = now.getTime() - 7 * 864e5, out = [];
  for (const l of String(lines).split('\n')) {
    const [subject, date] = l.split('\t');
    const m = /^(.*) \(#(\d+)\)$/.exec(subject || '');
    const t = Date.parse(date);
    if (m && t >= from && t <= now.getTime()) out.push({ title: m[1], pr: Number(m[2]), date: new Date(t).toISOString().slice(0, 10) });
  }
  return out;
}

/** The lease and every claim file, read from one fetched head of the coordination branch. */
function coordination(root, remote = 'origin') {
  const git = args => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  try {
    git(['fetch', '-q', remote, '+refs/heads/coordination/agent-lease:refs/builder/lease-head']);
    const head = git(['rev-parse', 'refs/builder/lease-head']).trim();
    const lease = JSON.parse(git(['show', head + ':agent/lease.json']));
    const claims = [];
    for (const n of git(['ls-tree', '--name-only', head, 'agent/claims/']).split('\n').filter(Boolean)) {
      try { claims.push(JSON.parse(git(['show', head + ':' + n]))); } catch (e) { /* a malformed file: claims.mjs fails closed on it */ }
    }
    return { lease, claims };
  } catch (e) { return { lease: null, claims: [] }; }
}

function track(opts) {
  const root = opts.root, now = opts.now ? new Date(opts.now) : new Date();
  const { rows, order } = readQueue(root);
  const todo = {}; rows.todo.forEach(r => { todo[r.id] = r; });
  const counts = {}; FOLDERS.forEach(f => { counts[f] = rows[f].length; });
  const co = opts.lease === undefined && opts.claims === undefined ? coordination(root, opts.remote) : { lease: opts.lease || null, claims: opts.claims || [] };
  let log = opts.log;
  if (log === undefined) {
    try { log = execFileSync('git', ['log', '--first-parent', '--since=8 days ago', '--format=%s%x09%cI', opts.ref || 'origin/master'], { cwd: root }).toString(); }
    catch (e) { log = ''; }
  }
  return {
    building: building(co.lease, co.claims, now.getTime()).map(b => b.area === null && todo[b.row] ? { ...b, area: todo[b.row].fields.Area || null } : b),
    needsYou: rows['needs-you'].map(r => ({ id: r.id, title: r.fields.Title || r.id, sentence: r.fields['Needs you'] || '', link: r.fields.Link || '' })),
    next: (order || []).filter(id => todo[id]).slice(0, 5).map(id => ({ id, title: todo[id].fields.Title || id, size: todo[id].fields.Size || '' })),
    merged: merged(log, now),
    counts,
    builders: builders(root),
    asOf: now.toISOString()
  };
}

module.exports = { track, merged, builders, buildersIn, building, MAX_AHEAD_MS, CLAIMS_OWNER };

if (require.main === module) {
  const a = process.argv.slice(2), get = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  console.log(JSON.stringify(track({ root: path.resolve(__dirname, '..', '..'), now: get('--now'), ref: get('--ref'), remote: get('--remote') }), null, 2));
}
