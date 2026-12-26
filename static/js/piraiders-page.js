'use strict';
// What every Game Day page shares: the same-origin API with its page token, and
// the line that says whether PiRaiders answers. Game Day itself draws that line
// with its own controls (piraiders-game-day.js) and uses only the API here.
(() => {
  const words = window.PiRaidersWords;
  const $ = id => document.getElementById(id);
  const csrf = document.querySelector('meta[name="piraiders-csrf"]')?.content || '';
  const accessCodes = new Set(['AUTH_REQUIRED', 'CSRF_DENIED', 'AUTH_POLICY_REQUIRED', 'ORIGIN_DENIED', 'LOCAL_ONLY', 'FETCH_DENIED', 'REQUEST_DENIED']);
  const accessState = code => code === 'AUTH_REQUIRED' ? 'auth' : code === 'CSRF_DENIED' ? 'csrf' : code === 'AUTH_POLICY_REQUIRED' ? 'policy' : accessCodes.has(code) ? 'denied' : 'offline';
  const LABEL = { loading: 'Connecting to application…', online: 'Connected to application', offline: 'Application connection lost', auth: 'Sign-in required', csrf: 'Page authorization expired', policy: 'SPX configuration required', denied: 'Request access refused' };
  const RECOVERY = { auth: 'AUTH_REQUIRED', csrf: 'CSRF_DENIED', policy: 'AUTH_POLICY_REQUIRED', denied: 'REQUEST_DENIED', offline: 'CONNECTION_LOST' };
  function setText(id, value) { const element = $(id); if (element.textContent !== value) element.textContent = value; }
  async function api(route, body, isCommand = false) {
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), body ? 120000 : 5000);
    try {
      const response = await fetch('/game-day/api/' + route, { method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
        headers: body ? { 'Content-Type': body instanceof Blob ? 'application/zip' : 'application/json', 'X-PiRaiders-CSRF': csrf } : { Accept: 'application/json' },
        ...(body ? { body: body instanceof Blob ? body : JSON.stringify(body) } : {}), signal: controller.signal });
      if (response.redirected) throw Object.assign(Error(), { code: 'AUTH_REQUIRED' });
      if (!response.headers.get('content-type')?.includes('application/json')) throw Object.assign(Error(), { code: 'AUTH_REQUIRED' });
      const reader = response.body.getReader(), chunks = []; let length = 0;
      for (;;) { const { value, done } = await reader.read(); if (done) break; length += value.byteLength; // A game's lineup carries every field of its graphics.
        if (length > (route.startsWith('lineup/') ? 16777216 : 131072)) { await reader.cancel(); throw Error(); } chunks.push(value); }
      const bytes = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      const value = JSON.parse(new TextDecoder().decode(bytes));
      if (!value || typeof value.ok !== 'boolean') throw Error();
      if (!response.ok) {
        if (accessCodes.has(value.code)) throw Object.assign(Error(), { code: value.code });
        if (response.status === 401 || response.status === 403) throw Object.assign(Error(), { code: response.status === 401 ? 'AUTH_REQUIRED' : 'REQUEST_DENIED' });
        if (value.ok) throw Error();
      }
      return value;
    } catch (error) { throw Object.assign(Error(), { code: accessCodes.has(error.code) ? error.code : isCommand ? 'NO_RESPONSE' : 'CONNECTION_LOST' }); }
    finally { clearTimeout(timeout); }
  }
  function showConnection(value) {
    $('connection').dataset.state = value; setText('connection', LABEL[value]);
    $('connection-warning').hidden = value === 'online' || value === 'loading';
    $('sign-in').hidden = value !== 'auth';
    $('configure-spx').hidden = value !== 'policy';
    $('reload-page').hidden = !['auth', 'csrf', 'policy', 'denied'].includes(value);
    if (RECOVERY[value]) setText('connection-detail', words.say(words.COMMAND, RECOVERY[value]));
  }
  // Health and Settings: every read says whether PiRaiders answered. Once access
  // is refused only a reload reads again.
  let blocked = false;
  async function read(route, body, isCommand) {
    if (blocked) throw Object.assign(Error(), { code: 'REQUEST_DENIED' });
    try { const value = await api(route, body, isCommand); if (!blocked) showConnection('online'); return value; }
    catch (error) {
      const state = accessState(error.code);
      if (state !== 'offline') { blocked = true; showConnection(state); } else if (!blocked && !isCommand) showConnection('offline');
      throw error;
    }
  }
  // Reads again after each answer, never two at once; `now()` reads at once, and once more if a read was running.
  function every(ms, work) {
    let timer = null, running = null, again = false;
    function now() {
      clearTimeout(timer);
      if (blocked) return Promise.resolve();
      if (running) { again = true; return running; }
      running = Promise.resolve().then(work).catch(() => {}).then(() => { running = null; if (again) { again = false; return now(); } if (!blocked) timer = setTimeout(now, ms); });
      return running;
    }
    void now();
    return now;
  }
  window.PiRaidersPage = Object.freeze({ csrf, sourceMode: document.body.dataset.mode === 'source', accessCodes, accessState, api, setText, showConnection, read, every, blocked: () => blocked });
})();
