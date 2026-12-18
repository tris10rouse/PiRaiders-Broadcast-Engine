#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROW = /^\| Archive \|/;
const MAX_BYTES = 2 * 1024 * 1024;

function archived(agentsText) {
  const line = String(agentsText).split(/\r?\n/).find(l => ROW.test(l));
  if (!line) return null;
  return [...line.matchAll(/`([^`]+)`/g)].map(m => m[1]).filter(p => p.includes('/'));
}

function needles(paths) {
  const out = new Set();
  for (const p of paths) {
    const bare = p.replace(/\/+$/, '');
    out.add(bare);
    const parts = bare.split('/');
    const base = parts[parts.length - 1];
    if (/\.[a-z0-9]+$/i.test(base)) out.add(base.replace(/\.[a-z0-9]+$/i, ''));
    else if (parts.length > 1) out.add(parts.slice(-2).join('/'));
  }
  return [...out];
}

function tracked(root) {
  return execFileSync('git', ['ls-files', '-z'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
    .toString().split('\0').filter(Boolean);
}

function check(root, files) {
  const agents = path.join(root, 'AGENTS.md');
  const paths = archived(fs.existsSync(agents) ? fs.readFileSync(agents, 'utf8') : '');
  if (!paths) return ['AGENTS.md: no "| Archive |" row in Links'];
  const problems = [];
  for (const p of paths) if (fs.existsSync(path.join(root, p))) problems.push(p + ': archived, yet it is back in the tree');
  const words = needles(paths);
  for (const rel of files || tracked(root)) {
    const file = path.join(root, rel);
    let buf;
    try { if (fs.statSync(file).size > MAX_BYTES) continue; buf = fs.readFileSync(file); } catch (e) { continue; }
    if (buf.includes(0)) continue;
    const lines = buf.toString('utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (rel === 'AGENTS.md' && ROW.test(line)) return;
      for (const w of words) if (line.includes(w)) problems.push(rel + ':' + (i + 1) + ': names archived ' + w);
    });
  }
  return problems;
}

module.exports = { archived, needles, check };

if (require.main === module) {
  const problems = check(path.resolve(__dirname, '..', '..'));
  problems.forEach(p => console.log(p));
  if (problems.length) process.exitCode = 1; else console.log('archive: ok');
}
