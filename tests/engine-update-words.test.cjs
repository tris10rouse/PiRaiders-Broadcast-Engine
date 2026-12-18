'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { updateView } = require('../scripts/lib/engine-update-words.cjs');

const status = (more = {}) => ({ code: 'UPDATE_NONE', at: '2026-12-18T08:00:00.000Z', installed: '1.4.2', offered: null, mode: null, refused: [], wentBack: null, failed: null, ...more });
const view = more => ({ ...updateView(status(more)) });

test('the four states the owner named, in his words', () => {
  assert.deepEqual(view(), { line: 'Version 1.4.2 · up to date', mode: null, diagnose: null });
  assert.deepEqual(view({ code: 'UPDATE_WAIT_NIGHT', offered: '1.4.3', mode: 'safe' }),
    { line: 'Updating tonight to 1.4.3', mode: 'Updates: Safe (game season)', diagnose: 'Update 1.4.3 held: UPDATE_WAIT_NIGHT' });
  assert.equal(view({ mode: 'fast' }).mode, 'Updates: Fast (testing)');
  const back = { from: '1.4.3', to: '1.4.2', code: 'UPDATE_DID_NOT_START', at: '2026-12-18T07:00:00.000Z' };
  assert.deepEqual(view({ code: 'UPDATE_WAIT_WENT_BACK', offered: '1.4.3', mode: 'fast', wentBack: back }),
    { line: 'Went back to 1.4.2: the update did not start', mode: 'Updates: Fast (testing)', diagnose: 'Update 1.4.3 held: UPDATE_WAIT_WENT_BACK · Went back from 1.4.3: UPDATE_DID_NOT_START' });
  assert.equal(view({ wentBack: back }).line, 'Went back to 1.4.2: the update did not start', 'also once that version is gone');
  assert.equal(view({ code: 'UPDATE_RESTARTING', offered: '1.4.4', wentBack: back }).line, 'Updating to 1.4.4 now', 'a newer one is installing');
});

test('after Update now on the version that went back, the live state wins over the old went-back', () => {
  const back = { from: '1.4.3', to: '1.4.2', code: 'UPDATE_SWITCH_FAILED' };
  const same = (code, more = {}) => view({ code, offered: '1.4.3', mode: 'safe', wentBack: back, ...more }).line;
  assert.equal(same('UPDATE_RESTARTING'), 'Updating to 1.4.3 now');
  assert.equal(same('UPDATE_INSTALL'), 'Updating to 1.4.3 now');
  assert.equal(same('UPDATE_ASK_GAME_SOON'), 'Updating tonight to 1.4.3');
  assert.equal(same('UPDATE_WAIT_GAME_ON', { mode: 'fast' }), 'Updating to 1.4.3 after the game');
  assert.equal(same('UPDATE_RESTART_FAILED', { failed: 'UPDATE_RESTART_FAILED' }), 'Version 1.4.2 · the update to 1.4.3 did not finish; it tries again later');
});

test('an old went-back never hides not paired, a refused update or a failure', () => {
  const back = { from: '1.4.3', to: '1.4.2', code: 'UPDATE_DID_NOT_START' };
  assert.equal(view({ code: 'UPDATE_NOT_PAIRED', wentBack: back }).line, 'Version 1.4.2 · updates start once this PC is paired');
  assert.equal(view({ refused: [{ version: '1.5.0', code: 'UPDATE_SIGNATURE_BAD' }], wentBack: back }).line, 'Version 1.4.2 · the update to 1.5.0 was refused; see Diagnose');
  assert.equal(view({ failed: 'UPDATE_RESTART_FAILED', wentBack: back }).line, 'Version 1.4.2 · going back to the version before once nothing is on; see Diagnose');
});

test('each hold in its words: Safe waits for the night, Fast says what it waits for', () => {
  const offered = { offered: '1.4.3' };
  for (const code of ['UPDATE_WAIT_NIGHT', 'UPDATE_WAIT_INSTALLED_TONIGHT', 'UPDATE_WAIT_GAME_SOON', 'UPDATE_WAIT_GAME_ON', 'UPDATE_ASK_GAME_SOON', 'UPDATE_WAIT_ON_OUTPUT', 'UPDATE_WAIT_COURIER_PASS']) {
    assert.equal(view({ code, ...offered, mode: 'safe' }).line, 'Updating tonight to 1.4.3', code);
  }
  const fast = code => view({ code, ...offered, mode: 'fast' }).line;
  assert.equal(fast('UPDATE_WAIT_GAME_SOON'), 'Updating to 1.4.3 after the game');
  assert.equal(fast('UPDATE_WAIT_GAME_ON'), 'Updating to 1.4.3 after the game');
  assert.equal(fast('UPDATE_ASK_GAME_SOON'), 'Updating to 1.4.3 after the game');
  assert.equal(fast('UPDATE_WAIT_ON_OUTPUT'), 'Updating to 1.4.3 once nothing is on the output');
  assert.equal(fast('UPDATE_WAIT_LOADING'), 'Updating to 1.4.3 once media finishes loading');
  assert.equal(fast('UPDATE_WAIT_COPYING'), 'Updating to 1.4.3 once a media file finishes copying');
  assert.equal(fast('UPDATE_WAIT_COURIER_PASS'), 'Updating to 1.4.3 once the courier finishes copying');
  for (const code of ['UPDATE_INSTALL', 'UPDATE_INSTALLING', 'UPDATE_RESTARTING', 'SWITCH_BUSY']) {
    assert.deepEqual(view({ code, ...offered, mode: 'fast' }), { line: 'Updating to 1.4.3 now', mode: 'Updates: Fast (testing)', diagnose: null }, code);
  }
  assert.deepEqual(view({ code: 'UPDATE_WAIT_CLOCK', ...offered, mode: 'fast' }),
    { line: 'Version 1.4.2 · the update to 1.4.3 is held; see Diagnose', mode: 'Updates: Fast (testing)', diagnose: 'Update 1.4.3 held: UPDATE_WAIT_CLOCK' });
});

test('Diagnose names the fixed code of a refused, failed or held update; never a path', () => {
  assert.deepEqual(view({ refused: [{ version: '1.5.0', code: 'UPDATE_PART_MISMATCH' }, { version: '1.4.9', code: 'UPDATE_NOTE_MAC' }] }),
    { line: 'Version 1.4.2 · the update to 1.5.0 was refused; see Diagnose', mode: null, diagnose: 'Update 1.5.0 refused: UPDATE_PART_MISMATCH' });
  assert.deepEqual(view({ code: 'UPDATE_WAIT_RETRY', offered: '1.4.3', mode: 'fast', failed: 'UPDATE_NO_SPACE', refused: [{ version: '1.5.0', code: 'UPDATE_NOTE_MAC' }] }),
    { line: 'Version 1.4.2 · the update to 1.4.3 did not finish; it tries again later', mode: 'Updates: Fast (testing)',
      diagnose: 'Update 1.4.3 did not finish: UPDATE_NO_SPACE · Update 1.4.3 held: UPDATE_WAIT_RETRY · Update 1.5.0 refused: UPDATE_NOTE_MAC' });
  assert.deepEqual(view({ code: 'UPDATE_NO_SPACE', offered: '1.4.3', mode: 'safe' }),
    { line: 'Version 1.4.2 · the update to 1.4.3 is held; see Diagnose', mode: 'Updates: Safe (game season)', diagnose: 'Update 1.4.3 held: UPDATE_NO_SPACE' });
  assert.deepEqual(view({ code: 'UPDATE_FOLDER_UNREADABLE' }),
    { line: 'Version 1.4.2 · updates could not be checked; see Diagnose', mode: null, diagnose: 'Updates: UPDATE_FOLDER_UNREADABLE' });
  assert.deepEqual(view({ code: 'UPDATE_WAIT_GAME_ON', installed: '1.4.3', failed: 'SWITCH_TRIAL_KEPT' }),
    { line: 'Version 1.4.3 · going back to the version before once nothing is on; see Diagnose', mode: null, diagnose: 'Updates: UPDATE_WAIT_GAME_ON · Going back: SWITCH_TRIAL_KEPT' });
  assert.deepEqual(view({ code: 'UPDATE_NOT_PAIRED' }), { line: 'Version 1.4.2 · updates start once this PC is paired', mode: null, diagnose: 'Updates: UPDATE_NOT_PAIRED' });
  assert.deepEqual(view({ code: 'UPDATE_OWN_VERSION_UNKNOWN', installed: null }),
    { line: 'Installed by hand: install a release once, then updates come by themselves', mode: null, diagnose: 'Updates: UPDATE_OWN_VERSION_UNKNOWN' });
  assert.deepEqual(view({ code: 'UPDATE_INSTALLED_UNREADABLE', installed: null }),
    { line: 'Updates could not be checked; see Diagnose', mode: null, diagnose: 'Updates: UPDATE_INSTALLED_UNREADABLE' });
});

test('a version or code it cannot vouch for is never shown; nothing else gives no words', () => {
  assert.equal(updateView(null), null);
  assert.equal(updateView({ code: 'not a code' }), null);
  assert.deepEqual(view({ installed: 'C:\\Users\\x', offered: '../1.4.3', code: 'UPDATE_NONE' }), { line: 'Up to date', mode: null, diagnose: null });
  assert.deepEqual(view({ code: 'UPDATE_NOT_LOOKED', installed: null }), { line: 'Checking for updates', mode: null, diagnose: null });
  assert.deepEqual(view({ code: 'UPDATE_GOING_BACK' }), { line: 'Going back to the version before: the update did not start', mode: null, diagnose: null });
  assert.equal(view({ mode: 'turbo' }).mode, null);
  assert.equal(view({ failed: 'lower', refused: [{ version: '1.5.0', code: '/path' }] }).diagnose, null);
  assert.equal(view({ wentBack: { from: '1.4.3', to: 'C:\\old' } }).line, 'Version 1.4.2 · up to date');
  assert.equal(view({ offered: '1.' + '1'.repeat(70) + '.0', code: 'UPDATE_INSTALL' }).line, 'Version 1.4.2 · updates could not be checked; see Diagnose');
});
