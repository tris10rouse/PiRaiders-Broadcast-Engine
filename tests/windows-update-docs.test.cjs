'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { updateView, MODE_WORDS } = require('../scripts/lib/engine-update-words.cjs');
const { UPDATES_FOLDER } = require('../scripts/lib/engine-update-check.cjs');
const { LOOK_MS } = require('../scripts/lib/engine-update-look.cjs');
const { TRIAL_MS } = require('../scripts/lib/engine-update-switch.cjs');
const { HOLD_BEFORE_MS, NIGHT_START_MIN, NIGHT_END_MIN } = require('../scripts/lib/engine-update-timing.cjs');

const repo = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(repo, relative), 'utf8');
function section(text, heading) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(line => line === heading);
  assert.ok(start >= 0, 'the document has the heading ' + heading);
  const end = lines.findIndex((line, i) => i > start && /^#+ /.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
}
const CHECKLIST = () => section(read('packaging/windows/OPERATOR-CHECKLIST.md'), '### Updates by themselves');
const README = () => section(read('packaging/windows/README-WINDOWS.md'), '## Updates by themselves');
const clock = minutes => String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
const line = status => updateView(status).line;
const offered = { installed: '1.4.2', offered: '1.4.3' };

test('the checklist and the README say the first build is installed by hand, once, and the rest come by themselves', () => {
  for (const text of [CHECKLIST(), README()]) {
    assert.match(text, /The first build that updates itself is installed the old way, once/);
    assert.match(text, /updates come by themselves/);
    assert.ok(text.includes('`' + UPDATES_FOLDER + '`'));
    for (const words of Object.values(MODE_WORDS)) assert.ok(text.includes('**' + words.replace('Updates: ', '') + '**'), words);
    assert.ok(text.includes('between ' + clock(NIGHT_START_MIN) + ' and ' + clock(NIGHT_END_MIN)));
    assert.ok(text.includes(HOLD_BEFORE_MS / 3600000 + ' hours before a game'));
    assert.ok(text.includes('within ' + TRIAL_MS / 60000 + ' minutes'));
    assert.match(text, /names no mode is Safe/);
  }
  assert.equal(LOOK_MS, 60000);
  assert.ok(CHECKLIST().includes('looks there every minute'));
  assert.ok(README().includes('`OPERATOR-CHECKLIST.md` step 6 › Updates by themselves'));
});

test('each line the checklist explains is the line the code shows', () => {
  const lines = [
    line({ code: 'UPDATE_NONE', installed: '1.4.2' }),
    line({ code: 'UPDATE_RESTARTING', ...offered, mode: 'fast' }),
    line({ code: 'UPDATE_WAIT_NIGHT', ...offered, mode: 'safe' }),
    line({ code: 'UPDATE_WAIT_GAME_SOON', ...offered, mode: 'fast' }),
    line({ code: 'UPDATE_WAIT_ON_OUTPUT', ...offered, mode: 'fast' }),
    line({ code: 'UPDATE_WAIT_WENT_BACK', installed: '1.4.2', offered: '1.4.3', wentBack: { from: '1.4.3', to: '1.4.2', code: 'UPDATE_DID_NOT_START' } }),
    line({ code: 'UPDATE_NONE', installed: '1.4.2', refused: [{ version: '1.4.3', code: 'UPDATE_PART_MISMATCH' }] }),
    line({ code: 'UPDATE_NOT_PAIRED', installed: '1.4.2' }),
    line({ code: 'UPDATE_OWN_VERSION_UNKNOWN', installed: null }),
  ];
  const rows = CHECKLIST().split(/\r?\n/).filter(row => /^\| "/.test(row)).map(row => row.match(/^\| "([^"]+)"/)[1]);
  assert.deepEqual(rows, lines);
  for (const code of ['UPDATE_WAIT_LOADING', 'UPDATE_WAIT_COPYING', 'UPDATE_WAIT_COURIER_PASS']) {
    const words = line({ code, ...offered, mode: 'fast' }).replace('Updating to 1.4.3 ', '');
    assert.ok(CHECKLIST().includes('"' + words + '"'), words);
  }
  assert.ok(README().includes('"' + lines[5] + '"'));
});
