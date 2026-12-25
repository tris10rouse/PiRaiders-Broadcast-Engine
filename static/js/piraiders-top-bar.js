'use strict';
// The bar on every page: whether the Scheduler is heard, whether NDI output is
// on, and the one Stop that blacks every output. Game Day's own Stop per output
// goes the same way, so every Stop asks again until it reaches the game on now.
(() => {
  const bar = document.querySelector('.pr-tabs[data-game-day]');
  if (!bar) return;
  const POLL_MS = 5000, FIRST_MS = 1000, READ_MS = 5000, STOP_MS = 30000, TRIES = 3;
  const stop = bar.querySelector('.pr-stop'), said = bar.querySelector('.pr-said');
  const scheduler = bar.querySelector('.pr-scheduler'), ndi = bar.querySelector('.pr-ndi');
  function show(element, state, text) { element.dataset.state = state; if (element.textContent !== text) element.textContent = text; }
  async function ask(route, options = {}, ms = READ_MS) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), ms);
    try {
      const response = await fetch('/game-day' + route, { credentials: 'same-origin', cache: 'no-store', ...options, signal: controller.signal });
      if (response.redirected) throw Error('signed out');
      return options.text ? await response.text() : await response.json();
    } finally { clearTimeout(timer); }
  }
  function showStates(value) {
    const states = value?.states || {}, folder = states.exchangeFolder?.state, list = states.catalogSequence?.state; first = folder === 'reachable' && states.catalogSequence?.code === 'CATALOG_NOT_READ';
    scheduler.hidden = folder === 'not-used';
    const heard = folder === 'reachable' && list === 'read', known = typeof folder === 'string' && typeof list === 'string';
    show(scheduler, heard ? 'good' : first ? 'off' : 'bad', heard ? 'Scheduler heard' : first ? 'Reading the Scheduler…' : known ? 'Scheduler not heard' : 'Scheduler not known');
    const counts = value?.ndiOutputs, sender = states.ndiSender?.state;
    const several = counts && Number.isSafeInteger(counts.sending) && Number.isSafeInteger(counts.used) && counts.used > 0;
    const on = several ? counts.sending > 0 : sender === 'running';
    show(ndi, !on ? 'off' : several && counts.sending < counts.used ? 'some' : 'on', !sender ? 'NDI output not known' : !on ? 'NDI output off' : several && counts.sending < counts.used ? 'NDI output on · ' + counts.sending + ' of ' + counts.used : 'NDI output on');
  }
  let timer = null, reading = false, first = false;
  async function read() {
    clearTimeout(timer); if (reading) return; reading = true;
    try { const value = await ask('/api/diagnostics'); showStates(value.ok ? value.diagnostics : null); }
    catch { showStates(null); }
    reading = false; timer = setTimeout(read, first ? FIRST_MS : POLL_MS);
  }
  let clearSaid = null;
  function say(tone, text) { clearTimeout(clearSaid); said.dataset.tone = tone; said.textContent = text; said.hidden = false; if (tone === 'good') clearSaid = setTimeout(() => { said.hidden = true; }, 6000); }
  async function token(fresh) {
    const own = document.querySelector('meta[name="piraiders-csrf"]')?.content;
    if (own && !fresh) return own;
    const page = new DOMParser().parseFromString(await ask('', { text: true, headers: { Accept: 'text/html' } }), 'text/html');
    return page.querySelector('meta[name="piraiders-csrf"]')?.content || '';
  }
  // Nothing plays and nothing failed to close: only then is "not ready" the same as black.
  const quiet = state => !state.active && state.operation !== 'activating' && state.state !== 'faulted' && state.physicalBarrier !== true && (!state.candidate || state.candidate.cleanup === 'open');
  // A Stop names the game it stops; when another one started meanwhile it asks again and stops that one.
  // A page left open while PiRaiders restarted has a dead token, so a refused one is read afresh.
  async function black(output) {
    let csrf = await token(), renewed = false;
    for (let tries = 1; ; tries++) {
      const { state } = await ask('/api/state');
      const value = await ask('/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-PiRaiders-CSRF': csrf },
        body: JSON.stringify({ action: 'stop', ...(output ? { output } : {}), expectedEventId: state.expectedEventId, expectedSelection: state.expectedSelection }) }, STOP_MS);
      if (value.code === 'CSRF_DENIED' && !renewed) { renewed = true; csrf = await token(true); continue; }
      if (value.code !== 'STALE_SELECTION' || tries >= TRIES) return { ...value, quiet: quiet(state) };
    }
  }
  // One request per button: the Stop for all never waits for the Stop of one output.
  const stopping = new Map();
  function pressStop(output) {
    if (stopping.has(output)) return stopping.get(output);
    const what = output ? 'Output ' + output : 'Every output';
    if (!output) stop.setAttribute('aria-busy', 'true');
    say('', output ? 'Making Output ' + output + ' black…' : 'Making every output black…');
    const flight = black(output).then(value => {
      if (value.ok) say('good', what + ' is black.');
      else if (value.code === 'NOT_READY' && value.quiet) say('good', 'Nothing is playing. ' + what + ' is already black.');
      else if (value.code === 'STOP_INCOMPLETE') say('bad', 'Not every output confirmed black. Press Stop again and look at each display.');
      else say('bad', 'Stop was not confirmed. Press Stop again, and look at each display.');
    }).catch(() => say('bad', 'PiRaiders did not answer Stop. Press Stop again, and look at each display.'))
      .finally(() => { stopping.delete(output); if (!output) stop.removeAttribute('aria-busy'); document.dispatchEvent(new Event('piraiders-changed')); });
    stopping.set(output, flight); document.dispatchEvent(new Event('piraiders-stopping'));
    return flight;
  }
  stop.disabled = false; stop.addEventListener('click', () => { void pressStop(0); });
  window.PiRaidersBar = Object.freeze({ stop: pressStop, stopping: () => stopping.size > 0 });
  document.addEventListener('piraiders-changed', () => { void read(); });
  void read();
})();
