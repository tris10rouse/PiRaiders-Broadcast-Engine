'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { progress } = require('../scripts/builder/progress.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-progress-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, write(file, text) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  } };
}

test('progress counts only todo sizes and reports waiting work separately', t => {
  const { root, write } = fixture(t);
  write('queue/ORDER.md', 'Q-001\nQ-002\nQ-003\nQ-004\n');
  for (const [i, folder] of ['todo', 'todo', 'todo', 'needs-you', 'parked', 'blocked'].entries()) {
    write('queue/' + folder + '/Q-00' + (i + 1) + '.md', 'Size: ' + 'SMLLLL'[i] + '\n---\n');
  }
  const result = progress(root);
  assert.match(result, /6 parts .*7 runs/);
  assert.match(result, /needs-you 1, blocked 1, parked 1/);
  write('queue/todo/Q-001.md', 'Size: unknown\n---\n');
  assert.throws(() => progress(root), /Q-001/);
});

test('progress prints only three latest fence headings, even across digit boundaries', t => {
  const { root, write } = fixture(t);
  write('queue/ORDER.md', '');
  assert.match(progress(root), /0 parts .*0 runs/);
  for (const n of [98, 99, 100, 101]) {
    write('docs/agent/runs/' + n + '-Q-001.md', '# Run ' + n + ' ' + 'x'.repeat(500) + '\nprivate body');
  }
  const result = progress(root);
  assert.match(result, /Run 101.*Run 100.*Run 99/s);
  assert.doesNotMatch(result, /Run 98|private body/);
  assert.ok(result.length < 700);
});
