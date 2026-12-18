#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const CAP = 12 * 1024;

function resolve(arg, root = ROOT) {
  const tries = [arg, path.join(root, arg), path.join(root, 'docs/design', arg.toUpperCase() + '.md'),
    path.join(root, 'docs/adr', arg + '.md'), path.join(root, 'docs/agent', arg.toUpperCase() + '.md'),
    path.join(root, arg.toUpperCase() + '.md')];
  return tries.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

function sections(text) {
  const lines = String(text).split('\n'), heads = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const m = !fence && /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    if (m) heads.push({ line: i + 1, level: m[1].length, title: m[2], start: i });
  });
  if (!heads.length || heads[0].start > 0) heads.unshift({ line: 1, level: 0, title: '(top)', start: 0 });
  const size = (a, b) => Buffer.byteLength(lines.slice(a, b).join('\n') + '\n');
  heads.forEach((h, k) => {
    const next = heads.slice(k + 1).find(o => o.level <= h.level && h.level > 0);
    h.own = k + 1 < heads.length ? heads[k + 1].start : lines.length;
    h.end = next ? next.start : lines.length;
    h.bytes = size(h.start, h.end);
    h.body = lines.slice(h.start, h.own).join('\n');
  });
  return { lines, heads };
}

function list(text) {
  return sections(text).heads.map(h => String(h.line).padStart(6) + ' ' + String(Math.ceil(h.bytes / 1024)).padStart(4) + ' KB  ' +
    '  '.repeat(Math.max(0, h.level - 1)) + (h.level ? '#'.repeat(h.level) + ' ' : '') + h.title).join('\n');
}

function count(hay, word) {
  let n = 0, i = 0;
  while ((i = hay.indexOf(word, i)) >= 0) { n++; i += word.length; }
  return n;
}

function search(text, words, cap = CAP) {
  const ws = words.map(w => String(w).toLowerCase()).filter(Boolean);
  const hits = sections(text).heads.map((h, order) => {
    const title = h.title.toLowerCase(), body = h.body.toLowerCase();
    return { h, order, inTitle: ws.filter(w => title.includes(w)).length, distinct: ws.filter(w => body.includes(w)).length,
      total: ws.reduce((s, w) => s + Math.min(count(body, w), 20), 0) };
  }).filter(x => x.distinct > 0)
    .sort((a, b) => b.inTitle - a.inTitle || b.distinct - a.distinct || b.total - a.total || a.order - b.order);
  if (!hits.length) return 'No section matches: ' + ws.join(' ');
  const out = [], rest = [];
  let used = 0;
  for (const x of hits) {
    const n = Buffer.byteLength(x.h.body) + 1;
    if (used + n <= cap) { out.push(x.h.body); used += n; }
    else if (!out.length) { out.push(Buffer.from(x.h.body).subarray(0, cap).toString().replace(/\uFFFD$/, '') + '\n[cut at ' + cap + ' bytes: read from line ' + x.h.line + ']'); used = cap; }
    else rest.push('L' + x.h.line + ' ' + x.h.title);
  }
  const more = rest.slice(0, 20).map(s => s.length > 70 ? s.slice(0, 69) + '…' : s).join(' · ') + (rest.length > 20 ? ' · …' : '');
  return out.join('\n') + (rest.length ? '\nAlso matching (' + rest.length + '; add words to narrow): ' + more : '');
}

module.exports = { resolve, sections, list, search, CAP };

if (require.main === module) {
  const [what, ...words] = process.argv.slice(2);
  const file = what && resolve(what);
  if (!file) {
    console.error('usage: node scripts/builder/notes.cjs <path, design doc name, adr name or roadmap> [words...]');
    process.exit(2);
  }
  const text = fs.readFileSync(file, 'utf8');
  console.log(words.length ? search(text, words) : list(text));
}
