'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scan, violations, summary } = require('./check.cjs');

test('script literals, regex, template text and interpreter lines are not comments', () => {
  const code = '#!/usr/bin/env node\nconst u = "https://host"; const r = /[//]/; const s = `/*foo*/ ${1 /* real */}`;';
  for (const file of ['a.js','a.gs','a.cjs','a.mjs']) {
    assert.deepEqual(scan(file, code).map(c => c.text), ['/* real */']);
  }
});
test('ordinary prose may be added, edited or moved without an ADR', () => {
  const run = (before, after) => violations('a.js', before, after, () => false).length;
  assert.equal(run('// a\n// b', '// a'), 0);
  assert.equal(run('// a\n// b', '// a\n// a'), 0);
  assert.equal(run('// a', '// b'), 0);
  assert.equal(run('', 'run(); /* x */'), 0);
  assert.equal(run('// a', 'run();\n// a'), 0);
});
test('only short references to existing decisions pass, including on unchanged files', () => {
  const pointer = '// ADR: docs/adr/claim.md';
  const run = (before, after) => violations('a.js', before, after, p => p === 'docs/adr/claim.md').length;
  assert.equal(run('', pointer), 0);
  assert.equal(run('', pointer + ' extra'), 1);
  assert.equal(run('', '// ADR: docs/adr/../claim.md'), 1);
  const bad = '// ADR: docs/adr/gone.md';
  assert.equal(run(bad, bad), 1);
});
test('new suppression directives and build markers still need explicit approval', () => {
  for (const raw of ['// eslint-disable', '// @ts-ignore', '/* istanbul ignore next */', '/*SERVER-ONLY*/',
    '// c8 ignore next', '/* v8 ignore next */', '// shellcheck disable=SC1000', '/** @OnlyCurrentDoc */']) {
    assert.equal(violations('a.js', '', raw, () => false).length, 1, raw);
    assert.equal(violations('a.js', raw, raw + '\n' + raw, () => false).length, 1, raw);
  }
  assert.equal(violations('a.js', '', '// SPDX-License-Identifier: MIT', () => false).length, 0);
});

test('required notices and tool directives survive cleanup', () => {
  assert.deepEqual(violations('a.js', '/* Previously used SERVER-ONLY */', '', () => false), []);
  for (const text of ['// SPDX-License-Identifier: MIT', '/* Copyright 2025 */', '/** @OnlyCurrentDoc */',
    '// eslint-disable-next-line', '/*SERVER-ONLY*/', '/*END LAZY-SEASON*/', '/* PiRaiders Core, part 00: base */']) {
    assert.equal(violations('a.js', text, text, () => false).length, 0);
    assert.equal(violations('a.js', text, '', () => false).length, 1);
  }
});
test('count physical lines, not inline comments or magic strings', () => {
  const text = '// a\n  /* b\n   c */\ncode(); // d\nconst x = "//";\n';
  assert.equal(summary(text, scan('a.js', text)).whole, 3);
});
test('an apostrophe in plain text does not hide later comments (yml, sh)', () => {
  assert.deepEqual(scan('a.sh', "echo it's fine\n# real\necho 'x'\n").map(c => c.text), ['# real']);
  assert.deepEqual(scan('a.yml', "name: the job's folder\nrun: x\n# real\nwith: 'y'\n").map(c => c.text), ['# real']);
});

test('secondary languages and embedded scripts', () => {
  for (const [path, text] of Object.entries({
    'a.css':'a{content:"/*x*/"} /* x */',
    'a.html':'<script>const s="//"; // x\n</script><!-- y -->',
    'a.handlebars':'{{! x }}', 'a.cs':'// x', 'a.sh':'#!/bin/sh\n# x',
    'a.cmd':'REM x', 'a.ps1':'# x', 'a.ahk':'; x', 'a.py':'# x', 'a.yml':'# x'
  })) assert.equal(scan(path, text).length, path === 'a.html' ? 2 : 1, path);
});
