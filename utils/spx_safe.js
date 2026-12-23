'use strict';
// Checks for values that come in with a request. ADR: docs/adr/spx-requests.md
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const LEVELS = ['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly'];
// Writes a template's message to the log. False when the level is not one.
function logAt(logger, level, message) {
  const name = String(level ?? 'info').toLowerCase();
  if (!LEVELS.includes(name)) return false;
  logger[name](message);
  return true;
}

// The words at `key` ('button.play') of a language file, or undefined.
function wordsAt(words, key) {
  return String(key).split('.').reduce((value, part) => (value && typeof value === 'object' && Object.hasOwn(value, part) ? value[part] : undefined), words);
}

const same = value => (process.platform === 'win32' ? value.toLowerCase() : value);
// True when `target` is below `folder`, and is not that folder itself.
function isInside(folder, target) {
  if (typeof target !== 'string' || !target || target.includes('\0')) return false;
  const rest = path.relative(same(path.resolve(folder)), same(path.resolve(target)));
  return rest !== '' && rest !== '..' && !rest.startsWith('..' + path.sep) && !path.isAbsolute(rest);
}
// One file or folder name, never a way to another folder.
function isName(value) { return typeof value === 'string' && value.trim() !== '' && !/[\\/\0]/.test(value) && value !== '.' && value !== '..'; }

// Shows a folder in the PC's own file window. The path is an argument, never part of a command line.
function openFolder(folder, { platform = process.platform, run = execFile } = {}) {
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return false;
  const shown = path.resolve(folder), done = () => {}; // Explorer ends with 1 also when it worked
  if (platform === 'win32') run('explorer.exe', ['"' + shown + '"'], { windowsVerbatimArguments: true }, done);
  else run(platform === 'darwin' ? 'open' : 'xdg-open', [shown], done);
  return true;
}

module.exports = { logAt, wordsAt, isInside, isName, openFolder };
