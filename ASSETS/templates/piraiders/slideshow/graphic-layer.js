(function (global) {
  'use strict';
  // The one graphic an output shows, above its pictures. The page is told which checked package to load and what its
  // fields hold; order, holding and files belong to the Engine. Every wait on the graphic's own script has an end.
  const LOAD_MS = 6000, PLAY_MS = 3000, UPDATE_MS = 5000, LEAVE_MS = 1500;
  const TAG = /^[a-z][a-z0-9-]{0,63}-v[0-9a-z][0-9a-z._-]{0,63}$/;
  const SOURCE = /^\/piraiders\/media\/[A-Za-z0-9/._%-]+\.m?js$/;
  function failure(code) { const error = new Error(code); error.code = code; return error; }
  function limited(promise, ms, code) {
    let timer; const end = new Promise((_, reject) => { timer = setTimeout(() => reject(failure(code)), ms); });
    return Promise.race([promise, end]).finally(() => clearTimeout(timer));
  }
  function ok(answer, code) { if (answer && typeof answer === 'object' && answer.statusCode >= 400) throw failure(code); }
  function frame() {
    return new Promise(resolve => { const timer = setTimeout(resolve, 200); global.requestAnimationFrame(() => global.requestAnimationFrame(() => { clearTimeout(timer); resolve(); })); });
  }
  class GraphicLayer {
    constructor({ root }) { this.root = root; this.on = null; this.tries = 0; }
    active() { return this.on !== null; }
    _remove(item) {
      if (this.on === item) this.on = null;
      if (item.gone) return; item.gone = true;
      try { Promise.resolve(item.element.dispose?.({})).catch(() => {}); } catch (_) { /* It goes anyway. */ }
      item.holder.remove();
    }
    clear() { if (this.on) this._remove(this.on); for (const holder of this.root.querySelectorAll('.piraiders-graphic')) holder.remove(); }
    // A browser keeps a script that once failed to load as failed, so another try asks under another address.
    async _define(src, tag) {
      if (global.customElements.get(tag)) return;
      let module; try { module = await import(this.tries ? src + '?again=' + this.tries : src); } catch (_) { this.tries++; throw failure('LOAD_FAILED'); }
      const Graphic = module.default || module.Graphic;
      if (typeof Graphic !== 'function') throw failure('LOAD_FAILED');
      if (!global.customElements.get(tag)) global.customElements.define(tag, Graphic);
    }
    /** Resolves once the graphic plays; `covered` then takes the picture away under it. */
    async show({ src, tag, data, signal, covered = () => {} }) {
      if (typeof src !== 'string' || !SOURCE.test(src) || typeof tag !== 'string' || !TAG.test(tag)) throw failure('INVALID_SOURCE');
      let item = null;
      const aborted = new Promise((_, reject) => { signal.addEventListener('abort', () => reject(failure('CANCELED')), { once: true }); });
      aborted.catch(() => {});
      const step = async (work, ms, code) => { if (signal.aborted) throw failure('CANCELED'); return limited(Promise.race([work, aborted]), ms, code); };
      try {
        const due = global.performance.now() + LOAD_MS, left = () => Math.max(1, due - global.performance.now());
        await step(this._define(src, tag), left(), 'LOAD_TIMEOUT');
        const holder = document.createElement('div'); holder.className = 'piraiders-graphic'; holder.style.opacity = '0';
        item = { holder, element: document.createElement(tag), gone: false };
        if (typeof item.element.load !== 'function') throw failure('LOAD_FAILED');
        holder.appendChild(item.element); this.root.appendChild(holder);
        const resolution = { width: global.innerWidth, height: global.innerHeight };
        let answer; try { answer = await step(item.element.load({ renderType: 'realtime', renderCharacteristics: { resolution, frameRate: 60 }, data }), left(), 'LOAD_TIMEOUT'); }
        catch (error) { throw error.code ? error : failure('LOAD_FAILED'); }
        ok(answer, 'LOAD_FAILED');
        await this.leave();
        if (signal.aborted) throw failure('CANCELED');
        this.on = item; holder.style.opacity = '1';
        // Playing in may take longer than an answer should, and may never end: the press is answered by then.
        try { ok(await Promise.race([step(item.element.playAction({}), PLAY_MS + 1000, 'TRANSITION_FAILED'), new Promise(resolve => setTimeout(resolve, PLAY_MS))]), 'TRANSITION_FAILED'); }
        catch (error) { throw error.code === 'CANCELED' ? error : failure('TRANSITION_FAILED'); }
        covered();
        await frame();
        if (signal.aborted || item.gone) throw failure('CANCELED');
      } catch (error) { if (item) this._remove(item); throw error; }
    }
    async update({ data, signal }) {
      const item = this.on; if (!item) throw failure('CANCELED');
      let answer; try { answer = await limited(Promise.resolve(item.element.updateAction({ data })), UPDATE_MS, 'TRANSITION_FAILED'); } catch (_) { throw failure('TRANSITION_FAILED'); }
      ok(answer, 'TRANSITION_FAILED');
      if (signal.aborted) throw failure('CANCELED');
      await frame();
    }
    /** Plays the graphic out and takes it away. It is gone after LEAVE_MS, whatever its script does. */
    async leave() {
      const item = this.on; if (!item) return;
      try { await limited(Promise.resolve(item.element.stopAction({})), LEAVE_MS, 'TRANSITION_FAILED'); } catch (_) { /* It goes anyway. */ }
      this._remove(item);
    }
  }
  global.piraidersGraphics = new GraphicLayer({ root: document.getElementById('slideshow') });
})(window);
