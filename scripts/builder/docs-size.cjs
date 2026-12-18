#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const CAPS = { 'AGENTS.md': 16 * 1024 };

function check(root, caps = CAPS) {
  const problems = [];
  for (const [rel, cap] of Object.entries(caps)) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) { problems.push(rel + ': missing'); continue; }
    const bytes = fs.statSync(file).size;
    if (bytes > cap) problems.push(rel + ': ' + bytes + ' bytes, over its cap of ' + cap + ': move process text to a skill or a doc');
  }
  return problems;
}

module.exports = { CAPS, check };

if (require.main === module) {
  const problems = check(path.resolve(__dirname, '..', '..'));
  problems.forEach(p => console.log(p));
  if (problems.length) process.exitCode = 1; else console.log('docs size: ok');
}
