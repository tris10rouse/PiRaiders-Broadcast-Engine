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

module.exports = { nextSave, saved, noteFile, isOfFile };
