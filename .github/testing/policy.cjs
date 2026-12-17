'use strict';
const base = 'origin/master';
const docs = ['ROADMAP.md', 'docs/planning/IMPLEMENTATION_BACKLOG.md', 'docs/agent/CLAUDE_HANDOFF.md'];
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
  { name: 'baseline', level: 1, match: /^tests\/baseline\.test\.cjs$/ }
];
function tasks(p) {
  const check = { name: 'syntax and pins', args: ['node', 'scripts/validate.cjs', 'check'] };
  const browser = { name: 'browser', args: ['npm', 'run', 'test:browser'] };
  if (p.level === 3)
    return [check, { name: 'serial suite', args: ['node', 'scripts/validate.cjs', 'test'] }, browser];
  const list = [{ name: 'queue', args: ['node', 'scripts/builder/queue.cjs', 'lint'] }];
  const tests = ['builder-progress', 'builder'];
  if (p.level > 0) list.push(check);
  if (p.groups.includes('baseline')) tests.push('baseline');
  if (p.groups.includes('web')) tests.push('game-day-web', 'game-day-source-web', 'game-day-spx.integration');
  list.push({
    name: 'focused Engine tests',
    args: ['node', '--test', '--test-concurrency=1', ...tests.map((t) => 'tests/' + t + '.test.cjs')],
    cache: true
  });
  if (p.groups.includes('web')) list.push(browser);
  return list;
}
module.exports = { base, docs, rules, tasks };
