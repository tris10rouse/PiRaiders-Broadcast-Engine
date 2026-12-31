'use strict';
const net = require('node:net');
const { EventEmitter } = require('node:events');
const { performance } = require('node:perf_hooks');
const { normalizeRossTalkConfig, canonicalAddress, parseRossTalkLine, RossTalkFramer } = require('./rosstalk-protocol.cjs');
const { GRAPHIC_CODES } = require('./slideshow-controller.cjs');
const MAX_REPLY_BYTES = 4096;
// What trusted Node code may hand it. 'pattern' (a test pattern) and 'delay' (a weather delay) are not in the protocol's own list, so no switcher can send them.
const ACTIONS = new Set(['launch','next','previous','toggle-auto','auto','manual','reload','pattern','delay','stop']);
// Nothing else of what the handler says leaves here.
const why = error => (error?.code === 'DELAY_ON' || GRAPHIC_CODES.includes(error?.code) ? error.code : 'HANDLER_FAILED');
function failure(code) { return Object.assign(Error('RossTalk ' + code), { code }); }

/** Explicitly constructed transport boundary; never starts a listener on import. */
class RossTalkBridge extends EventEmitter {
  constructor(config, { handleCommand, allowEphemeral = false, prioritizeStop = false, listen = true, heldConnections = false, clock = () => performance.now() } = {}) {
    super();
    if (typeof prioritizeStop !== 'boolean') throw Error('Invalid priority Stop option');
    this.config = normalizeRossTalkConfig(config, { allowEphemeral, allowExtendedTimeout: prioritizeStop });
    if (typeof handleCommand !== 'function') throw Error('An explicit playback command handler is required');
    if (typeof listen !== 'boolean' || typeof heldConnections !== 'boolean') throw Error('Invalid listen option');
    Object.assign(this, { handleCommand, clock, prioritizeStop, listen, heldConnections });
    this.allowed = new Set(this.config.allowedSenders);
    this.state = 'idle'; this.closed = false; this.faulted = false;
    this.peers = new Set(); this.queue = []; this.inFlight = null; this.sequence = 0;
    this.operations = new Set(); this.priorityStop = null; this.callbackTimeouts = 0;
    this.counts = { accepted: 0, completed: 0, rejected: 0, failed: 0, timedOut: 0, cancelled: 0 };
  }
  start() {
    if (this.closed || this.faulted) return Promise.reject(failure('CLOSED'));
    if (this.startPromise) return this.startPromise;
    // Without a socket of its own it takes only what trusted Node code hands it (`dispatch`).
    if (!this.listen) { this.state = 'listening'; this.startPromise = Promise.resolve(null); return this.startPromise; }
    this.state = 'starting';
    this.server = net.createServer({ allowHalfOpen: true }, socket => this.accept(socket));
    this.startPromise = new Promise((resolve, reject) => {
      let settled = false;
      const finish = error => {
        if (settled) return; settled = true;
        this.cancelStart = null;
        if (error) reject(error); else resolve(this.address());
      };
      this.cancelStart = () => finish(failure('CLOSED'));
      this.server.on('error', () => {
        if (this.state === 'starting') { this.state = 'failed'; finish(failure('LISTEN_FAILED')); }
        else if (!this.closed) this.terminalFault('LISTENER_FAILED');
      });
      this.server.once('listening', () => {
        if (this.closed) { finish(failure('CLOSED')); return; }
        this.state = 'listening'; finish(); this.emit('listening', { port: this.address().port });
      });
      try { this.server.listen({ host: this.config.host, port: this.config.port }); }
      catch { this.state = 'failed'; finish(failure('LISTEN_FAILED')); }
    });
    return this.startPromise;
  }
  address() { return this.server?.address() || null; }
  snapshot() { return { state: this.state, faulted: this.faulted, connections: this.peers.size,
    queued: this.queue.length, inFlight: this.inFlight !== null,
    outstandingCallbacks: this.operations.size, stopPending: this.priorityStop !== null,
    stopFollowers: this.priorityStop?.followers.length || 0, callbackTimeouts: this.callbackTimeouts, ...this.counts }; }
  accept(socket) {
    socket.on('error', () => {}); // Network errors never expose raw messages.
    let source;
    try { source = canonicalAddress(socket.remoteAddress); } catch {}
    if (this.closed || this.faulted || !this.allowed.has(source)) {
      this.reject(null, 0, 'SOURCE_DENIED'); socket.destroy(); return;
    }
    // A device that lost its power never closes its connections: the one longest silent makes room.
    if (this.heldConnections && this.peers.size >= this.config.maxConnections) {
      const oldest = [...this.peers].filter(peer => !peer.pending).sort((a, b) => a.heard - b.heard)[0];
      if (oldest) { this.peers.delete(oldest); oldest.socket.destroy(); }
    }
    if (this.peers.size >= this.config.maxConnections) {
      this.reject(null, 0, 'CONNECTION_LIMIT'); socket.destroy(); return;
    }
    const peer = { socket, ended: false, closing: false, pending: 0, heard: this.clock(),
      framer: new RossTalkFramer({ maxFrameBytes: this.config.maxFrameBytes, anyLineEnd: this.heldConnections }) };
    this.peers.add(peer); socket.setNoDelay(true);
    // A switcher may hold one connection for the whole game, silent between presses. Closing it would lose
    // the next press: the sender only learns of the close by sending into it.
    if (!this.heldConnections) socket.setTimeout(this.config.idleTimeoutMs, () => {
      this.reject(peer, 0, 'IDLE_TIMEOUT'); socket.destroy();
    });
    socket.on('data', data => this.receive(peer, data));
    socket.on('end', () => {
      peer.ended = true;
      if (peer.framer.bufferedBytes) this.reject(peer, 0, 'TRUNCATED_FRAME');
      if (!peer.pending || (this.prioritizeStop && !this.config.acknowledgements)) socket.end();
    });
    socket.once('close', () => { this.peers.delete(peer); });
  }
  reply(peer, sequence, ok, value) {
    if (!this.config.acknowledgements || !peer || peer.socket.destroyed || peer.socket.writableEnded) return;
    const text = (ok ? 'OK ' : 'ERR ') + sequence + ' ' + value + '\r\n';
    if (peer.socket.writableLength + Buffer.byteLength(text) > MAX_REPLY_BYTES) { peer.socket.destroy(); return; }
    peer.socket.write(text);
  }
  reject(peer, sequence, code) {
    this.counts.rejected++;
    this.reply(peer, sequence, false, code);
    this.emit('result', { sequence, status: 'rejected', code });
  }
  endPeer(peer) {
    peer.closing = true; peer.ended = true; peer.socket.pause();
    if (!peer.pending) peer.socket.end();
  }
  parse(line) { return parseRossTalkLine(line, this.config.commandMap); }
  receive(peer, data) {
    if (this.closed || this.faulted || peer.closing) return;
    peer.heard = this.clock();
    // Bound the decoder's completed-frame array independently of TCP chunk size.
    for (let offset = 0; offset < data.length; offset += 1024) {
      let lines;
      try { lines = peer.framer.push(data.subarray(offset, offset + 1024)); }
      catch (error) {
        this.reject(peer, 0, error.code === 'FRAME_TOO_LARGE' ? 'FRAME_TOO_LARGE' : 'MALFORMED_FRAME');
        this.endPeer(peer); return;
      }
      for (const line of lines) {
        if (this.closed || this.faulted || peer.socket.destroyed || peer.closing) return;
        if (this.heldConnections && line === '') continue; // an empty line is no command
        if (line === null) { this.reject(peer, 0, 'MALFORMED_FRAME'); continue; }
        if (this.sequence >= Number.MAX_SAFE_INTEGER) { this.terminalFault('SEQUENCE_LIMIT'); return; }
        const sequence = ++this.sequence;
        const parsed = this.parse(line);
        if (!parsed.ok) {
          this.reject(peer, sequence, parsed.code);
          if (this.heldConnections) continue; // the next press comes on this same connection
          this.endPeer(peer); return;
        }
        const request = { ...parsed.command, sequence, peer, received: this.clock(), settled: false };
        if (!this.admit(request) && !this.prioritizeStop) { this.endPeer(peer); return; }
      }
    }
  }
  /** Trusted Node entry only: uses the same bounded admission as parsed TCP. */
  dispatch(action, part) {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    const valid = typeof action === 'string' && ACTIONS.has(action);
    const request = { action: valid ? action : undefined, ...(part === undefined ? {} : { part }), sequence: 0, peer: null,
      received: this.clock(), settled: false, resolveResult: resolve };
    if (!valid) this.rejectRequest(request, 'INVALID_ACTION');
    else if (this.closed || this.faulted) this.rejectRequest(request, 'CLOSED');
    else if (this.state !== 'listening') this.rejectRequest(request, 'NOT_READY');
    else if (this.sequence >= Number.MAX_SAFE_INTEGER) {
      this.terminalFault('SEQUENCE_LIMIT'); this.rejectRequest(request, 'SEQUENCE_LIMIT');
    } else { request.sequence = ++this.sequence; this.admit(request); }
    return promise;
  }
  result(request, status, code) {
    const elapsed = this.clock() - request.received;
    const result = Object.freeze({ sequence: request.sequence, action: request.action, gpi: request.gpi, status,
      ...(code ? { code } : {}), durationMs: Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0 });
    if (request.resolveResult) {
      const resolve = request.resolveResult; request.resolveResult = null;
      resolve(Object.freeze({ ok: status === 'completed', ...result }));
    }
    this.emit('result', result);
  }
  rejectRequest(request, code) {
    if (request.settled) return;
    request.settled = true; this.counts.rejected++;
    this.reply(request.peer, request.sequence, false, code);
    this.result(request, 'rejected', code);
  }
  admit(request) {
    if (this.closed || this.faulted) { this.rejectRequest(request, 'CLOSED'); return false; }
    if (this.prioritizeStop && request.action === 'stop') { this.admitStop(request); return true; }
    if (this.queue.length >= this.config.maxQueue) { this.rejectRequest(request, 'BUSY'); return false; }
    // Queue ownership must precede synchronous observers that can close us.
    if (request.peer) request.peer.pending++;
    this.counts.accepted++; this.queue.push(request);
    this.emit('command', { sequence: request.sequence, action: request.action, gpi: request.gpi });
    this.pump(); return true;
  }
  pump() {
    if (this.prioritizeStop) { this.pumpPriority(); return; }
    if (this.closed || this.faulted || this.inFlight || !this.queue.length) return;
    const request = this.queue.shift(); this.inFlight = request;
    request.controller = new AbortController();
    request.timer = setTimeout(() => {
      if (request.settled) return;
      this.faulted = true; request.controller.abort();
      this.settle(request, 'timeout', 'HANDLER_TIMEOUT');
      this.emit('fault', { code: 'HANDLER_TIMEOUT' });
      // Never dispatch around a callback that might ignore cancellation.
      void this.close().catch(() => {});
    }, this.config.handlerTimeoutMs);
    Promise.resolve().then(() => {
      if (request.settled) return;
      return this.handleCommand(Object.freeze({ sequence: request.sequence, action: request.action,
        gpi: request.gpi, ...(request.part === undefined ? {} : { part: request.part }), signal: request.controller.signal }));
    }).then(() => this.settle(request, 'completed'), error => this.settle(request, 'failed', why(error)));
  }
  settle(request, status, code) {
    if (request.settled) return;
    request.settled = true; clearTimeout(request.timer);
    if (status === 'completed') this.counts.completed++;
    else if (status === 'failed') this.counts.failed++;
    else if (status === 'timeout') this.counts.timedOut++;
    else this.counts.cancelled++;
    this.reply(request.peer, request.sequence, status === 'completed', code || request.action);
    if (request.peer) {
      request.peer.pending--;
      if (request.peer.ended && !request.peer.pending && !request.peer.socket.destroyed) request.peer.socket.end();
    }
    this.result(request, status, code);
    if (this.inFlight === request) this.inFlight = null;
    this.pump();
  }
  accepted(request) {
    if (request.peer) request.peer.pending++;
    this.counts.accepted++;
    this.emit('command', { sequence: request.sequence, action: request.action, gpi: request.gpi });
  }
  cancelNormalQueue() {
    for (const request of this.queue.splice(0)) this.settlePriority(request, 'cancelled', 'CANCELLED');
  }
  admitStop(request) {
    this.cancelNormalQueue();
    if (this.closed || this.faulted) { this.rejectRequest(request, 'CLOSED'); return; }
    if (this.inFlight && !this.inFlight.settled) {
      this.inFlight.controller.abort();
      this.settlePriority(this.inFlight, 'cancelled', 'CANCELLED');
    }
    if (this.closed || this.faulted) { this.rejectRequest(request, 'CLOSED'); return; }
    const previous = this.priorityStop;
    if (previous) {
      if (!previous.outcome && previous.followers.length >= this.config.maxQueue) {
        this.rejectRequest(request, 'BUSY'); return;
      }
      // Reserve bounded follower ownership before reentrant observers run.
      if (!previous.outcome) previous.followers.push(request);
      this.accepted(request);
      if (this.closed || this.faulted) { this.settlePriority(request,'cancelled','CLOSED'); return; }
      if (previous.outcome) this.settlePriority(request, previous.outcome.status, previous.outcome.code);
      return;
    }
    // Reserve Stop before synchronous command observers can admit another Stop.
    request.followers = []; request.isStop = true;
    this.priorityStop = request;
    this.accepted(request);
    if (this.closed || this.faulted) { this.settlePriority(request,'cancelled','CLOSED'); return; }
    this.startPriority(request);
  }
  pumpPriority() {
    if (this.closed || this.faulted || this.operations.size || this.priorityStop || !this.queue.length) return;
    const request = this.queue.shift(); this.inFlight = request;
    this.startPriority(request);
  }
  startPriority(request) {
    request.controller = new AbortController(); request.actualDone = false;
    this.operations.add(request);
    request.timer = setTimeout(() => {
      if (request.actualDone || this.closed || this.faulted) return;
      this.callbackTimeouts++;
      this.faulted = true; request.controller.abort();
      this.settlePriority(request, 'timeout', 'HANDLER_TIMEOUT');
      this.emit('fault', { code: 'HANDLER_TIMEOUT' });
      void this.close().catch(() => {});
    }, this.config.handlerTimeoutMs);
    Promise.resolve().then(() => {
      // A Stop can preempt a just-admitted callback before its microtask starts.
      if (request.settled || this.closed || this.faulted) return;
      return this.handleCommand(Object.freeze({ sequence: request.sequence, action: request.action,
        gpi: request.gpi, ...(request.part === undefined ? {} : { part: request.part }), signal: request.controller.signal }));
    }).then(() => this.finishPriorityCallback(request, 'completed'),
      error => this.finishPriorityCallback(request, 'failed', why(error)));
  }
  settlePriority(request, status, code) {
    if (request.settled) return;
    request.settled = true;
    if (status === 'completed') this.counts.completed++;
    else if (status === 'failed') this.counts.failed++;
    else if (status === 'timeout') this.counts.timedOut++;
    else this.counts.cancelled++;
    this.reply(request.peer, request.sequence, status === 'completed', code || request.action);
    if (request.peer) {
      request.peer.pending--;
      if (request.peer.ended && !request.peer.pending && !request.peer.socket.destroyed) request.peer.socket.end();
    }
    this.result(request, status, code);
    // Logical cancellation must never clear the physical callback's deadline.
  }
  finishPriorityCallback(request, status, code) {
    if (request.actualDone) return;
    request.actualDone = true; clearTimeout(request.timer); this.operations.delete(request);
    this.settlePriority(request, status, code);
    if (request.isStop) {
      request.outcome = {status,code};
      for (const follower of request.followers.splice(0)) this.settlePriority(follower,status,code);
    }
    if (this.inFlight === request) this.inFlight = null;
    if (!this.operations.size) this.priorityStop = null;
    this.pumpPriority();
  }
  terminalFault(code) {
    if (this.faulted || this.closed) return;
    this.faulted = true; this.emit('fault', { code }); void this.close().catch(() => {});
  }
  close() {
    if (this.closePromise) return this.closePromise;
    let finish, reject;
    this.closePromise = new Promise((resolve, rejected) => { finish = resolve; reject = rejected; });
    this.closed = true; this.state = 'closing'; this.cancelStart?.();
    const pending = this.queue.splice(0);
    if (this.prioritizeStop) {
      for (const request of pending) this.settlePriority(request, 'cancelled', 'CLOSED');
      for (const request of this.operations) {
        request.controller.abort(); clearTimeout(request.timer);
        this.settlePriority(request, 'cancelled', 'CLOSED');
      }
      if (this.priorityStop) for (const follower of this.priorityStop.followers.splice(0)) this.settlePriority(follower,'cancelled','CLOSED');
      this.operations.clear(); this.inFlight = null; this.priorityStop = null;
    } else {
      for (const request of pending) this.settle(request, 'cancelled', 'CLOSED');
      if (this.inFlight) {
        const request = this.inFlight; request.controller.abort(); this.settle(request, 'cancelled', 'CLOSED');
      }
    }
    for (const peer of this.peers) peer.socket.destroy();
    const done = error => {
      this.state = this.faulted ? 'faulted' : 'closed';
      if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(failure('CLOSE_FAILED')); else finish();
    };
    if (!this.server) done();
    else try { this.server.close(done); } catch (error) { done(error); }
    return this.closePromise;
  }
}
module.exports = { RossTalkBridge };
