'use strict';
// Settings: one section at a time, chosen by the address (#ndi-outputs), so a
// link or the Back button opens the same one.
(() => {
  const W = window.PiRaidersWords, P = window.PiRaidersPage, { setText, csrf, sourceMode } = P;
  const $ = id => document.getElementById(id);
  const has = (table, key) => typeof key === 'string' && Object.hasOwn(table, key);
  const str = (value, max = 240) => typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;

  const make = (tag, className, text) => { const element = document.createElement(tag); if (className) element.className = className; if (text !== undefined) element.textContent = text; return element; };
  const OUTPUT = { 1: 'Output 1', 2: 'Output 2', 3: 'Output 3', all: 'Every output' };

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
    if (value?.ok) { const own = value.rehearsal, before = JSON.stringify([now.practice, now.video]); now.practice = str(own?.eventId, 64) && str(own.displayName) ? { id: own.eventId, name: own.displayName } : null; now.video = str(value.video); if (before !== JSON.stringify([now.practice, now.video])) renderStart(); }
    if (output.busy) return;
    if (value?.ok && value.outputs) { output.mode = value.outputs.mode; output.code = value.outputs.code; renderOutput(true); } else renderOutput(false);
  });
  $('output-mode').addEventListener('change', async event => {
    const mode = event.target.value; output.busy = true; output.mode = mode; $('output-mode').disabled = true;
    const value = await P.read('output-mode', { mode }, true).catch(error => ({ ok: false, code: error.code }));
    output.busy = false; $('output-mode').disabled = false; event.target.focus();
    if (!value.ok) { await readOutput(); setText('output-mode-state', W.say(W.COMMAND, value.code)); } else void readOutput();
  });

  const now = { state: null, games: [], practice: null, video: null, starting: null, rehearsing: null, rehearsalSaid: '', ending: false, shown: '', copy: false, later: false };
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
      // A game with only graphics has no media of its own to look at: its own row says what is ready.
      const own = item => item && item.eventKey === row.eventKey && ready.some(media => media.eventId === item.gameId);
      const game = selections.find(item => own(item) && item.state === 'READY') || (Array.isArray(loading.loading.games) ? loading.loading.games.find(item => own(item) && item.counts?.ready > 0) : null);
      return game && str(row.displayName) ? [{ id: game.gameId, name: row.displayName, date: row.eventDate }] : [];
    });
    const first = games.map(row => row.date).sort()[0]; now.later = games.length > 0 && first !== today;
    return games.filter(row => row.date === first).map(row => ({ id: row.id, name: row.name + (now.later ? ' · ' + new Date(row.date + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) : '') }));
  }
  const until = value => new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function renderStart() {
    const state = now.state, busy = !!now.starting || !!now.rehearsing || now.ending || !!state?.operation || !!state?.preparing, runtime = state?.active?.runtime, on = runtime?.windowAllowed === true || Array.isArray(runtime?.outputs) && runtime.outputs.some(row => row?.windowOpen === true);
    const off = (state?.active?.runtime?.output ?? now.video) === 'none' ? ' ' + W.VIDEO_OFF : '';
    setText('start-note', !state ? 'This could not be read. PiRaiders tries again by itself.' : on && state.active.rehearsal === true ? 'A rehearsal is on. End it below to start a game.' : on ? (off ? state.active.displayName + ' is on.' : 'NDI output is on for ' + state.active.displayName + '.') + ' Play its media on Game Day.' + off
      : now.games.length && now.copy ? 'The Scheduler’s list can’t be read now. These start from this PC’s own copy.' : now.games.length && now.later ? 'No game today has its media on this PC. This is the next one that does.' : now.games.length ? 'NDI output opens in the game’s window. Pressing earlier gets the game ready.' : sourceMode ? 'No coming game has its media on this PC yet.' : 'No event is set up on this PC yet.');
    // A rehearsal takes the media that is always ready, or one of the same games: whatever its day is.
    const media = [...(now.practice ? [now.practice] : []), ...now.games];
    const active = state?.active, during = active?.rehearsal === true;
    // It ended by itself or on Game Day: what the press said is over too.
    if (now.rehearsalSaid && during) now.rehearsalSaid = 'seen'; else if (now.rehearsalSaid === 'seen' && state) { now.rehearsalSaid = ''; sayRehearsal('', ''); }
    setText('rehearse-note', !state ? 'This could not be read. PiRaiders tries again by itself.' : during ? 'Rehearsing with ' + active.displayName + ' until ' + until(active.productionWindow?.end) + (off ? '. Play its media on Game Day or press the switcher’s buttons.' + off : '. Play its media on Game Day, press the switcher’s buttons, or show the test pattern below.')
      : active ? 'A game is on or ready, so there is no rehearsal now.' : media.length ? 'Turns the outputs on for 30 minutes to try ' + (off ? 'Game Day' : 'the displays') + ' and the switcher. They stay black until you press Play, ' + (off ? 'and it ends by itself.' + off : 'and what plays then shows on the displays. It ends by itself, and always before a game.') : 'There is no game with media to rehearse with yet.');
    const key = JSON.stringify([now.games, media, busy, on, !!state, now.starting, now.rehearsing, now.ending, !!active, during]);
    if (key === now.shown) return;
    const focused = document.activeElement?.dataset?.startId, again = document.activeElement?.dataset?.rehearse; now.shown = key;
    $('start-games').replaceChildren(...(on || !state ? [] : now.games).map(game => {
      const item = document.createElement('li'), name = document.createElement('span'), button = document.createElement('button');
      name.textContent = game.name; button.type = 'button'; button.className = 'primary'; button.dataset.startId = game.id; button.disabled = busy || !csrf;
      button.textContent = now.starting === game.id ? 'Starting…' : 'Start NDI output now'; button.setAttribute('aria-label', 'Start NDI output now for ' + game.name);
      item.append(name, button); return item;
    }));
    $('rehearse-games').replaceChildren(...(!state || active && !during ? [] : during ? [{ id: active.eventId, name: active.displayName }] : media).map(game => {
      const item = document.createElement('li'), name = document.createElement('span'), button = document.createElement('button');
      name.textContent = game.name; button.type = 'button'; button.dataset.rehearse = game.id; button.setAttribute('aria-disabled', String(busy || !csrf));
      button.textContent = during ? (now.ending ? 'Ending…' : 'End the rehearsal') : now.rehearsing === game.id ? 'Turning on…' : 'Rehearse'; button.setAttribute('aria-label', (during ? 'End the rehearsal with ' : 'Rehearse with ') + game.name);
      item.append(name, button); return item;
    }));
    if (again) ($('rehearse-games').querySelector('[data-rehearse="' + again + '"]') || $('rehearse-heading')).focus();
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
    // Refused: read first, so its button is on again when the reason shows, and the next press sends what is true now.
    if (!value.ok) await readStart();
    now.starting = null;
    if (value.ok) sayStart('Started. Play its media on Game Day.', 'success');
    else { renderStart(); sayStart(W.say(sourceMode ? { ...W.COMMAND, ...W.COMMAND_SOURCE } : W.COMMAND, value.code), 'warning'); }
    if (value.ok) await readStart();
    document.dispatchEvent(new Event('piraiders-changed'));
  });

  function sayRehearsal(text, tone) { $('rehearse-message').hidden = !text; $('rehearse-message').dataset.tone = tone; setText('rehearse-message', text); }
  $('rehearse-games').addEventListener('click', async event => {
    const button = event.target.closest('button[data-rehearse]'); if (!button || button.getAttribute('aria-disabled') === 'true' || !now.state) return;
    const { expectedEventId, expectedSelection, active } = now.state, ending = active?.rehearsal === true;
    if (ending) now.ending = true; else now.rehearsing = button.dataset.rehearse;
    sayRehearsal(ending ? 'Ending the rehearsal…' : 'Turning the outputs on. This can take a minute.', ''); renderStart();
    const value = await P.read(ending ? 'end-rehearsal' : 'rehearse', { ...(ending ? {} : { eventId: now.rehearsing }), expectedEventId, expectedSelection }, true).catch(error => ({ ok: false, code: error.code }));
    if (!value.ok) await readStart();
    now.rehearsing = null; now.ending = false; now.rehearsalSaid = value.ok && !ending ? 'said' : '';
    if (!value.ok) renderStart();
    sayRehearsal(value.ok ? ending ? 'The rehearsal is over. The outputs are off.' : 'The rehearsal is on. The outputs are black until you press Play on Game Day.' : W.say(sourceMode ? { ...W.COMMAND, ...W.COMMAND_SOURCE } : W.COMMAND, value.code), value.ok ? 'success' : 'warning');
    if (value.ok) await readStart();
    document.dispatchEvent(new Event('piraiders-changed'));
  });

  // The test pattern of each output (issue #333): put on by his press only, in place of black; the same Stop as everywhere takes it off.
  const pattern = { state: null, busy: null, shown: '', said: null, lost: false, epoch: 0 };
  function patternRow(row) {
    if (row.empty) return ['Nothing in this game plays here'];
    if (row.gaveUp === true || row.state === 'faulted') return ['Stopped. Look at Health'];
    if (row.state === 'pattern') return ['The test pattern is on', 'Take it off'];
    if (row.state === 'delay') return ['The weather delay is on'];
    if (row.state === 'showing') return ['Something plays here now. Stop it first'];
    return row.sending === true ? ['Black', 'Show test pattern'] : ['Not ready yet'];
  }
  function renderPattern() {
    const now = pattern.state?.active, runtime = now?.cleanup === 'open' ? now.runtime : null, rows = Array.isArray(runtime?.outputs) && runtime.output === 'ndi' && runtime.outputs.some(row => row?.windowOpen === true) ? runtime.outputs : [];
    setText('pattern-note', !pattern.state || pattern.lost ? 'This could not be read. PiRaiders tries again by itself.' : rows.length ? 'It names the output, so you can see which display shows it. Play or Stop takes it off.' : 'A test pattern can be shown while NDI output is on.');
    const key = JSON.stringify([rows.map(patternRow), pattern.busy]); if (key === pattern.shown) return;
    const at = document.activeElement?.closest?.('#pattern-outputs li'), focused = at?.dataset.output; pattern.shown = key;
    $('pattern-outputs').hidden = !rows.length;
    $('pattern-outputs').replaceChildren(...rows.map(row => {
      const item = make('li'), name = make('span'), [text, does] = patternRow(row); item.dataset.output = row.number; item.tabIndex = -1;
      name.append(make('b', '', OUTPUT[row.number]), ' · ' + text); item.append(name);
      if (does) {
        const button = make('button', '', pattern.busy === row.number ? 'One moment…' : does); button.type = 'button'; button.dataset.pattern = row.number; button.dataset.on = String(row.state === 'pattern');
        button.setAttribute('aria-disabled', String(!!pattern.busy || !csrf)); button.setAttribute('aria-label', (row.state === 'pattern' ? 'Take the test pattern off ' : 'Show the test pattern on ') + OUTPUT[row.number]); item.append(button);
      }
      return item;
    }));
    // When its button is gone, its row keeps the keyboard's place.
    if (focused) ($('pattern-outputs').querySelector('[data-pattern="' + focused + '"]') || $('pattern-outputs').querySelector('[data-output="' + focused + '"]'))?.focus({ preventScroll: true });
  }
  const readPattern = P.every(1500, async () => {
    if ($('ndi-outputs').hidden) return;
    // One failed read keeps the rows. An answer asked for before a press never lands after it.
    const asked = pattern.epoch, state = await P.read('state').then(value => value.ok ? value.state : null, () => null); if (asked !== pattern.epoch) return;
    pattern.lost = !state; if (state) pattern.state = state; renderPattern();
    // What he was told is over once the pattern is off again, whoever took it off.
    if (pattern.said && state && state.active?.runtime?.outputs?.find(row => row.number === pattern.said)?.state !== 'pattern') sayPattern('', '');
  });
  window.addEventListener('hashchange', () => { void readPattern(); });
  function sayPattern(text, tone, about = null) { pattern.said = about; $('pattern-message').hidden = !text; $('pattern-message').dataset.tone = tone; setText('pattern-message', text); }
  $('pattern-outputs').addEventListener('click', async event => {
    const button = event.target.closest('button[data-pattern]'); if (!button || button.getAttribute('aria-disabled') === 'true' || !pattern.state) return;
    const number = Number(button.dataset.pattern), off = button.dataset.on === 'true', { expectedEventId, expectedSelection } = pattern.state;
    pattern.busy = number; sayPattern('', ''); renderPattern();
    // The bar says how a Stop went, here too.
    const value = off ? await window.PiRaidersBar.stop(number) : await P.read('test-pattern', { output: number, expectedEventId, expectedSelection }, true).catch(error => ({ ok: false, code: error.code }));
    const refused = !off && !value.ok; pattern.epoch++;
    if (refused) await readPattern();
    pattern.busy = null; if (refused) renderPattern();
    if (!off) sayPattern(value.ok ? 'The test pattern is on ' + OUTPUT[number] + '. Look at its display.' : W.say({ ...W.COMMAND, ...W.COMMAND_PATTERN }, value.code), value.ok ? 'success' : 'warning', value.ok ? number : null);
    if (!refused) await readPattern();
    document.dispatchEvent(new Event('piraiders-changed'));
  });

  // Switcher (RossTalk), issue #311: which button does what, the last one heard, Try and the cheat sheet.
  const sw = { saved: null, rows: [], view: null, busy: false, state: null, heardAt: 0, flash: null };
  const doing = row => row.output === 'all' ? 'Stop everything' : row.output === 'item' ? 'Play ' + (row.item.trim() || 'one item') : W.SWITCHER[row.action] + ' on ' + OUTPUT[row.output];
  const plainRows = rows => rows.map(({ gpi, output, action, item }) => ({ gpi, output, action, ...(output === 'item' ? { item: item.trim() } : {}) })), changed = () => JSON.stringify(plainRows(sw.rows)) !== JSON.stringify(sw.saved);
  function validRow(row) { return row && Number.isSafeInteger(row.gpi) && row.gpi >= 0 && row.gpi <= 65535 && (row.output === 'item' ? typeof row.item === 'string' && !!row.item.trim() : has(OUTPUT, String(row.output)) && has(W.SWITCHER, row.action)); }
  function adoptSwitcher(value) {
    if (!value || !Array.isArray(value.table) || !value.table.every(validRow) || !Array.isArray(value.addresses) || !Array.isArray(value.senders) || !Number.isSafeInteger(value.port)) return false;
    sw.view = value; sw.saved = plainRows(value.table); sw.rows = plainRows(value.table); return true;
  }
  // What is about one button stands under it, where he is looking; the one live line reads it out.
  function saySwitcher(text, tone = '', index = null) {
    const note = index === null ? null : $('switcher-note-' + index);
    for (const old of $('switcher-rows').querySelectorAll('.row-note')) if (old !== note) { old.hidden = true; old.textContent = ''; }
    if (note) { note.hidden = !text; note.textContent = text; note.dataset.tone = tone; note.scrollIntoView({ block: 'nearest' }); }
    $('switcher-message').hidden = !text; $('switcher-message').dataset.tone = tone; $('switcher-message').dataset.inRow = String(!!note); setText('switcher-message', text);
  }
  function nameRow(line, row) {
    const named = Number.isSafeInteger(row.gpi) ? 'GPI ' + row.gpi : 'new button', part = name => line.querySelector('[data-part="' + name + '"]');
    for (const [name, text] of [['output', 'Output of ' + named], ['action', row.output === 'item' ? 'Item that ' + named + ' plays' : 'What ' + named + ' does'], ['try', 'Try ' + named + ': ' + doing(row)], ['remove', 'Remove ' + named]]) part(name).setAttribute('aria-label', text);
  }
  function pick(options, value) {
    const element = make('select');
    for (const [key, text] of options) { const option = make('option', '', text); option.value = key; option.selected = key === String(value); element.append(option); }
    return element;
  }
  // Drawn again only when a row comes or goes, or its choices change: a number being typed is never touched.
  function drawRows() {
    const OUTPUTS = [...Object.entries(OUTPUT), ['item', 'One item']];
    $('switcher-rows').replaceChildren(...sw.rows.map((row, index) => {
      const line = make('div', 'switcher-row'), note = make('p', 'row-note'), number = make('input'), label = make('label', '', 'GPI');
      line.dataset.row = index; line.dataset.gpi = String(row.gpi);
      number.type = 'text'; number.inputMode = 'numeric'; number.maxLength = 5; number.autocomplete = 'off'; number.id = 'switcher-gpi-' + index; label.htmlFor = number.id; number.value = Number.isSafeInteger(row.gpi) ? row.gpi : ''; number.dataset.part = 'gpi';
      const output = pick(OUTPUTS, row.output), action = row.output === 'item' ? make('input') : pick(row.output === 'all' ? [['stop', 'Stop']] : Object.entries(W.SWITCHER), row.action);
      if (row.output === 'item') { action.type = 'text'; action.maxLength = 200; action.autocomplete = 'off'; action.spellcheck = false; action.placeholder = 'Its name on Game Day'; action.setAttribute('list', 'switcher-items'); action.setAttribute('aria-describedby', 'switcher-note-' + index); action.value = row.item; }
      output.dataset.part = 'output'; action.dataset.part = 'action';
      const attempt = make('button', '', 'Try'), remove = make('button', '', 'Remove');
      attempt.type = remove.type = 'button'; attempt.dataset.part = 'try'; remove.dataset.part = 'remove';
      note.id = 'switcher-note-' + index; note.hidden = true; number.setAttribute('aria-describedby', note.id);
      line.append(label, number, output, action, attempt, remove, note); nameRow(line, row); return line;
    }));
    drawSwitcher();
  }
  function drawSwitcher() {
    const edits = !!sw.saved && changed(), on = sw.state?.active?.cleanup === 'open';
    for (const element of $('switcher-rows').querySelectorAll('input, select, [data-part=remove]')) element.disabled = sw.busy || !csrf;
    for (const element of $('switcher-rows').querySelectorAll('[data-part=try]')) element.setAttribute('aria-disabled', String(sw.busy || !csrf || edits || !on));
    $('switcher-add').disabled = !sw.saved || sw.busy || !csrf || sw.rows.length >= 64; $('switcher-save').disabled = $('switcher-undo').disabled = !edits || sw.busy; $('cheat-print').disabled = !sw.saved;
  }
  function focusRow(index, name) { ($('switcher-rows').querySelector('[data-row="' + index + '"] [data-part="' + name + '"]') || $('switcher-add')).focus(); }
  function drawWhere() {
    const { addresses, port, thisPcOnly } = sw.view;
    setText('switcher-where', thisPcOnly ? 'Only this PC itself can press these buttons now. Type the switcher’s address below.' : 'The switcher sends to ' + (addresses.join(' or ') || 'this PC') + ', port ' + port + ', written like GPI 12.');
  }
  // Drawn only when it is read or saved: what he is typing is never touched.
  function drawSenders() { $('switcher-address').value = sw.view.senders.join(', '); $('switcher-address').disabled = $('switcher-address-save').disabled = !csrf || !sw.view.here; if (!sw.view.here) setText('switcher-address-note', 'The switcher’s address is shown and changed only on the PiRaiders PC itself.'); }
  function sayAddress(text, tone = '') { $('switcher-address-message').hidden = !text; $('switcher-address-message').dataset.tone = tone; setText('switcher-address-message', text); }
  $('switcher-address').addEventListener('input', event => { event.target.removeAttribute('aria-invalid'); sayAddress(''); });
  $('switcher-senders').addEventListener('submit', async event => {
    event.preventDefault(); if (sw.busy || !sw.saved) return;
    const field = $('switcher-address'), senders = field.value.split(/[\s,;]+/).filter(Boolean), rows = sw.rows;
    sw.busy = true; drawSwitcher(); $('switcher-address-save').disabled = true; sayAddress('Saving…');
    const value = await P.read('switcher-senders', { senders }, true).catch(error => ({ ok: false, code: error.code }));
    sw.busy = false; $('switcher-address-save').disabled = false;
    if (value.ok && adoptSwitcher(value.switcher)) {
      // Buttons he is changing meanwhile stay as he typed them.
      sw.rows = rows; drawWhere(); drawSenders(); drawCheat();
      sayAddress(!senders.length ? 'Saved. Only this PC can press the buttons, from the next time the outputs turn on.' : 'Saved. ' + (sw.state?.active ? 'It counts when the outputs turn on again. While they are off, open Health' : 'It counts when the outputs turn on. Before that, open Health') + ': if Windows Firewall does not say Allowed, press Allow PiRaiders there.', 'success');
    } else { if (value.code === 'SWITCHER_ADDRESS') field.setAttribute('aria-invalid', 'true'); sayAddress(W.say(W.COMMAND, value.code), 'warning'); }
    drawSwitcher(); $('switcher-address-message').focus({ preventScroll: true }); $('switcher-address-message').scrollIntoView({ block: 'center' });
  });
  const STEPS = ['Add a RossTalk device with the address and port above.', 'Give one button the command, like GPI 1.', 'Turn on a game’s outputs in PiRaiders: Settings › NDI outputs. They stay black until you press Play.', 'Open Settings › Switcher on the PiRaiders PC and press the button.', 'Last heard shows its number. Then do the other buttons.'];
  const HELP = ['Last heard shows nothing: check the address, the port and the network cable, and that a game’s outputs are on.', 'It says a device was refused: type its address in Settings › Switcher on the PiRaiders PC.', 'Only the first press after the outputs turn on is lost: press Stop once whenever they turn on.', 'It says the number is not in the table: the button sends another number than this page.', 'The number shows but nothing plays: look at Game Day. The output may have no media.'];
  const SIGN = { launch: '▶\uFE0E', next: '›', previous: '‹', stop: '■', auto: 'A', manual: 'M', 'toggle-auto': 'A/M', reload: '↻' };
  function drawCheat() {
    const { addresses, port, thisPcOnly } = sw.view, sheet = $('cheat-sheet'), rows = make('div', 'cheat-outputs'), foot = make('div', 'cheat-foot');
    for (const [key, name] of Object.entries(OUTPUT)) {
      const own = sw.saved.filter(row => String(row.output) === key); if (!own.length) continue;
      const block = make('section', 'cheat-output'), list = make('ul');
      for (const row of own) {
        const tile = make('li', row.action === 'stop' ? 'cheat-stop' : ''), sign = make('span', 'cheat-sign', SIGN[row.action]); sign.setAttribute('aria-hidden', 'true');
        tile.append(sign, make('b', '', 'GPI ' + row.gpi), make('span', '', key === 'all' ? 'Stop everything' : W.SWITCHER[row.action])); list.append(tile);
      }
      block.append(make('h4', '', name), list); rows.append(block);
    }
    const single = sw.saved.filter(row => row.output === 'item');
    if (single.length) {
      const block = make('section', 'cheat-output cheat-items'), list = make('ul');
      list.append(...single.map(row => { const tile = make('li'); tile.append(make('b', '', 'GPI ' + row.gpi), make('span', '', row.item)); return tile; }));
      block.append(make('h4', '', 'One item'), list); rows.append(block);
    }
    const block = (title, tag, lines) => { const part = make('section'), list = make(tag); list.append(...lines.map(text => make('li', '', text))); part.append(make('h4', '', title), list); return part; };
    foot.append(block('Send to', 'ul', ['Address: ' + (thisPcOnly ? 'not set yet' : addresses.join(' or ') || 'the PiRaiders PC'), 'Port: ' + port + ' (RossTalk, TCP)', 'Command: GPI, a space and the number, like GPI 12, ended by a carriage return and a line feed']), block('Set up one button', 'ol', STEPS), block('When nothing happens', 'ul', HELP));
    sheet.dataset.many = String(sw.saved.length > 20 || single.length > 4); sheet.replaceChildren(make('p', 'cheat-title', 'PiRaiders: switcher buttons'), rows, foot); sheet.hidden = false;
  }
  function drawHeard() {
    const button = sw.state?.lastButton, refusedAt = sw.state?.switcher?.refusedAt, time = at => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    const known = button && Number.isSafeInteger(button.gpi) && Number.isFinite(button.at);
    setText('switcher-heard', !sw.state ? 'This could not be read. PiRaiders tries again by itself.' : known ? 'Last heard: ' + W.heard(button, time(button.at)) : sw.state.switcher?.listening ? 'No button from the switcher yet. Press one to see it here.' : 'Buttons are heard while a game’s outputs are on. Turn them on in NDI outputs first.');
    const refused = Number.isFinite(refusedAt) && !(known && button.at > refusedAt);
    $('switcher-refused').hidden = !refused; if (refused) setText('switcher-refused', 'Refused at ' + time(refusedAt) + ': a device that is not on the allowed list. Type the switcher’s address above.');
    if (known && button.at !== sw.heardAt) {
      // The first look at an old press is not news.
      const news = sw.heardAt !== 0 || Date.now() - button.at < 5000; sw.heardAt = button.at; clearTimeout(sw.flash);
      const lines = [...$('switcher-rows').children]; for (const line of lines) delete line.dataset.heard;
      const line = news && lines.find(value => value.dataset.gpi === String(button.gpi));
      if (line) { line.dataset.heard = 'true'; sw.flash = setTimeout(() => { delete line.dataset.heard; }, 4000); }
    } else if (!known && sw.state && sw.heardAt === 0) sw.heardAt = 1;
  }
  // The names he can pick from: what this PC has kept. He can type another one.
  async function readItems() {
    const value = await P.read('library').catch(() => null), library = value?.ok ? value.library : null;
    const names = [...new Set([...(library?.media || []), ...(library?.graphics || [])].map(row => row?.name).filter(name => typeof name === 'string' && name.trim() && name.length <= 200))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    $('switcher-items').replaceChildren(...names.map(name => { const option = make('option'); option.value = name; return option; }));
  }
  async function readSwitcher() {
    const value = await P.read('switcher').catch(() => null);
    if (value?.ok && adoptSwitcher(value.switcher)) { drawWhere(); drawSenders(); drawRows(); drawCheat(); void readItems(); } else setText('switcher-where', W.say(W.COMMAND, value?.code, W.COMMAND.SWITCHER_UNAVAILABLE));
    return !!sw.saved;
  }
  P.every(1000, async () => {
    if ($('switcher').hidden) return;
    if (!sw.saved && !await readSwitcher()) return;
    sw.state = await P.read('state').then(value => value.ok ? value.state : null, () => null); drawHeard(); drawSwitcher();
  });
  $('switcher-rows').addEventListener('input', event => {
    const row = sw.rows[Number(event.target.closest('[data-row]').dataset.row)]; if (event.target.dataset.part === 'action' && row.output === 'item') { row.item = event.target.value; event.target.removeAttribute('aria-invalid'); nameRow(event.target.closest('[data-row]'), row); saySwitcher(''); drawSwitcher(); return; }
    if (event.target.dataset.part !== 'gpi') return;
    const typed = event.target.value.trim(); row.gpi = /^[0-9]{1,5}$/.test(typed) ? Number(typed) : null; event.target.removeAttribute('aria-invalid'); nameRow(event.target.closest('[data-row]'), row); saySwitcher(''); drawSwitcher();
  });
  $('switcher-rows').addEventListener('change', event => {
    const index = Number(event.target.closest('[data-row]').dataset.row), row = sw.rows[index], name = event.target.dataset.part;
    if (name === 'output') { row.output = ['all', 'item'].includes(event.target.value) ? event.target.value : Number(event.target.value); if (row.output === 'all') row.action = 'stop'; if (row.output === 'item') { row.action = 'launch'; row.item ??= ''; } }
    if (name === 'action' && row.output === 'item') return;
    if (name === 'action') row.action = event.target.value;
    saySwitcher(''); if (name !== 'gpi') { drawRows(); focusRow(index, name); }
  });
  $('switcher-rows').addEventListener('click', async event => {
    const button = event.target.closest('button'); if (!button) return;
    const index = Number(button.closest('[data-row]').dataset.row), row = sw.rows[index];
    if (button.dataset.part === 'remove') { sw.rows.splice(index, 1); saySwitcher(''); drawRows(); focusRow(Math.min(index, sw.rows.length - 1), 'remove'); return; }
    if (button.getAttribute('aria-disabled') === 'true') { saySwitcher(sw.busy ? 'One moment…' : changed() ? 'Save or undo your changes first, then try a button.' : 'No game’s outputs are on. Turn them on in NDI outputs first, then try a button.', 'warning', index); return; }
    sw.busy = true; drawSwitcher(); saySwitcher('Pressing GPI ' + row.gpi + '…', '', index);
    const { expectedEventId, expectedSelection } = sw.state, value = await P.read('switcher-try', { gpi: row.gpi, output: row.output, action: row.action, ...(row.output === 'item' ? { item: row.item.trim() } : {}), expectedEventId, expectedSelection }, true).catch(error => ({ ok: false, code: error.code }));
    sw.busy = false; drawSwitcher(); saySwitcher(value.ok ? 'GPI ' + row.gpi + ' worked: ' + doing(row) + '. Look at the display.' : W.say(W.COMMAND, value.code), value.ok ? 'success' : 'warning', index);
    document.dispatchEvent(new Event('piraiders-changed'));
  });
  $('switcher-add').addEventListener('click', () => { sw.rows.push({ gpi: null, output: 1, action: 'launch' }); saySwitcher(''); drawRows(); focusRow(sw.rows.length - 1, 'gpi'); });
  $('switcher-undo').addEventListener('click', () => { sw.rows = plainRows(sw.saved); drawRows(); saySwitcher('Your changes are undone.'); $('switcher-message').focus(); });
  $('switcher-save').addEventListener('click', async () => {
    const twice = sw.rows.findIndex((row, index) => sw.rows.findIndex(other => other.gpi === row.gpi) !== index), wrong = sw.rows.findIndex(row => !validRow(row)), bad = wrong >= 0 ? wrong : twice;
    const nameless = bad >= 0 && bad === wrong && Number.isSafeInteger(sw.rows[bad].gpi) && sw.rows[bad].gpi <= 65535;
    if (bad >= 0) { saySwitcher(nameless ? W.COMMAND.SWITCHER_ITEM : wrong >= 0 ? W.COMMAND.SWITCHER_NUMBER : W.COMMAND.SWITCHER_TWICE, 'warning', bad); focusRow(bad, nameless ? 'action' : 'gpi'); document.activeElement.setAttribute('aria-invalid', 'true'); return; }
    sw.busy = true; drawSwitcher(); saySwitcher('Saving…');
    const value = await P.read('switcher', { table: plainRows(sw.rows) }, true).catch(error => ({ ok: false, code: error.code }));
    sw.busy = false;
    if (value.ok && adoptSwitcher(value.switcher)) { drawRows(); drawCheat(); saySwitcher('Saved. The buttons work this way now.', 'success'); } else { drawSwitcher(); saySwitcher(W.say(W.COMMAND, value.code), 'warning'); }
    $('switcher-message').focus();
  });
  // Only the sheet is printed, and only from its own button.
  $('cheat-print').addEventListener('click', () => { document.body.dataset.print = 'cheat'; window.print(); });
  window.addEventListener('afterprint', () => { delete document.body.dataset.print; });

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
  // paired; the code is typed once, sent once and cleared. The key number travels inside the code, so it is
  // asked for only when the code came from an older Scheduler (REPORT_PAIRING_KEY_NEEDED).
  const pairing = { setUp: null, paired: false, keyId: null, problem: null, busy: false, message: null, tone: '', open: false, askKey: false };
  let pairTimer = null;
  function validPairing(value) { return value && typeof value === 'object' && typeof value.setUp === 'boolean' && typeof value.paired === 'boolean' && (value.keyId === null || typeof value.keyId === 'string' && /^k[0-9]{1,4}$/.test(value.keyId)) && (value.problem === null || typeof value.problem === 'string' && /^REPORT_[A-Z0-9_]{1,40}$/.test(value.problem)); }
  function renderPairing() {
    const status = pairing.setUp === null ? 'Reading whether this PC is paired…'
      : !pairing.setUp ? 'This PC is not set up as one of the Scheduler’s playback systems yet, so it gets no games. Press Pair… for it in the Scheduler, then run Setup-PiRaiders again and choose it there.'
        : pairing.paired ? (pairing.problem ? 'Paired, but this PC cannot write reports: ' + W.say(W.REPORT, pairing.problem, W.REPORT_GENERAL) : 'Paired. This PC writes its reports for the Scheduler.') : 'Not paired. This PC writes no reports until it is paired.';
    setText('reports-status', status);
    $('reports-status').dataset.tone = pairing.problem ? 'attention' : '';
    // Q-063: on a remote computer the page has no form, only "Pair on the stadium PC itself."
    if (!pairHere) { $('reports-remote').hidden = pairing.setUp !== true; return; }
    // A paired PC keeps the form behind Pair again…, so a typed key can’t replace a working one by accident.
    $('reports-pair').hidden = pairing.setUp !== true || pairing.paired && !pairing.open;
    $('reports-again').hidden = pairing.setUp !== true || !pairing.paired || pairing.open;
    $('reports-key-row').hidden = !pairing.askKey;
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
    if (code.replace(/-/g, '').length !== 52) pairing.askKey = false;  // a new code carries its number
    if (pairing.askKey && !/^k[0-9]{1,4}$/.test(keyId)) { pairing.message = 'Type the key number the Scheduler shows with the code, like k1.'; pairing.tone = 'warning'; $('reports-key').setAttribute('aria-invalid', 'true'); renderPairing(); $('reports-key').focus(); return Promise.resolve(); }
    if (!code || code.length > 256) { pairing.message = 'Paste or type the pairing code the Scheduler shows.'; pairing.tone = 'warning'; $('reports-code').setAttribute('aria-invalid', 'true'); renderPairing(); $('reports-code').focus(); return Promise.resolve(); }
    pairing.busy = true; pairing.message = null; renderPairing();
    return P.read('source/reports/pair', pairing.askKey ? { keyId, code } : { code }, true).then(value => {
      if (value.ok && validPairing(value.reports) && value.reports.paired) {
        adoptPairing(value.reports); $('reports-key').value = ''; $('reports-code').value = ''; pairing.open = false; pairing.askKey = false;
        pairing.message = 'Paired. The code was kept on this PC and is not shown again.'; pairing.tone = 'success';
        return;
      }
      if (value.code === 'REPORT_PAIRING_KEY_NEEDED') pairing.askKey = true;
      pairing.message = W.say(W.PAIR, value.code, W.PAIR.REPORT_PAIRING_FAILED); pairing.tone = 'warning';
    }).catch(() => {
      pairing.message = 'No answer was confirmed. Check whether this PC shows as paired before pairing again.'; pairing.tone = 'warning';
    }).finally(() => { pairing.busy = false; renderPairing(); if (pairing.tone === 'success') $('reports-status').focus({ preventScroll: true }); else { if (pairing.askKey) $('reports-key').focus(); void readPairing(); } });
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
    if (pairHere) $('reports-again').addEventListener('click', () => { pairing.open = true; pairing.askKey = false; pairing.message = null; renderPairing(); $('reports-code').focus(); });
    if (pairHere) $('reports-pair').addEventListener('submit', event => { event.preventDefault(); void pairPc(); });
    void readPairing();
  }
})();
