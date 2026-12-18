'use strict';
// ADR: docs/adr/engine-update-words.md
const { VERSION } = require('./release-parts.cjs');

const CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const MODE_WORDS = Object.freeze({ fast: 'Updates: Fast (testing)', safe: 'Updates: Safe (game season)' });
const NOW = Object.freeze(['UPDATE_INSTALL', 'UPDATE_INSTALLING', 'UPDATE_RESTARTING', 'SWITCH_BUSY']);
const NIGHT = Object.freeze(['UPDATE_WAIT_NIGHT', 'UPDATE_WAIT_INSTALLED_TONIGHT']);
const GAME = Object.freeze(['UPDATE_WAIT_GAME_ON', 'UPDATE_WAIT_GAME_SOON', 'UPDATE_ASK_GAME_SOON']);
const BUSY = Object.freeze({
  UPDATE_WAIT_ON_OUTPUT: 'nothing is on the output',
  UPDATE_WAIT_LOADING: 'media finishes loading',
  UPDATE_WAIT_COPYING: 'a media file finishes copying',
  UPDATE_WAIT_COURIER_PASS: 'the courier finishes copying',
});
const QUIET = Object.freeze(['UPDATE_NONE', 'UPDATE_NOT_LOOKED', 'UPDATE_READY']);

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const versionOf = value => (typeof value === 'string' && value.length <= 64 && VERSION.test(value) ? value : null);
const codeOf = value => (typeof value === 'string' && CODE.test(value) ? value : null);

function wentBackOf(value) {
  if (!plain(value)) return null;
  const from = versionOf(value.from), to = versionOf(value.to);
  return from && to ? { from, to, code: codeOf(value.code) } : null;
}

function refusedOf(value) {
  if (!Array.isArray(value)) return null;
  for (const item of value) {
    const version = plain(item) ? versionOf(item.version) : null, code = plain(item) ? codeOf(item.code) : null;
    if (version && code) return { version, code };
  }
  return null;
}

function lineOf({ code, installed, offered, mode, back, refused, failed }) {
  const at = words => (installed ? 'Version ' + installed + ' · ' + words : words.charAt(0).toUpperCase() + words.slice(1));
  if (code === 'UPDATE_NOT_LOOKED') return 'Checking for updates';
  if (code === 'UPDATE_GOING_BACK') return 'Going back to the version before: the update did not start';
  if (back && (code === 'UPDATE_WAIT_WENT_BACK' || (code === 'UPDATE_NONE' && !offered && !refused && !failed))) return 'Went back to ' + back.to + ': the update did not start';
  if (offered) {
    if (NOW.includes(code)) return 'Updating to ' + offered + ' now';
    if (failed || code === 'UPDATE_WAIT_RETRY') return at('the update to ' + offered + ' did not finish; it tries again later');
    const held = NIGHT.includes(code) || GAME.includes(code) || Object.hasOwn(BUSY, code);
    if (held && mode !== 'fast') return 'Updating tonight to ' + offered;
    if (GAME.includes(code)) return 'Updating to ' + offered + ' after the game';
    if (Object.hasOwn(BUSY, code)) return 'Updating to ' + offered + ' once ' + BUSY[code];
    if (held) return 'Updating tonight to ' + offered;
    return at('the update to ' + offered + ' is held; see Diagnose');
  }
  if (failed) return at('going back to the version before once nothing is on; see Diagnose');
  if (code === 'UPDATE_NONE') return refused ? at('the update to ' + refused.version + ' was refused; see Diagnose') : at('up to date');
  if (code === 'UPDATE_NOT_PAIRED') return at('updates start once this PC is paired');
  if (code === 'UPDATE_OWN_VERSION_UNKNOWN') return at('installed by hand: install a release once, then updates come by themselves');
  return at('updates could not be checked; see Diagnose');
}

function diagnoseOf({ code, offered, back, refused, failed }) {
  const lines = [];
  if (offered && failed) lines.push('Update ' + offered + ' did not finish: ' + failed);
  if (offered && !NOW.includes(code) && !QUIET.includes(code)) lines.push('Update ' + offered + ' held: ' + code);
  if (!offered && !QUIET.includes(code) && code !== 'UPDATE_GOING_BACK') lines.push('Updates: ' + code);
  if (!offered && failed) lines.push('Going back: ' + failed);
  if (refused) lines.push('Update ' + refused.version + ' refused: ' + refused.code);
  if (back && back.code) lines.push('Went back from ' + back.from + ': ' + back.code);
  return lines.length ? lines.join(' · ') : null;
}

function updateView(status) {
  if (!plain(status)) return null;
  const code = codeOf(status.code);
  if (!code) return null;
  const facts = {
    code, installed: versionOf(status.installed), offered: versionOf(status.offered), mode: status.mode === 'fast' ? 'fast' : status.mode === 'safe' ? 'safe' : null,
    back: wentBackOf(status.wentBack), refused: refusedOf(status.refused), failed: codeOf(status.failed),
  };
  return Object.freeze({ line: lineOf(facts), mode: facts.mode ? MODE_WORDS[facts.mode] : null, diagnose: diagnoseOf(facts) });
}

module.exports = { updateView, MODE_WORDS };
