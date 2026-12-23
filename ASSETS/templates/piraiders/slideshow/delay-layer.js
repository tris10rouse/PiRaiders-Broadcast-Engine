(function (global) {
  'use strict';
  // The weather delay notice over everything else on this output, until Stop. The picture of the weather page stays only
  // while the Engine says every moment that it may; without that word it is covered. ADR: docs/adr/weather-delay.md
  const ROOT = '/piraiders/media/weather-delay/', EVERY_MS = 500, TRUST_MS = 3000;
  const STANDARD = { title: 'LIGHTNING DELAY', message: 'Please follow the directions of event staff.', covered: 'Delay in effect. Wait for the announcement.' };
  let root = null, timer = null, run = 0, parts = null, shown = null, confirmedAt = 0;
  function make(name, parent) { const element = document.createElement(name === 'picture' ? 'img' : 'div'); element.className = 'piraiders-delay-' + name; parent.append(element); return element; }
  function write(element, text) { if (element.textContent !== text) element.textContent = text; }
  // Long words get smaller, never the countdown: it keeps its half of the board.
  function fit() {
    if (!parts) return;
    const shrink = (element, from, to, over) => { for (let size = from; size >= to; size -= .5) { element.style.fontSize = size + 'vh'; if (!over(element)) return; } };
    shrink(parts.title, 13, 4, element => element.scrollWidth > element.clientWidth); shrink(parts.message, 6, 2, element => element.offsetHeight > global.innerHeight * .2);
  }
  function cover() { shown = null; if (!parts) return; parts.picture.hidden = true; parts.picture.removeAttribute('src'); parts.covered.hidden = false; }
  async function ask(route) { const response = await global.fetch(ROOT + route, { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(TRUST_MS) }); if (response.status !== 200) throw Error(); return response; }
  async function look(mine) {
    const askedAt = global.performance.now(), now = await (await ask('now')).json();
    if (mine !== run) return;
    write(parts.title, String(now.title)); write(parts.message, String(now.message)); write(parts.covered, String(now.covered)); fit();
    if (typeof now.picture !== 'string' || !/^[a-f0-9]{16}$/.test(now.picture)) { cover(); return; }
    if (now.picture !== shown) {
      const next = new Image(); next.className = parts.picture.className; next.alt = ''; next.src = ROOT + now.picture + '.png';
      // A picture that never comes must not stop the asking, and one that comes late is an old one.
      let late = null; await Promise.race([next.decode(), new Promise((resolve, reject) => { late = setTimeout(reject, TRUST_MS); })]).catch(error => { next.removeAttribute('src'); throw error; }).finally(() => clearTimeout(late));
      if (mine !== run || global.performance.now() - askedAt > TRUST_MS) return;
      parts.picture.replaceWith(next); parts.picture = next; parts.covered.hidden = true; shown = now.picture;
    }
    confirmedAt = askedAt;
  }
  function turn(mine) {
    // Its own clock covers the picture, so an answer that never comes can't keep an old countdown on.
    const guard = setInterval(() => { if (mine !== run) clearInterval(guard); else if (shown && global.performance.now() - confirmedAt > TRUST_MS) cover(); }, 250);
    const again = () => { if (mine === run) timer = setTimeout(() => look(mine).catch(() => {}).then(again), EVERY_MS); };
    return look(mine).catch(() => {}).then(again);
  }
  function hide() { run++; clearTimeout(timer); shown = null; parts = null; root?.remove(); root = null; }
  /** Resolves once the notice stands there, with or without a picture. It never fails for want of one. */
  function show(host) {
    hide(); const mine = ++run;
    root = document.createElement('section'); root.className = 'piraiders-delay';
    parts = { title: make('title', root), message: null, picture: null, covered: null }; const stage = make('stage', root);
    parts.picture = make('picture', stage); parts.picture.hidden = true; parts.covered = make('covered', stage); parts.message = make('message', root);
    for (const name of ['title', 'message', 'covered']) parts[name].textContent = STANDARD[name];
    host.append(root); fit();
    return turn(mine);
  }
  global.piraidersDelay = Object.freeze({ show, hide, active: () => !!root });
})(window);
