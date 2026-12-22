'use strict';
const { EventEmitter } = require('node:events');
const { execFile } = require('node:child_process');
const { spawnSupervisedProcess } = require('./windows-job-process.cjs');
const { terminateProcessTree } = require('./windows-process-tree.cjs');
// The containment host's own exit code when it does not vouch for its tree's end (JobHost.cs).
// It fails the stop it interrupts; the host is gone then, so a repeated stop relies on kill on job close.
const HOST_UNCONFIRMED = 252;
class ProcessSupervisor extends EventEmitter {
  constructor(specs, { spawnProcess, schedule = setTimeout, cancel = clearTimeout, restartDelayMs = 1500, maxRestarts = 3, windowMs = 60000, platform = process.platform, execFileProcess = execFile, canStart = () => true, onStopping, exitGraceMs = 3000 } = {}) {
    super();
    if (!Array.isArray(specs) || !specs.length || new Set(specs.map(s => s.name)).size !== specs.length) throw Error('Invalid/duplicate services');
    for (const s of specs) if (!s.name || !s.command || !Array.isArray(s.args) || !s.args.every(a => typeof a === 'string')) throw Error('Invalid service specification');
    if (onStopping !== undefined && typeof onStopping !== 'function') throw Error('onStopping must be a function');
    const spawnService = spawnProcess || ((command, args, options) => spawnSupervisedProcess(command, args, options, { platform }));
    Object.assign(this, { specs, spawnProcess: spawnService, schedule, cancel, restartDelayMs, maxRestarts, windowMs, platform, execFileProcess, canStart, onStopping, exitGraceMs });
    this.children = new Map(); this.timers = new Map(); this.failures = new Map(); this.stopping = false; this.inhibited = new Set();
    this.exits = new WeakMap();
  }
  start() { if (this.stopping) throw Error('Stopping'); for (const spec of this.specs) this.launch(spec); }
  launch(spec) {
    if (this.stopping || this.children.has(spec.name)) return;
    // Re-evaluate the actual clock at every initial/restart launch.
    let permitted = false;
    try { permitted = this.canStart(spec) === true; }
    catch (error) { this.emit('fault', { name: spec.name, error: 'Eligibility failed: ' + error.message }); }
    if (!permitted) { this.inhibited.add(spec.name); this.emit('inhibited', { name: spec.name }); return; }
    this.inhibited.delete(spec.name);
    let child;
    try { child = this.spawnProcess(spec.command, spec.args, { cwd: spec.cwd, windowsHide: true, stdio: 'inherit', shell: false }); }
    catch (error) { this.emit('fault', { name: spec.name, error: error.message }); this.restart(spec); return; }
    this.exits.set(child, new Promise(resolve => child.once('exit', code => resolve(code !== HOST_UNCONFIRMED))));
    this.children.set(spec.name, child); this.emit('starting', { name: spec.name, pid: child.pid });
    let handled = false;
    const ended = (code, signal, error) => {
      if (handled) return; handled = true;
      if (this.children.get(spec.name) === child) this.children.delete(spec.name);
      this.emit('exited', { name: spec.name, code, signal, error: error?.message });
      if (!this.stopping) this.restart(spec);
    };
    child.once('spawn', () => {
      let allowed = false;
      try { allowed = this.canStart(spec) === true; } catch {}
      // A delayed OS spawn can complete after the window boundary.
      if (!allowed || this.stopping) this.stop().catch(() => {});
      else this.emit('started', { name: spec.name, pid: child.pid });
    });
    child.once('exit', (code, signal) => ended(code, signal));
    child.once('error', error => ended(null, null, error));
  }
  resumeEligible() {
    for (const spec of this.specs) if (this.inhibited.has(spec.name)) this.launch(spec);
  }
  restart(spec) {
    if (this.stopping) return;
    const now = Date.now();
    const failures = (this.failures.get(spec.name) || []).filter(t => now - t < this.windowMs);
    failures.push(now); this.failures.set(spec.name, failures);
    if (failures.length > this.maxRestarts) { this.emit('fault', { name: spec.name, error: 'Restart limit exceeded' }); return; }
    const timer = this.schedule(() => { this.timers.delete(spec.name); this.launch(spec); }, this.restartDelayMs);
    this.timers.set(spec.name, timer); this.emit('restarting', { name: spec.name, attempt: failures.length });
  }
  exitedWithin(child, ms) {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(() => resolve(false), ms); });
    return Promise.race([this.exits.get(child) || late, late]).finally(() => clearTimeout(timer));
  }
  stop() {
    if (this.stopPromise) return this.stopPromise;
    let resolveStop, rejectStop;
    const stopping = new Promise((resolve, reject) => { resolveStop = resolve; rejectStop = reject; });
    // Reserve admission before callbacks: observers can synchronously retry stop.
    this.stopPromise = stopping;
    this.stopping = true;
    for (const timer of this.timers.values()) this.cancel(timer);
    this.timers.clear();
    // Synchronous invalidation only: user callbacks must never gate native kill.
    if (this.onStopping) {
      const failed = () => { try { this.emit('fault', { name: this.specs[0].name, error: 'STOPPING_HOOK_FAILED' }); } catch {} };
      try {
        const result = this.onStopping();
        if (result && typeof result.then === 'function') {
          failed(); Promise.resolve(result).catch(() => {});
        }
      } catch { failed(); }
    }
    const pending = [...this.children.entries()].map(async ([name, child]) => {
      try {
        try { await terminateProcessTree(child, { platform: this.platform, execFileProcess: this.execFileProcess }); }
        catch (error) {
          // taskkill also fails when the containment host, seeing its service die,
          // ends the rest of the tree first. Its own exit, and nothing less, then
          // confirms the stop: it leaves once the tree is gone, or Windows ends the
          // tree with it (kill on job close). Not when it exits with its fault code.
          if (!await this.exitedWithin(child, this.exitGraceMs)) throw error;
        }
        if (this.children.get(name) === child) this.children.delete(name);
      } catch (error) {
        this.emit('fault', { name, error: 'Shutdown failed: ' + error.message });
        throw error;
      }
    });
    Promise.allSettled(pending).then(results => {
      const failures = results.filter(result => result.status === 'rejected');
      if (failures.length) {
        // Keep unconfirmed children tracked and permit a later retry.
        this.stopPromise = null;
        rejectStop(new AggregateError(failures.map(result => result.reason), 'One or more services failed to stop'));
      } else {
        resolveStop();
      }
    });
    return stopping;
  }
}
module.exports = { ProcessSupervisor };
