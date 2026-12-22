'use strict';
const base = 'origin/master';
const docs = [];
const rules = [
  {
    name: 'notes',
    level: 1,
    match: /^(scripts\/builder\/notes\.cjs|tests\/builder-notes\.test\.cjs)$/,
    comments: true
  },
  {
    name: 'web',
    level: 2,
    match: /^(static\/css\/piraiders-game-day\.css|tests\/game-day-(source-)?web\.test\.cjs)$/
  },
  { name: 'baseline', level: 1, match: /^(ROADMAP\.md|tests\/baseline\.test\.cjs)$/ },
  { name: 'update', level: 1, match: /^tests\/engine-update-look\.test\.cjs$/ },
  { name: 'builder', level: 1, match: /^tests\/builder\.test\.cjs$/ }
];
function tasks(p) {
  const check = { name: 'syntax and pins', args: ['node', 'scripts/validate.cjs', 'check'] };
  const browser = { name: 'browser', args: ['npm', 'run', 'test:browser'] };
  if (p.level === 3)
    return [check, { name: 'serial suite', args: ['node', 'scripts/validate.cjs', 'test'] }, browser];
  const list = [{ name: 'archive', args: ['node', 'scripts/builder/archive-check.cjs'] }];
  if (p.files.includes('AGENTS.md'))
    list.push({ name: 'guide length', args: ['node', 'scripts/builder/docs-size.cjs'] });
  const tests = [];
  if (p.groups.includes('notes')) tests.push('builder-notes');
  if (p.groups.includes('builder')) tests.push('builder');
  if (p.groups.includes('update')) tests.push('engine-update-look');
  if (p.groups.includes('baseline')) tests.push('baseline');
  if (p.groups.includes('web')) tests.push('game-day-web', 'game-day-source-web', 'game-day-spx.integration');
  if (tests.length) list.push({
    name: 'focused Engine tests',
    args: ['node', '--test', '--test-concurrency=1', ...tests.map((t) => 'tests/' + t + '.test.cjs')],
    cache: true
  });
  if (p.groups.includes('web')) list.push(browser);
  return list;
}
module.exports = { base, docs, rules, tasks };
