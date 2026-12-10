'use strict';
// Q-121 (part 1 of Q-086): the Engine's own log. Once the app starts with no
// console window (Q-123), what it prints at start, while it runs and at close
// must still be kept somewhere the operator and Diagnose can read: the app's
// own folder, logs/piraiders-app.log.
//
// One line per event: UTC time, one fixed code, at most MAX_FIELDS fields of
// the form key=value where the value is a whole number, true/false or a fixed
// lower-case word. Never a path, address, user, PC or file name: a code that
// is not a fixed code is written as LOG_CODE_INVALID, a field that is not one
// of those forms is left out and counted (dropped=n). The log never grows past
// maxBytes: at that size it becomes piraiders-app.log.1 (one older file kept)
// and a new one starts. Every write is synchronous and small, and any failure
// (no folder, no permission, a full disk) is swallowed: the log never stops
// the app. The console lines stay as they are; the proofs read them.
// Design: docs/design/APP_LOG.md.
const fs = require('node:fs');
const path = require('node:path');

const LOG_NAME = 'piraiders-app.log', OLD_NAME = 'piraiders-app.log.1', LOG_FOLDER = 'logs';
const MAX_BYTES = 1024 * 1024, MAX_FIELDS = 4;
const CODE = /^[A-Z][A-Z0-9_]{1,63}$/, KEY = /^[a-z][a-zA-Z0-9]{0,31}$/, WORD = /^[a-z][a-z0-9-]{0,31}$/;

function fieldValue(value) {
  if (Number.isSafeInteger(value) || typeof value === 'boolean') return String(value);
  if (typeof value === 'string' && WORD.test(value)) return value;
  return null;
}

/** One log line (no time, no newline): the code, then the allowed fields, then dropped=n when any was left out. */
function formatEntry(code, fields = {}) {
  const parts = [typeof code === 'string' && CODE.test(code) ? code : 'LOG_CODE_INVALID'];
  let dropped = 0;
  const plain = !!fields && typeof fields === 'object' && !Array.isArray(fields);
  const entries = plain ? Object.entries(fields) : [];
  if (!plain && fields !== undefined && fields !== null) dropped++;
  for (const [key, value] of entries) {
    const text = KEY.test(key) ? fieldValue(value) : null;
    if (text === null || parts.length > MAX_FIELDS) { dropped++; continue; }
    parts.push(key + '=' + text);
  }
  if (dropped) parts.push('dropped=' + dropped);
  return parts.join(' ');
}

/**
 * The log in dir → { file, write(code, fields) }. write never throws and answers true when the line was written.
 * now: injectable clock (a Date or epoch ms); fsImpl: injectable for tests.
 */
function createAppLog({ dir, now = () => Date.now(), maxBytes = MAX_BYTES, fsImpl = fs } = {}) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || !Number.isSafeInteger(maxBytes) || maxBytes < 256) {
    throw Object.assign(Error('APP_LOG_OPTIONS_INVALID'), { code: 'APP_LOG_OPTIONS_INVALID' });
  }
  const file = path.join(dir, LOG_NAME), old = path.join(dir, OLD_NAME);
  function write(code, fields) {
    try {
      const at = new Date(now());
      const line = (Number.isFinite(at.getTime()) ? at.toISOString() : 'time-unknown') + ' ' + formatEntry(code, fields) + '\n';
      fsImpl.mkdirSync(dir, { recursive: true });
      let size = 0;
      try { size = fsImpl.statSync(file).size; } catch (error) { if (error?.code !== 'ENOENT') throw error; }
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) fsImpl.renameSync(file, old);
      fsImpl.appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  }
  return Object.freeze({ file, write });
}

/** The log of an app folder: <appRoot>/logs/piraiders-app.log. */
function appLogFor(appRoot, options = {}) { return createAppLog({ ...options, dir: path.join(path.resolve(appRoot), LOG_FOLDER) }); }

// The launcher's status events (PersistentAppLauncher) as fixed codes.
const STATUS_CODES = Object.freeze({ starting: 'SPX_STARTING', started: 'SPX_STARTED', exited: 'SPX_EXITED', restarting: 'SPX_RESTARTING',
  fault: 'SPX_FAULT', ready: 'SPX_READY', 'browser-open-failed': 'BROWSER_OPEN_FAILED' });
function statusEntry(status) {
  const event = status && typeof status === 'object' ? status.event : null;
  const code = Object.prototype.hasOwnProperty.call(STATUS_CODES, event) ? STATUS_CODES[event] : 'APP_STATUS_UNKNOWN';
  const fields = {};
  if (Number.isSafeInteger(status?.generation)) fields.generation = status.generation;
  if (Number.isSafeInteger(status?.attempt)) fields.attempt = status.attempt;
  return [code, fields];
}

/** Logs every status and fault the app emits. */
function bindAppLog(app, log) {
  app.on('status', status => { const [code, fields] = statusEntry(status); log.write(code, fields); });
  app.on('fault', value => log.write(value && typeof value.code === 'string' ? value.code : 'APP_FAULT_UNKNOWN'));
}

module.exports = { LOG_NAME, OLD_NAME, LOG_FOLDER, MAX_BYTES, MAX_FIELDS, STATUS_CODES, formatEntry, createAppLog, appLogFor, statusEntry, bindAppLog };
