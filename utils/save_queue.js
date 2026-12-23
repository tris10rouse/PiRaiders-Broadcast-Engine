'use strict';
// ADR: docs/adr/rundown-memory.md
const path = require('path');
const fs = require('fs').promises;
// Saves of one file, one after the other: two at once would mix their text.
const last = new Map();
// Which file a rundown in memory was read from or last saved to.
const files = new WeakMap();

// Runs `job` once every earlier job of this file has ended, well or not. Gives the job's own promise.
function nextSave(file, job) {
  file = path.resolve(file);
  const run = (last.get(file) || Promise.resolve()).then(job);
  const ended = run.catch(() => {}).then(() => { if (last.get(file) === ended) last.delete(file); });
  last.set(file, ended);
  return run;
}
// Resolves when no save of this file is under way, nor one that was asked for meanwhile.
async function saved(file) {
  file = path.resolve(file);
  while (last.has(file)) await last.get(file);
}

// Puts `text` in the file whole or not at all: it is written beside the file first, then takes its name.
// A crash or a full disk leaves the old file. Use it inside `nextSave`, because the name beside it is always the same.
async function replaceFile(file, text) {
  const target = await fs.realpath(file).catch(() => path.resolve(file));
  const beside = path.join(path.dirname(target), '.' + path.basename(target) + '.tmp');
  const old = await fs.stat(target).catch(() => null);
  try {
    const handle = await fs.open(beside, 'w', old ? old.mode & 0o777 : 0o666);
    try { await handle.writeFile(text, 'utf8'); await handle.sync(); } finally { await handle.close(); }
    for (let tries = 1; ; tries++) {
      try { return await fs.rename(beside, target); }
      catch (error) {
        // Windows refuses it for a moment while a virus scanner or a reader has the old file open.
        if (tries >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
  } catch (error) { await fs.rm(beside, { force: true }).catch(() => {}); throw error; }
}

// Requests that read a file, change it and save it, one after the other: two at once would each save
// without the other's change. `fileOf(req)` names the file. A handler that throws is answered with 500.
// From reading the file to asking for the save it must not `await` anything: a Play could come in between.
const turns = new Map();
function inTurn(fileOf, handler) {
  return async (req, res, next) => {
    let end = () => {};
    try {
      const named = fileOf(req);
      if (named) {
        const file = path.resolve(String(named)), before = turns.get(file);
        const mine = new Promise(resolve => { end = resolve; });
        turns.set(file, mine);
        mine.then(() => { if (turns.get(file) === mine) turns.delete(file); });
        await before;
        // A Play or Stop saves without a turn. Not `saved`: another one could be asked for as it ends.
        while (last.has(file)) await last.get(file);
      }
      await handler(req, res);
    } catch (error) { next(error); } finally { end(); }
  };
}

function noteFile(rundown, file) { if (rundown && typeof rundown === 'object') files.set(rundown, path.resolve(file)); }
// True or false, or undefined when it is not known.
function isOfFile(rundown, file) { return files.has(rundown) ? files.get(rundown) === path.resolve(file) : undefined; }

// The rundown of this file: `memory.get()` when it is that file's, else `read(file)`, which then goes into memory.
async function rundownOf(file, memory, read) {
  if (isOfFile(memory.get(), file)) return memory.get();
  const named = path.resolve(file);
  while (last.has(named)) await last.get(named); // as in `inTurn`
  // No wait from here on: of two requests at once, the second finds what the first has read.
  if (isOfFile(memory.get(), file)) return memory.get();
  const rundown = read(file);
  if (!Array.isArray(rundown?.templates)) throw 'Rundown file could not be read';
  noteFile(rundown, file);
  memory.set(rundown);
  return rundown;
}

module.exports = { nextSave, saved, replaceFile, inTurn, noteFile, isOfFile, rundownOf };
