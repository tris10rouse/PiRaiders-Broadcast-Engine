'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const notes = require('../scripts/builder/notes.cjs');

const tool = path.join(__dirname, '../scripts/builder/notes.cjs');
const DOC = '# Game Day notes\n\nIntro line.\n\n## The output pill\n\nThe pill waits for the sender.\n\n```\n## not a heading\n```\n\n' +
  '## Slides\n\nA slide has a timer. The pill is elsewhere.\n\n### Auto advance\n\nAuto advance seconds per slide.\n\n## Other\n\nNothing here.\n';

test('list: every real heading with its line and size, fenced lines skipped', () => {
  const out = notes.list(DOC).split('\n');
  assert.deepEqual(out.map(l => l.replace(/^\s*\d+\s+\d+ KB\s+/, '').trim()),
    ['# Game Day notes', '## The output pill', '## Slides', '### Auto advance', '## Other']);
  assert.match(out[3], /^\s+17\s/);
});

test('search: heading matches first, then more words, then more hits; a nested section stands alone', () => {
  const out = notes.search(DOC, ['auto']);
  assert.ok(out.indexOf('### Auto advance') === 0);
  assert.ok(!out.includes('Nothing here') && !out.includes('waits for the sender'));
  assert.equal((notes.search(DOC, ['slide']).match(/Auto advance seconds/g) || []).length, 1);
  assert.ok(notes.search(DOC, ['pill', 'sender']).startsWith('## The output pill'));
  assert.match(notes.search(DOC, ['zebra']), /^No section matches/);
});

test('search: capped near 12 KB by default, the rest named on one line', () => {
  assert.equal(notes.CAP, 12 * 1024);
  const big = Array.from({ length: 40 }, (_, i) => '## Part ' + i + '\n\n' + 'media '.repeat(100) + '\n').join('\n');
  const out = notes.search(big, ['media'], 3000);
  assert.ok(Buffer.byteLength(out) < 4500);
  assert.match(out.split('\n').pop(), /^Also matching \(\d+; add words to narrow\): L\d+ Part/);
  assert.ok(Buffer.byteLength(notes.search(big, ['media'])) < 13 * 1024);
  assert.match(notes.search('## One\n\n' + 'word '.repeat(5000) + '\n', ['word'], 1000), /\[cut at 1000 bytes: read from line 1\]$/);
});

test('the command line: a design doc name or a path resolves, a usage error exits 2', () => {
  const byName = spawnSync(process.execPath, [tool, 'fixture_results_for_scheduler'], { encoding: 'utf8' });
  assert.equal(byName.status, 0);
  assert.match(byName.stdout, /KB\s+# Fixture results for the scheduler: contract drafts 0\.3\.1 and 0\.3\.2 run through the Engine/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-notes-'));
  fs.writeFileSync(path.join(dir, 'x.md'), DOC);
  assert.match(spawnSync(process.execPath, [tool, path.join(dir, 'x.md'), 'auto'], { encoding: 'utf8' }).stdout, /^### Auto advance/);
  assert.equal(notes.resolve('roadmap'), path.resolve(__dirname, '..', 'ROADMAP.md'));
  assert.equal(spawnSync(process.execPath, [tool, 'no-such-doc'], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [tool], { encoding: 'utf8' }).status, 2);
});
