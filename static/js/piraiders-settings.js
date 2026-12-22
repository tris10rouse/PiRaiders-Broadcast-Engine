'use strict';
// Settings: one section at a time, chosen by the address (#ndi-outputs), so a
// link or the Back button opens the same one.
(() => {
  const W = window.PiRaidersWords, P = window.PiRaidersPage, { setText, csrf, sourceMode } = P;
  const $ = id => document.getElementById(id);
  const has = (table, key) => typeof key === 'string' && Object.hasOwn(table, key);
  const str = (value, max = 240) => typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;

  const links = [...document.querySelectorAll('.settings-nav a')], sections = links.map(link => $(link.hash.slice(1)));
  function choose(focus) {
    const wanted = sections.find(section => '#' + section.id === location.hash) || sections[0];
    sections.forEach((section, index) => {
      section.hidden = section !== wanted;
      if (section === wanted) links[index].setAttribute('aria-current', 'true'); else links[index].removeAttribute('aria-current');
    });
    if (focus) wanted.querySelector('h2').focus({ preventScroll: true });
  }
  window.addEventListener('hashchange', () => choose(true));
  choose(false);

  // NDI outputs: how they turn on, and starting tonight's game by hand.
  const output = { busy: false, mode: null, code: null, message: '', tone: '' };
  function renderOutput(known) {
    $('output-mode').disabled = !known || output.busy;
    for (const radio of document.querySelectorAll('input[name="output-mode"]')) radio.checked = radio.value === output.mode;
    setText('output-mode-state', !known ? 'This could not be read. PiRaiders tries again by itself.' : has(W.OUTPUT_MODE, output.code) ? W.OUTPUT_MODE[output.code] : W.say(W.COMMAND, output.code, 'NDI output could not be turned on. It tries again by itself.'));
  }
  const readOutput = P.every(5000, async () => {
    const value = await P.read('outputs').catch(() => null);
    if (output.busy) return;
    if (value?.ok && value.outputs) { output.mode = value.outputs.mode; output.code = value.outputs.code; renderOutput(true); } else renderOutput(false);
  });
  $('output-mode').addEventListener('change', async event => {
    const mode = event.target.value; output.busy = true; output.mode = mode; $('output-mode').disabled = true;
    const value = await P.read('output-mode', { mode }, true).catch(error => ({ ok: false, code: error.code }));
    output.busy = false; $('output-mode').disabled = false; event.target.focus();
    if (!value.ok) { await readOutput(); setText('output-mode-state', W.say(W.COMMAND, value.code)); } else void readOutput();
  });

  const now = { state: null, games: [], starting: null, shown: '', copy: false, later: false };
  // Today's games with media on this PC, else the next day's that has one. Without the Scheduler's list,
  // what this PC can start from its own copy; a PC with its own events offers each of those.
  async function tonight() {
    const list = await P.read('events').catch(() => null);
    const ready = list?.ok && Array.isArray(list.events) ? list.events.filter(row => row && row.status === 'available' && str(row.eventId, 64) && str(row.displayName, 400)) : [];
    const all = ready.map(row => ({ id: row.eventId, name: row.displayName }));
    now.copy = false; now.later = false;
    if (!sourceMode) return all;
    const [loading, status] = await Promise.all([P.read('source/loading').catch(() => null), P.read('source/status').catch(() => null)]);
    const revision = status?.catalog?.catalog?.revision, selections = loading?.loading?.selections;
    if (typeof revision !== 'string' || !Array.isArray(selections)) { now.copy = !!status?.ok && !revision; return now.copy ? all : []; }
    const d = new Date(), today = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const found = []; let offset = 0;
    for (let page = 0; page < 32 && offset !== null; page++) {
      const value = await P.read('source/events', { revision, offset, limit: 64 }).catch(() => null);
      if (!value?.ok || !Array.isArray(value.events)) return [];
      found.push(...value.events.filter(row => row && typeof row.eventDate === 'string' && row.eventDate >= today)); offset = Number.isSafeInteger(value.nextOffset) ? value.nextOffset : null;
    }
    const games = found.flatMap(row => {
      const game = selections.find(item => item && item.eventKey === row.eventKey && item.state === 'READY' && ready.some(media => media.eventId === item.gameId));
      return game && str(row.displayName) ? [{ id: game.gameId, name: row.displayName, date: row.eventDate }] : [];
    });
    const first = games.map(row => row.date).sort()[0]; now.later = games.length > 0 && first !== today;
    return games.filter(row => row.date === first).map(row => ({ id: row.id, name: row.name + (now.later ? ' · ' + new Date(row.date + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) : '') }));
  }
  function renderStart() {
    const state = now.state, busy = !!now.starting || !!state?.operation || !!state?.preparing, runtime = state?.active?.runtime, on = runtime?.windowAllowed === true || Array.isArray(runtime?.outputs) && runtime.outputs.some(row => row?.windowOpen === true);
    setText('start-note', !state ? 'This could not be read. PiRaiders tries again by itself.' : on ? 'NDI output is on for ' + state.active.displayName + '. Play its media on Game Day.'
      : now.games.length && now.copy ? 'The Scheduler’s list can’t be read now. These start from this PC’s own copy.' : now.games.length && now.later ? 'No game today has its media on this PC. This is the next one that does.' : now.games.length ? 'NDI output opens in the game’s window. Pressing earlier gets the game ready.' : sourceMode ? 'No coming game has its media on this PC yet.' : 'No event is set up on this PC yet.');
    const key = JSON.stringify([now.games, busy, on, !!state, now.starting]);
    if (key === now.shown) return;
    const focused = document.activeElement?.dataset?.startId; now.shown = key;
    $('start-games').replaceChildren(...(on || !state ? [] : now.games).map(game => {
      const item = document.createElement('li'), name = document.createElement('span'), button = document.createElement('button');
      name.textContent = game.name; button.type = 'button'; button.className = 'primary'; button.dataset.startId = game.id; button.disabled = busy || !csrf;
      button.textContent = now.starting === game.id ? 'Starting…' : 'Start NDI output now'; button.setAttribute('aria-label', 'Start NDI output now for ' + game.name);
      item.append(name, button); return item;
    }));
    if (focused) $('start-games').querySelector('[data-start-id="' + focused + '"]')?.focus();
  }
  const readStart = P.every(5000, async () => {
    const [state, games] = await Promise.all([P.read('state').then(value => value.ok ? value.state : null, () => null), tonight().catch(() => [])]);
    now.state = state; now.games = games; renderStart();
  });
  function sayStart(text, tone) { $('start-message').hidden = !text; $('start-message').dataset.tone = tone; setText('start-message', text); }
  $('start-games').addEventListener('click', async event => {
    const button = event.target.closest('button[data-start-id]');
    if (!button || button.disabled || now.starting || !now.state) return;
    now.starting = button.dataset.startId; sayStart('Starting. This can take a minute.', ''); renderStart();
    const { expectedEventId, expectedSelection } = now.state;
    const value = await P.read('start', { eventId: now.starting, expectedEventId, expectedSelection }, true).catch(error => ({ ok: false, code: error.code }));
    now.starting = null;
    if (value.ok) sayStart('Started. Play its media on Game Day.', 'success');
    else sayStart(W.say(sourceMode ? { ...W.COMMAND, ...W.COMMAND_SOURCE } : W.COMMAND, value.code), 'warning');
    await readStart(); document.dispatchEvent(new Event('piraiders-changed'));
  });

  // This PC, its NDI names and the version: read once, as they change only with a setup or a restart.
  async function readPc() {
    const pc = await P.read('this-pc').then(value => value.ok ? value.pc : null, () => null);
    const names = Array.isArray(pc?.ndiNames) ? pc.ndiNames : null;
    [...document.querySelectorAll('#output-names dd')].forEach((cell, index) => { cell.textContent = names ? str(names[index], 80) || 'Not known' : pc ? 'NDI output is turned off on this PC.' : 'Not known'; });
    const systems = Array.isArray(pc?.playbackSystems) ? pc.playbackSystems.filter(name => str(name, 200)) : [];
    setText('pc-system', systems.length ? systems.join(', ') : !sourceMode ? 'This PC plays its own events.' : 'The Scheduler has not named this PC yet.');
    setText('pc-autostart', W.AUTOSTART[has(W.AUTOSTART, pc?.startsWithWindows) ? pc.startsWithWindows : 'unknown'].filter((_, index) => index !== 1).join('. '));
  }
  void readPc();

  function showUpdate(value) {
    const line = value && typeof value === 'object' ? str(value.line) : null, mode = line ? str(value.mode) : null, version = /^Version (\S+)/.exec(line || '');
    setText('update-line', line ? line.replace(/; see Diagnose$/, '') : value === null ? 'Updates are not running on this PC.' : 'The update state could not be read.');
    setText('update-mode', mode || ''); $('update-mode').hidden = !mode;
    setText('about-version', 'PiRaiders Broadcast Engine' + (version ? ' ' + version[1] : ''));
  }
  function showLogos(value) {
    const missing = Array.isArray(value?.missing) ? value.missing.filter(code => typeof code === 'string' && /^[A-Z0-9]{1,12}$/.test(code)) : [], count = Number.isSafeInteger(value?.missingCount) ? value.missingCount : 0;
    setText('logos-state', !value || !has(W.LOGOS, value.state) ? W.LOGOS.unknown : count && value.state === 'missing' ? (count === 1 ? 'One team in a coming game has' : count + ' teams in coming games have') + ' no logo on this PC. ' + (value.code === 'LOGO_MISSING' ? W.LOGOS.missingFile : W.LOGOS.missingFolder) : W.LOGOS[value.state]);
    $('logos-missing').hidden = !missing.length;
    $('logos-missing').replaceChildren(...missing.map(code => { const item = document.createElement('li'); item.textContent = code; return item; }));
  }
  P.every(5000, async () => {
    const value = await P.read('diagnostics').catch(() => null), read = value?.ok ? value.diagnostics : null;
    showUpdate(read ? read.update ?? null : undefined); showLogos(read?.logos);
  });
  $('reload-page').addEventListener('click', () => location.reload());

  // Q-056: pairing with the scheduler's reports. The page sees only whether this PC is
  // paired and the key number; the code is typed once, sent once and cleared.
  const pairing = { setUp: null, paired: false, keyId: null, problem: null, busy: false, message: null, tone: '', open: false };
  let pairTimer = null;
  function validPairing(value) { return value && typeof value === 'object' && typeof value.setUp === 'boolean' && typeof value.paired === 'boolean' && (value.keyId === null || typeof value.keyId === 'string' && /^k[0-9]{1,4}$/.test(value.keyId)) && (value.problem === null || typeof value.problem === 'string' && /^REPORT_[A-Z0-9_]{1,40}$/.test(value.problem)); }
  function renderPairing() {
    const status = pairing.setUp === null ? 'Reading whether this PC is paired…'
      : !pairing.setUp ? 'Reports to the Scheduler are not set up on this PC.'
        : pairing.paired ? (pairing.problem ? 'Paired with key ' + pairing.keyId + ', but this PC cannot write reports: ' + W.say(W.REPORT, pairing.problem, W.REPORT_GENERAL) : 'Paired with key ' + pairing.keyId + '. This PC writes its reports for the Scheduler.') : 'Not paired. This PC writes no reports until it is paired.';
    setText('reports-status', status);
    $('reports-status').dataset.tone = pairing.problem ? 'attention' : '';
    // Q-063: on a remote computer the page has no form, only "Pair on the stadium PC itself."
    if (!pairHere) { $('reports-remote').hidden = pairing.setUp !== true; return; }
    // A paired PC keeps the form behind Pair again…, so a typed key can’t replace a working one by accident.
    $('reports-pair').hidden = pairing.setUp !== true || pairing.paired && !pairing.open;
    $('reports-again').hidden = pairing.setUp !== true || !pairing.paired || pairing.open;
    setText('reports-legend', pairing.paired ? 'Pair again with a new code' : 'Pair this PC with the Scheduler');
    setText('reports-submit', pairing.busy ? 'Pairing…' : pairing.paired ? 'Pair again' : 'Pair this PC');
    $('reports-submit').disabled = pairing.busy;
    if (pairing.busy) $('reports-submit').setAttribute('aria-busy', 'true'); else $('reports-submit').removeAttribute('aria-busy');
    $('reports-message').hidden = !pairing.message;
    setText('reports-message', pairing.message || '');
    $('reports-message').dataset.tone = pairing.tone;
  }
  function adoptPairing(value) { pairing.setUp = value.setUp; pairing.paired = value.paired; pairing.keyId = value.paired ? value.keyId : null; pairing.problem = value.paired ? value.problem : null; }
  // Read again every few seconds: a report that fails after pairing shows here.
  function readPairing() {
    clearTimeout(pairTimer);
    if (P.blocked()) return Promise.resolve();
    return P.read('source/reports').then(value => { if (value.ok && validPairing(value.reports) && !pairing.busy) adoptPairing(value.reports); })
      .catch(() => {})
      .finally(() => { renderPairing(); clearTimeout(pairTimer); if (!P.blocked()) pairTimer = setTimeout(readPairing, 5000); });
  }
  function pairPc() {
    if (pairing.busy) return Promise.resolve();
    // Q-062: a pasted code may carry tabs or line breaks; the route refuses control characters, so send none.
    const keyId = $('reports-key').value.trim().toLowerCase(), code = $('reports-code').value.replace(/\s+/g, '');
    $('reports-key').removeAttribute('aria-invalid'); $('reports-code').removeAttribute('aria-invalid');
    if (!/^k[0-9]{1,4}$/.test(keyId)) { pairing.message = 'Type the key number the scheduler shows, like k1.'; pairing.tone = 'warning'; $('reports-key').setAttribute('aria-invalid', 'true'); renderPairing(); $('reports-key').focus(); return Promise.resolve(); }
    if (!code || code.length > 256) { pairing.message = 'Type the 52-character pairing code the scheduler shows.'; pairing.tone = 'warning'; $('reports-code').setAttribute('aria-invalid', 'true'); renderPairing(); $('reports-code').focus(); return Promise.resolve(); }
    pairing.busy = true; pairing.message = null; renderPairing();
    return P.read('source/reports/pair', { keyId, code }, true).then(value => {
      if (value.ok && validPairing(value.reports) && value.reports.paired) {
        adoptPairing(value.reports); $('reports-key').value = ''; $('reports-code').value = ''; pairing.open = false;
        pairing.message = 'Paired with key ' + value.reports.keyId + '. The code was kept on this PC and is not shown again.'; pairing.tone = 'success';
        return;
      }
      pairing.message = W.say(W.PAIR, value.code, W.PAIR.REPORT_PAIRING_FAILED); pairing.tone = 'warning';
    }).catch(() => {
      pairing.message = 'No answer was confirmed. Check whether this PC shows as paired before pairing again.'; pairing.tone = 'warning';
    }).finally(() => { pairing.busy = false; renderPairing(); if (pairing.tone === 'success') $('reports-status').focus({ preventScroll: true }); else void readPairing(); });
  }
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
    return P.read('update-now', { confirmed }, true).then(value => {
      const code = value.ok ? value.update?.code : value.code;
      if (typeof code !== 'string') throw Error();
      upd.ask = value.ok && code === 'UPDATE_ASK_GAME_SOON' && !confirmed;
      upd.message = upd.ask ? '' : W.update(code, value.update?.offered);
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
    if (pairHere) $('reports-again').addEventListener('click', () => { pairing.open = true; pairing.message = null; renderPairing(); $('reports-key').focus(); });
    if (pairHere) $('reports-pair').addEventListener('submit', event => { event.preventDefault(); void pairPc(); });
    void readPairing();
  }
})();
