'use strict';
// Q-112: the owner's Dec 4, 2026 decision: he is the only person who uses these apps, so no PiRaiders page
// changes its motion for a computer's "reduce motion" setting. This fails if a `prefers-reduced-motion` rule
// (or a script reading it) comes back in a PiRaiders file. The vendored Bootstrap stylesheet is left as shipped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const scanned = ['static', 'scripts', 'views', 'ASSETS/templates/piraiders'];
const vendored = new Set(['static/css/bootstrap.min.css']);
const text = /\.(?:css|js|cjs|mjs|html|handlebars)$/;

function filesIn(dir) {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) return [];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap(entry => {
    const relative = dir + '/' + entry.name;
    return entry.isDirectory() ? filesIn(relative) : [relative];
  });
}

test('no PiRaiders file under static, scripts, views or the PiRaiders templates mentions prefers-reduced-motion', () => {
  const files = scanned.flatMap(filesIn).filter(file => text.test(file) && !vendored.has(file));
  assert.ok(files.includes('static/css/piraiders-game-day.css'), 'the Game Day stylesheet was not scanned');
  const found = files.filter(file => /prefers-reduced-motion/i.test(fs.readFileSync(path.join(root, file), 'utf8')));
  assert.deepEqual(found, []);
});

test('the Game Day page keeps its normal motion: buttons change background and border over 160 ms', () => {
  const css = fs.readFileSync(path.join(root, 'static/css/piraiders-game-day.css'), 'utf8');
  assert.match(css, /button\{[^}]*transition:background-color 160ms ease-out,border-color 160ms ease-out/);
  assert.doesNotMatch(css, /transition:none|animation:none/);
});
