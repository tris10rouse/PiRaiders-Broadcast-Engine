'use strict';
// The files he marked in the Scheduler to stay on the playback computers, read from the stay.json beside each playback
// system's list (the courier's contract 1.7, docs/contract/stay.md). They only ever keep a file from being offered for
// clearing out, so a file that is missing or can't be read never takes a mark away. ADR: docs/adr/clear-out.md
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readStay } = require('../../vendor/courier/core/stay.js');
const { BOARD_KEY_RE, MAX_LIST_BYTES } = require('../../vendor/courier/core/boardlist.js');
const { safeReadFile } = require('./exchange-safe-read.cjs');

const TO_ENGINE = 'To Engine', TO_BOARDS = 'To Boards', LOOK_MS = 5000, BOARDS = 200;

/** `toEngine`: the folder the schedule is read from. `boards`: the lists this PC reads, or null for every one there. */
function createStayMarks({ toEngine, boards = null, stateFile, readdir = fs.readdir, read = safeReadFile, lookMs = LOOK_MS }) {
  const exchange = path.basename(toEngine).toLowerCase() === TO_ENGINE.toLowerCase() ? path.dirname(toEngine) : null;
  async function namesIn(folder) {
    let timer; const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('LATE')), lookMs); });
    try { return await Promise.race([readdir(folder), late]); } finally { clearTimeout(timer); }
  }
  const has = (names, name) => names.some(value => value.toLowerCase() === name.toLowerCase());
  // The marks this PC last read: null when there were some and they can't be read now.
  async function saved() {
    let text; try { text = await fs.readFile(stateFile, 'utf8'); } catch (error) { return error?.code === 'ENOENT' ? {} : null; }
    try {
      const own = JSON.parse(text); if (own?.schemaVersion !== 1) return null;
      for (const [key, value] of Object.entries(own.boards)) if (!BOARD_KEY_RE.test(key) || !Number.isSafeInteger(value.sequence) || !Array.isArray(value.md5s)) return null;
      return own.boards;
    } catch { return null; }
  }
  async function save(all) {
    const temp = stateFile + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
    try { await fs.mkdir(path.dirname(stateFile), { recursive: true }); await fs.writeFile(temp, JSON.stringify({ schemaVersion: 1, boards: all }), { flag: 'wx' }); await fs.rename(temp, stateFile); }
    catch { await fs.rm(temp, { force: true }).catch(() => {}); /* What was read counts all the same. */ }
  }
  /** The MD5 of every file marked to stay, or null when that isn't known now. */
  async function marks() {
    if (!exchange) return null;
    try {
      const top = await namesIn(exchange); if (!has(top, TO_ENGINE)) return null;
      const there = has(top, TO_BOARDS) ? (await namesIn(path.join(exchange, TO_BOARDS))).filter(name => BOARD_KEY_RE.test(name)) : [];
      if (there.length > BOARDS) return null;
      const before = await saved(), now = {};
      // With no list there any more, the marks last read still hold.
      for (const key of boards ?? (there.length ? there : Object.keys(before ?? {}))) {
        const old = before?.[key], names = there.includes(key) ? await namesIn(path.join(exchange, TO_BOARDS, key)) : [];
        let next = null;
        if (has(names, 'stay.json')) {
          try { next = readStay((await read({ root: exchange, relative: TO_BOARDS + '/' + key + '/stay.json', limit: MAX_LIST_BYTES, timeoutMs: lookMs })).bytes, key); } catch { /* The last good one holds. */ }
          if (!next && !old) return null;
        } else if (!old && (before === null || (boards && !has(names, 'list.json')))) return null;
        if (next && !(old && old.sequence >= next.staySequence)) now[key] = { sequence: next.staySequence, md5s: [...next.md5s] }; else if (old) now[key] = old;
      }
      if (before === null || JSON.stringify(now) !== JSON.stringify(before)) await save(now);
      return new Set(Object.values(now).flatMap(value => value.md5s));
    } catch { return null; }
  }
  return Object.freeze({ marks });
}
module.exports = { createStayMarks };
