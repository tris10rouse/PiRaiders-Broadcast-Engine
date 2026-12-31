'use strict';
const { EventEmitter } = require('node:events');
const { performance } = require('node:perf_hooks');
const ACTIONS = new Set(['launch', 'next', 'previous', 'auto', 'manual', 'toggle-auto', 'pattern', 'delay', 'stop']);
function plain(value) { return value && typeof value === 'object' && [null, Object.prototype].includes(Object.getPrototypeOf(value)); }
function exact(value, keys) { return plain(value) && Reflect.ownKeys(value).every(key => keys.includes(key)); }
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function integer(value, low, high) { return Number.isInteger(value) && value >= low && value <= high; }
function normalizeDeck(deck) {
  if (!exact(deck, ['id', 'slides']) || !text(deck.id) || !Array.isArray(deck.slides) || !deck.slides.length) throw Error('Invalid slideshow deck');
  const ids = new Set();
  const slides = Array.from(deck.slides, slide => {
    if (!exact(slide, ['id', 'src', 'part', 'hold']) || (slide.hold !== undefined && slide.hold !== true) || (slide.part !== undefined && !integer(slide.part, 0, 1000)) || !text(slide.id) || !text(slide.src) || ids.has(slide.id)) throw Error('Invalid slideshow slide');
    ids.add(slide.id); return Object.freeze({ id: slide.id, src: slide.src, ...(slide.part === undefined ? {} : { part: slide.part }), ...(slide.hold ? { hold: true } : {}) });
  });
  return Object.freeze({ id: deck.id, slides: Object.freeze(slides) });
}
/**
 * State authority only: the renderer owns presentation, never media discovery or
 * sender lifetime. Renderer promises must resolve after presentation commits.
 * show/black/feedback MUST honor signal cancellation before any later physical effect.
 * Generation fences prevent stale state commits but cannot undo physical effects
 * from an adapter that ignores cancellation. A timeout therefore faults terminally.
 * Stop may overlap one aborted normal operation with one black; repeated Stops share black.
 * A preempted operation keeps its watchdog and blocks new shows until settlement.
 * dispatch resolves fixed result objects; callers must explicitly translate
 * {ok:false} into rejection when integrating a transport that expects throws.
 */
// What a press answers when the graphic or video itself is why: the page has a sentence for each.
const GRAPHIC_CODES = Object.freeze(['GRAPHIC_TOO_SLOW', 'GRAPHIC_NEEDS_3D', 'GRAPHIC_NO_STANDINGS', 'VIDEO_NOT_PLAYED']);
class SlideshowController extends EventEmitter {
  #deck;
  get deck() { return this.#deck; }
  constructor({ deck, renderer, scheduler = { now: () => performance.now(), setTimeout, clearTimeout },
    intervalMs = 10000, mode = 'auto', transition = { type: 'cut', durationMs: 0 }, maxQueue = 32, handlerTimeoutMs = 2000 } = {}) {
    super(); this.#deck = normalizeDeck(deck);
    if (!renderer || typeof renderer.show !== 'function' || typeof renderer.black !== 'function' ||
      ['feedback', 'update', 'pattern', 'delay', 'refuses'].some(key => renderer[key] !== undefined && typeof renderer[key] !== 'function')) throw Error('Explicit renderer required');
    if (!scheduler || !['now', 'setTimeout', 'clearTimeout'].every(key => typeof scheduler[key] === 'function')) throw Error('Invalid scheduler');
    if (!integer(intervalMs, 1, 3600000) || !integer(maxQueue, 1, 256) || !integer(handlerTimeoutMs, 1, 60000) || !['auto', 'manual'].includes(mode)) throw Error('Invalid slideshow configuration');
    if (!exact(transition, ['type', 'durationMs']) || !['cut', 'fade'].includes(transition.type)) throw Error('Invalid transition');
    transition = { ...transition, durationMs: transition.durationMs === undefined ? (transition.type === 'fade' ? 1000 : 0) : transition.durationMs };
    if (!integer(transition.durationMs, 0, 10000) || (transition.type === 'cut' && transition.durationMs !== 0) ||
      handlerTimeoutMs <= transition.durationMs) throw Error('Invalid transition duration or render timeout');
    Object.assign(this, { renderer, scheduler, intervalMs, maxQueue, handlerTimeoutMs, mode });
    this.transition = Object.freeze({ ...transition }); this.state = 'stopped'; this.index = null;
    this.autoSuspended = false; this.closed = false; this.faulted = false;
    this.queue = []; this.active = null; this.operations = new Set(); this.stopRequest = null;
    this.generation = 0; this.timerFence = 0; this.timer = null; this.nextAdvanceAt = null;
  }
  // After a slide has ended by itself nothing is on, but Next and Previous still go on from its place.
  snapshot() { const index = this.state === 'ended' ? null : this.index; return Object.freeze({ state: this.state, mode: this.mode, deckId: this.#deck.id,
    index, slide: index === null ? null : this.#deck.slides[index],
    transition: this.transition, autoSuspended: this.autoSuspended, nextAdvanceAt: this.nextAdvanceAt,
    queued: this.queue.length, busy: this.active !== null || this.operations.size > 0,
    outstandingRenders: this.operations.size, closed: this.closed, faulted: this.faulted }); }
  changed() { this.emit('change', this.snapshot()); }
  clearTimer() {
    this.timerFence++; if (this.timer !== null) this.scheduler.clearTimeout(this.timer);
    this.timer = null; this.nextAdvanceAt = null;
  }
  armTimer() {
    this.clearTimer();
    if (this.closed || this.faulted || this.state !== 'playing' || this.mode !== 'auto' || this.autoSuspended) return;
    // A held slide (a graphic) stays until someone presses, and Auto never moves onto one.
    if (this.#deck.slides[this.index]?.hold) return;
    const fence = this.timerFence; this.nextAdvanceAt = this.scheduler.now() + this.intervalMs;
    this.timer = this.scheduler.setTimeout(() => {
      if (fence !== this.timerFence || this.closed || this.faulted) return;
      this.timer = null; this.nextAdvanceAt = null;
      void this.enqueue('next', true).then(result => {
        // Reload labels may keep the original deadline alive while normal work
        // fills the queue. Retry once per full interval rather than losing Auto
        // forever, but never overwrite a newer navigation/mode/Stop timer fence.
        if (result.code === 'BUSY' && fence === this.timerFence && this.timer === null &&
            !this.closed && !this.faulted && this.state === 'playing' && this.mode === 'auto' && !this.autoSuspended) this.armTimer();
      });
    }, this.intervalMs);
  }
  result(action, ok, code) { const value = Object.freeze({ action, ok, ...(code ? { code } : {}) }); this.emit('result', value); return value; }
  dispatch(input) {
    const action = typeof input === 'string' ? input : input?.action;
    const signal = typeof input === 'object' && input !== null ? input.signal : undefined;
    if (!ACTIONS.has(action)) return Promise.resolve(this.result(typeof action === 'string' && ACTIONS.has(action) ? action : null, false, 'UNKNOWN_ACTION'));
    // A Launch may name the button (part) of the lineup it starts at; without one it starts at the first.
    // A test pattern names its output the same way.
    const part = ['launch', 'pattern'].includes(action) && typeof input === 'object' ? input.part : undefined;
    if (signal !== undefined && !(signal instanceof AbortSignal)) return Promise.resolve(this.result(action, false, 'INVALID_SIGNAL'));
    if ((part !== undefined && !integer(part, 0, 1000)) || (action === 'pattern' && (part === undefined || !this.renderer.pattern)) || (action === 'delay' && !this.renderer.delay)) return Promise.resolve(this.result(action, false, 'UNKNOWN_ACTION'));
    if (this.closed || this.faulted) return Promise.resolve(this.result(action, false, this.faulted ? 'FAULTED' : 'CLOSED'));
    if (signal?.aborted) return Promise.resolve(this.result(action, false, 'CANCELLED'));
    if (action === 'stop') {
      // Coalesce repeated black requests while black or its preempted show is
      // outstanding. A completed black does not release an orphan's barrier.
      if (this.stopRequest) {
        this.clearTimer();
        for (const request of this.queue.splice(0)) this.finish(request, false, 'CANCELLED');
        return this.stopRequest.promise;
      }
      this.preempt();
    }
    return this.enqueue(action, false, signal, undefined, undefined, undefined, part);
  }
  /** Explicit trusted-candidate activation; dispatch('reload') cannot discover media. */
  replaceDeck(candidate, options = {}) {
    let signal, deck, canCommit;
    try {
      if (!exact(options, ['signal','canCommit'])) return Promise.resolve(this.result('reload', false, 'INVALID_OPTIONS'));
      signal = options.signal;canCommit=options.canCommit;
      if(canCommit!==undefined&&typeof canCommit!=='function')return Promise.resolve(this.result('reload',false,'INVALID_OPTIONS'));
    } catch { return Promise.resolve(this.result('reload', false, 'INVALID_OPTIONS')); }
    if (signal !== undefined && !(signal instanceof AbortSignal)) return Promise.resolve(this.result('reload', false, 'INVALID_SIGNAL'));
    try { deck = normalizeDeck(candidate); }
    catch { return Promise.resolve(this.result('reload', false, 'INVALID_DECK')); }
    if (this.closed || this.faulted) return Promise.resolve(this.result('reload', false, this.faulted ? 'FAULTED' : 'CLOSED'));
    if (signal?.aborted) return Promise.resolve(this.result('reload', false, 'CANCELLED'));
    return this.enqueue('reload', false, signal, deck,undefined,canCommit);
  }
  /** Audience feedback only; preparing content must not restart Auto timing. */
  setReloadState(state, options = {}) {
    let signal;
    try {
      if (!exact(options, ['signal'])) return Promise.resolve(this.result('feedback', false, 'INVALID_OPTIONS'));
      signal = options.signal;
    } catch { return Promise.resolve(this.result('feedback', false, 'INVALID_OPTIONS')); }
    if (!['loading', 'complete', 'failed'].includes(state)) return Promise.resolve(this.result('feedback', false, 'INVALID_FEEDBACK'));
    if (signal !== undefined && !(signal instanceof AbortSignal)) return Promise.resolve(this.result('feedback', false, 'INVALID_SIGNAL'));
    if (signal?.aborted) return Promise.resolve(this.result('feedback', false, 'CANCELLED'));
    return this.enqueue('feedback', false, signal, undefined, state);
  }
  /** The picture that was on before its page was lost, on again: a Launch at that slide of the deck, if it is still there. */
  showAgain(id) {
    if (!this.#deck.slides.some(slide => slide.id === id)) return Promise.resolve(this.result('launch', false, 'NOT_PLAYING'));
    return this.enqueue('launch', false, undefined, undefined, undefined, undefined, undefined, id);
  }
  /** New values for the slide that is on once this request's turn comes: `values(slide)` gives them, or null for none. */
  updateSlide(values) {
    if (typeof values !== 'function') return Promise.resolve(this.result('update', false, 'INVALID_UPDATE'));
    if (this.closed || this.faulted) return Promise.resolve(this.result('update', false, this.faulted ? 'FAULTED' : 'CLOSED'));
    return this.enqueue('update', false, undefined, undefined, values);
  }
  /** The slide that is on is over by itself (a video): black, once this request's turn comes and `still()` says it is on yet. */
  endSlide(still) {
    if (typeof still !== 'function') return Promise.resolve(this.result('end', false, 'INVALID_UPDATE'));
    if (this.closed || this.faulted) return Promise.resolve(this.result('end', false, this.faulted ? 'FAULTED' : 'CLOSED'));
    return this.enqueue('end', false, undefined, undefined, still);
  }
  enqueue(action, automatic, signal, candidate, feedback, canCommit, part, slideId) {
    if (this.closed || this.faulted) return Promise.resolve(this.result(action, false, this.faulted ? 'FAULTED' : 'CLOSED'));
    if (this.queue.length >= this.maxQueue) return Promise.resolve(this.result(action, false, 'BUSY'));
    const request = { action, automatic, signal, candidate, feedback, canCommit, part, slideId };
    const promise = new Promise(resolve => { request.resolve = resolve; });
    request.promise = promise;
    if (action === 'stop') this.stopRequest = request;
    request.abort = () => {
      if (request.done) return;
      if (this.active === request) {
        // Settle the caller now, but retain the serial barrier until the
        // cancelled adapter returns (or faults on timeout). Stop alone may
        // preempt this barrier under the renderer cancellation contract.
        request.cancelled = true; request.controller?.abort();
        if (action !== 'feedback' && action !== 'update') { this.clearTimer(); this.autoSuspended = true; }
        if (!request.responded) { request.responded = true; request.resolve(this.result(action, false, 'CANCELLED')); }
        this.changed();
      } else {
        this.queue = this.queue.filter(item => item !== request); this.finish(request, false, 'CANCELLED');
      }
    };
    this.queue.push(request); signal?.addEventListener('abort', request.abort, { once: true }); this.pump();
    return promise;
  }
  finish(request, ok, code) {
    if (request.done) return; request.done = true;
    request.signal?.removeEventListener('abort', request.abort);
    // Preemption settles callers, but keeps the independent physical-operation
    // deadline until the adapter really returns. Never abandon a stuck render.
    if (request.timeout !== undefined && (!this.operations.has(request) || this.closed || this.faulted)) this.scheduler.clearTimeout(request.timeout);
    if (this.active === request) this.active = null;
    if (!request.responded) { request.responded = true; request.resolve(this.result(request.action, ok, code)); }
    if (!this.operations.size && this.stopRequest?.done) this.stopRequest = null;
  }
  preempt() {
    this.generation++; this.clearTimer();
    for (const request of this.queue.splice(0)) this.finish(request, false, 'CANCELLED');
    if (this.active) { const request = this.active; request.controller?.abort(); this.finish(request, false, 'CANCELLED'); }
  }
  pump() {
    if (this.active || this.closed || this.faulted || !this.queue.length) return;
    if (this.operations.size && this.queue[0].action !== 'stop') return;
    const request = this.queue.shift(); this.active = request;
    const { action } = request;
    const modeChange = ['auto', 'manual', 'toggle-auto'].includes(action);
    const targetMode = modeChange ? (action === 'toggle-auto' ? (this.mode === 'auto' ? 'manual' : 'auto') : action) : null;
    if (modeChange && (this.state !== 'playing' || !this.renderer.feedback)) {
      this.mode = targetMode;
      this.autoSuspended = false; this.armTimer(); this.finish(request, true); this.changed(); this.pump(); return;
    }
    if (action === 'feedback' && (this.state !== 'playing' || !this.renderer.feedback)) {
      this.finish(request, true); this.changed(); this.pump(); return;
    }
    const values = action === 'update' && this.state === 'playing' && this.renderer.update ? request.feedback(this.#deck.slides[this.index]) : null;
    if (action === 'update' && !values) {
      this.finish(request, true); this.pump(); return;
    }
    if (action === 'end' && (this.state !== 'playing' || request.feedback() !== true)) { this.finish(request, true); this.pump(); return; }
    const quiet = action === 'feedback' || action === 'update';
    const admissionGeneration = this.generation;
    const admissionCurrent = () => !this.closed && !this.faulted && !request.done && !request.cancelled &&
      this.active === request && admissionGeneration === this.generation && !request.signal?.aborted && !request.controller?.signal.aborted;
    function admitted(){if(request.canCommit===undefined)return true;try{const value=request.canCommit();if(value&&typeof value.then==='function')Promise.resolve(value).catch(()=>{});return value===true;}catch{return false;}}
    // Only ever in place of black: what plays stays, whichever press came first. The deck is not touched by it.
    if (action === 'pattern' && !['stopped', 'ended'].includes(this.state)) {
      const on = this.state === 'pattern'; this.finish(request, on, on ? undefined : 'PLAYING'); this.pump(); return;
    }
    // A weather delay goes over anything, and only a Stop takes it off: no Play or test pattern can cover it by mistake.
    if (this.state === 'delay' && ['delay', 'launch'].includes(action)) {
      this.finish(request, action === 'delay', action === 'delay' ? undefined : 'DELAY_ON'); this.pump(); return;
    }
    if (action === 'reload' && this.state !== 'playing') {
      const allowed = admitted();
      // Trusted policy may synchronously Stop, close or abort this request.
      if (!admissionCurrent()) { this.finish(request,false,'CANCELLED'); this.pump(); return; }
      if(!allowed){this.finish(request,false,'ADMISSION_DENIED');this.pump();return;}
      this.clearTimer(); const place = this.state === 'ended' ? this.placeIn(request.candidate) : null; this.#deck = request.candidate; this.index = place; this.autoSuspended = false;
      this.finish(request, true); this.changed(); this.pump(); return;
    }
    if (!['launch', 'pattern', 'delay', 'stop'].includes(action) && this.state !== 'playing' && !(this.state === 'ended' && ['next', 'previous'].includes(action))) {
      this.finish(request, false, 'NOT_PLAYING'); this.pump(); return;
    }
    // Auto's own Next may have waited behind a press that put a held slide on: that one stays.
    if (request.automatic && this.#deck.slides[this.index]?.hold) { this.finish(request, true); this.pump(); return; }
    // Reload labels preserve a live Auto deadline. Its tick may queue Next
    // behind this operation, but never overlaps the physical feedback callback.
    if (!quiet&&action!=='reload') this.clearTimer();
    // Capture execution-time state after all preceding navigation commits. A
    // candidate is immutable from enqueue onward, but occurrence selection must
    // follow the frame actually on screen when this request reaches the head.
    const targetDeck = action === 'reload' ? request.candidate : this.#deck;
    const current = this.index === null ? null : this.#deck.slides[this.index];
    // Auto goes round inside the item that is on; only a press goes on to the next item of the lineup.
    // The renderer may know before a press that a slide can't play: Next and Previous go past it, a press on it leaves what is on, and Auto goes on.
    const refused = slide => this.renderer.refuses?.(slide) || null;
    const step = () => {
      const count = targetDeck.slides.length, by = action === 'previous' ? -1 : 1; let next = (this.index + by + count) % count;
      while (next !== this.index && (refused(targetDeck.slides[next]) || request.automatic && (targetDeck.slides[next].hold || targetDeck.slides[next].part !== current.part))) next = (next + by + count) % count;
      return next;
    };
    const index = modeChange || quiet ? this.index : action === 'reload' ? this.placeIn(targetDeck) :
      action === 'launch' ? (request.slideId !== undefined ? Math.max(0, targetDeck.slides.findIndex(slide => slide.id === request.slideId)) : request.part === undefined ? Math.max(0, targetDeck.slides.findIndex(slide => !refused(slide))) : Math.max(0, targetDeck.slides.findIndex(slide => slide.part === request.part))) : ['stop', 'pattern', 'delay'].includes(action) ? null : action === 'end' ? this.index : step();
    const why = ['launch', 'next', 'previous'].includes(action) ? refused(targetDeck.slides[index]) : null;
    if (why) { this.armTimer(); this.finish(request, false, why); this.changed(); this.pump(); return; }
    const generation = this.generation;
    request.controller = new AbortController();
    request.timeout = this.scheduler.setTimeout(() => {
      if (this.closed || this.faulted || (request.done && !this.operations.has(request))) return;
      this.faulted = true; this.state = 'faulted'; request.controller.abort();
      this.finish(request, false, 'RENDER_TIMEOUT'); this.preempt();
      for (const operation of this.operations) this.scheduler.clearTimeout(operation.timeout);
      this.emit('fault', Object.freeze({ code: 'RENDER_TIMEOUT' })); this.changed();
    }, this.handlerTimeoutMs);
    Promise.resolve().then(() => {
      if (request.done || request.cancelled || generation !== this.generation) return;
      const signal = request.controller.signal;
      // Changed-content admission is synchronous at the renderer dispatch boundary.
      // A denied queued Reload has not touched the deck, index or Auto timer.
      if (action === 'reload') {
        const allowed = admitted();
        if (!admissionCurrent()) { this.finish(request,false,'CANCELLED'); this.pump(); return; }
        if (!allowed) { this.finish(request,false,'ADMISSION_DENIED'); this.pump(); return; }
        this.clearTimer();
      }
      this.operations.add(request);
      if (action === 'update') return this.renderer.update(Object.freeze({ slide: targetDeck.slides[index], data: values, signal }));
      if (modeChange || action === 'feedback') return this.renderer.feedback(Object.freeze({
        ...(modeChange ? { mode: targetMode } : { reload: request.feedback }), signal }));
      if (action === 'pattern') return this.renderer.pattern(Object.freeze({ output: request.part, transition: this.transition, signal }));
      if (action === 'delay') return this.renderer.delay(Object.freeze({ signal }));
      return action === 'end' ? this.renderer.end(Object.freeze({ signal })) : action === 'stop' ? this.renderer.black(Object.freeze({ signal })) :
        this.renderer.show(Object.freeze({ deckId: targetDeck.id, slide: targetDeck.slides[index], index, transition: this.transition, signal,
          ...(action === 'reload' && targetDeck.slides[index].hold && current?.src === targetDeck.slides[index].src ? { kept: true } : {}) }));
    }).then(() => {
      this.operationSettled(request);
      if (request.done || generation !== this.generation) { this.pump(); return; }
      if (request.cancelled) { this.finish(request, false, 'CANCELLED'); this.pump(); return; }
      if (quiet) { this.finish(request, true); this.changed(); this.pump(); return; }
      if (modeChange) this.mode = targetMode;
      if (action === 'reload') this.#deck = targetDeck;
      this.index = index; this.state = action === 'stop' ? 'stopped' : action === 'end' ? 'ended' : ['pattern', 'delay'].includes(action) ? action : 'playing'; this.autoSuspended = false;
      this.armTimer(); this.finish(request, true); this.changed(); this.pump();
    }, error => {
      this.operationSettled(request);
      if (request.done || generation !== this.generation) { this.pump(); return; }
      if (request.cancelled) { this.finish(request, false, 'CANCELLED'); this.pump(); return; }
      if (!quiet) this.autoSuspended = true;
      this.finish(request, false, GRAPHIC_CODES.includes(error?.code) ? error.code : 'RENDER_FAILED'); this.changed(); this.pump();
    });
  }
  // Where the slide that is on, or was last, is in another deck. One gone from it falls back to the start of its own button (part).
  placeIn(deck) {
    const current = this.index === null ? null : this.#deck.slides[this.index], same = deck.slides.findIndex(slide => slide.id === current?.id);
    return same >= 0 ? same : Math.max(0, deck.slides.findIndex(slide => slide.part !== undefined && slide.part === current?.part));
  }
  operationSettled(request) {
    this.operations.delete(request); this.scheduler.clearTimeout(request.timeout);
    if (!this.operations.size && this.stopRequest?.done) this.stopRequest = null;
  }
  close() {
    if (this.closed) return Promise.resolve();
    this.closed = true; this.preempt();
    for (const operation of this.operations) this.scheduler.clearTimeout(operation.timeout);
    this.operations.clear(); this.stopRequest = null;
    this.state = this.faulted ? 'faulted' : 'closed'; this.changed(); return Promise.resolve();
  }
  dispose() { return this.close(); }
}
module.exports = { SlideshowController, normalizeDeck, GRAPHIC_CODES };
