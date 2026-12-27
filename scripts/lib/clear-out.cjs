'use strict';
// Clear out old files: what may leave this PC, listed for him to tick and confirm. Nothing here deletes by itself, and
// what he ticked is asked again in full just before each file goes. ADR: docs/adr/clear-out.md
const crypto = require('node:crypto');

const ROWS = 300, NAME = 120;
const MD5 = /^[0-9a-f]{32}$/, CODE = /^CLEAR_OUT_[A-Z_]+$/;
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 40);
const order = (a, b) => (a.group === b.group ? (a.name || '').localeCompare(b.name || '', 'en', { numeric: true }) || (a.id < b.id ? -1 : 1) : a.group === 'season' ? -1 : 1);

/** `look()`: { code } while nothing may be cleared out, else { year, items: [{ kind, key, name, year, bytes, md5s(active) }] } of
 *  everything no coming game needs. `marks()`: the MD5s marked to stay, or null. `remove(kind, keys)`: whether they all went.
 *  `turn(work)`: does it while no schedule is read and no media comes in. */
function createClearOut({ look, marks, remove, turn = work => work() }) {
  let busy = null, clearing = false, last = null, seen = null;

  async function find() {
    const now = await look(); if (now.code) return { code: now.code, rows: [] };
    const stay = await marks(); if (!stay) return { code: 'CLEAR_OUT_MARKS_UNKNOWN', rows: [] };
    const rows = new Map();
    for (const item of now.items) {
      // A year this PC doesn't know, or a later one, is never called last season's.
      const group = typeof item.year === 'string' && item.year < now.year ? 'season' : 'unused';
      if (stay.size) {
        // A piece stays when any of its files is marked, and when that can't be told.
        let own; try { own = await item.md5s(); } catch (error) { if (CODE.test(error?.code || '')) return { code: error.code, rows: [] }; continue; }
        if (!own.length || own.some(md5 => !MD5.test(md5) || stay.has(md5))) continue;
      }
      const key = JSON.stringify([group, item.kind, item.name, item.kind === 'pictures' ? null : item.key]), row = rows.get(key) || { group, kind: item.kind, name: item.name, bytes: 0, keys: [] };
      row.bytes += item.bytes; row.keys.push(item.key); rows.set(key, row);
    }
    // The id names exactly these files, so a tick never reaches one he was not shown.
    return { code: null, rows: [...rows.values()].map(row => ({ ...row, id: 'old-' + digest([row.group, row.kind, row.name, row.keys.sort()]) })).sort(order) };
  }
  const shown = ({ code, rows }) => Object.freeze({ code, more: Math.max(0, rows.length - ROWS),
    files: Object.freeze(rows.slice(0, ROWS).map(({ id, group, kind, name, bytes }) => Object.freeze({ id, group, kind, name: name === null ? null : name.slice(0, NAME), bytes }))) });
  // One look or one clearing at a time.
  function alone(work) { busy = work().finally(() => { busy = null; }); return busy; }

  /** The list as it is now. While he waits for a clearing, or a look takes long, the last one is given with `reading`. */
  async function list(waitMs = 3000) {
    if (!clearing) {
      const looking = busy ?? alone(async () => { try { seen = shown(await find()); } catch { seen = Object.freeze({ code: 'CLEAR_OUT_FAILED', more: 0, files: Object.freeze([]) }); } });
      let timer; const done = await Promise.race([looking.then(() => true), new Promise(resolve => { timer = setTimeout(resolve, waitMs, false); })]); clearTimeout(timer);
      if (done && seen) return Object.freeze({ ...seen, reading: false, clearing: false, last });
    }
    return Object.freeze({ code: null, more: 0, files: Object.freeze([]), ...(seen || {}), reading: !clearing, clearing, last });
  }
  /** Begins to take exactly these rows off this PC. Answers a code when it can't begin; how it went is in `last`. */
  function clear(ids) {
    if (clearing) return 'CLEAR_OUT_BUSY';
    clearing = true; last = null;
    const before = busy ?? Promise.resolve();
    void before.then(() => alone(async () => {
      const result = { asked: ids.length, cleared: 0, bytes: 0, code: null };
      try {
        const wanted = new Set(ids), first = await find(); result.code = first.code;
        for (const { id } of first.rows.filter(row => wanted.has(row.id))) {
          // Everything is asked again for each one: a game can come near, or a mark arrive, while the others go.
          result.code = await turn(async () => {
            const now = await find(); if (now.code) return now.code;
            const row = now.rows.find(value => value.id === id);
            if (row && await remove(row.kind, row.keys)) { result.cleared++; result.bytes += row.bytes; }
            return null;
          });
          if (result.code) break;
        }
      } catch (error) { result.code = CODE.test(error?.code || '') ? error.code : 'CLEAR_OUT_FAILED'; }
      last = Object.freeze(result); seen = null;
    })).finally(() => { clearing = false; });
    return null;
  }
  return Object.freeze({ list, clear });
}
module.exports = { createClearOut };
