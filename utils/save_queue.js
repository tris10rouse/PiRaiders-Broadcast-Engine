'use strict';
// Saves of one file, one after the other: two at once would mix their text. ADR: docs/adr/stop-all.md
const last = new Map();

// Runs `job` once every earlier job of this file has ended, well or not. Gives the job's own promise.
function nextSave(file, job) {
  const run = saved(file).then(job);
  const ended = run.catch(() => {}).then(() => { if (last.get(file) === ended) last.delete(file); });
  last.set(file, ended);
  return run;
}
// Resolves when no save of this file is under way.
function saved(file) { return last.get(file) || Promise.resolve(); }

module.exports = { nextSave, saved };
