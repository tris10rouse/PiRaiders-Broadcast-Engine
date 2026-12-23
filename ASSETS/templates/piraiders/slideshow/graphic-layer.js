(function (global) {
  'use strict';
  // The one graphic an output shows, above its pictures. The page is told which checked package to load and what its
  // fields hold; order, holding and files belong to the Engine. Every wait on the graphic's own script has an end.
  const LOAD_MS = 6000, PLAY_MS = 3000, UPDATE_MS = 5000, LEAVE_MS = 1500;
  // Issue #353: a graphic stays on only when this PC draws it well enough. With a graphics card that is 20 frames a second
  // with the card keeping up, because CasparCG needs the same card to send them; without one it is 8. ADR: docs/adr/graphics.md
  const CARD = { frames: 10, ms: 500 }, NO_CARD = { frames: 6, ms: 750 }, LATE_TICKS = 2;
  const STEADY_WAIT_MS = 2500, SHARED_WAIT_MS = 1500, GAP_MS = 500, STEADY_END_MS = 5000, SHOW_MS = 11000;
  const TAG = /^[a-z][a-z0-9-]{0,63}-v[0-9a-z][0-9a-z._-]{0,63}$/;
  const SOURCE = /^\/piraiders\/media\/[A-Za-z0-9/._%()!'~*-]+\.m?js$/;
  function failure(code) { const error = new Error(code); error.code = code; return error; }
  function limited(promise, ms, code) {
    let timer; const end = new Promise((_, reject) => { timer = setTimeout(() => reject(failure(code)), ms); });
    return Promise.race([promise, end]).finally(() => clearTimeout(timer));
  }
  function ok(answer, code) { if (answer && typeof answer === 'object' && answer.statusCode >= 400) throw failure(code); }
  function abortedBy(signal) {
    const end = new Promise((_, reject) => { signal.addEventListener('abort', () => reject(failure('CANCELED')), { once: true }); });
    end.catch(() => {}); return end;
  }
  // The graphics card draws after the page has asked for a frame, and CasparCG's browser asks for the next one whether the
  // card is done or not. A graphic too heavy for the card then lines up seconds of frames, and black waits behind them.
  // So from the first graphic on, its next frame waits while AHEAD frames are not drawn yet, and a frame counts once the
  // card has drawn it. The page's own frames never wait.
  const AHEAD = 3, HELD_MS = 5000, DRAWN_MS = 5000;
  const nextFrame = global.requestAnimationFrame.bind(global), dropFrame = global.cancelAnimationFrame.bind(global);
  const getContext = global.HTMLCanvasElement?.prototype.getContext;
  const card = {
    contexts: new Set(), probe: undefined, asked: new Map(), batch: null, due: [], ends: [], watchers: new Set(), running: false, serial: 0x40000000, late: 0,
    add(gl) { if (![...this.contexts].some(ref => ref.deref() === gl)) this.contexts.add(new global.WeakRef(gl)); },
    // What tells later that the card has drawn all that was asked of it until now. The page's own 3D context asks behind
    // every other, because the card does its work in order: so it also speaks for WebGL 1, for a worker, and for a
    // graphic that took its own context away. Only a canvas on the page is asked itself, so no other is kept from going.
    fences() {
      if (this.probe === undefined || this.probe?.isContextLost()) this.probe = getContext.call(document.createElement('canvas'), 'webgl2');
      const list = [], put = gl => { const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); if (sync) list.push({ gl, sync }); };
      for (const ref of this.contexts) {
        const gl = ref.deref(); if (!gl) { this.contexts.delete(ref); continue; }
        if (gl.isContextLost()) continue;
        if (gl.canvas.isConnected && typeof gl.fenceSync === 'function') put(gl); else gl.flush();
      }
      if (this.probe && !this.probe.isContextLost()) put(this.probe);
      return list;
    },
    drawn(list) {
      if (list.some(({ gl, sync }) => !gl.isContextLost() && gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.UNSIGNALED)) return false;
      for (const { gl, sync } of list) gl.deleteSync(sync);
      return true;
    },
    ask(callback) { const id = ++this.serial; this.asked.set(id, callback); this.arm(); return id; },
    drop(id) { if (!this.asked.delete(id) && !this.batch?.delete(id)) dropFrame(id); },
    arm() { if (!this.running && this.asked.size) { this.running = true; nextFrame(time => { this.running = false; this.run(time); this.arm(); }); } },
    run(time) {
      const now = global.performance.now();
      while (this.due.length && this.drawn(this.due[0].list)) { this.due.shift(); this.ends = [...this.ends, now].slice(-this.need().frames - 1); for (const watcher of [...this.watchers]) watcher(now); }
      // A card that says nothing for this long is not waited for: the graphic goes on, very slowly.
      if (this.due.length >= AHEAD) { this.late++; if (now - this.due[0].at < HELD_MS) return; this.due.shift(); }
      this.batch = this.asked; this.asked = new Map();
      for (const callback of this.batch.values()) { try { callback(time); } catch (error) { setTimeout(() => { throw error; }); } }
      this.batch = null; this.due.push({ at: now, list: this.fences() });
    },
    need() { return this.probe ? CARD : NO_CARD; },
    // What is on now would not pass the trial any more: its frames wait, and the last ones came too far apart.
    behind() { return this.due.length >= AHEAD && !(global.performance.now() - this.ends[0] <= this.need().ms); },
    install() {
      global.requestAnimationFrame = callback => { if (typeof callback !== 'function') throw new TypeError('A function is needed.'); return this.ask(callback); };
      global.cancelAnimationFrame = id => this.drop(id);
    },
    // Resolves once the card has drawn all that was asked of it, fails when that takes DRAWN_MS.
    async settled() {
      const list = this.fences(), end = global.performance.now() + DRAWN_MS;
      while (!this.drawn(list)) { if (global.performance.now() > end) throw failure('TRANSITION_FAILED'); await new Promise(resolve => setTimeout(resolve, 10)); }
    }
  };
  function frame() {
    return new Promise(resolve => { const timer = setTimeout(resolve, 200); nextFrame(() => nextFrame(() => { clearTimeout(timer); resolve(); })); });
  }
  // 'yes' as soon as enough frames were drawn close together, 'no' when they were not within the wait. Setting up a 3D scene
  // may hold the page once, also on a fast PC, so one long gap counts for GAP_MS only. `endMs` ends it in any case.
  // A graphic still playing under the new one takes its half of the PC: 'half' means that half as many frames came.
  function steady(endMs, shared) {
    return new Promise(resolve => {
      let done = false, waited = 0, times = [], half = false;
      const finish = value => { if (done) return; done = true; clearTimeout(timer); card.watchers.delete(drawn); resolve(value); };
      const timer = setTimeout(() => finish(half ? 'half' : 'no'), endMs);
      const drawn = now => {
        const { frames, ms } = card.need();
        if (times.length) waited += Math.min(GAP_MS, now - times.at(-1).now);
        times = [...times, { now, late: card.late }].slice(-frames - 1);
        const span = times.length > frames ? now - times[0].now : Infinity; half = shared && span <= 2 * ms;
        if (span <= ms && (!card.probe || card.late - times[0].late <= LATE_TICKS)) finish('yes');
        else if (waited >= (shared ? SHARED_WAIT_MS : STEADY_WAIT_MS)) finish(half ? 'half' : 'no');
      };
      const again = () => { if (!done) card.ask(again); };
      card.watchers.add(drawn); again();
    });
  }
  // Notes when a graphic asked for 3D and this browser has none, as on a PC that draws without its graphics card.
  let no3d = false;
  for (const canvas of [global.HTMLCanvasElement, global.OffscreenCanvas]) {
    const get = canvas?.prototype.getContext; if (typeof get !== 'function') continue;
    canvas.prototype.getContext = function (type, ...rest) {
      const context = get.call(this, type, ...rest);
      if (/^(?:experimental-)?webgl2?$/.test(type)) { no3d = !context; if (context) card.add(context); }
      return context;
    };
  }
  class GraphicLayer {
    constructor({ root }) {
      this.root = root; this.on = null; this.coming = 0; this.tries = 0; this.own = null; this.nextFrame = null; this.shared = new Map();
    }
    // What a graphic puts on the page outside its own place goes with it, also when it comes late. The page's own
    // parts are those there before the first graphic's script runs; a page that plays none is left alone.
    _watch() {
      if (this.own) return;
      card.install(); this.nextFrame = nextFrame;
      this.own = new Set([...document.body.children, ...document.documentElement.children]);
      const watch = new global.MutationObserver(() => { if (!this.on && !this.coming) this._sweep(this._strays()); });
      watch.observe(document.documentElement, { childList: true }); watch.observe(document.body, { childList: true });
    }
    _strays() { return this.own ? [...document.body.children, ...document.documentElement.children].filter(node => !this.own.has(node)) : []; }
    _sweep(nodes) { for (const node of nodes) node.remove(); }
    active() { return this.on !== null; }
    /** Resolves once the graphics card has drawn all it was asked, so also the black over a graphic. */
    settled() { return this.own ? card.settled() : Promise.resolve(); }
    _remove(item) {
      if (this.on === item) this.on = null;
      if (!this.on) card.due = [];
      if (item.gone) return; item.gone = true;
      try { Promise.resolve(item.element.dispose?.({})).catch(() => {}); } catch (_) { /* It goes anyway. */ }
      item.holder.remove(); this._sweep(item.strays || []);
    }
    clear() { if (this.on) this._remove(this.on); for (const holder of this.root.querySelectorAll('.piraiders-graphic')) holder.remove(); this._sweep(this._strays()); }
    // A browser keeps a script that once failed to load as failed, so another try asks under another address.
    async _define(src, tag) {
      if (global.customElements.get(tag)) return;
      const there = this._strays();
      let module; try { module = await import(this.tries ? src + '?again=' + this.tries : src); } catch (_) { this.tries++; throw failure('LOAD_FAILED'); }
      const Graphic = module.default || module.Graphic;
      if (typeof Graphic !== 'function') throw failure('LOAD_FAILED');
      if (!global.customElements.get(tag)) global.customElements.define(tag, Graphic);
      // A script runs once: what it put on the page then belongs to every play of it.
      this.shared.set(tag, this._strays().filter(node => !there.includes(node)));
    }
    /** Resolves once the graphic plays; `covered` then takes the picture away under it. */
    async show({ src, tag, data, signal, covered = () => {} }) {
      if (typeof src !== 'string' || !SOURCE.test(src) || typeof tag !== 'string' || !TAG.test(tag)) throw failure('INVALID_SOURCE');
      let item = null, before = null; this.coming++; this._watch(); no3d = false;
      const began = global.performance.now(), tooHeavy = card.behind(); let again = null;
      const theirs = new Set(this._strays()), aborted = abortedBy(signal);
      const step = async (work, ms, code) => { if (signal.aborted) throw failure('CANCELED'); return limited(Promise.race([work, aborted]), ms, code); };
      try {
        const due = began + LOAD_MS, left = () => Math.max(1, due - global.performance.now());
        await step(this._define(src, tag), left(), 'LOAD_TIMEOUT');
        const shared = this.shared.get(tag) || []; for (const node of shared) if (!node.isConnected) document.body.append(node);
        const holder = document.createElement('div'); holder.className = 'piraiders-graphic'; holder.style.opacity = '0';
        item = { holder, element: document.createElement(tag), gone: false, tag, data };
        if (typeof item.element.load !== 'function') throw failure('LOAD_FAILED');
        holder.appendChild(item.element); this.root.appendChild(holder);
        const resolution = { width: global.innerWidth, height: global.innerHeight };
        let answer; try { answer = await step(item.element.load({ renderType: 'realtime', renderCharacteristics: { resolution, frameRate: 60 }, data }), left(), 'LOAD_TIMEOUT'); }
        catch (error) { throw error.code ? error : failure('LOAD_FAILED'); }
        ok(answer, 'LOAD_FAILED');
        // The one before plays out and waits unseen: if this one can't play, it comes back.
        before = this.on;
        if (before) {
          const ours = this._strays().filter(node => !theirs.has(node));
          await this._out(before); before.holder.style.opacity = '0';
          for (const node of this._strays()) if (!ours.includes(node)) theirs.add(node);
          before.strays = [...theirs].filter(node => !shared.includes(node)); this._show(before.strays, false);
        }
        if (signal.aborted) throw failure('CANCELED');
        // One that grew too heavy would hold up every graphic after it, so it goes first; it is begun again if it must be.
        if (before && tooHeavy) { again = before; this._remove(before); before = null; }
        this.on = item; holder.style.opacity = '1';
        // Playing in may take longer than an answer should, and may never end: the press is answered by then.
        try { ok(await Promise.race([step(item.element.playAction({}), PLAY_MS + 1000, 'TRANSITION_FAILED'), new Promise(resolve => setTimeout(resolve, PLAY_MS))]), 'TRANSITION_FAILED'); }
        catch (error) { throw error.code === 'CANCELED' ? error : failure('TRANSITION_FAILED'); }
        // Until it has shown that this PC can draw it, what was on stays under it and comes back.
        const trial = () => Promise.race([steady(Math.max(500, Math.min(STEADY_END_MS, began + SHOW_MS - global.performance.now())), !!before), aborted]);
        let drawn = await trial();
        // Too few beside the one before, but perhaps enough alone.
        if (drawn === 'half') { again = before; this._remove(before); before = null; this.on = item; drawn = await trial(); }
        if (drawn !== 'yes') throw failure('GRAPHIC_TOO_SLOW');
        if (signal.aborted || item.gone) throw failure('CANCELED');
        if (before) this._remove(before);
        covered();
        await frame();
        if (signal.aborted || item.gone) throw failure('CANCELED');
      } catch (failed) {
        const error = no3d && ['LOAD_FAILED', 'LOAD_TIMEOUT', 'TRANSITION_FAILED'].includes(failed.code) ? failure('GRAPHIC_NEEDS_3D') : failed;
        if (item) this._remove(item);
        this._sweep(this._strays().filter(node => !theirs.has(node)));
        if (before && !before.gone) {
          if (signal.aborted) this._remove(before);
          else { this.on = before; before.holder.style.opacity = '1'; this._show(before.strays, true); try { Promise.resolve(before.element.playAction({})).catch(() => {}); } catch (_) { /* It is on as it was. */ } }
        }
        if (again && !signal.aborted) this._again(again);
        throw error;
      } finally { this.coming--; if (!this.on && !this.coming) this._sweep(this._strays()); }
    }
    // Best effort: it was too heavy already, and nothing waits for it.
    _again({ tag, data }) {
      const holder = document.createElement('div'); holder.className = 'piraiders-graphic';
      const item = this.on = { holder, element: document.createElement(tag), gone: false, tag, data };
      for (const node of this.shared.get(tag) || []) if (!node.isConnected) document.body.append(node);
      holder.appendChild(item.element); this.root.appendChild(holder);
      Promise.resolve().then(() => item.element.load({ renderType: 'realtime', renderCharacteristics: { resolution: { width: global.innerWidth, height: global.innerHeight }, frameRate: 60 }, data }))
        .then(() => item.gone || item.element.playAction({})).catch(() => {});
    }
    async update({ data, signal }) {
      const item = this.on; if (!item) throw failure('CANCELED');
      item.data = data;
      const aborted = abortedBy(signal);
      let answer; try { answer = await limited(Promise.race([Promise.resolve(item.element.updateAction({ data })), aborted]), UPDATE_MS, 'TRANSITION_FAILED'); } catch (error) { throw error.code === 'CANCELED' ? error : failure('TRANSITION_FAILED'); }
      ok(answer, 'TRANSITION_FAILED');
      if (signal.aborted) throw failure('CANCELED');
      await frame();
    }
    async _out(item) { try { await limited(Promise.resolve(item.element.stopAction({})), LEAVE_MS, 'TRANSITION_FAILED'); } catch (_) { /* It goes anyway. */ } }
    _show(nodes, on) { for (const node of nodes) node.style?.setProperty('visibility', on ? '' : 'hidden', on ? '' : 'important'); }
    /** Plays the graphic out and takes it away. It is gone after LEAVE_MS, whatever its script does. */
    async leave() {
      const item = this.on; if (!item) return;
      await this._out(item); this._remove(item);
      if (!this.on && !this.coming) this._sweep(this._strays());
    }
  }
  global.piraidersGraphics = new GraphicLayer({ root: document.getElementById('slideshow') });
})(window);
