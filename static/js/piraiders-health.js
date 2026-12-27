'use strict';
// Health: one plain line for each part of this PC, with a pill and what to do.
// No line speaks for another: sending is not seen, and seen is not on a board.
(() => {
  const W = window.PiRaidersWords, P = window.PiRaidersPage, { setText } = P;
  const $ = id => document.getElementById(id);
  const PAGE = 64, MAX_PAGES = 32;
  const has = (table, key) => typeof key === 'string' && Object.hasOwn(table, key);
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const clock = at => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  function line(name, [pill, tone, sentence]) {
    const item = document.querySelector('[data-line="' + name + '"]'), label = item.querySelector('.pill'), text = item.querySelector('p');
    if (label.textContent !== pill) label.textContent = pill;
    if (text.textContent !== sentence) text.textContent = sentence;
    label.dataset.tone = tone;
  }
  const NOT_READ = ['Not known', 'bad', 'PiRaiders did not answer. Check again; if this stays, use Restart on the PiRaiders icon by the clock.'];
  const last = { diagnostics: undefined, state: undefined, loading: undefined, events: [], revision: null, mode: null };

  function showLead(tray) {
    const known = !!tray && has(W.TRAY, tray.code) && tray.state === W.TRAY_OF[tray.code];
    if (known && tray.state === 'ready' && ['blocked', 'shut'].includes(firewall?.state)) {
      $('health-lead').dataset.state = 'needs-you'; setText('health-lead-state', W.TRAY_HEAD['needs-you']); setText('health-lead-text', 'Windows Firewall blocks part of PiRaiders. Look at its line below.');
      return;
    }
    $('health-lead').dataset.state = known ? tray.state : 'unknown';
    setText('health-lead-state', known ? W.TRAY_HEAD[tray.state] : 'Not known.');
    setText('health-lead-text', known ? W.TRAY[tray.code] : 'This PC did not say how it is.');
  }
  function schedulerLine(states) {
    const folder = states?.exchangeFolder?.state, list = states?.catalogSequence, own = states?.approvals?.state;
    if (folder === 'not-used') return W.SCHEDULER['not-used'];
    for (const key of ['exchangeFolder ' + folder, 'catalogSequence ' + (list?.code === 'CATALOG_NOT_READ' ? 'not-read' : list?.state), 'approvals ' + own]) if (has(W.SCHEDULER, key)) return W.SCHEDULER[key];
    if (folder !== 'reachable' || list?.state !== 'read' || own !== 'readable') return W.SCHEDULER.unknown;
    const aside = Number.isSafeInteger(list.setAside) ? list.setAside : 0;
    return aside > 0 ? ['Heard', 'wait', plural(aside, 'game', 'games') + ' in the Scheduler’s list could not be read. Publish ' + (aside === 1 ? 'it' : 'them') + ' again from the Scheduler.'] : W.SCHEDULER.heard;
  }
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const ORDER = ['COULD_NOT_LOAD', 'UNKNOWN', 'LOADING', 'WAITING', 'NO_MEDIA', 'READY', 'FINISHED'];
  const TONE = { READY: 'good', LOADING: 'wait', WAITING: 'wait', COULD_NOT_LOAD: 'bad', UNKNOWN: 'wait', NO_MEDIA: 'wait', FINISHED: '' };
  // One line for one or several games: the pill is the one that needs him most.
  function gamesLine(rows) {
    const said = rows.map(row => ({ name: row.displayName, ...W.game(last.loading ? last.loading.games.find(game => game && game.eventKey === row.eventKey) : null) }));
    const worst = ORDER.find(state => said.some(game => game.state === state));
    return [said.find(game => game.state === worst).label, TONE[worst], said.map(game => game.name + ': ' + (game.detail || game.label + '.')).join(' ')];
  }
  function mediaLines() {
    if (!P.sourceMode) { for (const name of ['tonight', 'next']) line(name, ['Not used', '', 'This PC plays its own events. Start one in Settings › NDI outputs.']); return; }
    if (!last.revision) { for (const name of ['tonight', 'next']) line(name, ['Not known', 'wait', 'The Scheduler’s list of games has not been read. Look at Scheduler above.']); return; }
    const day = today(), later = last.events.filter(row => row.eventDate > day).map(row => row.eventDate).sort()[0];
    const tonight = last.events.filter(row => row.eventDate === day), next = last.events.filter(row => row.eventDate === later);
    line('tonight', tonight.length ? gamesLine(tonight) : ['No game today', '', 'The Scheduler lists no game today for this PC.']);
    line('next', next.length ? gamesLine(next) : ['No game yet', '', 'The Scheduler lists no later game for this PC.']);
  }
  const NOT_CHECKED = ' Whether the network sees it is not checked, and the display is not confirmed.';
  function outputLine(active, output, ndi) {
    if (!active) return ['Off', '', 'No game is on, so nothing is sent.'];
    if (!output) return ['Not known', 'bad', 'This output did not say how it is. Look at its display.'];
    if (output.empty) return ['Nothing lined up', '', 'Nothing in this game plays on this output.'];
    if (output.gaveUp === true) return [...W.OUTPUT.faulted, 'This output stopped and can’t start again by itself. Look at its display, then press Start Output ' + output.number + ' again on Game Day.'];
    if (output.state === 'faulted') return [...W.OUTPUT.faulted, 'This output stopped and may show anything. Look at its display. If this stays, use Restart on the PiRaiders icon by the clock; every output goes off while it restarts.'];
    if (!ndi) return ['No NDI', '', 'NDI output is turned off on this PC.'];
    const name = typeof output.ndiName === 'string' ? ' as “' + output.ndiName + '”' : '';
    if (output.state === 'showing') return ['On the output', 'on', 'Sending to NDI' + name + '.' + NOT_CHECKED];
    if (output.state === 'delay') return ['Weather delay', 'on', 'Sending the weather delay notice to NDI' + name + '. Take it down on Game Day, or press Stop.' + NOT_CHECKED];
    if (output.state === 'pattern') return ['Test pattern', 'wait', 'Sending a test pattern to NDI' + name + '. Take it off in Settings › NDI outputs, or press Stop.' + NOT_CHECKED];
    if (output.sending) return ['Black', 'good', 'Sending black to NDI' + name + '.' + NOT_CHECKED];
    if (output.windowOpen === true) return ['Not sending', 'wait', 'The game’s window is open but this output sends nothing yet. It starts by itself; if this stays, use Restart on the PiRaiders icon by the clock.'];
    return ['Off', '', 'Nothing is sent now. It turns on in the game’s window.'];
  }
  function outputRows(active) {
    const runtime = active?.runtime;
    if (Array.isArray(runtime?.outputs)) return runtime.outputs;
    if (!runtime) return [];
    const showing = runtime.ready === true && Number.isSafeInteger(runtime.index), stopped = runtime.restartsExhausted === true;
    return [{ number: 1, empty: false, state: stopped ? 'faulted' : showing ? 'showing' : 'black', windowOpen: runtime.windowAllowed === true, sending: runtime.ready === true, ndiName: runtime.sourceName }, { number: 2, empty: true }, { number: 3, empty: true }];
  }
  function graphicsLine(value) {
    const key = value ? value.from + ' ' + value.renderer : null;
    if (value?.layout === 'failed') return ['Needs you', 'bad', W.TRAY.SOFTWARE_RENDERER_FAILED];
    return has(W.CASPAR, key) ? ['Working', 'good', W.CASPAR[key]] : ['Not known', '', 'PiRaiders could not tell what draws the graphics on this PC.'];
  }
  function switcherLine(state) {
    const button = state.lastButton, refusedAt = state.switcher?.refusedAt;
    // PiRaiders stops listening on purpose when the game's window ends, before the game itself is ended.
    const hears = !!state.active && !(Date.parse(state.active.productionWindow?.end) <= Date.now());
    if (hears && state.switcher?.listening === false) return ['Not heard', 'bad', 'PiRaiders cannot hear the switcher now. Use the buttons on Game Day. It listens again when the next game starts.'];
    if (Number.isFinite(refusedAt) && !(button?.at > refusedAt)) return ['Refused', 'bad', 'A device that is not on this PC’s list tried to press a button at ' + clock(refusedAt) + '. Add the switcher’s address to the list in this PC’s setup.'];
    if (button && Number.isSafeInteger(button.gpi) && Number.isFinite(button.at)) {
      return ['Heard', button.worked === true ? 'good' : 'wait', 'Last button: ' + W.heard(button, clock(button.at))];
    }
    return hears ? ['No button yet', 'wait', 'No button this PC uses has been pressed since PiRaiders started. Press Stop on the switcher to check it.']
      : ['Waiting', '', 'Buttons are heard while a game’s outputs are on.'];
  }
  function versionLine(value) {
    if (!value) return ['Not checked', '', 'Updates are not running on this PC.'];
    if (typeof value.line !== 'string' || !value.line) return ['Not known', 'bad', 'PiRaiders could not tell its version.'];
    const at = value.line.replace(/; see Diagnose$/, ''), parts = /^(Version \S+) · (.+)$/.exec(at), text = parts ? parts[2] : at;
    return [parts ? parts[1] : 'Updating', value.diagnose ? 'wait' : 'good', text.charAt(0).toUpperCase() + text.slice(1) + '.' + (typeof value.mode === 'string' ? ' ' + value.mode + '.' : '')];
  }
  function logosLine(value) {
    const count = value && Number.isSafeInteger(value.missingCount) ? value.missingCount : 0, item = document.querySelector('[data-line="logos"]');
    item.hidden = count < 1;
    if (count) line('logos', ['Missing', 'wait', plural(count, 'team in a coming game has', 'teams in coming games have') + ' no logo on this PC. Settings › Logos lists ' + (count === 1 ? 'it.' : 'them.')]);
  }
  function show() {
    const d = last.diagnostics, s = last.state;
    showLead(d ? d.tray : null);
    if (d) { line('scheduler', schedulerLine(d.states)); line('graphics', graphicsLine(d.caspar)); line('version', versionLine(d.update)); logosLine(d.logos); }
    else { for (const name of ['scheduler', 'graphics', 'version']) line(name, NOT_READ); }
    if (d === null || P.sourceMode && last.loading === null) for (const name of ['tonight', 'next']) line(name, NOT_READ); else mediaLines();
    const rows = s ? outputRows(s.active) : [];
    for (const number of [1, 2, 3]) line('output-' + number, s ? outputLine(s.active, rows.find(row => row.number === number), s.active?.runtime?.output === 'ndi') : NOT_READ);
    line('switcher', s ? switcherLine(s) : NOT_READ);
  }
  // Windows' own administrator question opens on this PC's screen: the button shows only there, and never while a game is on.
  let firewall, readAt = -Infinity, pressed = false;
  function showFirewall() {
    const state = has(W.FIREWALL, firewall?.state) ? firewall.state : 'unknown', asking = pressed || firewall?.asking === true;
    line('firewall', firewall === undefined || firewall?.reading === true ? ['Reading…', '', 'PiRaiders is asking Windows.'] : firewall === null || last.diagnostics === null ? NOT_READ : W.FIREWALL[state]);
    const wanted = ['missing', 'changed', 'blocked'].includes(state), here = firewall?.here === true, offered = wanted && here && !!last.diagnostics && !!last.state && !last.state.active, button = $('firewall-allow');
    if (!offered && document.activeElement === button) $('health-again').focus();
    button.hidden = !offered; button.setAttribute('aria-disabled', String(asking));
    const words = asking ? 'Windows is asking on this PC now. Choose Yes, or type an administrator’s password. If no window shows, look for its icon on the taskbar.' : !wanted ? '' : !last.diagnostics || !last.state ? '' : !offered ? W.COMMAND[here ? 'FIREWALL_GAME_ON' : 'FIREWALL_LOCAL_ONLY'] : firewall.said ? W.say(W.COMMAND, firewall.said) : '';
    if (last.diagnostics) showLead(last.diagnostics.tray);
    setText('firewall-said', words); $('firewall-said').hidden = !words;
  }
  async function readFirewall() {
    readAt = Date.now(); firewall = await answer('firewall', value => value.firewall); showFirewall();
    if (firewall?.asking === true || firewall?.reading === true) setTimeout(readFirewall, 1500);
  }
  async function allowFirewall() {
    if (pressed || firewall?.asking === true) return;
    pressed = true; showFirewall();
    let code = null;
    try { const value = await P.read('firewall-allow', {}, true); if (!value.ok) code = value.code; } catch { code = 'FIREWALL_FAILED'; }
    // Until the answer says that Windows is asking, a second press would ask again.
    await readFirewall(); pressed = false; showFirewall();
    if (code && firewall) { firewall.said = code; showFirewall(); }
  }
  const answer = (route, pick) => P.read(route).then(value => value.ok ? pick(value) ?? null : null, () => null);
  // The list of games is read page by page, and again only when the Scheduler sent a new one.
  async function readEvents() {
    const catalog = (await answer('source/status', value => value.catalog))?.catalog;
    if (!catalog || typeof catalog.revision !== 'string') { last.revision = null; last.events = []; return; }
    if (catalog.revision === last.revision) return;
    const events = []; let offset = 0;
    for (let page = 0; page < MAX_PAGES && offset !== null; page++) {
      const value = await P.read('source/events', { revision: catalog.revision, offset, limit: PAGE }).catch(() => null);
      if (!value?.ok || !Array.isArray(value.events)) return;
      events.push(...value.events.filter(row => row && typeof row.eventKey === 'string' && typeof row.displayName === 'string' && typeof row.eventDate === 'string'));
      offset = Number.isSafeInteger(value.nextOffset) ? value.nextOffset : null;
    }
    last.events = events; last.revision = catalog.revision;
  }
  async function read() {
    $('health-again').setAttribute('aria-busy', 'true');
    const [diagnostics, state, loading, outputs] = await Promise.all([answer('diagnostics', value => value.diagnostics), answer('state', value => value.state),
      P.sourceMode ? answer('source/loading', value => value.loading && Array.isArray(value.loading.games) ? value.loading : null) : null, answer('outputs', value => value.outputs),
      P.sourceMode ? readEvents() : null]);
    Object.assign(last, { diagnostics, state, loading, mode: outputs });
    show(); showFirewall();
    if (firewall === null || Date.now() - readAt > 60000) void readFirewall();
    $('health-again').removeAttribute('aria-busy');
    if (diagnostics || state) { setText('health-time', 'Checked at ' + clock(Date.now()) + '. This page checks again every few seconds.'); $('health-time').hidden = false; }
  }
  // Fixed codes, versions and counts only: never a game, a school, a path or a name.
  function report() {
    const d = last.diagnostics, s = last.state, code = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : '-';
    const word = value => typeof value === 'string' && /^[a-z-]{1,24}$/.test(value) ? value : '-', count = value => Number.isSafeInteger(value) ? value : '-';
    const lines = ['PiRaiders health report', 'time: ' + new Date().toISOString()];
    if (!d) lines.push('diagnostics: not read');
    else {
      lines.push('overall: ' + word(d.tray?.state) + ' ' + code(d.tray?.code));
      for (const [name, value] of Object.entries(d.states || {})) lines.push(name + ': ' + word(value?.state) + ' ' + code(value?.code) + (Number.isSafeInteger(value?.setAside) ? ' set-aside ' + value.setAside : ''));
      lines.push('graphics: ' + word(d.caspar?.from) + ' ' + word(d.caspar?.renderer) + ' ' + word(d.caspar?.layout) + ' ' + code(d.caspar?.code));
      lines.push('update: ' + [d.update?.line, d.update?.mode, d.update?.diagnose].filter(value => typeof value === 'string').join(' | '));
      if (d.logos) lines.push('logos: ' + word(d.logos.state) + ' ' + code(d.logos.code) + ' missing ' + count(d.logos.missingCount));
    }
    if (last.loading) {
      const tally = {};
      for (const game of last.loading.games) { const key = code(game?.state) + (game?.code ? ' ' + code(game.code) : ''); tally[key] = (tally[key] || 0) + 1; }
      lines.push('loading: ' + code(last.loading.code)); for (const [key, n] of Object.entries(tally)) lines.push('  ' + key + ': ' + n);
    }
    lines.push('firewall: ' + word(firewall?.state));
    lines.push('output mode: ' + word(last.mode?.mode) + ' ' + code(last.mode?.code));
    if (!s) lines.push('playback: not read');
    else {
      lines.push('playback: ' + word(s.state) + ' ' + code(s.lastError));
      for (const row of outputRows(s.active)) lines.push('  output ' + count(row.number) + ': ' + (row.empty ? 'empty' : word(row.state) + ' sending ' + (row.sending === true) + ' ' + code(row.lastError)));
      lines.push('last button: ' + (s.lastButton ? 'GPI ' + count(s.lastButton.gpi) + ' worked ' + (s.lastButton.worked === true) : 'none'));
    }
    return lines.join('\n');
  }
  async function copy() {
    const text = report();
    try { await navigator.clipboard.writeText(text); $('health-report').hidden = true; setText('health-copied', 'Report copied. Paste it where you need it.'); }
    catch { $('health-report').hidden = false; $('health-report-text').value = text; $('health-report-text').focus(); $('health-report-text').select(); setText('health-copied', ''); }
  }
  $('reload-page').addEventListener('click', () => location.reload());
  const again = P.every(5000, read);
  void readFirewall();
  $('firewall-allow').addEventListener('click', () => { void allowFirewall(); });
  $('health-again').addEventListener('click', () => { void again(); void readFirewall(); document.dispatchEvent(new Event('piraiders-changed')); });
  $('health-copy').addEventListener('click', () => { void copy(); });
})();
