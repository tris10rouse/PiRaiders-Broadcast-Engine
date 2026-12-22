'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const sourceMode = document.body.dataset.mode === 'source';
  const csrf = document.querySelector('meta[name="piraiders-csrf"]')?.content || '';
  const actions = [...document.querySelectorAll('[data-action]')];
  const messages = {
    BUSY: 'Preparation or cleanup is still running. Keep the current content and try again when it finishes.',
    WINDOW_ACTIVE: 'The current production window protects event changes. Playback controls remain available.',
    STALE_SELECTION: 'The active event changed. Status is being refreshed; review it before trying again.',
    STALE_CANDIDATE: 'The prepared event changed. Review the current preparation before activating it.',
    CATALOG_INVALID: 'The local event configuration could not be read. Correct it, then refresh the event list.',
    PREPARE_FAILED: 'Media preparation failed. The last accepted content is retained. Check the local media, then prepare again.',
    RESOLVER_FAILED: 'Updated media could not be prepared. The last accepted content is retained.',
    RESOLVER_TIMEOUT: 'Media preparation did not finish in time. Check status before retrying.',
    CLOSE_FAILED: 'Service cleanup is not confirmed. Event replacement is blocked; check application diagnostics.',
    START_FAILED: 'The event could not start. Check its configuration and application diagnostics before preparing again.',
    CONTROL_INHIBITED: 'Playback is unavailable outside the production window or before the renderer is ready.',
    STOP_INCOMPLETE: 'Not every output confirmed black. Press Stop again and check each board.',
    NOT_READY: 'The event controls are not ready. Wait for the renderer and check the production window.',
    CLOSED: 'The application is closing or has closed. Reopen it with the Windows launcher.',
    AUTH_REQUIRED: 'Access is no longer authorized. Sign in to SPX, then reload Game Day.',
    CSRF_DENIED: 'Page authorization expired. Reload Game Day before sending another command.',
    AUTH_POLICY_REQUIRED: 'SPX requires an authentication policy. Complete its configuration, then reload Game Day.',
    REQUEST_DENIED: 'This request was refused. Open Game Day directly on this computer using the Windows launcher.',
    NO_RESPONSE: 'No response was confirmed. Check the current status before retrying.',
    CONNECTION_LOST: 'Connection lost. The last received status is retained; reconnect before using playback controls.',
    ADMISSION_DENIED: 'This event is no longer admitted on this PC. Nothing new was started; prepare it again.',
    EVENT_NOT_DEAD: 'This event’s renderer is running or still restarting. Nothing was ended; status is being refreshed.'
  };
  // A source machine starts the media it accepted from the Scheduler
  // (BE-006 item 4d, Q-095), so a few answers mean something more specific.
  // His words (Q-118, Q-126): media, never board button; nothing to approve
  // or prepare: one press, Start.
  if (sourceMode) Object.assign(messages, {
    BUSY: 'This PC is still starting or closing playback. The current content stays; press Start again when it finishes.',
    WINDOW_ACTIVE: 'A game’s production window is on now, so nothing new was started. Its playback controls remain available; Start works again after it ends.',
    STALE_SELECTION: 'Playback changed on this PC meanwhile. Nothing new was started; check Playback, then press Start again.',
    CATALOG_INVALID: 'That media is no longer accepted on this PC. Nothing was started. The Scheduler’s current media loads by itself; press Start again when its game shows Ready.',
    PREPARE_FAILED: 'This media could not be read from this PC’s copy. Nothing was started and the current content stays. Check the exchange folder, then press Start again.',
    START_FAILED: 'The playback could not start. Nothing is playing from it. Check application diagnostics, then press Start again.',
    ADMISSION_DENIED: 'This PC no longer accepts that media: the Scheduler removed or changed it. Nothing new was started. Its current media loads by itself; press Start again when its game shows Ready.'
  });
  const words = sourceMode
    ? { start: 'Media loads by itself. Press Start on a game when it shows Ready.', idle: 'Press Start on a game that shows Ready.', none: 'Nothing playing', closed: 'This playback is closed. Press Start on a game when cleanup is complete.',
      deadDetail: 'The renderer stopped restarting after repeated failures. This playback cannot play again; end it to start another.',
      deadAsk: name => 'End ' + name + '? Its services close and output stays black. Nothing restarts it; press Start on the next game afterwards.',
      dead: 'The renderer for this playback stopped restarting. Nothing will restart it. Ending it keeps output black and lets you start another.', ended: 'Ended. Output stays black. Press Start on a game to continue.' }
    : { prepare: 'Prepare selected event', preparing: 'Preparing local media. Current content is retained.', prepared: 'Media prepared. Review the event, then activate it.', candidate: 'Media prepared locally. Not activated.', start: 'Select an event to prepare.', idle: 'Prepare an event to begin.', none: 'Activate a prepared event', closed: 'This event is closed. Prepare another event when cleanup is complete.',
      deadDetail: 'The renderer stopped restarting after repeated failures. This event cannot play again; end it to prepare another.',
      deadAsk: name => 'End ' + name + '? Its services close and output stays black. Nothing restarts it; prepare the next event afterwards.',
      dead: 'The renderer for this event stopped restarting. Nothing will restart it. Ending the event keeps output black and lets you prepare another.', ended: 'Event ended. Output stays black. Prepare another event to continue.' };
  let starting = null, startBlocked = true;
  let state = null, events = [], selected = '', connection = 'loading', normal = null, stopping = null, endAsk = false, endedSelection = null;
  // Q-010: an active event whose renderer the supervisor stopped restarting
  // (Q-009). The same test as the manager's endDeadEvent; anything else never offers it.
  const usedOutputs = active => Array.isArray(active?.runtime?.outputs) ? active.runtime.outputs.filter(row => row.empty !== true) : [];
  let chosenOutput = null;
  const deadEvent = active => !!active && state.expectedSelection !== endedSelection && ['open', 'failed'].includes(active.cleanup) && active.runtime?.restartsExhausted === true && active.runtime.ready !== true && active.runtime.preparing === false;
  let stateFlight = null, stateAgain = false, catalogFlight = null, timer = null, epoch = 0, intent = 0;
  let catalogError = false, catalogLoaded = false, catalogAgain = false, focusAfter = null, accessIssue = null;
  const accessCodes = new Set(['AUTH_REQUIRED', 'CSRF_DENIED', 'AUTH_POLICY_REQUIRED', 'ORIGIN_DENIED', 'LOCAL_ONLY', 'FETCH_DENIED', 'REQUEST_DENIED']);
  const accessState = code => code === 'AUTH_REQUIRED' ? 'auth' : code === 'CSRF_DENIED' ? 'csrf' : code === 'AUTH_POLICY_REQUIRED' ? 'policy' : accessCodes.has(code) ? 'denied' : 'offline';
  function setText(id, value) { const element = $(id); if (element.textContent !== value) element.textContent = value; }
  function notice(text, tone = '') { setText('notice', text); $('notice').dataset.tone = tone; }
  const explain = code => messages[code] || 'The action could not be completed. Refresh status and check application diagnostics before retrying.';
  function setConnection(value) {
    if (['auth', 'csrf', 'policy', 'denied'].includes(value)) accessIssue = value;
    if (accessIssue) value = accessIssue;
    connection = value; $('connection').dataset.state = value;
    setText('connection', ({ loading: 'Connecting to application…', online: 'Connected to application', offline: 'Application connection lost', auth: 'Sign-in required', csrf: 'Page authorization expired', policy: 'SPX configuration required', denied: 'Request access refused' })[value]);
    $('connection-warning').hidden = value === 'online' || value === 'loading';
    $('retry').hidden = value !== 'offline';
    $('sign-in').hidden = value !== 'auth';
    $('configure-spx').hidden = value !== 'policy';
    $('reload-page').hidden = !accessIssue;
    const recovery = { auth: 'AUTH_REQUIRED', csrf: 'CSRF_DENIED', policy: 'AUTH_POLICY_REQUIRED', denied: 'REQUEST_DENIED', offline: 'CONNECTION_LOST' };
    if (recovery[value]) setText('connection-detail', explain(recovery[value]));
    render();
  }
  async function api(route, body, isCommand = false) {
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), body ? 120000 : 5000);
    try {
      const response = await fetch('/game-day/api/' + route, { method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
        headers: body ? { 'Content-Type': 'application/json', 'X-PiRaiders-CSRF': csrf } : { Accept: 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}), signal: controller.signal });
      if (response.redirected) throw Object.assign(Error(), { code: 'AUTH_REQUIRED' });
      if (!response.headers.get('content-type')?.includes('application/json')) throw Object.assign(Error(), { code: 'AUTH_REQUIRED' });
      const reader = response.body.getReader(), chunks = []; let length = 0;
      for (;;) { const { value, done } = await reader.read(); if (done) break; length += value.byteLength; if (length > 131072) { await reader.cancel(); throw Error(); } chunks.push(value); }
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
  function tuple() { return { expectedEventId: state.expectedEventId, expectedSelection: state.expectedSelection }; }
  function validState(value) { return value && typeof value === 'object' && Number.isSafeInteger(value.expectedSelection) && value.expectedSelection >= 0 && (value.expectedEventId === null || typeof value.expectedEventId === 'string'); }
  function schedule() { clearTimeout(timer); if (!accessIssue) timer = setTimeout(refreshState, connection === 'offline' ? 2500 : 1500); }
  function refreshState() {
    clearTimeout(timer);
    if (stateFlight) { stateAgain = true; return stateFlight; }
    const captured = epoch;
    stateFlight = api('state').then(value => {
      if (captured !== epoch) { stateAgain = true; return; }
      if (!value.ok || !validState(value.state)) throw Error();
      state = value.state; setConnection('online');
      if (!normal && !stopping && $('notice').textContent === 'Loading event status…') notice(state.active ? 'Active event controls are available.' : words.start);
    }).catch(error => { if (captured === epoch) setConnection(accessState(error.code)); })
      .finally(() => { stateFlight = null; if (stateAgain) { stateAgain = false; void refreshState(); } else schedule(); });
    return stateFlight;
  }
  function refreshCatalog() {
    // A request made while a read is in flight (an approval just changed)
    // reads again afterwards, so the list never stays on the older answer.
    if (catalogFlight) { catalogAgain = true; return catalogFlight; }
    const refreshButton = $('refresh-events');
    catalogError = false; if (refreshButton) { refreshButton.disabled = true; refreshButton.setAttribute('aria-busy', 'true'); }
    catalogFlight = api('events').then(value => {
      if (!value.ok || !Array.isArray(value.events) || value.events.length > 128) throw Error();
      events = value.events.filter(row => row && typeof row.displayName === 'string' && (row.status === 'available' || row.status === 'invalid'));
      catalogLoaded = true; rebuildEvents();
    }).catch(error => { catalogError = true; if (accessCodes.has(error.code)) setConnection(accessState(error.code)); })
      .finally(() => { catalogFlight = null; if (refreshButton) { refreshButton.disabled = false; refreshButton.removeAttribute('aria-busy'); } render(); if (catalogAgain) { catalogAgain = false; void refreshCatalog(); } });
    return catalogFlight;
  }
  // Diagnostics (BE-006 part 5c-2): the six states of GET diagnostics, each in
  // its own words. None of them is "ready" or "on air"; an answer the page does
  // not know shows as not known rather than guessed. Q-124: each is a plain
  // sentence; its fixed code stays small beside it.
  const NOT_USED = 'Not used on this PC.';
  const DIAG = {
    exchangeFolder: { reachable: 'This PC can read the exchange folder.', unreachable: 'This PC cannot reach the exchange folder. Check that Google Drive for desktop is running and signed in.', mismatch: 'This is not the exchange folder this PC was set up with. Check this PC’s setup.', unknown: 'Not known', 'not-used': NOT_USED },
    catalogSequence: { read: 'The Scheduler’s list of games was read (number {n}).', unavailable: 'No list of games from the Scheduler could be read yet. This PC tries again by itself.', unknown: 'Not known', 'not-used': NOT_USED },
    approvals: { readable: 'This PC’s approval list was read.', unreadable: 'This PC’s approval list could not be read.', 'not-read': 'This PC has not read its approval list yet.', unknown: 'Not known', 'not-used': NOT_USED },
    prepared: { prepared: 'A game’s media is set up on this PC, not started yet.', preparing: 'A game’s media is being set up on this PC.', cleanup: 'A game that ended is being closed on this PC.', none: 'No game’s media is set up on this PC.', unknown: 'Not known' },
    renderer: { acknowledged: 'The graphics for the active event answered.', waiting: 'Waiting for the graphics of the active event to answer.', 'not-active': 'No event is active on this PC.', unknown: 'Not known' },
    ndiSender: { running: 'This PC’s NDI output is running.', starting: 'This PC’s NDI output is starting.', 'not-running': 'This PC’s NDI output is not running.', 'not-configured': 'NDI output is turned off on this PC.', unknown: 'Not known' }
  };
  // Q-124: the icon by the clock says ready, working or needs you; the tray's
  // Diagnose opens this section, which says the same first, in plain words.
  // Every tray code (scripts/lib/tray-state.cjs) has its sentence here.
  const TRAY_HEAD = { ready: 'Nothing needs you.', working: 'Working.', 'needs-you': 'Needs you.' };
  const RESTART = 'Use Restart on the PiRaiders icon by the clock.';
  const TRAY_WORDS = {
    APP_STOPPED: 'Part of PiRaiders stopped and could not start again. ' + RESTART,
    APP_STATE_UNKNOWN: 'PiRaiders could not tell its own state. ' + RESTART,
    DIAGNOSTICS_UNAVAILABLE: 'This PC’s states could not be read. Read them again; if this stays, ' + RESTART.charAt(0).toLowerCase() + RESTART.slice(1),
    STATE_UNKNOWN: 'Something on this PC answered in a way PiRaiders does not know. Read the lines below.',
    EXCHANGE_FOLDER_UNREACHABLE: 'This PC cannot reach the exchange folder. Check that Google Drive for desktop is running and signed in.',
    EXCHANGE_FOLDER_MISMATCH: 'The exchange folder is not the one this PC was set up with. Check this PC’s setup.',
    CATALOG_UNAVAILABLE: 'No list of games from the Scheduler could be read. Check that Google Drive for desktop is running; this PC tries again by itself.',
    CATALOG_EVENTS_SET_ASIDE: 'The Scheduler’s list had a game this PC could not read, so that game was set aside. Publish it again from the Scheduler.',
    APPROVALS_UNREADABLE: 'This PC’s approval list could not be read. ' + RESTART,
    SOFTWARE_RENDERER_FAILED: 'The graphics could not be set up to draw without a graphics card. ' + RESTART,
    RENDERER_STOPPED: 'The graphics for the active event stopped and could not start again. End that event above, then start it again.',
    CLEANUP_FAILED: 'A game that ended could not be closed on this PC. When no game is on, ' + RESTART.charAt(0).toLowerCase() + RESTART.slice(1),
    PREPARATION_REFUSED: 'A game’s media could not be set up on this PC. Its code is on the Prepared event line below.',
    MEDIA_COULD_NOT_LOAD: 'Some media could not be loaded onto this PC. Each game above says why.',
    LOADING_FAILED: 'Loading media onto this PC stopped. It tries again by itself; if this stays, ' + RESTART.charAt(0).toLowerCase() + RESTART.slice(1),
    APP_STARTING: 'PiRaiders is starting. Nothing to do.',
    APP_RESTARTING: 'PiRaiders is starting part of itself again. Nothing to do.',
    APP_CLOSING: 'PiRaiders is closing.',
    APPROVALS_NOT_READ: 'This PC has not read its approval list yet. Nothing to do; it reads it by itself.',
    PREPARING: 'A game’s media is being set up on this PC. Nothing to do.',
    CLEANING_UP: 'A game that ended is being closed on this PC. Nothing to do.',
    NDI_SENDER_STARTING: 'This PC’s NDI output is starting. Nothing to do.',
    RENDERER_WAITING: 'The graphics of the active event are starting. Nothing to do.',
    MEDIA_LOADING: 'Media is loading onto this PC. Nothing to do.',
    READY: 'This PC’s own checks below are fine.'
  };
  const TRAY_OF = { READY: 'ready' };
  for (const code of ['APP_STARTING', 'APP_RESTARTING', 'APP_CLOSING', 'APPROVALS_NOT_READ', 'PREPARING', 'CLEANING_UP', 'NDI_SENDER_STARTING', 'RENDERER_WAITING', 'MEDIA_LOADING']) TRAY_OF[code] = 'working';
  for (const code of Object.keys(TRAY_WORDS)) if (!TRAY_OF[code]) TRAY_OF[code] = 'needs-you';
  function showTray(value) {
    const known = !!value && typeof value === 'object' && typeof value.code === 'string' && Object.hasOwn(TRAY_WORDS, value.code) && value.state === TRAY_OF[value.code];
    const lead = $('diagnostics-lead');
    lead.dataset.state = known ? value.state : 'unknown';
    setText('diag-lead-state', known ? TRAY_HEAD[value.state] : value === undefined ? 'Unavailable.' : 'Not known.');
    const text = $('diag-lead-text');
    if (!known) { text.replaceChildren(document.createTextNode(value === undefined ? 'Diagnostics could not be read.' : 'This PC did not say how it is.')); return; }
    const parts = [document.createTextNode(TRAY_WORDS[value.code])];
    if (value.code !== 'READY') { const span = document.createElement('span'); span.className = 'diag-code'; span.textContent = value.code; parts.push(span); }
    text.replaceChildren(...parts);
  }
  const DIAG_ATTENTION = new Set(['unreachable', 'mismatch', 'unavailable', 'unreadable', 'unknown']);
  const DIAG_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
  let diagFlight = null, diagTimer = null, diagAgain = false, diagScrolled = false;
  // Q-124: the tray's Diagnose opens /game-day#diagnostics-section. Once the
  // first read has filled it in (the page above may have grown), it is brought
  // into view once; the operator's own scrolling after that is left alone.
  function scrollToDiagnostics() {
    if (diagScrolled) return; diagScrolled = true;
    if (location.hash === '#diagnostics-section') $('diagnostics-section').scrollIntoView({ block: 'start' });
  }
  function showDiagnostic(name, entry) {
    const element = $('diag-' + name), words = DIAG[name];
    const value = entry && typeof entry === 'object' && typeof entry.state === 'string' && Object.hasOwn(words, entry.state) ? entry.state : null;
    let text = value ? words[value] : entry === undefined ? 'Unavailable' : 'Not known';
    if (value === 'read') { if (Number.isSafeInteger(entry.sequence) && entry.sequence >= 0) text = text.replace('{n}', String(entry.sequence)); else text = 'Not known'; }
    if (name === 'prepared' && value === 'cleanup' && entry.code === 'CLOSE_FAILED') text = 'A game that ended could not be closed on this PC.';
    if (name === 'prepared' && value === 'none' && typeof entry.code === 'string' && entry.code) text = 'The last game’s media could not be set up on this PC.';
    if (name === 'catalogSequence' && value === 'read' && Number.isSafeInteger(entry.setAside) && entry.setAside > 0 && text !== 'Not known') text += ' ' + (entry.setAside === 1 ? '1 game in it could not be read and was set aside.' : entry.setAside + ' games in it could not be read and were set aside.');
    const code = value && typeof entry.code === 'string' && DIAG_CODE.test(entry.code) ? entry.code : null;
    const parts = [document.createTextNode(text)];
    if (code) { const span = document.createElement('span'); span.className = 'diag-code'; span.textContent = code; parts.push(span); }
    element.replaceChildren(...parts);
    element.dataset.state = value || 'unknown';
    element.dataset.tone = !value || DIAG_ATTENTION.has(value) || (value === 'cleanup' && code) ? 'attention' : '';
  }
  // Q-020: which renderer the Caspar this machine runs uses (graphics card or
  // the bundled Mesa software renderer). Words for fixed values only.
  const CASPAR_WORDS = { 'bundle gpu': 'Drawn by this PC’s graphics card.', 'bundle software': 'Drawn in software, without a graphics card (bundled Mesa).',
    'machine-file software': 'Drawn in software (Mesa) by this PC’s own Caspar.', 'machine-file unknown': 'Set by this PC’s own Caspar.' };
  function showCaspar(value) {
    const element = $('diag-caspar');
    const known = value && typeof value === 'object' && typeof value.from === 'string' && typeof value.renderer === 'string' && Object.hasOwn(CASPAR_WORDS, value.from + ' ' + value.renderer);
    const failed = known && value.layout === 'failed';
    const text = failed ? 'Drawing in software could not be set up on this PC.' : known ? CASPAR_WORDS[value.from + ' ' + value.renderer] : value === undefined ? 'Unavailable' : 'Not known';
    const parts = [document.createTextNode(text)];
    if (known && value.renderer !== 'unknown') { const line = document.createElement('span'); line.className = 'diag-code'; line.textContent = 'renderer: ' + value.renderer; parts.push(line); }
    if (failed && typeof value.code === 'string' && DIAG_CODE.test(value.code)) { const span = document.createElement('span'); span.className = 'diag-code'; span.textContent = value.code; parts.push(span); }
    element.replaceChildren(...parts);
    element.dataset.state = known ? value.renderer : 'unknown';
    element.dataset.tone = !known || failed ? 'attention' : '';
  }
  const updateText = value => typeof value === 'string' && value.length > 0 && value.length <= 240 ? value : null;
  function showUpdate(value) {
    const line = value && typeof value === 'object' ? updateText(value.line) : null;
    const mode = line ? updateText(value.mode) : null, codes = line ? updateText(value.diagnose) : null;
    const parts = [document.createTextNode(line ? line + (mode ? '. ' + mode + '.' : '.') : value === null ? 'Updates are not running on this PC.' : value === undefined ? 'Unavailable' : 'Not known')];
    if (codes) { const span = document.createElement('span'); span.className = 'diag-code'; span.textContent = codes; parts.push(span); }
    $('diag-update').replaceChildren(...parts);
    if (!$('update-section')) return;
    setText('update-line', line || (value === undefined ? 'The update state could not be read.' : 'Not known.'));
    setText('update-mode', mode || ''); $('update-mode').hidden = !mode;
  }
  function readDiagnostics() {
    clearTimeout(diagTimer);
    // After a sign-in or authorization answer only a reload reads again.
    if (accessIssue) return Promise.resolve();
    if (diagFlight) { diagAgain = true; return diagFlight; }
    $('diagnostics-refresh').setAttribute('aria-busy', 'true');
    diagFlight = api('diagnostics').then(value => {
      const states = value.ok && value.diagnostics && typeof value.diagnostics === 'object' ? value.diagnostics.states : null;
      if (!states || typeof states !== 'object') throw Error();
      for (const name of Object.keys(DIAG)) showDiagnostic(name, states[name] ?? null);
      showCaspar(value.diagnostics.caspar ?? null);
      showTray(value.diagnostics.tray ?? null);
      showUpdate(value.diagnostics.update ?? null);
      // The live line changes only between read and unreadable; the time sits outside it, so a screen reader is not told every 5 s.
      setText('diagnostics-summary', 'Diagnostics read. They are read again every few seconds.');
      setText('diagnostics-time', 'Read at ' + new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }) + '.'); $('diagnostics-time').hidden = false;
    }).catch(error => {
      for (const name of Object.keys(DIAG)) showDiagnostic(name, undefined);
      showCaspar(undefined);
      showTray(undefined);
      showUpdate(undefined);
      setText('diagnostics-summary', 'Diagnostics could not be read. Check the connection to the application, then read them again.'); $('diagnostics-time').hidden = true;
      if (accessCodes.has(error.code)) setConnection(accessState(error.code));
    }).finally(() => {
      diagFlight = null; $('diagnostics-refresh').removeAttribute('aria-busy');
      scrollToDiagnostics();
      if (diagAgain) { diagAgain = false; void readDiagnostics(); } else if (!accessIssue) diagTimer = setTimeout(readDiagnostics, 5000);
    });
    return diagFlight;
  }
  function rebuildEvents() {
    if (sourceMode) { rebuildSourceEvents(); return; }
    const available = events.filter(row => row.status === 'available' && typeof row.eventId === 'string');
    if (!selected && available.length) selected = available[0].eventId;
    const options = [];
    if (!available.length) { const option = document.createElement('option'); option.value = ''; option.textContent = sourceMode ? 'No media loaded yet' : 'No events available'; option.disabled = true; options.push(option); }
    else if (selected && !available.some(row => row.eventId === selected)) { const option = document.createElement('option'); option.value = selected; option.textContent = sourceMode ? 'Previously selected media is no longer accepted' : 'Previously selected event unavailable'; option.disabled = true; options.push(option); }
    for (const row of events) { const option = document.createElement('option'); option.value = row.eventId || ''; option.disabled = row.status !== 'available'; option.textContent = row.status === 'available' ? row.displayName : 'Unavailable event' + (row.eventId ? ' · ' + row.eventId : ''); options.push(option); }
    $('event-select').replaceChildren(...options); $('event-select').value = selected;
  }
  function formatWindow(window) {
    if (!window) return 'Not configured';
    try { const formatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }); return formatter.format(new Date(window.start)) + ' – ' + formatter.format(new Date(window.end)); }
    catch { return 'Not configured'; }
  }
  let render = function () {
    const active = state?.active, candidate = state?.candidate, runtime = active?.runtime;
    const online = connection === 'online' && !!state && !state.closed && !!csrf;
    const window = active?.productionWindow, now = Date.now();
    const policyWindow = window && now >= Date.parse(window.start) - (window.prewarmMinutes || 0) * 60000 && now < Date.parse(window.end);
    const protectedWindow = !!runtime?.windowAllowed || !!policyWindow;
    document.body.dataset.active = String(!!active || (state?.operation === 'activating' && !!candidate));
    const busy = !!normal || !!stopping || !!state?.operation || !!state?.preparing || !!state?.physicalBarrier;
    $(sourceMode ? 'source-protection' : 'protection').hidden = !protectedWindow;
    startBlocked = !online || busy || protectedWindow;
    if (!sourceMode) {
    const selectedAvailable = events.some(row => row.eventId === selected && row.status === 'available');
    $('event-select').disabled = !catalogLoaded || !events.some(row => row.status === 'available');
    $('prepare').disabled = !online || busy || protectedWindow || !selectedAvailable || catalogError;
    $('prepare').textContent = normal === 'prepare' || state?.operation === 'preparing' ? (sourceMode ? 'Preparing pictures…' : 'Preparing media…') : words.prepare;
    $('prepare').setAttribute('aria-busy', String(normal === 'prepare' || state?.operation === 'preparing'));
    const invalid = events.filter(row => row.status === 'invalid').length;
    setText('catalog-note', catalogError ? 'The event list could not be read. Check local configuration, then refresh the list.' : !catalogLoaded ? 'Reading the local event list.' : !events.some(row => row.status === 'available') ? 'Add a valid local event profile, then refresh this list.' : invalid ? invalid + ' event' + (invalid === 1 ? ' needs' : 's need') + ' attention. Check local configuration, then refresh.' : 'Selection prepares local media; it does not change active output.');
    $('candidate').hidden = !candidate;
    if (candidate) {
      setText('candidate-name', candidate.displayName); setText('candidate-version', typeof candidate.revision === 'string' ? candidate.revision.slice(0, 12) : 'Unavailable');
      setText('candidate-status', candidate.cleanup === 'open' ? words.candidate : 'Preparation cleanup requires attention.');
    }
    $('activate').disabled = !online || !candidate || candidate.cleanup !== 'open' || busy || protectedWindow;
    $('discard').disabled = !online || !candidate || busy;
    $('activate').textContent = normal === 'activate' || state?.operation === 'activating' ? 'Activating…' : 'Activate event';
    }
    setText('active-name', active ? active.displayName : words.none);
    // Q-171: with buttons on several outputs, the controls and the place shown are the chosen output's.
    const used = usedOutputs(active), several = used.length > 1;
    if (!used.some(row => row.number === chosenOutput)) chosenOutput = used[0]?.number ?? null;
    const shown = several ? used.find(row => row.number === chosenOutput) : null;
    const place = shown ? { ready: shown.ready === true, index: Number.isSafeInteger(shown.item) ? shown.item - 1 : null, mode: shown.mode, slideCount: shown.slideCount } : runtime;
    // The status words are its own too: another output that stopped says nothing about it.
    const view = shown ? { ...runtime, ready: place.ready, state: place.ready ? 'ready' : runtime.state === 'ready' ? 'starting' : runtime.state } : runtime;
    const dead = deadEvent(active);
    setText('active-detail', active ? dead ? words.deadDetail : active.cleanup === 'failed' ? 'Service cleanup is not confirmed. Event replacement is blocked.' : active.cleanup === 'closing' ? 'Closing this event’s services. Replacement waits for confirmed cleanup.' : view?.state === 'closed' ? words.closed : view?.ready ? 'Renderer acknowledged. Launch starts at slide 1.' : window && now >= Date.parse(window.end) ? 'This game’s time is over, so nothing can play. It closes by itself.' : protectedWindow ? 'Waiting for the renderer. Playback begins only after Launch.' : 'Waiting outside the production window. SPX Graphics remains available.' : words.idle);
    const labels = { prepared: sourceMode ? 'Loaded on this PC' : 'Prepared locally', waiting: 'Waiting', starting: 'Starting', ready: 'Renderer ready', closing: 'Closing', closed: 'Closed' };
    setText('runtime-state', active ? labels[view?.state] || 'Status unavailable' : 'No active event'); $('runtime-state').dataset.ready = String(view?.ready === true);
    setText('renderer-status', active ? dead ? 'Stopped restarting' : active.cleanup !== 'open' || view?.state === 'closed' ? 'Not active' : view?.ready ? 'Acknowledged and ready' : protectedWindow ? 'Waiting for acknowledgment' : 'Waiting for production window' : 'Not started');
    setText('output-status', active ? runtime?.output === 'ndi' ? 'NDI configured' + (typeof (shown?.ndiName ?? runtime.sourceName) === 'string' ? ' · ' + (shown?.ndiName ?? runtime.sourceName) : '') : 'Output disabled' : 'No active event');
    if (shown?.state === 'faulted' && !dead && active.cleanup === 'open') {
      setText('runtime-state', shown.label + ' stopped'); $('runtime-state').dataset.ready = 'false';
      setText('active-detail', shown.label + ' has a fault and may not show anything. Check its board. The other outputs keep playing.');
      setText('renderer-status', 'Stopped');
    }
    $('output-choice').hidden = !several;
    const choices = several ? used.map(row => row.number + ' ' + row.label).join() : '';
    if ($('output-select').dataset.choices !== choices) {
      $('output-select').dataset.choices = choices;
      $('output-select').replaceChildren(...(several ? used : []).map(row => { const option = document.createElement('option'); option.value = String(row.number); option.textContent = row.label; return option; }));
    }
    if (several) $('output-select').value = String(chosenOutput);
    setText('stop', several ? 'Stop · black all outputs' : 'Stop · black output');
    const count = Number.isSafeInteger(place?.slideCount) && place.slideCount >= 1 && place.slideCount <= 64000 ? place.slideCount : null;
    setText('slide-position', Number.isSafeInteger(place?.index) && place.index >= 0 ? 'Slide ' + (place.index + 1) + (count ? ' of ' + count : '') : count ? count + (sourceMode ? ' slides loaded · not playing' : ' slides prepared · not playing') : 'No slide selected');
    setText('mode', place?.mode === 'auto' ? 'Automatic mode' : place?.mode === 'manual' ? 'Manual mode' : 'Mode unavailable');
    for (const button of actions) button.disabled = !online || busy || active?.cleanup !== 'open' || !place?.ready || (['previous', 'next'].includes(button.dataset.action) && place.index === null);
    $('auto').setAttribute('aria-pressed', String(place?.mode === 'auto')); $('manual').setAttribute('aria-pressed', String(place?.mode === 'manual'));
    // Stop has a separate request slot; normal/lifecycle work never disables it.
    $('stop').disabled = !csrf || !!accessIssue || !state || state.closed || !(active || (state.operation === 'activating' && candidate));
    $('stop').setAttribute('aria-busy', String(!!stopping));
    if (!dead) endAsk = false;
    $('dead-event').hidden = !dead;
    if (dead) {
      setText('dead-event-text', endAsk ? words.deadAsk(active.displayName) : words.dead);
      $('end-dead').hidden = endAsk; $('end-dead-confirm').hidden = !endAsk;
      $('end-dead').disabled = !online || busy; $('end-dead-yes').disabled = !online || busy; $('end-dead-no').disabled = normal === 'end-dead';
      setText('end-dead-yes', normal === 'end-dead' ? 'Ending…' : 'End this event');
    }
    setText('window-range', active ? formatWindow(active.productionWindow) : 'No active event');
    setText('window-prewarm', active && Number.isFinite(active.productionWindow?.prewarmMinutes) ? active.productionWindow.prewarmMinutes + ' minutes' : 'Not configured');
    const failure = shown ? shown.lastError || state?.lastError : runtime?.lastError || state?.lastError;
    $('runtime-error').hidden = !failure; if (failure) setText('runtime-error', explain(failure));
    if (focusAfter && focusAfter.intent === intent && !normal) {
      const target = $(focusAfter.id); if (target && (focusAfter.id !== 'candidate-heading' || candidate)) { target.focus({ preventScroll: true }); focusAfter = null; }
    }
  }
  function mutate(route, extra = {}, stop = false) {
    if (!csrf || !state) { notice('Reload this page to restore authorized controls.', 'error'); return Promise.resolve(); }
    if (stop && stopping) return stopping;
    if (!stop && (normal || stopping || connection !== 'online')) return Promise.resolve();
    if (accessIssue) return Promise.resolve();
    const myIntent = ++intent; epoch++; const payload = { ...extra, ...tuple() };
    if (!stop && (route === 'activate' || route === 'discard')) payload.candidateId = state.candidate?.candidateId;
    if (!stop) normal = route === 'command' ? extra.action : route;
    if (route === 'start') starting = extra.eventId;
    notice(stop ? 'Requesting black output…' : route === 'start' ? 'Starting the media. The current content stays until it starts.' : route === 'prepare' ? words.preparing : route === 'activate' ? 'Activating the prepared event…' : route === 'discard' ? 'Discarding the prepared event…' : route === 'end-dead' ? 'Ending the event…' : 'Sending playback command…');
    const pending = api(route, payload, true).then(value => {
      // An end answered either way closes its confirmation, even if Stop was pressed meanwhile.
      if (route === 'end-dead') { endAsk = false; if (value.ok) endedSelection = payload.expectedSelection; }
      if (myIntent !== intent) return;
      if (!value.ok) { notice(explain(value.code), 'error'); if (route === 'end-dead') focusAfter = { id: 'end-dead', intent: myIntent }; return; }
      const success = { start: 'Playback started. Launch starts at slide 1.', prepare: words.prepared, activate: 'Event activated. Launch starts at slide 1.', discard: 'Prepared event discarded.', launch: 'Launch acknowledged.', next: 'Next slide acknowledged.', previous: 'Previous slide acknowledged.', auto: 'Automatic mode acknowledged.', manual: 'Manual mode acknowledged.', reload: 'Media reload acknowledged.', 'end-dead': words.ended, stop: 'Black output acknowledged. The sender remains governed by its production window.' };
      notice(success[route === 'command' ? extra.action : route], 'success');
      if (route === 'prepare' || route === 'activate' || route === 'start' || route === 'end-dead') focusAfter = { id: route === 'prepare' ? 'candidate-heading' : 'playback-heading', intent: myIntent };
    }).catch(error => { if (route === 'end-dead') { endAsk = false; focusAfter = { id: 'end-dead', intent: myIntent }; } if (myIntent === intent) { setConnection(accessState(error.code)); notice(explain(error.code), 'error'); } })
      .finally(() => { epoch++; if (stop) stopping = null; else { normal = null; if (route === 'start') starting = null; } render(); void refreshState(); void readDiagnostics(); });
    if (stop) stopping = pending; render(); return pending;
  }
  // Source machine: the games this PC knows (Q-118, Q-085 part 4a). The
  // catalog's listed games (part 1) are paged through the source routes; each
  // shows its one state from GET source/loading (part 3), read again with the
  // status poll. Nothing on this page approves, checks or revokes: the
  // paired, signed exchange is the approval and the service loads by itself
  // (parts 2 and 3). Pages are dropped when a newer refresh started.
  const PAGE = 25, HEX = /^[a-f0-9]{64}$/, CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
  const sourceMessages = {
    SOURCE_UNAVAILABLE: 'The exchange folder could not be reached. Check that the synced folder is on this PC, then check again.',
    SOURCE_ROOT_MISMATCH: 'The exchange folder is not the one this PC was set up with. Nothing was read. Check this PC’s setup before checking again.',
    CATALOG_REVISION_STALE: 'The Scheduler’s catalog changed since this list was read. Check again to see the current games.',
    CATALOG_UNAVAILABLE: 'The Scheduler’s catalog is not available right now. Check again to read it.',
    BUSY: 'The exchange folder is being read. Try again in a moment.',
    SOURCE_SERVICE_CLOSED: 'The application is closing or has closed. Reopen it with the Windows launcher.',
    CONNECTION_LOST: 'No answer from the application. The list was not changed; check again when the connection returns.'
  };
  const sourceText = code => sourceMessages[code] || 'The Scheduler’s catalog could not be read. Check the exchange folder, then check again.';
  const src = { gen: 0, flight: null, pages: 0, seq: 0, summary: null, events: [], eventsNext: null, problem: null, overtaken: false, statusTimer: null, loading: null, loadingSeq: 0, loadingKey: undefined };
  const str = (value, max = 200) => typeof value === 'string' && value.length <= max ? value : null;
  function validSummary(v) { return !!v && HEX.test(v.revision) && !!str(v.schoolYear, 32) && Number.isSafeInteger(v.eventCount) && v.eventCount >= 0 && Number.isSafeInteger(v.catalogSequence) && v.catalogSequence >= 0; }
  function validPage(v, revision) { return !!v && v.ok === true && v.revision === revision && Array.isArray(v.events) && v.events.length <= 64 && (v.nextOffset === null || Number.isSafeInteger(v.nextOffset)); }
  function eventRow(v) { return !!v && !!str(v.eventKey, 128) && !!str(v.displayName); }
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  // One game's state from the loading route, in his words. A fixed code the
  // page does not word is shown beside a general sentence.
  const GAME = {
    READY: 'Ready', LOADING: 'Loading', WAITING: 'Waiting for the Scheduler', COULD_NOT_LOAD: 'Could not load', NO_MEDIA: 'No media assigned', FINISHED: 'Finished'
  };
  const LOADING_WHY = {
    HELD_IN_GAME: 'This game is on now. A change to its media loads after it ends, or now if Send now is pressed in the Scheduler.',
    LOAD_PAUSED: 'Waits until the game on now ends.',
    PLAYBACK_OPEN: 'Waits while playback is open on this PC.',
    // Q-133: sent now, but its own playback is open: what plays is never replaced.
    MEDIA_ON_OUTPUT: 'Sent now. The new version waits until this media’s playback on this PC is closed.'
  };
  const WAITING_WHY = {
    MEDIA_INCOMPLETE: 'The Scheduler has not finished this game’s media yet.',
    MEDIA_EMPTY: 'The Scheduler has not put anything in this game’s media yet.',
    WINDOW_NOT_DEFINED: 'The Scheduler has not set this game’s times yet.',
    EVENT_INELIGIBLE: 'The Scheduler marks this game as not playing.'
  };
  // Q-098: why a game could not load, from the route's fixed reason, in his
  // words; the code stays beside it for Diagnose. Nothing here says prepare.
  const COULD_NOT_LOAD_WHY = {
    'file-missing': 'A picture for this game is not in the exchange folder on this PC yet. Google Drive may still be copying it; this PC tries again by itself.',
    'storage-full': 'This PC’s disk is full, so this game’s media could not be saved. Free some space; this PC tries again by itself.',
    'file-changed': 'A picture changed while this PC copied it, or does not match what the Scheduler sent. Google Drive may still be copying it; this PC tries again by itself.',
    'picture-unreadable': 'A picture for this game could not be opened: the file is damaged or is not a PNG or JPEG. Replace it in the Scheduler.',
    'too-large': 'This game’s media is more than this PC loads: too many pictures, or pictures too big. Make it smaller in the Scheduler.',
    'too-slow': 'Loading this game’s media took too long. This PC tries again by itself.',
    'checks-failed': 'The Scheduler’s files for this game did not pass this PC’s checks. Publish it again from the Scheduler.',
    other: 'This PC could not load some of its media. It tries again by itself. Run Diagnose and read the code below.'
  };
  function validLoading(v) {
    return !!v && typeof v.loading === 'boolean' && (v.code === null || CODE.test(v.code)) && Array.isArray(v.games) && v.games.length <= 4096 &&
      v.games.every(g => !!g && !!str(g.eventKey, 128) && Object.hasOwn(GAME, g.state) && (g.code === null || CODE.test(g.code)) && (g.reason === undefined || g.reason === null || !!str(g.reason, 32)) && !!g.counts && ['ready', 'loading', 'waiting', 'failed', 'finished'].every(k => Number.isSafeInteger(g.counts[k]) && g.counts[k] >= 0));
  }
  function gameWords(game) {
    if (!game) return { state: 'UNKNOWN', label: 'Not checked yet', detail: 'This PC has not checked this game’s media yet.', code: null };
    const c = game.counts, label = GAME[game.state];
    if (game.state === 'READY') return { state: game.state, label, detail: c.waiting ? c.ready + ' of ' + (c.ready + c.waiting) + ' media loaded on this PC. The rest waits for the Scheduler.' : 'All its media is loaded on this PC.', code: null };
    if (game.state === 'LOADING') return { state: game.state, label, detail: LOADING_WHY[game.code] || 'Loading its media onto this PC.' + (c.ready ? ' ' + c.ready + ' of ' + (c.ready + c.loading) + ' loaded so far.' : ''), code: null };
    if (game.state === 'WAITING') return { state: game.state, label, detail: WAITING_WHY[game.code] || 'Its media waits for the Scheduler.', code: WAITING_WHY[game.code] ? null : game.code };
    if (game.state === 'COULD_NOT_LOAD') return { state: game.state, label, detail: Object.hasOwn(COULD_NOT_LOAD_WHY, game.reason ?? '') ? COULD_NOT_LOAD_WHY[game.reason] : COULD_NOT_LOAD_WHY.other, code: game.code };
    return { state: game.state, label, detail: '', code: null };
  }
  function eventMeta(row) { return [str(row.eventDate, 32), str(row.eventType), str(row.venue)].filter(Boolean).join(' · '); }
  function gameItem(row) {
    const games = src.loading ? src.loading.games : [], words = gameWords(games.find(g => g.eventKey === row.eventKey) || null);
    const item = document.createElement('li'), title = document.createElement('span'), meta = document.createElement('span'), state = document.createElement('span');
    item.className = 'game'; item.dataset.eventKey = row.eventKey; item.dataset.state = words.state;
    title.className = 'choice-name'; title.textContent = row.displayName;
    meta.className = 'choice-meta'; meta.textContent = eventMeta(row);
    state.className = 'game-state'; state.textContent = words.label;
    item.append(title, meta, state);
    if (words.detail) { const detail = document.createElement('span'); detail.className = 'game-detail'; detail.textContent = words.detail; item.append(detail); }
    if (words.code) { const code = document.createElement('span'); code.className = 'diag-code'; code.textContent = words.code; item.append(code); }
    for (const media of readyMedia(row.eventKey)) item.append(mediaLine(media));
    return item;
  }
  // Q-126: one press per game (Q-171: all its media, each on its output). A game
  // with Ready media (the loading route's gameId) that this PC's media list holds
  // gets Start; the route prepares it from this PC's copy and activates it.
  const MEDIA_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  function readyMedia(eventKey) {
    const selections = src.loading && Array.isArray(src.loading.selections) ? src.loading.selections : [];
    const ids = new Set(selections.filter(s => s && s.eventKey === eventKey && s.state === 'READY' && typeof s.gameId === 'string' && s.gameId.length <= 64 && MEDIA_ID.test(s.gameId)).map(s => s.gameId));
    return events.filter(row => row.status === 'available' && ids.has(row.eventId));
  }
  // With no games to show (the exchange folder gone, a catalog not read), the
  // media this PC accepted can still start from its own copy (a cached start,
  // 5b-3): one Start each. The service decides whether it may.
  function mediaLine(media) {
    const line = document.createElement('div'), name = document.createElement('span'), start = document.createElement('button');
    line.className = 'game-media'; name.className = 'media-name'; name.textContent = media.displayName;
    start.type = 'button'; start.className = 'primary'; start.dataset.mediaId = media.eventId; start.textContent = 'Start';
    start.setAttribute('aria-label', 'Start ' + media.displayName);
    line.append(name, start); return line;
  }
  let shownOffline = '';
  function rebuildOffline() {
    const show = !src.summary && !!src.problem ? events.filter(row => row.status === 'available' && typeof row.eventId === 'string') : [];
    $('source-offline').hidden = !show.length;
    const items = show.map(media => { const item = document.createElement('li'); item.className = 'game'; item.append(mediaLine(media)); return item; });
    const key = items.map(item => item.outerHTML).join('');
    if (key !== shownOffline) { shownOffline = key; $('source-offline-media').replaceChildren(...items); }
  }
  function renderStarts() {
    for (const button of $('source-section').querySelectorAll('button[data-media-id]')) {
      const mine = starting === button.dataset.mediaId;
      button.disabled = startBlocked; button.setAttribute('aria-busy', String(mine));
      if (button.textContent !== (mine ? 'Starting…' : 'Start')) button.textContent = mine ? 'Starting…' : 'Start';
    }
  }
  function empty(text) { const item = document.createElement('li'); item.className = 'support'; item.textContent = text; return item; }
  // Rebuilt only when what it shows changed, so a screen reader is not sent the list every few seconds.
  let shownGames = '';
  function rebuildSourceEvents() {
    const items = src.events.length ? src.events.map(gameItem) : [empty('The Scheduler lists no games for this PC.')];
    const key = items.map(item => item.outerHTML).join('');
    if (key !== shownGames) { shownGames = key; $('source-events').replaceChildren(...items); renderStarts(); }
  }
  let shownAside = '';
  function setAsideLines() {
    const rows = src.summary && Array.isArray(src.summary.setAsideEvents) ? src.summary.setAsideEvents.slice(0, 64) : [];
    return rows.filter(row => row && (row.displayName === null || str(row.displayName))).map(row => (row.displayName === null ? 'One event' : row.displayName) + ' can’t be shown: the Scheduler sent it in a form this PC can’t read. The rest is fine.');
  }
  function rebuildSetAside() {
    const lines = setAsideLines(), key = JSON.stringify(lines);
    $('source-set-aside').hidden = !lines.length;
    if (key === shownAside) return;
    shownAside = key;
    $('source-set-aside-list').replaceChildren(...lines.map(line => { const item = document.createElement('li'); item.textContent = line; return item; }));
  }
  function clearCatalog(problem) { src.gen++; src.summary = null; src.events = []; src.eventsNext = null; src.problem = problem; rebuildSourceEvents(); }
  function renderSource() {
    const reading = !!src.flight, blocked = !csrf || !!accessIssue;
    $('source-refresh').disabled = reading || blocked; $('source-refresh').setAttribute('aria-busy', String(reading));
    $('source-refresh').textContent = reading ? 'Checking…' : 'Check for new media';
    setText('source-summary', reading ? 'Reading the Scheduler’s catalog…' : src.summary ? 'School year ' + src.summary.schoolYear + ' · ' + plural(src.summary.eventCount, 'game', 'games') + ' · catalog ' + src.summary.catalogSequence : src.problem ? 'No games are shown.' : 'Not read yet.');
    $('source-problem').hidden = !src.problem; if (src.problem) setText('source-problem-text', sourceText(src.problem));
    $('source-problem-refresh').hidden = !src.problem || reading || blocked || src.problem === 'SOURCE_SERVICE_CLOSED';
    $('source-events-block').hidden = !src.summary; rebuildSetAside();
    $('source-more-events').hidden = src.eventsNext === null; $('source-more-events').disabled = src.pages > 0 || reading;
    rebuildOffline(); renderStarts();
  }
  function pageProblem(code) { if (code === 'BUSY') src.problem = code; else clearCatalog(code); }
  // The list keeps only its newest request: an answer for an older request or
  // an older refresh is dropped. "Show more" waits for idle.
  function sourcePage(offset) {
    if (!src.summary || (offset > 0 && src.pages > 0)) return Promise.resolve();
    const gen = src.gen, revision = src.summary.revision, seq = ++src.seq;
    src.pages++;
    const flight = api('source/events', { revision, offset, limit: PAGE }).then(value => {
      if (gen !== src.gen || seq !== src.seq) return;
      if (!value.ok) { pageProblem(value.code); return; }
      if (!validPage(value, revision)) { pageProblem('CATALOG_UNAVAILABLE'); return; }
      const rows = value.events.filter(eventRow);
      if (src.problem === 'BUSY') src.problem = null;
      src.events = offset ? src.events.concat(rows) : rows; src.eventsNext = value.nextOffset; rebuildSourceEvents();
    }).catch(error => { if (accessCodes.has(error.code)) setConnection(accessState(error.code)); else if (gen === src.gen && seq === src.seq) src.problem = 'CONNECTION_LOST'; })
      .finally(() => { src.pages--; render(); });
    render(); return flight;
  }
  function adopt(summary) {
    src.overtaken = false;
    if (src.summary && src.summary.revision === summary.revision) { src.summary = summary; src.problem = null; return Promise.resolve(); }
    clearCatalog(null); src.summary = summary; return sourcePage(0);
  }
  function refreshSource() {
    if (src.flight || !csrf || accessIssue) return src.flight || Promise.resolve();
    src.gen++; const gen = src.gen; src.overtaken = false;
    src.flight = api('source/refresh', {}).then(value => {
      if (gen !== src.gen) return null;
      if (value.ok && validSummary(value.catalog)) return value.catalog;
      // A newer refresh (another tab) overtook this one; its catalog is
      // adopted by status, now or when the poll sees it read (Q-006).
      if (value.code === 'CATALOG_REFRESH_SUPERSEDED') { src.overtaken = true; return 'status'; }
      clearCatalog(value.ok ? 'CATALOG_UNAVAILABLE' : value.code); return null;
    }).catch(error => { if (accessCodes.has(error.code)) setConnection(accessState(error.code)); else clearCatalog('CONNECTION_LOST'); return null; })
      .finally(() => { src.flight = null; render(); });
    render();
    return src.flight.then(next => next === 'status' ? sourceStatus(true) : next ? adopt(next) : undefined);
  }
  // Each game's state; an answer that cannot be read leaves every game "Not checked yet".
  // Only the newest read lands. When a game's state or counts change, media
  // loaded or left this PC, so the media list is read again by itself (a game
  // that shows Ready offers its media without "Refresh list").
  function readLoading() {
    const seq = ++src.loadingSeq;
    const land = loading => {
      if (seq !== src.loadingSeq) return;
      src.loading = loading;
      const key = loading ? JSON.stringify(loading.games.map(g => [g.eventKey, g.state, g.code, g.counts.ready, g.counts.loading, g.counts.waiting, g.counts.failed, g.counts.finished])) : null;
      const changed = src.loadingKey !== undefined && key !== src.loadingKey;
      src.loadingKey = key; rebuildSourceEvents();
      if (changed && loading) void refreshCatalog();
    };
    return api('source/loading').then(value => { land(value.ok && validLoading(value.loading) ? value.loading : null); })
      .catch(error => { land(null); if (accessCodes.has(error.code)) setConnection(accessState(error.code)); });
  }
  // Status is the connection check on a source machine. A catalog read in
  // another tab with a different revision makes this list stale.
  function sourceStatus(adoptAvailable = false) {
    clearTimeout(src.statusTimer);
    return api('source/status').then(value => {
      if (!value.ok || !value.status || !value.catalog) throw Error();
      setConnection('online');
      const live = value.catalog.available === true && validSummary(value.catalog.catalog) ? value.catalog.catalog : null;
      void readLoading();
      if (src.flight || src.pages > 0) return;
      if (live && (adoptAvailable || src.overtaken || !src.summary && !src.problem)) return adopt(live);
      if (src.summary && live && live.revision !== src.summary.revision) { clearCatalog('CATALOG_REVISION_STALE'); render(); }
      if (adoptAvailable && !live && !src.problem) { clearCatalog(value.status.catalog?.code === 'CATALOG_NOT_READ' ? null : 'CATALOG_UNAVAILABLE'); render(); }
    }).catch(error => setConnection(accessState(error.code)))
      .finally(() => { if (!accessIssue) src.statusTimer = setTimeout(() => void sourceStatus(), connection === 'offline' ? 2500 : 3000); });
  }
  if (sourceMode) {
    const renderLocal = render;
    render = () => { renderLocal(); renderSource(); };
    $('source-refresh').addEventListener('click', () => { void refreshSource(); });
    $('source-problem-refresh').addEventListener('click', () => { void refreshSource(); });
    $('source-more-events').addEventListener('click', () => { void sourcePage(src.eventsNext); });
    $('source-section').addEventListener('click', event => {
      const button = event.target.closest('button[data-media-id]');
      if (button && !button.disabled) void mutate('start', { eventId: button.dataset.mediaId });
    });
  }
  // Q-056: pairing with the scheduler's reports. The page sees only whether this PC is
  // paired and the key number; the code is typed once, sent once and cleared.
  const pairing = { setUp: null, paired: false, keyId: null, problem: null, busy: false, message: null, tone: '' };
  let pairTimer = null;
  // Q-061: a paired PC that cannot write its reports says so, with the reason and the first thing to do.
  const REPORT_PROBLEMS = {
    REPORT_INSTALLATION_INVALID: 'the reports folder in the machine file is not named by this PC’s installation id. Set source.reports’s folder to the folder the scheduler’s Add the stadium PC… made for this PC, then restart the application.',
    REPORT_FOLDER_UNAVAILABLE: 'the reports folder cannot be reached. Check that Google Drive for desktop is running and signed in on this PC, and that source.reports’s folder in the machine file names the folder the scheduler made.',
    REPORT_STORAGE_FULL: 'this PC’s disk is full. Free some space; the next report is written by itself.',
    REPORT_STATE_IO_FAILED: 'this PC cannot save its report state. Check that source.reports’s stateDirectory exists and this Windows account can write to it.',
    REPORT_WRITER_CLOSED: 'the application is closing. Reopen it with the Windows launcher.',
    REPORT_WRITE_FAILED: 'the last report could not be copied into the reports folder. Check that Google Drive for desktop is running and signed in on this PC, then run Diagnose-PiRaiders.cmd.'
  };
  function problemWords(code) { return REPORT_PROBLEMS[code] || 'the last report was not written (' + code + '). Check application diagnostics.'; }
  const PAIR_WORDS = {
    REPORT_PAIRING_CODE_INVALID: 'That key number or code was not accepted. In the Scheduler, find this PC in the playback systems list and use the code and key number its Pair… window showed (or press Pair again…).',
    INVALID_REQUEST: 'That key number or code was not accepted. In the Scheduler, find this PC in the playback systems list and use the code and key number its Pair… window showed (or press Pair again…).',
    REPORT_NOT_SET_UP: 'Reports are not set up on this PC, so there is nothing to pair.',
    REPORT_WRITER_CLOSED: 'The application is closing. Reopen it with the Windows launcher, then pair again.'
  };
  function validPairing(value) { return value && typeof value === 'object' && typeof value.setUp === 'boolean' && typeof value.paired === 'boolean' && (value.keyId === null || typeof value.keyId === 'string' && /^k[0-9]{1,4}$/.test(value.keyId)) && (value.problem === null || typeof value.problem === 'string' && /^REPORT_[A-Z0-9_]{1,40}$/.test(value.problem)); }
  function renderPairing() {
    const status = pairing.setUp === null ? 'Reading whether this PC is paired…'
      : !pairing.setUp ? 'Reports are not set up on this PC. The machine file’s source.reports names the folder and where the key is kept.'
        : pairing.paired ? (pairing.problem ? 'Paired with key ' + pairing.keyId + ', but this PC cannot write reports: ' + problemWords(pairing.problem) : 'Paired with key ' + pairing.keyId + '. This PC writes its reports for the scheduler.') : 'Not paired. This PC writes no reports until it is paired.';
    setText('reports-status', status);
    $('reports-status').dataset.tone = pairing.problem ? 'attention' : '';
    // Q-063: on a remote computer the page has no form, only "Pair on the stadium PC itself."
    if (!pairHere) { $('reports-remote').hidden = pairing.setUp !== true; return; }
    $('reports-pair').hidden = pairing.setUp !== true;
    setText('reports-legend', pairing.paired ? 'Pair again with a new code' : 'Pair this PC with the scheduler');
    setText('reports-submit', pairing.busy ? 'Pairing…' : pairing.paired ? 'Pair again' : 'Pair this PC');
    $('reports-submit').disabled = pairing.busy;
    if (pairing.busy) $('reports-submit').setAttribute('aria-busy', 'true'); else $('reports-submit').removeAttribute('aria-busy');
    $('reports-message').hidden = !pairing.message;
    setText('reports-message', pairing.message || '');
    $('reports-message').dataset.tone = pairing.tone;
  }
  function adoptPairing(value) { pairing.setUp = value.setUp; pairing.paired = value.paired; pairing.keyId = value.paired ? value.keyId : null; pairing.problem = value.paired ? value.problem : null; }
  // Read again every few seconds, like diagnostics: a report that fails after pairing shows here.
  function readPairing() {
    clearTimeout(pairTimer);
    if (accessIssue) return Promise.resolve();
    return api('source/reports').then(value => { if (value.ok && validPairing(value.reports) && !pairing.busy) adoptPairing(value.reports); })
      .catch(error => { if (accessCodes.has(error.code)) setConnection(accessState(error.code)); })
      .finally(() => { renderPairing(); clearTimeout(pairTimer); if (!accessIssue) pairTimer = setTimeout(readPairing, 5000); });
  }
  function pairPc() {
    if (pairing.busy) return Promise.resolve();
    // Q-062: a pasted code may carry tabs or line breaks; the route refuses control characters, so send none.
    const keyId = $('reports-key').value.trim().toLowerCase(), code = $('reports-code').value.replace(/\s+/g, '');
    $('reports-key').removeAttribute('aria-invalid'); $('reports-code').removeAttribute('aria-invalid');
    if (!/^k[0-9]{1,4}$/.test(keyId)) { pairing.message = 'Type the key number the scheduler shows, like k1.'; pairing.tone = 'warning'; $('reports-key').setAttribute('aria-invalid', 'true'); renderPairing(); $('reports-key').focus(); return Promise.resolve(); }
    if (!code || code.length > 256) { pairing.message = 'Type the 52-character pairing code the scheduler shows.'; pairing.tone = 'warning'; $('reports-code').setAttribute('aria-invalid', 'true'); renderPairing(); $('reports-code').focus(); return Promise.resolve(); }
    pairing.busy = true; pairing.message = null; renderPairing();
    return api('source/reports/pair', { keyId, code }, true).then(value => {
      if (value.ok && validPairing(value.reports) && value.reports.paired) {
        adoptPairing(value.reports); $('reports-key').value = ''; $('reports-code').value = '';
        pairing.message = 'Paired with key ' + value.reports.keyId + '. The code was kept on this PC and is not shown again.'; pairing.tone = 'success';
        return;
      }
      pairing.message = PAIR_WORDS[value.code] || 'The pairing was not saved. Nothing changed; try again, and check application diagnostics if it fails again.'; pairing.tone = 'warning';
    }).catch(error => {
      if (accessCodes.has(error.code)) setConnection(accessState(error.code));
      pairing.message = 'No answer was confirmed. Check whether this PC shows as paired before pairing again.'; pairing.tone = 'warning';
    }).finally(() => { pairing.busy = false; renderPairing(); if (pairing.tone === 'success') $('reports-status').focus({ preventScroll: true }); else void readPairing(); });
  }
  const UPDATE_WORDS = {
    UPDATE_WAIT_GAME_ON: 'A game is on. PiRaiders updates after it ends.',
    UPDATE_NONE: 'No new version is waiting. PiRaiders is up to date.',
    UPDATE_NOW_WAITING: 'Still checking the update. Press Update now again in a minute to see where it is.',
    UPDATE_WAIT_ON_OUTPUT: 'Something is on the output. Press Update now again once it ends.',
    UPDATE_WAIT_LOADING: 'Media is loading. Press Update now again once it finishes.',
    UPDATE_WAIT_COPYING: 'A media file is being copied. Press Update now again once it finishes.',
    UPDATE_WAIT_COURIER_PASS: 'The courier is copying files. Press Update now again once it finishes.',
    UPDATE_RESTARTING: 'PiRaiders is already restarting into the new version.',
    UPDATE_GOING_BACK: 'PiRaiders is going back to the version it ran before. It restarts by itself.',
    UPDATE_NOT_RUNNING: 'Updates are not running on this PC.'
  };
  const updateWords = (code, offered) => code === 'UPDATE_INSTALLING' ? 'Updating to ' + (offered || 'the new version') + '. PiRaiders restarts by itself when it is ready.'
    : UPDATE_WORDS[code] || 'No update now (' + code + ').';
  const upd = { busy: false, ask: false, message: '', tone: '' };
  function renderUpdate() {
    if (!$('update-section')) return;
    $('update-now').hidden = upd.ask; $('update-ask').hidden = !upd.ask;
    $('update-now').disabled = upd.busy || !csrf; $('update-yes').disabled = upd.busy; $('update-no').disabled = upd.busy;
    if (upd.busy) $('update-now').setAttribute('aria-busy', 'true'); else $('update-now').removeAttribute('aria-busy');
    $('update-message').hidden = !upd.message; setText('update-message', upd.message); $('update-message').dataset.tone = upd.tone;
  }
  function pressUpdate(confirmed) {
    if (upd.busy || !csrf) return Promise.resolve();
    upd.busy = true; upd.message = confirmed ? 'Updating…' : 'Checking for an update…'; upd.tone = ''; renderUpdate();
    return api('update-now', { confirmed }, true).then(value => {
      const code = value.ok ? value.update?.code : value.code;
      if (typeof code !== 'string') throw Error();
      upd.ask = value.ok && code === 'UPDATE_ASK_GAME_SOON' && !confirmed;
      upd.message = upd.ask ? '' : updateWords(code, value.update?.offered);
      upd.tone = code === 'UPDATE_INSTALLING' ? 'success' : '';
    }).catch(() => { upd.ask = false; upd.message = 'PiRaiders did not answer. Try again in a minute.'; upd.tone = ''; })
      .finally(() => { upd.busy = false; renderUpdate(); if (upd.ask) $('update-ask-text').focus({ preventScroll: true }); else if ($('update-section')) $('update-now').focus({ preventScroll: true }); });
  }
  if ($('update-section')) {
    $('update-now').addEventListener('click', () => { void pressUpdate(false); });
    $('update-yes').addEventListener('click', () => { void pressUpdate(true); });
    $('update-no').addEventListener('click', () => { upd.ask = false; upd.message = ''; renderUpdate(); $('update-now').focus(); });
    renderUpdate();
  }
  const pairHere = sourceMode && !!$('reports-pair');
  if (sourceMode) {
    if (pairHere) $('reports-pair').addEventListener('submit', event => { event.preventDefault(); void pairPc(); });
    renderPairing();
  }
  if (!sourceMode) {
    $('event-select').addEventListener('change', event => { selected = event.target.value; render(); });
    $('prepare').addEventListener('click', () => { void mutate('prepare', { eventId: selected }); });
    $('activate').addEventListener('click', () => { void mutate('activate'); });
    $('discard').addEventListener('click', () => { void mutate('discard'); });
    $('refresh-events').addEventListener('click', () => { void refreshCatalog(); });
  }
  for (const button of actions) button.addEventListener('click', () => {
    const several = usedOutputs(state?.active).length > 1;
    void mutate('command', { action: button.dataset.action, ...(several && chosenOutput !== null ? { output: chosenOutput } : {}) });
  });
  $('output-select').addEventListener('change', event => { chosenOutput = Number(event.target.value); render(); });
  $('stop').addEventListener('click', () => { void mutate('command', { action: 'stop' }, true); });
  $('end-dead').addEventListener('click', () => { endAsk = true; render(); $('dead-event-text').focus({ preventScroll: true }); });
  $('end-dead-no').addEventListener('click', () => { endAsk = false; render(); $('end-dead').focus(); });
  // The answer moves focus (render's focusAfter): Playback after an end, back to this button after a refusal.
  $('end-dead-yes').addEventListener('click', () => { void mutate('end-dead'); });
  $('reload-page').addEventListener('click', () => location.reload());
  $('diagnostics-refresh').addEventListener('click', () => { void readDiagnostics(); });
  $('retry').addEventListener('click', () => { setConnection('loading'); if (sourceMode) { void sourceStatus(); void readPairing(); } void refreshState(); void refreshCatalog(); void readDiagnostics(); });
  if (!csrf) { setConnection('auth'); notice('Reload this page to restore authorized controls.', 'error'); }
  else {
    if (sourceMode) void readPairing();
    if (sourceMode) void sourceStatus().then(() => { if (!src.summary && !src.problem && !src.flight && connection === 'online') return refreshSource(); });
    void refreshState(); void refreshCatalog(); void readDiagnostics();
  }
})();
