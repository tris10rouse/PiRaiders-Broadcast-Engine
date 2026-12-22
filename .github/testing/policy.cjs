'use strict';
const fs = require('node:fs');
const path = require('node:path');
const base = 'origin/master';
const docs = [];
const updateSuite = /^tests\/(?:engine-update-(?:check|look|running|switch|timing|unpack|words)|release-(?:pack|parts|publish|upload)|publish-release-decide|windows-update-(?:docs|proof))\.test\.cjs$/;
function updateTests(files, local = false) {
  const tests = new Set(files.filter(f => updateSuite.test(f)));
  if (local) {
    for (const file of files) {
      const source = /^scripts\/(?:lib\/)?([a-z-]+)\.cjs$/.exec(file);
      if (!source) continue;
      const name = source[1];
      const paired = 'tests/' + name + '.test.cjs';
      if (updateSuite.test(paired)) tests.add(paired);
      if (name === 'release-privacy') tests.add('tests/release-upload.test.cjs');
      if (name === 'release-publish') tests.add('tests/publish-release-decide.test.cjs');
      if (name === 'smoke-windows-update') tests.add('tests/windows-update-proof.test.cjs');
    }
  }
  return [...tests].sort();
}
function focusTests(files) {
  const tests = new Set(updateTests(files, true));
  const available = new Set(fs.readdirSync(path.join(__dirname, '../../tests')));
  for (const file of files) {
    const source = /^scripts\/(?:lib\/|builder\/)?([\w-]+)\.(?:cjs|mjs|js)$/.exec(file);
    const test = /^tests\/([\w.-]+\.test\.cjs)$/.exec(file);
    const suite = source ? source[1] + '.test.cjs' : test?.[1];
    if (available.has(suite)) tests.add('tests/' + suite);
  }
  return [...tests].sort();
}
const rules = [
  {
    name: 'progress',
    level: 1,
    match: /^(scripts\/builder\/(progress|tracker)\.cjs|tests\/builder-progress\.test\.cjs)$/,
    comments: true
  },
  {
    name: 'web',
    level: 2,
    match: /^(static\/css\/piraiders-game-day\.css|tests\/game-day-(source-)?web\.test\.cjs)$/
  },
  { name: 'baseline', level: 1, match: /^(ROADMAP\.md|tests\/baseline\.test\.cjs)$/ },
  { name: 'update', level: 1, match: updateSuite },
  { name: 'builder', level: 1, match: /^tests\/builder\.test\.cjs$/ }
];
function tasks(p) {
  const check = { name: 'syntax and pins', args: ['node', 'scripts/validate.cjs', 'check'] };
  const browser = { name: 'browser', args: ['npm', 'run', 'test:browser'] };
  if (p.level === 3)
    return [check, { name: 'serial suite', args: ['node', 'scripts/validate.cjs', 'test'] }, browser];
  const list = [{ name: 'archive', args: ['node', 'scripts/builder/archive-check.cjs'] }];
  if (p.files.some(f => f.startsWith('queue/')))
    list.push({ name: 'queue', args: ['node', 'scripts/builder/queue.cjs', 'lint'] });
  if (p.files.includes('AGENTS.md'))
    list.push({ name: 'guide length', args: ['node', 'scripts/builder/docs-size.cjs'] });
  for (const file of p.files.filter(f => /^scripts\/builder\/(progress|tracker)\.cjs$/.test(f)))
    list.push({ name: 'syntax ' + file, args: ['node', '--check', file] });
  const tests = [];
  if (p.groups.includes('progress')) tests.push('builder-progress');
  if (p.groups.includes('progress') || p.groups.includes('builder')) tests.push('builder');
  if (p.groups.includes('baseline')) tests.push('baseline');
  if (p.groups.includes('web')) tests.push('game-day-web', 'game-day-source-web', 'game-day-spx.integration');
  const suites = tests.map(t => 'tests/' + t + '.test.cjs');
  if (p.groups.includes('update')) suites.push(...updateTests(p.files));
  if (suites.length) list.push({
    name: 'focused Engine tests',
    args: ['node', '--test', '--test-concurrency=1', ...suites],
    cache: true
  });
  if (p.groups.includes('web')) list.push(browser);
  return list;
}
module.exports = { base, docs, rules, tasks, updateTests, focusTests };
