'use strict';
// ADR: docs/adr/rundown-memory.md
const path = require('path');
// Saves of one file, one after the other: two at once would mix their text.
const last = new Map();
// Which file a rundown in memory was read from or last saved to.
const files = new WeakMap();

// Runs `job` once every earlier job of this file has ended, well or not. Gives the job's own promise.
function nextSave(file, job) {
  file = path.resolve(file);
  const run = saved(file).then(job);
  const ended = run.catch(() => {}).then(() => { if (last.get(file) === ended) last.delete(file); });
  last.set(file, ended);
  return run;
}
// Resolves when no save of this file is under way.
function saved(file) { return last.get(path.resolve(file)) || Promise.resolve(); }

function noteFile(rundown, file) { if (rundown && typeof rundown === 'object') files.set(rundown, path.resolve(file)); }
// True or false, or undefined when it is not known.
function isOfFile(rundown, file) { return files.has(rundown) ? files.get(rundown) === path.resolve(file) : undefined; }

// The rundown of this file: `memory.get()` when it is that file's, else `read(file)`, which then goes into memory.
async function rundownOf(file, memory, read) {
  if (isOfFile(memory.get(), file)) return memory.get();
  await saved(file); // never a half-written file
  // No wait from here on: of two requests at once, the second finds what the first has read.
  if (isOfFile(memory.get(), file)) return memory.get();
  const rundown = read(file);
  if (!Array.isArray(rundown?.templates)) throw 'Rundown file could not be read';
  noteFile(rundown, file);
  memory.set(rundown);
  return rundown;
}

module.exports = { nextSave, saved, noteFile, isOfFile, rundownOf };
