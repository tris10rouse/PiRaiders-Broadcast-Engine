'use strict';
// The bar on every page: whether the Scheduler is heard, whether NDI output is
// on, and the one Stop that blacks every output. On Game Day the page's own
// script answers Stop, because it also holds back what a Stop must overtake.
(() => {
  const bar = document.querySelector('.pr-tabs[data-game-day]');
  if (!bar) return;
  const POLL_MS = 5000, READ_MS = 5000, STOP_MS = 30000, TRIES = 3;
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
    const states = value?.states || {}, folder = states.exchangeFolder?.state, list = states.catalogSequence?.state;
    scheduler.hidden = folder === 'not-used';
    const heard = folder === 'reachable' && list === 'read', known = typeof folder === 'string' && typeof list === 'string';
    show(scheduler, heard ? 'good' : 'bad', heard ? 'Scheduler heard' : known ? 'Scheduler not heard' : 'Scheduler not known');
    const counts = value?.ndiOutputs, sender = states.ndiSender?.state;
    const several = counts && Number.isSafeInteger(counts.sending) && Number.isSafeInteger(counts.used) && counts.used > 0;
    const on = several ? counts.sending > 0 : sender === 'running';
    show(ndi, on ? 'on' : 'off', !sender ? 'NDI output not known' : !on ? 'NDI output off' : several && counts.sending < counts.used ? 'NDI output on · ' + counts.sending + ' of ' + counts.used : 'NDI output on');
  }
  let timer = null, reading = false;
  async function read() {
    clearTimeout(timer); if (reading) return; reading = true;
    try { const value = await ask('/api/diagnostics'); showStates(value.ok ? value.diagnostics : null); }
    catch { showStates(null); }
    reading = false; timer = setTimeout(read, POLL_MS);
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
  async function blackAll() {
    let csrf = await token(), renewed = false;
    for (let tries = 1; ; tries++) {
      const { state } = await ask('/api/state');
      const value = await ask('/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-PiRaiders-CSRF': csrf },
        body: JSON.stringify({ action: 'stop', expectedEventId: state.expectedEventId, expectedSelection: state.expectedSelection }) }, STOP_MS);
      if (value.code === 'CSRF_DENIED' && !renewed) { renewed = true; csrf = await token(true); continue; }
      if (value.code !== 'STALE_SELECTION' || tries >= TRIES) return { ...value, quiet: quiet(state) };
    }
  }
  let stopping = null;
  function pressStop() {
    if (stopping) return stopping;
    stop.setAttribute('aria-busy', 'true'); say('', 'Making every output black…');
    stopping = blackAll().then(value => {
      if (value.ok) say('good', 'Every output is black.');
      else if (value.code === 'NOT_READY' && value.quiet) say('good', 'Nothing is playing. Every output is already black.');
      else if (value.code === 'STOP_INCOMPLETE') say('bad', 'Not every output confirmed black. Press Stop again and look at each board.');
      else say('bad', 'Stop was not confirmed. Press Stop again, and look at each board.');
    }).catch(() => say('bad', 'PiRaiders did not answer Stop. Open Game Day, press Stop there, and look at each board.'))
      .finally(() => { stopping = null; stop.removeAttribute('aria-busy'); void read(); });
    return stopping;
  }
  if (document.body.dataset.page !== 'game-day') { stop.disabled = false; stop.addEventListener('click', () => { void pressStop(); }); }
  document.addEventListener('piraiders-changed', () => { void read(); });
  void read();
})();
