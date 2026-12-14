'use strict';
// Read-only estimate for the current checkout. Claim selection stays with claims.mjs.
const fs = require('node:fs');
const path = require('node:path');
const { readQueue } = require('./queue.cjs');

function progress(root) {
  const { rows } = readQueue(root);
  const weights = new Map([['S', 1], ['M', 2], ['L', 3]]);
  let parts = 0;
  for (const row of rows.todo) {
    const weight = weights.get(row.fields.Size);
    if (!weight) throw new Error('Missing or invalid Size for ' + row.id);
    parts += weight;
  }
  // Keep the handoff's historical 1.09 runs/part estimate, rounded up.
  const lines = [
    'Parts left · runs left: about ' + parts + ' parts · about ' + Math.ceil(parts * 109 / 100) + ' runs',
    ['todo', 'needs-you', 'blocked', 'parked'].map(key => key + ' ' + rows[key].length).join(', ')
  ];
  const dir = path.join(root, 'docs/agent/runs');
  if (fs.existsSync(dir)) {
    const recent = fs.readdirSync(dir).filter(name => /^\d+-[\w-]+\.md$/.test(name))
      .sort((a, b) => parseInt(b, 10) - parseInt(a, 10)).slice(0, 3);
    for (const name of recent) {
      const title = fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/, 1)[0];
      lines.push((name + ' ' + title).slice(0, 160));
    }
  }
  return lines.join('\n');
}

module.exports = { progress };
if (require.main === module) console.log(progress(path.resolve(__dirname, '../..')));
