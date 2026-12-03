#!/usr/bin/env node
'use strict';
// Q-072: `npm run check` runs this. Prints "courier pin: ok (n files)" or each problem and exits 1.
// --courier <path to a courier checkout> also lists which pinned originals the courier changed (exit 4 when any did).
const path = require('node:path');
const { checkCourierPin } = require('./lib/courier-pin.cjs');

const at = process.argv.indexOf('--courier');
const courier = at > 0 ? process.argv[at + 1] : null;
const result = checkCourierPin(path.resolve(__dirname, '..'), courier ? path.resolve(courier) : null);
if (result.changed.length) console.log(result.changed.join('\n'));
if (result.problems.length) {
  console.log(result.problems.join('\n'));
  process.exit(1);
}
console.log('courier pin: ok (' + result.count + ' files)' + (result.changed.length ? ', ' + result.changed.length + ' changed in the courier' : ''));
process.exit(result.changed.length ? 4 : 0);
