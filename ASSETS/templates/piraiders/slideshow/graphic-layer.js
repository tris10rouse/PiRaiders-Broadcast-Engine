(function (global) {
  'use strict';
  // The one graphic an output shows, above its pictures. The page is told which checked package to load and what its
  // fields hold; order, holding and files belong to the Engine. Every wait on the graphic's own script has an end.
  const LOAD_MS = 6000, PLAY_MS = 3000, UPDATE_MS = 5000, LEAVE_MS = 1500;
  // Issue #353: a graphic stays on only when this PC draws it at 8 frames a second or more. ADR: docs/adr/graphics.md
  const STEADY_FRAMES = 6, STEADY_MS = 750, STEADY_WAIT_MS = 1500, GAP_MS = 500, STEADY_END_MS = 5000, SHOW_MS = 11000;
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
  // So from the first graphic on, its next frame waits while AHEAD frames are not drawn yet, or TRIED while a new graphic
  // still has to show that the card can draw it. A frame counts once the card has drawn it. The page's own scripts ask with `requestAnimationFrame.own` and never wait here.
  const AHEAD = 3, TRIED = 2, HELD_MS = 5000, DRAWN_MS = 3000;
  const nextFrame = global.requestAnimationFrame.bind(global), dropFrame = global.cancelAnimationFrame.bind(global);
  const getContext = global.HTMLCanvasElement?.prototype.getContext;
  const card = {
    contexts: new Map(), probe: null, asked: new Map(), batch: null, due: [], watchers: new Set(), running: false, serial: 0x40000000, ahead: AHEAD,
    add(gl) {
      if ([...this.contexts.keys()].some(ref => ref.deref() === gl)) return;
      this.contexts.set(new global.WeakRef(gl), typeof gl.fenceSync === 'function');
    },
    // What tells later that the card has drawn all that was asked of it until now. WebGL 1 can only be waited for.
    fences(own = []) {
      const list = [], put = gl => { const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); if (sync) list.push({ gl, sync }); };
      for (const [ref, later] of this.contexts) {
        const gl = ref.deref(); if (!gl || gl.isContextLost()) { if (!gl) this.contexts.delete(ref); continue; }
        try {
          if (later) { put(gl); continue; }
          const bound = gl.getParameter(gl.FRAMEBUFFER_BINDING); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); gl.bindFramebuffer(gl.FRAMEBUFFER, bound);
        } catch (_) { /* This one can't tell. */ }
      }
      for (const gl of own) if (gl && !gl.isContextLost()) put(gl);
      return list;
    },
    drawn(list) {
      return list.every(({ gl, sync }) => { if (!gl.isContextLost() && gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.UNSIGNALED) return false; gl.deleteSync(sync); return true; });
    },
    ask(callback) { const id = ++this.serial; this.asked.set(id, callback); this.arm(); return id; },
    drop(id) { if (!this.asked.delete(id) && !this.batch?.delete(id)) dropFrame(id); },
    arm() { if (!this.running && this.asked.size) { this.running = true; nextFrame(time => { this.running = false; this.run(time); this.arm(); }); } },
    run(time) {
      const now = global.performance.now(); let some = false;
      while (this.due.length && this.drawn(this.due[0].list)) { this.due.shift(); some = true; }
      if (some) for (const watcher of [...this.watchers]) watcher(now);
      // A card that says nothing for this long is not waited for: the graphic goes on, one frame at a time.
      if (this.due.length >= this.ahead) { if (now - this.due[0].at < HELD_MS) return; this.due.shift(); }
      this.batch = this.asked; this.asked = new Map();
      for (const callback of this.batch.values()) { try { callback(time); } catch (error) { setTimeout(() => { throw error; }); } }
      this.batch = null; this.due.push({ at: now, list: this.fences() });
    },
    install() {
      if (this.installed) return; this.installed = true;
      global.requestAnimationFrame = callback => { if (typeof callback !== 'function') throw new TypeError('A function is needed.'); return this.ask(callback); };
      global.requestAnimationFrame.own = nextFrame;
      global.cancelAnimationFrame = id => this.drop(id);
    },
    // Resolves once the card has drawn all that was asked of it, fails when that takes DRAWN_MS. The page's own 3D
    // context asks too, because a graphic may take its own away as it goes; the card does its work in order.
    async settled() {
      if (!this.contexts.size) return;
      if (!this.probe || this.probe.isContextLost()) this.probe = getContext.call(document.createElement('canvas'), 'webgl2');
      const list = this.fences([this.probe]), end = global.performance.now() + DRAWN_MS;
      while (!this.drawn(list)) { if (global.performance.now() > end) throw failure('TRANSITION_FAILED'); await new Promise(resolve => setTimeout(resolve, 10)); }
    }
  };
  function frame() {
    return new Promise(resolve => { const timer = setTimeout(resolve, 200); nextFrame(() => nextFrame(() => { clearTimeout(timer); resolve(); })); });
  }
  // True as soon as enough frames were drawn close together, false when they did not within the wait. Setting up a 3D scene
  // may hold the page once, also on a fast PC, so one long gap counts for GAP_MS only. `endMs` ends it in any case.
  // A graphic still playing under the new one takes its half of the PC, so then half as many frames are enough.
  function steady(endMs, shared) {
    const more = shared ? 2 : 1;
    return new Promise(resolve => {
      const times = []; let done = false, waited = 0;
      const finish = value => { if (done) return; done = true; clearTimeout(timer); card.watchers.delete(drawn); resolve(value); };
      const timer = setTimeout(() => finish(false), endMs);
      const drawn = now => {
        if (times.length) waited += Math.min(GAP_MS, now - times.at(-1));
        times.push(now); if (times.length > STEADY_FRAMES + 1) times.shift();
        if (times.length > STEADY_FRAMES && now - times[0] <= STEADY_MS * more) finish(true); else if (waited >= STEADY_WAIT_MS * more) finish(false);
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
      this.root = root; this.on = null; this.coming = 0; this.tries = 0; this.own = null; this.shared = new Map();
    }
    // What a graphic puts on the page outside its own place goes with it, also when it comes late. The page's own
    // parts are those there before the first graphic's script runs; a page that plays none is left alone.
    _watch() {
      if (this.own) return;
      card.install();
      this.own = new Set([...document.body.children, ...document.documentElement.children]);
      const watch = new global.MutationObserver(() => { if (!this.on && !this.coming) this._sweep(this._strays()); });
      watch.observe(document.documentElement, { childList: true }); watch.observe(document.body, { childList: true });
    }
    _strays() { return this.own ? [...document.body.children, ...document.documentElement.children].filter(node => !this.own.has(node)) : []; }
    _sweep(nodes) { for (const node of nodes) node.remove(); }
    active() { return this.on !== null; }
    /** Resolves once the graphics card has drawn all it was asked, so also the black over a graphic. */
    settled() { return card.settled(); }
    _remove(item) {
      if (this.on === item) this.on = null;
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
      let item = null, before = null; this.coming++; this._watch(); no3d = false; card.ahead = TRIED;
      const began = global.performance.now();
      const theirs = new Set(this._strays()), aborted = abortedBy(signal);
      const step = async (work, ms, code) => { if (signal.aborted) throw failure('CANCELED'); return limited(Promise.race([work, aborted]), ms, code); };
      try {
        const due = began + LOAD_MS, left = () => Math.max(1, due - global.performance.now());
        await step(this._define(src, tag), left(), 'LOAD_TIMEOUT');
        const shared = this.shared.get(tag) || []; for (const node of shared) if (!node.isConnected) document.body.append(node);
        const holder = document.createElement('div'); holder.className = 'piraiders-graphic'; holder.style.opacity = '0';
        item = { holder, element: document.createElement(tag), gone: false };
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
        this.on = item; holder.style.opacity = '1';
        // Playing in may take longer than an answer should, and may never end: the press is answered by then.
        try { ok(await Promise.race([step(item.element.playAction({}), PLAY_MS + 1000, 'TRANSITION_FAILED'), new Promise(resolve => setTimeout(resolve, PLAY_MS))]), 'TRANSITION_FAILED'); }
        catch (error) { throw error.code === 'CANCELED' ? error : failure('TRANSITION_FAILED'); }
        // Until it has shown that this PC can draw it, what was on stays under it and comes back.
        if (!await Promise.race([steady(Math.max(500, Math.min(STEADY_END_MS, began + SHOW_MS - global.performance.now())), !!before), aborted])) throw failure('GRAPHIC_TOO_SLOW');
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
        throw error;
      } finally { this.coming--; if (!this.coming) card.ahead = AHEAD; if (!this.on && !this.coming) this._sweep(this._strays()); }
    }
    async update({ data, signal }) {
      const item = this.on; if (!item) throw failure('CANCELED');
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
