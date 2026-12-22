'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const sourceMode = document.body.dataset.mode === 'source';
  const W = window.PiRaidersWords, { csrf, accessCodes, accessState, api, setText } = window.PiRaidersPage;
  // The icon's Diagnose opens Game Day at this address; Health is its own page now.
  if (location.hash === '#diagnostics-section') { location.replace('/game-day/health'); return; }
  const actions = [...document.querySelectorAll('[data-action]')];
  const messages = sourceMode ? { ...W.COMMAND, ...W.COMMAND_SOURCE } : W.COMMAND;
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
  function notice(text, tone = '') { setText('notice', text); $('notice').dataset.tone = tone; }
  const explain = code => W.say(messages, code);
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
    setText('active-detail', active ? dead ? words.deadDetail : active.cleanup === 'failed' ? 'Service cleanup is not confirmed. Event replacement is blocked.' : active.cleanup === 'closing' ? 'Closing this event’s services. Replacement waits for confirmed cleanup.' : view?.state === 'closed' ? words.closed : view?.ready ? 'Renderer acknowledged. Launch starts at slide 1.' : window && now >= Date.parse(window.end) ? 'This game’s time is over, so nothing can play. It closes by itself.' : protectedWindow ? 'Waiting for the renderer. Playback begins only after Launch.' : 'Waiting for the game’s window to open.' : words.idle);
    const labels = { prepared: sourceMode ? 'Loaded on this PC' : 'Prepared locally', waiting: 'Waiting', starting: 'Starting', ready: 'Renderer ready', closing: 'Closing', closed: 'Closed' };
    setText('runtime-state', active ? labels[view?.state] || 'Status unavailable' : 'No active event'); $('runtime-state').dataset.ready = String(view?.ready === true);
    setText('renderer-status', active ? dead ? 'Stopped restarting' : active.cleanup !== 'open' || view?.state === 'closed' ? 'Not active' : view?.ready ? 'Acknowledged and ready' : protectedWindow ? 'Waiting for acknowledgment' : 'Waiting for production window' : 'Not started');
    setText('output-status', active ? runtime?.output === 'ndi' ? 'NDI configured' + (typeof (shown?.ndiName ?? runtime.sourceName) === 'string' ? ' · ' + (shown?.ndiName ?? runtime.sourceName) : '') : 'Output disabled' : 'No active event');
    if (shown?.state === 'faulted' && !dead && active.cleanup === 'open') {
      setText('runtime-state', shown.label + ' stopped'); $('runtime-state').dataset.ready = 'false';
      setText('active-detail', shown.label + ' has a fault and may show anything. Look at its board. The other outputs keep playing.');
      setText('renderer-status', 'Stopped');
    }
    $('output-choice').hidden = !several;
    const choices = several ? used.map(row => row.number + ' ' + row.label).join() : '';
    if ($('output-select').dataset.choices !== choices) {
      $('output-select').dataset.choices = choices;
      $('output-select').replaceChildren(...(several ? used : []).map(row => { const option = document.createElement('option'); option.value = String(row.number); option.textContent = row.label; return option; }));
    }
    if (several) $('output-select').value = String(chosenOutput);
    const count = Number.isSafeInteger(place?.slideCount) && place.slideCount >= 1 && place.slideCount <= 64000 ? place.slideCount : null;
    setText('slide-position', Number.isSafeInteger(place?.index) && place.index >= 0 ? 'Slide ' + (place.index + 1) + (count ? ' of ' + count : '') : count ? count + (sourceMode ? ' slides loaded · not playing' : ' slides prepared · not playing') : 'No slide selected');
    setText('mode', place?.mode === 'auto' ? 'Automatic mode' : place?.mode === 'manual' ? 'Manual mode' : 'Mode unavailable');
    for (const button of actions) button.disabled = !online || busy || active?.cleanup !== 'open' || !place?.ready || (['previous', 'next'].includes(button.dataset.action) && place.index === null);
    $('auto').setAttribute('aria-pressed', String(place?.mode === 'auto')); $('manual').setAttribute('aria-pressed', String(place?.mode === 'manual'));
    // Stop has a separate request slot; normal/lifecycle work never disables it.
    $('stop').disabled = !csrf || !!accessIssue || !state || state.closed;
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
  // A Stop overtakes a game that started between two reads of the state: it reads again and stops that one.
  async function sendStop(payload) {
    let now = state;
    for (let tries = 1; ; tries++) {
      const value = await api('command', { ...payload, expectedEventId: now.expectedEventId, expectedSelection: now.expectedSelection }, true);
      const quiet = !now.active && now.operation !== 'activating' && now.state !== 'faulted' && now.physicalBarrier !== true && (!now.candidate || now.candidate.cleanup === 'open');
      if (value.code !== 'STALE_SELECTION' || tries >= 3) return { ...value, quiet };
      const fresh = await api('state'); if (!fresh.ok || !fresh.state) return value;
      now = fresh.state;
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
    const pending = (stop ? sendStop(payload) : api(route, payload, true)).then(value => {
      // An end answered either way closes its confirmation, even if Stop was pressed meanwhile.
      if (route === 'end-dead') { endAsk = false; if (value.ok) endedSelection = payload.expectedSelection; }
      if (myIntent !== intent) return;
      if (stop && value.code === 'NOT_READY') {
        if (!value.quiet) { notice('Stop was not confirmed. Press Stop again, and look at each board.', 'error'); return; }
        notice('Nothing is playing. Every output is already black.', 'success'); return; }
      if (!value.ok) { notice(explain(value.code), 'error'); if (route === 'end-dead') focusAfter = { id: 'end-dead', intent: myIntent }; return; }
      const success = { start: 'Playback started. Launch starts at slide 1.', prepare: words.prepared, activate: 'Event activated. Launch starts at slide 1.', discard: 'Prepared event discarded.', launch: 'Launch acknowledged.', next: 'Next slide acknowledged.', previous: 'Previous slide acknowledged.', auto: 'Automatic mode acknowledged.', manual: 'Manual mode acknowledged.', reload: 'Media reload acknowledged.', 'end-dead': words.ended, stop: 'Black output acknowledged. The sender remains governed by its production window.' };
      notice(success[route === 'command' ? extra.action : route], 'success');
      if (route === 'prepare' || route === 'activate' || route === 'start' || route === 'end-dead') focusAfter = { id: route === 'prepare' ? 'candidate-heading' : 'playback-heading', intent: myIntent };
    }).catch(error => { if (route === 'end-dead') { endAsk = false; focusAfter = { id: 'end-dead', intent: myIntent }; } if (myIntent === intent) { setConnection(accessState(error.code)); notice(explain(error.code), 'error'); } })
      .finally(() => { epoch++; if (stop) stopping = null; else { normal = null; if (route === 'start') starting = null; } render(); void refreshState(); document.dispatchEvent(new Event('piraiders-changed')); });
    if (stop) stopping = pending; render(); return pending;
  }
  // Source machine: the games this PC knows (Q-118, Q-085 part 4a). The
  // catalog's listed games (part 1) are paged through the source routes; each
  // shows its one state from GET source/loading (part 3), read again with the
  // status poll. Nothing on this page approves, checks or revokes: the
  // paired, signed exchange is the approval and the service loads by itself
  // (parts 2 and 3). Pages are dropped when a newer refresh started.
  const PAGE = 25, HEX = /^[a-f0-9]{64}$/, CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
  const sourceText = code => W.say(W.SOURCE, code, W.SOURCE_GENERAL);
  const src = { gen: 0, flight: null, pages: 0, seq: 0, summary: null, events: [], eventsNext: null, problem: null, overtaken: false, statusTimer: null, loading: null, loadingSeq: 0, loadingKey: undefined };
  const str = (value, max = 200) => typeof value === 'string' && value.length <= max ? value : null;
  function validSummary(v) { return !!v && HEX.test(v.revision) && !!str(v.schoolYear, 32) && Number.isSafeInteger(v.eventCount) && v.eventCount >= 0 && Number.isSafeInteger(v.catalogSequence) && v.catalogSequence >= 0; }
  function validPage(v, revision) { return !!v && v.ok === true && v.revision === revision && Array.isArray(v.events) && v.events.length <= 64 && (v.nextOffset === null || Number.isSafeInteger(v.nextOffset)); }
  function eventRow(v) { return !!v && !!str(v.eventKey, 128) && !!str(v.displayName); }
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  function validLoading(v) {
    return !!v && typeof v.loading === 'boolean' && (v.code === null || CODE.test(v.code)) && Array.isArray(v.games) && v.games.length <= 4096 &&
      v.games.every(g => !!g && !!str(g.eventKey, 128) && Object.hasOwn(W.GAME, g.state) && (g.code === null || CODE.test(g.code)) && (g.reason === undefined || g.reason === null || !!str(g.reason, 32)) && !!g.counts && ['ready', 'loading', 'waiting', 'failed', 'finished'].every(k => Number.isSafeInteger(g.counts[k]) && g.counts[k] >= 0));
  }
  function eventMeta(row) { return [str(row.eventDate, 32), str(row.eventType), str(row.venue)].filter(Boolean).join(' · '); }
  function gameItem(row) {
    const games = src.loading ? src.loading.games : [], words = W.game(games.find(g => g.eventKey === row.eventKey) || null);
    const item = document.createElement('li'), title = document.createElement('span'), meta = document.createElement('span'), state = document.createElement('span');
    item.className = 'game'; item.dataset.eventKey = row.eventKey; item.dataset.state = words.state;
    title.className = 'choice-name'; title.textContent = row.displayName;
    meta.className = 'choice-meta'; meta.textContent = eventMeta(row);
    state.className = 'game-state'; state.textContent = words.label;
    item.append(title, meta, state);
    if (words.detail) { const detail = document.createElement('span'); detail.className = 'game-detail'; detail.textContent = words.detail; item.append(detail); }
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
    setText('source-summary', reading ? 'Reading the Scheduler’s catalog…' : src.summary ? 'School year ' + src.summary.schoolYear + ' · ' + plural(src.summary.eventCount, 'game', 'games') + '' : src.problem ? 'No games are shown.' : 'Not read yet.');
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
  $('retry').addEventListener('click', () => { setConnection('loading'); if (sourceMode) void sourceStatus(); void refreshState(); void refreshCatalog(); });
  if (!csrf) { setConnection('auth'); notice('Reload this page to restore authorized controls.', 'error'); }
  else {
    if (sourceMode) void sourceStatus().then(() => { if (!src.summary && !src.problem && !src.flight && connection === 'online') return refreshSource(); });
    void refreshState(); void refreshCatalog();
  }
})();
