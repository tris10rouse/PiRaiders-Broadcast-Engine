'use strict';
// The files he marked in the Scheduler to stay on the playback computers, read from the stay.json beside each playback
// system's list (the courier's contract 1.7, docs/contract/stay.md). They only ever keep a file from being offered for
// clearing out, so a file that is missing or can't be read never takes a mark away. ADR: docs/adr/clear-out.md
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { safeReadFile } = require('./exchange-safe-read.cjs');

const TO_ENGINE = 'To Engine', TO_BOARDS = 'To Boards', LOOK_MS = 5000, BOARDS = 200;
const courier = () => ({ ...require('../../vendor/courier/core/boardlist.js'), ...require('../../vendor/courier/core/stay.js') });

/** `toEngine`: the folder the schedule is read from. `boards`: the lists this PC reads, or null for every one there. */
function createStayMarks({ toEngine, boards = null, stateFile, readdir = fs.readdir, read = safeReadFile, lookMs = LOOK_MS }) {
  let known = null, written = null;   // the last marks read, also when they could not be saved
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
      const { BOARD_KEY_RE } = courier(), own = JSON.parse(text); if (own?.schemaVersion !== 1) return null;
      for (const [key, value] of Object.entries(own.boards)) if (!BOARD_KEY_RE.test(key) || !Number.isSafeInteger(value.sequence) || !Array.isArray(value.md5s)) return null;
      return own.boards;
    } catch { return null; }
  }
  async function save(all) {
    const temp = stateFile + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
    try { await fs.mkdir(path.dirname(stateFile), { recursive: true }); await fs.writeFile(temp, JSON.stringify({ schemaVersion: 1, boards: all }), { flag: 'wx' }); await fs.rename(temp, stateFile); written = JSON.stringify(all); }
    catch { await fs.rm(temp, { force: true }).catch(() => {}); /* What was read counts all the same. */ }
  }
  /** The MD5 of every file marked to stay, or null when that isn't known now. */
  async function marks() {
    if (!exchange) return null;
    try {
      const { BOARD_KEY_RE, MAX_LIST_BYTES, readStay } = courier(), top = await namesIn(exchange); if (!has(top, TO_ENGINE)) return null;
      const there = has(top, TO_BOARDS) ? (await namesIn(path.join(exchange, TO_BOARDS))).filter(name => BOARD_KEY_RE.test(name)) : [];
      if (there.length > BOARDS) return null;
      const before = known ?? await saved(), now = {}; let newest = 0;
      for (const key of boards ?? there) {
        const old = before?.[key], names = there.includes(key) ? await namesIn(path.join(exchange, TO_BOARDS, key)) : [];
        let next = null;
        if (has(names, 'stay.json')) {
          try { next = readStay((await read({ root: exchange, relative: TO_BOARDS + '/' + key + '/stay.json', limit: MAX_LIST_BYTES, timeoutMs: lookMs })).bytes, key); } catch { /* The last good one holds. */ }
          if (!next && !old) return null;
        } else if (!old && (before === null || !has(names, 'list.json'))) return null;
        if (next) newest = Math.max(newest, next.staySequence);
        if (next && !(old && old.sequence >= next.staySequence)) now[key] = { sequence: next.staySequence, md5s: [...next.md5s] }; else if (old) now[key] = old;
      }
      // The marks are the same beside every list. Those of a list that is gone hold until a newer file says otherwise.
      if (!boards) for (const [key, old] of Object.entries(before ?? {})) if (!there.includes(key) && old.sequence >= newest) now[key] = old;
      known = now;
      if (JSON.stringify(now) !== written) await save(now);
      return new Set(Object.values(now).flatMap(value => value.md5s));
    } catch { return null; }
  }
  return Object.freeze({ marks });
}
module.exports = { createStayMarks };
