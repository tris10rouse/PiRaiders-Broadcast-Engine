'use strict';
// Game Day: one game's media, the three outputs side by side, and the item he chose.
// He plays an item, moves it by dragging or with its buttons, and sees what each output holds.
(() => {
  const W = window.PiRaidersWords, P = window.PiRaidersPage, { csrf, setText, sourceMode } = P;
  const $ = id => document.getElementById(id);
  // The icon's Diagnose opens Game Day at this address; Health is its own page now.
  if (location.hash === '#diagnostics-section') { location.replace('/game-day/health'); return; }
  const OUTPUTS = [1, 2, 3], POLL_MS = 1500, GAMES_MS = 3000, NOTICE_MS = 10000, PAGE = 64, PAGES = 32;
  const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/, HEX = /^[a-f0-9]{64}$/, TAG = /^[a-f0-9]{16}$/;
  const str = (value, max = 400) => typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
  const gameId = value => typeof value === 'string' && value.length <= 64 && ID.test(value) ? value : null;
  const whole = value => Number.isSafeInteger(value) && value > 0 ? value : null;
  const explain = code => W.say(W.COMMAND, code);
  const pictures = count => count === 1 ? '1 picture' : count + ' pictures';
  const outputName = output => output === null ? 'no output' : 'Output ' + output;
  const panels = new Map([...document.querySelectorAll('.output')].map(panel => [Number(panel.dataset.output), panel]));
  const part = (n, name) => panels.get(n).querySelector('[data-part="' + name + '"]');

  let state = null, online = false, epoch = 0, busy = null, restarting = 0, ending = false, endAsk = false, endedSelection = null;
  let games = [], gamesRead = false, picked = null, byHand = false, chosen = null, lineup = null, lineupOf = null, lineupSeq = 0, selected = null, docked = false;
  const catalog = { events: [], revision: null, setAside: [], problem: null, loading: null, own: [], ownBad: 0, byItself: true, left: [], several: false, rehearsal: null, video: null };

  // What a press did stays in view for a while; what went wrong stays until the next press.
  let clearNotice = null;
  function notice(text, tone = '') {
    clearTimeout(clearNotice); setText('notice', text); $('notice').dataset.tone = tone;
    if (tone === 'success') clearNotice = setTimeout(() => notice(''), NOTICE_MS);
  }
  function toggle(element, text) { if (element.textContent !== text) element.textContent = text; }
  // Rebuilt only when it changed, so a screen reader is not sent it again; the keyboard stays where it was.
  // What he drags is never drawn again under his hand.
  const drawn = new Map(); let dragged = null;
  function fill(container, key, build) {
    if (dragged || drawn.get(container) === key) return;
    const focus = container.contains(document.activeElement) ? document.activeElement.dataset.focus : null;
    drawn.set(container, key); container.replaceChildren(...build());
    if (focus) [...container.querySelectorAll('[data-focus]')].find(element => element.dataset.focus === focus)?.focus({ preventScroll: true });
  }
  function make(tag, className, text) { const element = document.createElement(tag); if (className) element.className = className; if (text !== undefined) element.textContent = text; return element; }

  // A PC set up without video output plays the same, but nothing leaves it: never called sending.
  const videoOff = () => (active()?.runtime?.output ?? catalog.video) === 'none';
  // What is on now. The rows of the game on now belong to the chosen game only when it is that game.
  const active = () => state?.active || null;
  const onNow = () => !!active() && active().eventId === chosen;
  const rowOf = n => { const rows = active()?.runtime?.outputs; return Array.isArray(rows) ? rows.find(row => row?.number === n) || null : null; };
  const running = () => Array.isArray(active()?.runtime?.lineup) ? active().runtime.lineup.filter(item => item && gameId(item.id) && OUTPUTS.includes(item.output)) : [];
  // The item an output is on, and the place inside it: "picture 2 of 6".
  function shownOn(n) {
    const row = rowOf(n); if (row?.state !== 'showing' || !whole(row.item)) return null;
    let place = row.item;
    for (const item of running().filter(value => value.output === n)) {
      if (!whole(item.count)) return null;
      if (place <= item.count) return { id: item.id, number: place, of: item.count };
      place -= item.count;
    }
    return null;
  }
  // The live pictures: until when each output's picture is live, and since when each was last seen or first looked for.
  const LIVE_MS = 90, LIVE_IDLE_MS = 250, LIVE_AGAIN_MS = 5000, LIVE_LATE_MS = 4000, GETTING_MS = 8000, LIVE_FRESH_MS = 2000;
  const live = { until: new Map(), since: new Map(), seen: [0, 0, 0], here: true };
  const sends = n => { const row = rowOf(n); return !!row && !row.empty && (row.windowOpen === true || row.state === 'faulted'); };
  const showingItem = id => onNow() && OUTPUTS.some(n => shownOn(n)?.id === id);
  const items = () => lineupOf === chosen && lineup ? lineup.items : [];
  // Where an item plays in the game on now: undefined when that game does not have it yet.
  const runsOn = id => running().find(item => item.id === id)?.output;
  const waits = item => onNow() && item.state === 'READY' && (runsOn(item.id) ?? null) !== item.output;
  const linedUp = n => items().filter(item => item.output === n);
  // The items an output has both here and in the game on now, but in another order there.
  function newOrder(n) {
    const here = linedUp(n).map(item => item.id).filter(id => runsOn(id) === n), there = running().filter(item => item.output === n && here.includes(item.id)).map(item => item.id);
    return onNow() && here.some((id, index) => id !== there[index]);
  }
  const lifecycle = () => !!state?.operation || !!state?.preparing || !!state?.physicalBarrier;
  const free = () => online && !P.blocked() && !!csrf && !!state && !state.closed && !busy && !window.PiRaidersBar?.stopping();
  // One output starting again holds back only itself: the others play on.
  const playable = n => free() && (state.operation === 'restarting' || !lifecycle()) && active()?.cleanup === 'open' && rowOf(n)?.ready === true;
  const deadGame = () => !!active() && state.expectedSelection !== endedSelection && (active().cleanup === 'failed' || active().cleanup === 'open' && active().runtime?.restartsExhausted === true && active().runtime.ready !== true && active().runtime.preparing === false);

  // An item to choose or drag. Not every browser drags a real button, so this is one by role.
  function handle(className, item, focus, movable) {
    const element = make('div', className); element.setAttribute('role', 'button'); element.tabIndex = 0;
    element.dataset.item = item.id; element.dataset.focus = focus; element.draggable = movable; element.setAttribute('aria-pressed', String(docked && item.id === selected));
    return element;
  }
  function chip(item) {
    const row = make('li'), button = handle('chip', item, 'chip ' + item.id, free() && !showingItem(item.id));
    button.append(make('span', 'chip-name', item.name)); row.append(button); return row;
  }
  const graphicWhy = item => W.say(W.GRAPHIC, item.code, W.GRAPHIC_GENERAL);
  const length = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  const videoWhy = item => W.say(W.VIDEO, item.code, W.VIDEO_GENERAL);
  function videoNote(item, showing) {
    if (showing) return 'Video, on now';
    if (item.state !== 'READY') return item.code === 'VIDEO_ARRIVING' ? 'Video, still arriving' : 'Video, can’t play';
    return item.video.seconds === null ? 'Video' : 'Video, ' + length(item.video.seconds);
  }
  function itemNote(item, n) {
    const shown = onNow() ? shownOn(n) : null;
    if (item.video && (shown?.id === item.id || !waits(item) || item.state !== 'READY')) return videoNote(item, shown?.id === item.id);
    if (item.graphic && shown?.id === item.id) return 'Graphic, on now';
    if (item.graphic && item.state !== 'READY') return item.code === 'GRAPHIC_ARRIVING' ? 'Graphic, still arriving' : item.code === 'GRAPHIC_NO_STANDINGS' ? 'Graphic, no standings yet' : 'Graphic, can’t play';
    if (shown?.id === item.id) return 'On now, picture ' + shown.number + ' of ' + shown.of;
    if (item.state !== 'READY') return W.game({ state: item.state, counts: {} }).label;
    if (waits(item)) return runsOn(item.id) === undefined ? 'Waits for the new lineup' : 'Plays here once the new lineup is used';
    return item.graphic ? 'Graphic' : item.pictures ? pictures(item.pictures) : 'Ready';
  }
  function lineupRow(item, n, index) {
    const showing = onNow() && shownOn(n)?.id === item.id, row = make('li'), name = handle('item', item, 'item ' + item.id, free() && !showing), play = make('button', showing ? 'play' : 'primary play', showing ? 'Replay' : 'Play');
    const number = make('span', 'item-number', String(index + 1)); number.setAttribute('aria-hidden', 'true');
    row.dataset.showing = String(showing);
    name.append(number, make('span', 'item-name', item.name), make('span', 'item-note', itemNote(item, n)));
    play.type = 'button'; play.dataset.play = item.id; play.dataset.output = String(n); play.dataset.focus = 'play ' + item.id;
    play.setAttribute('aria-label', (showing ? 'Replay ' : 'Play ') + item.name + ' on Output ' + n);
    play.disabled = !onNow() || !playable(n) || runsOn(item.id) !== n;
    row.append(name, play); return row;
  }

  // An output's box: what it is sending now. Without that it says so, and shows what was chosen to play instead.
  function drawStage(n) {
    const row = rowOf(n), open = sends(n), showing = row?.state === 'showing', isLive = open && live.until.get(n) > performance.now(), getting = open && !isLive && !videoOff() && live.here && !(performance.now() - live.since.get(n) >= GETTING_MS);
    const picture = part(n, 'picture'), shown = showing ? shownOn(n) : null;
    const item = shown && onNow() ? items().find(item => item.id === shown.id) : null, graphic = item?.graphic;
    const source = isLive || getting || item?.video ? null : graphic ? graphic.picture && '/game-day/graphic/' + graphic.picture : showing && whole(row.item) && TAG.test(row.deck) ? '/game-day/output/' + n + '/' + row.item + '/' + row.deck : null;
    if (source !== (picture.getAttribute('src') || null)) { picture.dataset.bad = 'false'; if (source) picture.src = source; else picture.removeAttribute('src'); }
    const visible = !!source && picture.dataset.bad !== 'true'; picture.hidden = !visible;
    picture.alt = visible && graphic ? 'The sample picture of the graphic on Output ' + n : visible ? 'Picture ' + (shown?.number ?? row.item) + ', chosen for Output ' + n : '';
    part(n, 'live').hidden = part(n, 'live-word').hidden = !isLive;
    part(n, 'stage-text').hidden = visible || isLive;
    const note = part(n, 'stage-note'); note.hidden = !open || isLive || getting && showing || videoOff() && !(visible && graphic);
    toggle(note, getting && !showing ? 'Getting the live picture…' : videoOff() ? 'Sample picture, not the live words.' : visible && graphic ? 'No live picture. Sample, not the live words.' : visible ? 'No live picture. This one was chosen.' : 'No live picture');
    toggle(part(n, 'stage-text'), getting && showing ? 'Getting the live picture…' : row?.state === 'faulted' ? 'Not known' : showing ? item?.video ? 'Video' : 'No preview' : open && row.state === 'pattern' ? 'Test pattern' : open && row.state === 'delay' ? 'Weather delay' : open ? 'Black' : 'Not sending');
  }

  function drawOutput(n) {
    const row = rowOf(n), used = !!row && !row.empty, open = used && row.windowOpen === true, showing = row?.state === 'showing';
    const [text, tone] = W.OUTPUT[!used ? 'off' : row.state === 'faulted' ? 'faulted' : !open ? 'off' : showing ? videoOff() ? 'here' : 'showing' : ['pattern', 'delay'].includes(row.state) ? row.state : 'black'];
    const pill = part(n, 'state'); toggle(pill, text); pill.dataset.tone = tone;
    drawStage(n);
    for (const button of panels.get(n).querySelectorAll('[data-action]')) {
      button.disabled = button.dataset.action === 'stop' ? !csrf || P.blocked() || !used : !playable(n) || !whole(row.item) || !showing;
    }
    const pills = open && videoOff() ? [W.NDI.off] : open ? [W.NDI[row.sending === true ? 'sending' : 'not-sending'], W.own(W.NETWORK, row.seenOnNetwork), W.own(W.BOARD, row.board) || W.BOARD['not-confirmed']].filter(Boolean) : [];
    fill(part(n, 'pills'), JSON.stringify(pills), () => pills.map(([words, tone]) => { const item = make('li', 'pill', words); item.dataset.tone = tone; return item; }));
    const gaveUp = used && row.gaveUp === true && active().cleanup === 'open', again = panels.get(n).querySelector('[data-restart]');
    // Never really disabled, and its output's name takes the keyboard when it goes: he is not sent back to the top of the page.
    if (!gaveUp && document.activeElement === again) $('output-' + n + '-name').focus({ preventScroll: true });
    again.hidden = !gaveUp; again.setAttribute('aria-disabled', String(!!restarting || !free() || lifecycle())); again.setAttribute('aria-busy', String(restarting === n)); toggle(again, restarting === n ? 'Starting…' : 'Start Output ' + n + ' again');
    const others = OUTPUTS.some(other => other !== n && rowOf(other) && !rowOf(other).empty && rowOf(other).gaveUp !== true);
    const problem = gaveUp ? 'Output ' + n + ' stopped and can’t start again by itself. Look at its display, then start it again here.' + (others ? ' The other outputs play on.' : '') : used && row.state === 'faulted' && (!deadGame() || active().cleanup === 'failed') ? 'Output ' + n + ' has a fault and may show anything. Look at its display. ' + (row.lastError ? explain(row.lastError) : '') : used && row.lastError ? explain(row.lastError) : '';
    part(n, 'problem').hidden = !problem; toggle(part(n, 'problem'), problem);
    const mine = linedUp(n), key = JSON.stringify([mine, mine.map(item => itemNote(item, n)), docked && selected, free(), playable(n), mine.map(item => [runsOn(item.id) === n, showingItem(item.id)]), onNow()]);
    fill(part(n, 'lineup'), key, () => mine.length ? mine.map((item, index) => lineupRow(item, n, index)) : [make('li', 'nothing', 'Nothing lined up. Drop an item here.')]);
  }

  // Only what no output has: an item on an output is in that output's lineup, and nowhere twice.
  function drawTray() {
    const all = items(), off = all.filter(item => item.output === null);
    const why = !chosen ? (picked ? 'No media is assigned to this game.' : 'No game is chosen.') : lineupOf !== chosen ? 'Reading this game’s media…' : all.length ? 'Every item is on an output. Drop one here to take it off.' : 'This game has no media yet.';
    $('tray').dataset.off = String(off.length > 0);
    fill($('tray-items'), JSON.stringify([off, docked && selected, why, free(), off.map(item => showingItem(item.id))]), () => off.length ? off.map(chip) : [make('li', 'nothing', why)]);
  }

  // What he types in a graphic stays in its boxes until he presses Update, whatever arrives meanwhile.
  const typing = new Map();
  // Words an Update could not bring to the output: they may be kept on this PC already, so the button stays.
  const unsent = new Map(), NOT_KEPT = ['GRAPHIC_NOT_READY', 'GRAPHIC_FIELD_UNKNOWN', 'GRAPHIC_TEXT_REFUSED', 'GRAPHIC_NEEDS_STANDINGS', 'GRAPHIC_NOT_SAVED'];
  const typed = (item, field) => typing.get(chosen + ' ' + item.id)?.[field.name] ?? field.value;
  function fieldBox(item, field, index) {
    const box = make('div', 'graphic-field'), id = 'graphic-field-' + index, label = make('label', '', field.label), input = make(field.kind === 'textarea' ? 'textarea' : field.kind === 'dropdown' ? 'select' : 'input');
    label.htmlFor = id; input.id = id; input.dataset.field = field.name; input.dataset.focus = 'field ' + field.name;
    if (field.kind === 'textarea') input.rows = 3;
    else if (field.kind === 'dropdown') input.append(...[...(field.choices.some(choice => choice.value === '') ? [] : [{ value: '', label: 'None' }]), ...field.choices].map(choice => { const option = make('option', '', choice.label || choice.value); option.value = choice.value; return option; }));
    else { input.type = 'text'; input.spellcheck = false; }
    if (field.kind === 'color') { input.placeholder = '#1A2B3C'; input.maxLength = 7; } else if (field.kind !== 'dropdown') input.maxLength = 500;
    box.append(label, input);
    const says = field.private ? 'Stays on this PC.' : field.name === 'standings' ? 'One line for each school, best first: place|code|school|district|overall|line last week|color. Like 1|ABC|Example High|3-0|5-1||' : '';
    if (says) { const note = make('small', 'support', says); note.id = id + '-note'; input.setAttribute('aria-describedby', note.id); box.append(note); }
    return box;
  }
  function drawGraphic(item, showing) {
    const fields = item?.graphic?.fields || null;
    $('graphic-form').hidden = !fields; $('graphic-problem').hidden = !item?.graphic && !item?.video || item.state === 'READY';
    if (item?.graphic && item.state !== 'READY') setText('graphic-problem', graphicWhy(item));
    if (item?.video && item.state !== 'READY') setText('graphic-problem', videoWhy(item));
    if (!fields) return;
    fill($('graphic-fields'), JSON.stringify([item.id, fields.map(({ value, sent, ...field }) => field)]), () => fields.map((field, index) => fieldBox(item, field, index)));
    for (const input of $('graphic-fields').querySelectorAll('[data-field]')) { const value = typed(item, fields.find(field => field.name === input.dataset.field)); if (input.value !== value) input.value = value; }
    const changed = fields.some(field => typed(item, field) !== field.value);
    const again = unsent.has(chosen + ' ' + item.id);
    // Never disabled: it would drop the keyboard's place while an Update is on its way.
    $('graphic-update').hidden = !fields.length; $('graphic-update').setAttribute('aria-disabled', String(!free() || !changed && !again)); $('graphic-update').setAttribute('aria-busy', String(busy === 'graphic'));
    setText('graphic-about', !fields.length ? 'This graphic has nothing to fill in.' : again && !changed ? 'The last Update did not go through. Press Update again.' : changed ? (showing ? 'Not on the output yet. Press Update.' : 'Not kept yet. Press Update.') : showing ? 'This is what the output shows.' : item.state !== 'READY' ? 'It plays once its standings are filled in.' : 'It plays with these words. They count for this game only.');
  }
  function sendGraphic() {
    const item = items().find(value => value.id === selected), key = chosen + ' ' + selected, fields = item?.graphic?.fields; if (!fields || !free()) return;
    const values = Object.fromEntries(fields.filter(field => typed(item, field) !== field.value || unsent.get(key)?.includes(field.name)).map(field => [field.name, typed(item, field)])); if (!Object.keys(values).length) return;
    const on = showingItem(item.id);
    void press('graphic', { eventId: chosen, itemId: item.id, values }, 'Updating ' + item.name + '…', on ? item.name + ' is updated on its output.' : item.name + ' keeps these words for this game.', value => {
      if (!value.ok) { if (!NOT_KEPT.includes(value.code)) unsent.set(key, Object.keys(values)); return; }
      unsent.delete(key);
      for (const field of fields) if (Object.hasOwn(values, field.name)) field.value = values[field.name];
      const left = Object.fromEntries(Object.entries(typing.get(key) || {}).filter(([name, text]) => text !== values[name])); if (Object.keys(left).length) typing.set(key, left); else typing.delete(key);
    });
  }

  function drawSelected() {
    const item = items().find(value => value.id === selected) || null;
    // It goes with its item, and the keyboard goes back to the game, not to the top of the page.
    if (!item) { selected = null; docked = false; if ($('selected').contains(document.activeElement)) $('game-name').focus({ preventScroll: true }); $('selected').hidden = true; return; }
    $('selected').hidden = !docked; setText('selected-name', item.name);
    const plays = onNow() ? runsOn(item.id) : undefined, row = plays ? rowOf(plays) : null, shown = plays ? shownOn(plays) : null, showing = shown?.id === item.id;
    setText('selected-place', showing && (item.graphic || item.video) ? 'On Output ' + plays + ' now.' : showing ? 'On Output ' + plays + ' now. Slide ' + shown.number + ' of ' + shown.of + '.'
      : (item.output === null ? 'Not on an output.' : 'Lined up on Output ' + item.output + '.') + (item.pictures ? ' ' + pictures(item.pictures) + '.' : '') + (item.video && item.state === 'READY' ? ' ' + videoNote(item, false) + '. ' + W.VIDEO_END[item.video.atEnd] + (item.video.sound ? ' Its sound is sent.' : ' No sound.') : '') + (item.state === 'READY' || item.graphic || item.video ? '' : ' ' + W.game({ state: item.state, counts: {} }).label + '.'));
    drawGraphic(item, showing); $('slideshow').hidden = !!item.graphic || !!item.video;
    for (const button of document.querySelectorAll('[data-move]')) {
      const here = (button.dataset.move === 'none' ? null : Number(button.dataset.move)) === item.output;
      button.setAttribute('aria-pressed', String(here)); button.disabled = !free() || showing;
    }
    const beside = item.output === null ? [] : linedUp(item.output), at = beside.indexOf(item);
    $('place').hidden = beside.length < 2;
    if (beside.length > 1) {
      setText('place-now', 'Number ' + (at + 1) + ' of ' + beside.length + ' on Output ' + item.output + '.');
      // Never disabled: at the end of the list, or while it is being moved, the keyboard keeps its place.
      for (const button of document.querySelectorAll('[data-shift]')) button.setAttribute('aria-disabled', String(!free() || showing || !beside[at + Number(button.dataset.shift)]));
    }
    const seconds = active()?.runtime?.autoMs;
    setText('auto', Number.isFinite(seconds) && onNow() ? 'Auto (' + Math.round(seconds / 1000) + ' seconds)' : 'Auto');
    for (const mode of ['auto', 'manual']) $(mode).setAttribute('aria-pressed', String(row?.mode === mode));
    for (const id of ['auto', 'manual', 'reload-media']) $(id).disabled = !plays || !playable(plays);
  }

  // How the game on this PC is going, for its title and for its line in the list: "On now" only while it can play.
  function onState(now) {
    const runtime = now.runtime, over = Date.now() >= Date.parse(now.productionWindow?.end), end = clock(Date.parse(now.productionWindow?.end)), opens = clock(windowStart(now));
    const as = (label, tone, detail) => ({ label, tone, detail });
    if (deadGame()) return as('Stopped', 'bad', now.cleanup === 'failed' ? 'It could not be closed, so nothing can play yet.' : 'Its graphics stopped and could not start again.');
    if (now.cleanup === 'closing') return as('Closing', 'wait', 'Another game can start when it is closed.');
    if (over) return as('Over', 'wait', now.rehearsal === true ? 'The rehearsal is over. It closes by itself.' : 'This game’s time is over, so nothing can play. It closes by itself.');
    if (runtime?.windowAllowed !== true) return as('Ready', 'good', 'Its outputs turn on when its window opens' + (opens ? ' at ' + opens : '') + '.');
    if (runtime.ready !== true) return as('Starting', 'wait', 'Its graphics are starting. This can take a minute.');
    if (now.rehearsal === true) return as('Rehearsal', 'wait', '');
    return as('On now', 'good', end ? 'Its outputs turn off by themselves at ' + end + '.' : '');
  }
  // Each game with how far its media is: he sees it without opening the game.
  const GAME_TONE = { READY: 'good', LOADING: 'wait', WAITING: 'wait', COULD_NOT_LOAD: 'bad', UNKNOWN: 'wait' };
  function gamePill(row) {
    if (row.id && row.id === active()?.eventId) { const said = onState(active()); return [said.label, said.tone]; }
    if (row.rehearsal) return ['Always ready', 'good'];
    if (!row.listed) return null;
    const said = W.game(row.row), c = row.row?.counts, part = said.state === 'LOADING' && c?.ready ? ' · ' + c.ready + ' of ' + (c.ready + c.loading) : '';
    return [said.label + part, GAME_TONE[said.state] || ''];
  }
  function gameRow(row) {
    const item = make('li', row.rehearsal ? 'practice' : ''), button = make('button', 'game-row'), text = make('span', 'game-text'), pill = gamePill(row);
    button.type = 'button'; button.dataset.game = button.dataset.focus = row.key; if (row.key === picked) button.setAttribute('aria-current', 'true');
    text.append(make('span', 'game-title', row.name), ...(row.day ? [make('span', 'game-day', row.day)] : [])); button.append(text);
    if (pill) { const state = make('span', 'pill', pill[0]); state.dataset.tone = pill[1]; button.append(state); }
    item.append(button); return item;
  }
  function look(key) { byHand = true; picked = key; buildGames(); draw(); }
  function drawGame() {
    const game = games.find(row => row.key === picked) || null, now = active();
    $('game-select').disabled = !games.length;
    const none = gamesRead ? sourceMode ? 'The Scheduler lists no coming games for this PC' : 'No events are set up on this PC' : 'Reading the games…', real = games.some(row => !row.rehearsal);
    const options = [...(real ? [] : [['', none]]), ...games.map(row => [row.key, row.label])], listed = JSON.stringify([gamesRead, options]);
    if ($('game-select').dataset.options !== listed) {
      $('game-select').dataset.options = listed;
      $('game-select').replaceChildren(...options.map(([value, text]) => { const option = make('option', '', text); option.value = value; option.disabled = !value && games.length > 0; return option; }));
    }
    if (game && $('game-select').value !== game.key) $('game-select').value = game.key;
    $('game-select').title = game?.label || '';
    setText('game-name', game ? game.name : 'Game Day'); setText('game-date', game?.day || '');
    fill($('games'), JSON.stringify([picked, gamesRead, games.map(row => [row.key, row.label, gamePill(row)])]), () => [...(real ? [] : [make('li', 'nothing', none.endsWith('…') ? none : none + '.')]), ...games.map(gameRow)]);
    const away = !!now && !!game && !onNow(); if (!away && $('elsewhere').contains(document.activeElement)) $('game-name').focus({ preventScroll: true });
    $('elsewhere').hidden = !away;
    if (away) setText('elsewhere-text', 'You are looking at ' + game.name + '. The pictures and the buttons on each output are still ' + now.displayName + (onState(now).label === 'On now' ? ', the game on now.' : '.')); if (away) setText('elsewhere-back', onState(now).label === 'On now' ? 'Back to the game on now' : 'Back to ' + now.displayName);
    let label = '', detail = '';
    if (onNow()) {
      const said = onState(now); label = said.label + '.'; detail = said.detail;
    } else if (game?.rehearsal) {
      label = 'Always ready.'; detail = 'Made-up teams to practice with. It needs no game, no Scheduler and no internet.';
    } else if (game) {
      const words = game.listed ? W.game(game.row) : null;
      label = words ? words.label + '.' : game.id ? 'Ready.' : ''; detail = (words?.detail ? words.detail + ' ' : '') + (now ? '' : game.id && (!words || ['READY', 'LOADING'].includes(game.row?.state) && game.row.code !== 'HELD_IN_GAME') ? catalog.byItself && !catalog.left.includes(game.id) ? 'Its outputs turn on by themselves in its window.' : catalog.several && catalog.left.includes(game.id) ? 'Choose it below to turn on its outputs.' : 'Its outputs turn on when you press Start NDI output now in Settings › NDI outputs.' : '');
    }
    setText('game-label', label); setText('game-detail', detail);
    setText('counts-for', game?.rehearsal ? 'It counts for the rehearsal media only.' : 'It counts for this game only.'); $('scheduler-waits').hidden = !!game?.rehearsal;
  }
  const windowStart = now => Date.parse(now.productionWindow?.start) - (now.productionWindow?.prewarmMinutes || 0) * 60000;
  function clock(at) { return Number.isFinite(at) ? new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', ...(new Date(at).toDateString() === new Date().toDateString() ? {} : { weekday: 'short' }) }) : ''; }

  // Several games are in their window: nothing is turned on until he says which one.
  function drawChoice() {
    const rows = catalog.several && active()?.runtime?.windowAllowed !== true ? games.filter(row => row.id && catalog.left.includes(row.id)) : [], box = $('choose-game');
    if (!rows.length && box.contains(document.activeElement)) $('notice').focus({ preventScroll: true });
    box.hidden = !rows.length;
    fill($('choose-games'), JSON.stringify(rows.map(row => [row.id, row.label])), () => rows.map(row => {
      const item = make('li'), button = make('button', 'primary', row.label); button.type = 'button'; button.dataset.focus = button.dataset.choose = row.id;
      button.setAttribute('aria-label', 'Turn on the outputs for ' + row.label); item.append(button); return item;
    }));
    for (const button of box.querySelectorAll('button')) button.setAttribute('aria-disabled', String(!free() || lifecycle()));
  }
  function choose(id) {
    const row = games.find(value => value.id === id); if (!row || !free() || lifecycle()) return;
    void press('start', { eventId: id, ...tuple() }, 'Turning on the outputs for ' + row.name + '. This can take a minute.', 'The outputs are turning on for ' + row.name + '. They stay black until you press Play on an item.', value => { if (value.ok) { catalog.several = false; byHand = true; picked = row.key; } });
  }

  function drawGraphicsNote() {
    const about = lineupOf === chosen ? lineup?.graphics : null, codes = about?.missingLogos || [], named = codes.map((code, index) => about.missingNames[index]).filter(Boolean), other = codes.length - named.length;
    const all = named.concat(other ? [(other === 1 ? 'a school' : other + ' schools') + ' with no name yet'] : []), whose = all.length > 1 ? all.slice(0, -1).join(', ') + ' and ' + all.at(-1) : all.join('');
    const said = [about?.code ? W.say(W.GRAPHICS, about.code, W.GRAPHICS_GENERAL) : '', codes.length ? (codes.length === 1 ? 'The logo of ' + whose + ' is' : 'The logos of ' + whose + ' are') + ' not on this PC, so this game’s graphics play without ' + (codes.length === 1 ? 'it' : 'them') + '. See Settings › Logos.' : ''].filter(Boolean).join(' ');
    $('graphics-note').hidden = !said; setText('graphics-note', said);
  }
  // Never taken for the game itself: it says so, and when it ends, as long as it is on.
  function drawRehearsal() {
    const now = active(), on = now?.rehearsal === true && now.cleanup === 'open', box = $('rehearsal');
    if (!on && box.contains(document.activeElement)) $('notice').focus({ preventScroll: true });
    box.hidden = !on;
    if (on) setText('rehearsal-text', 'This is a rehearsal. ' + (videoOff() ? W.VIDEO_OFF : 'What you play shows on the displays.') + ' The outputs turn off by themselves at ' + clock(Date.parse(now.productionWindow?.end)) + ', and always before a game.');
    $('end-rehearsal').setAttribute('aria-disabled', String(!free() || lifecycle()));
    // The media that is always ready starts here; a rehearsal with a real game's media starts in Settings.
    const offer = $('rehearse'), ready = !active() && !!chosen && chosen === catalog.rehearsal?.id;
    if (!ready && offer.contains(document.activeElement)) (on ? $('end-rehearsal') : $('notice')).focus({ preventScroll: true });
    offer.hidden = !ready;
    if (ready) setText('rehearse-text', 'Every picture says REHEARSAL. Starting turns the outputs on for 30 minutes, or until a game is near. They stay black until you press Play. ' + (videoOff() ? W.VIDEO_OFF : 'What you play then shows on the displays.'));
    $('start-rehearsal').setAttribute('aria-disabled', String(!free() || lifecycle())); $('start-rehearsal').setAttribute('aria-busy', String(busy === 'rehearse')); setText('start-rehearsal', busy === 'rehearse' ? 'Starting…' : 'Start the rehearsal');
  }
  // Two real schools in the rehearsal's graphics. It is told to this PC only, never to the Scheduler.
  let matchup = null, practised = false, sending = null, nextPair = null, matchupSeq = 0;
  // What the lists hold now, sent or not yet.
  const pairNow = () => nextPair || sending || [matchup.home, matchup.away];
  const schoolOf = code => matchup?.schools.find(school => school.code === code);
  // What each school is called on this page: its name, with its mascot or a number when two are alike. Never its code.
  function withLabels(schools) {
    const twins = (list, of) => { const seen = new Map(); for (const one of list) seen.set(of(one), (seen.get(of(one)) || 0) + 1); return one => seen.get(of(one)) > 1; };
    const plain = schools.map(school => ({ ...school, label: school.name || 'No name yet' })), alike = twins(plain, school => school.label);
    const full = plain.map(school => (alike(school) && school.mascot ? { ...school, label: school.label + ' ' + school.mascot } : school)), still = twins(full, school => school.label), count = new Map();
    return full.map(school => { if (!still(school)) return school; const n = (count.get(school.label) || 0) + 1; count.set(school.label, n); return { ...school, label: school.label + ' (' + n + ')' }; });
  }
  function drawMatchup() {
    const box = $('matchup'), on = !!matchup && !!chosen && chosen === catalog.rehearsal?.id, enough = on && matchup.schools.length > 1, pair = enough ? [schoolOf(matchup.home), schoolOf(matchup.away)] : [];
    if (!on && box.contains(document.activeElement)) $('notice').focus({ preventScroll: true });
    box.hidden = !on; if (!on) return;
    $('matchup-schools').hidden = !enough || !matchup.graphics;
    const bare = pair.filter(school => school && !school.logo).map(school => school.label), unnamed = matchup.schools.filter(school => !school.name).length;
    setText('matchup-text', !enough ? 'This PC has ' + (matchup.schools.length ? 'only one school' : 'no schools') + ' to choose from yet. They come from the Scheduler with the school logos, which Setup turns on.'
      : !matchup.graphics ? 'This PC has ' + matchup.schools.length + ' schools but no matchup graphic yet. Add its .ograf.zip file here, or line it up for a game in the Scheduler.'
      : 'Any two schools in the graphics on Output 1, for practice only. A graphic that is on changes at once; press Replay to see it come in again. These graphics do not say REHEARSAL on them.' + (bare.length ? ' No logo on this PC: ' + bare.join(', ') + '.' : '') + (unnamed ? ' ' + (unnamed === 1 ? '1 school has' : unnamed + ' schools have') + ' no name on this PC yet. The names come from Library › Schools in the Scheduler.' : ''));
    const names = matchup.schools.map(school => [school.code, school.label + (school.logo ? '' : ' · no logo')]);
    for (const [id, code] of [['matchup-home', matchup.home], ['matchup-away', matchup.away]]) {
      fill($(id), JSON.stringify(names), () => names.map(([value, text]) => { const option = make('option', '', text); option.value = value; return option; }));
      if (code && busy !== 'matchup' && $(id).value !== code) $(id).value = code;
    }
    // Never `disabled`: that would take the keyboard away from him in the middle of the list.
    for (const id of ['matchup-home', 'matchup-away', 'matchup-next', 'matchup-swap']) $(id).setAttribute('aria-disabled', String(!free()));
    $('matchup-add').setAttribute('aria-disabled', String(!free() || !!active()));
  }
  function sendMatchup(home, away) {
    // Quick presses in the list: only the last one counts.
    if (matchup && busy === 'matchup') { nextPair = [home, away]; return; }
    if (!matchup || !free() || !schoolOf(home) || !schoolOf(away)) return drawMatchup();
    const said = schoolOf(home).label + ' and ' + schoolOf(away).label;
    sending = [home, away]; matchupSeq++;
    void press('matchup', { home, away }, 'Changing the matchup…', 'The matchup is ' + said + '.', value => { if (value.ok) matchup = { ...matchup, home, away }; })
      .then(() => { const wanted = nextPair; sending = nextPair = null; if (wanted) sendMatchup(...wanted); });
  }
  // The other select steps aside: a school never plays itself.
  $('matchup-home').addEventListener('change', event => { const home = event.target.value, [was, away] = pairNow(); sendMatchup(home, home === away ? was : away); });
  $('matchup-away').addEventListener('change', event => { const away = event.target.value, [home, was] = pairNow(); sendMatchup(away === home ? was : home, away); });
  $('matchup-swap').addEventListener('click', () => { if (matchup) sendMatchup(pairNow()[1], pairNow()[0]); });
  // Two schools not shown yet with each press, so a few presses show every logo.
  $('matchup-next').addEventListener('click', () => {
    if (!matchup) return;
    const all = matchup.schools, at = Math.max(...pairNow().map(code => all.findIndex(school => school.code === code))), next = n => all[(at + n) % all.length].code;
    sendMatchup(next(1), next(2));
  });
  $('matchup-add').addEventListener('click', () => { if (free() && !active()) $('matchup-file').click(); else if (free()) notice(explain('OUTPUTS_IN_USE'), 'error'); });
  $('matchup-file').addEventListener('change', event => {
    const file = event.target.files[0]; event.target.value = ''; if (!file || !free()) return;
    if (file.size > 41943040) { notice(explain('GRAPHIC_TOO_LARGE'), 'error'); return; }
    void press('matchup-graphic', new Blob([file]), 'Adding the graphic…', value => str(value.newer) ? 'The graphic is added, but this PC has a newer version of it, ' + value.newer + '. A rehearsal shows that one.' : matchup?.schools.length > 1 ? 'The graphic is added. It is on Output 1 in the next rehearsal.' : 'The graphic is added. A rehearsal shows it once this PC has two schools.');
  });
  async function readMatchup() {
    const captured = ++matchupSeq, value = await P.read('matchup').catch(() => null), own = value?.matchup;
    if (captured !== matchupSeq || !value?.ok) return;
    matchup = own && Array.isArray(own.schools) ? { home: str(own.home), away: str(own.away), graphics: whole(own.graphics) || 0, schools: withLabels(own.schools.filter(school => school && /^[A-Z0-9]{1,12}$/.test(school.code)).map(school => ({ code: school.code, name: str(school.name), mascot: str(school.mascot), logo: school.logo === true }))) } : null;
    draw();
  }
  $('start-rehearsal').addEventListener('click', () => {
    if (!free() || lifecycle() || !catalog.rehearsal) return;
    void press('rehearse', { eventId: catalog.rehearsal.id, ...tuple() }, 'Turning on the outputs for the rehearsal. This can take a minute.', 'The rehearsal is on. The outputs are black until you press Play on an item.');
  });
  $('end-rehearsal').addEventListener('click', () => {
    if (!free() || lifecycle()) return;
    void press('end-rehearsal', tuple(), 'Ending the rehearsal…', 'The rehearsal is over. The outputs are off.');
  });
  function draw() {
    drawGame(); drawChoice(); drawRehearsal(); drawMatchup(); drawTray(); drawGraphicsNote(); for (const n of OUTPUTS) drawOutput(n); drawSelected();
    const waiting = items().filter(waits), some = OUTPUTS.some(n => ['showing', 'pattern', 'delay', 'faulted'].includes(rowOf(n)?.state)), alive = active()?.cleanup === 'open' && !deadGame();
    const reordered = OUTPUTS.filter(newOrder);
    $('pending').hidden = !waiting.length && !reordered.length || !alive;
    setText('pending-text', busy === 'use-moves' ? 'Setting up the new lineup. The outputs stay black for about a minute.' : (waiting.length ? (waiting.length === 1 ? 'One item' : waiting.length + ' items') + ' moved or became ready. ' + (waiting.length === 1 ? 'It' : 'They') + ' can’t play until the new lineup is used; the rest plays on. ' : '')
      + (reordered.length ? 'Next and Previous on ' + reordered.map(outputName).join(' and ') + ' follow the old order until the new lineup is used. ' : '')
      + 'Using it keeps every output black for about a minute' + (some ? ', so stop them all first. A break in the game is the best time.' : '.'));
    $('use-moves').disabled = !free() || lifecycle() || some; $('use-moves').setAttribute('aria-busy', String(busy === 'use-moves'));
    const dead = deadGame(); if (!dead) endAsk = false;
    $('dead-event').hidden = !dead;
    if (dead) {
      setText('dead-event-text', endAsk ? 'End ' + active().displayName + '' + (active().cleanup === 'failed' ? '? Look at each display: an output may still show something.' : '? The outputs stay black.') + ' To play again, start a game in Settings › NDI outputs.' : (active().cleanup === 'failed' ? active().displayName + ' could not be closed, and nothing can play until it is.' : 'The graphics of ' + active().displayName + ' stopped and nothing will start them again.') + ' End it, then start it again in Settings › NDI outputs.');
      $('end-dead').hidden = endAsk; $('end-dead-confirm').hidden = !endAsk;
      const can = free() && !lifecycle(); $('end-dead').disabled = !can; $('end-dead-yes').disabled = !can; $('end-dead-no').disabled = ending;
      setText('end-dead-yes', ending ? 'Ending…' : 'End this game');
    }
    const button = state?.lastButton;
    setText('last-button', button && Number.isSafeInteger(button.gpi) && Number.isFinite(button.at) ? 'Last button from the switcher: ' + W.heard(button, clock(button.at)) : 'No button from the switcher yet.');
    if (sourceMode) {
      $('source-problem').hidden = !catalog.problem; if (catalog.problem) setText('source-problem-text', W.say(W.SOURCE, catalog.problem, W.SOURCE_GENERAL));
      $('source-set-aside').hidden = !catalog.setAside.length;
      fill($('source-set-aside-list'), JSON.stringify(catalog.setAside), () => catalog.setAside.map(name => make('li', '', (name ?? 'One game') + ' can’t be shown: the Scheduler sent it in a form this PC can’t read. The rest is fine.')));
    }
  }

  // The Scheduler keeps a game in its list for two weeks after it. One with media goes when this PC says it is finished
  // (its saved window can end later than the list's); one without, or still
  // waiting for the Scheduler, goes when its window ends (never one he is asked to choose).
  function gameOver(event) {
    const end = Date.parse(event.timingProposal?.broadcastWindow?.endsAt);
    return Number.isFinite(end) && end <= Date.now();
  }
  // Which game the page is on: his choice, else the game on now, else the next one with something to play.
  function buildGames() {
    const known = new Set(), rows = [], loading = catalog.loading, now = active(), today = new Date().toLocaleDateString('en-CA');
    const add = (id, name, date, row, index, over = false) => {
      if (id) { if (known.has(id)) return; known.add(id); }
      if ((row?.state === 'FINISHED' || over && (!id || row?.state === 'WAITING' && !catalog.left.includes(id))) && id !== now?.eventId) return;
      const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T12:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) : '';
      rows.push({ key: id || 'none-' + index, id, name, date: date || '', day, row, listed: row !== undefined, label: name + (day ? ' · ' + day : '') });
    };
    catalog.events.forEach((event, index) => { const row = loading?.games.find(row => row?.eventKey === event.eventKey) || null; add(gameId(row?.gameId ?? loading?.selections.find(item => item?.eventKey === event.eventKey)?.gameId), event.displayName, event.eventDate, row, index, gameOver(event)); });
    for (const event of catalog.own) add(event.eventId, event.displayName, '', undefined, 0);
    if (now && now.eventId !== catalog.rehearsal?.id && gameId(now.eventId)) add(now.eventId, now.displayName, '', undefined, 0);
    // Last in the list, and the page opens on it only when there is no game at all.
    const practice = catalog.rehearsal && { key: catalog.rehearsal.id, id: catalog.rehearsal.id, name: catalog.rehearsal.name, date: '', day: '', listed: false, label: catalog.rehearsal.name, rehearsal: true };
    games = practice ? [...rows, practice] : rows;
    if (!byHand || !games.some(row => row.key === picked)) picked = (games.find(row => row.id && row.id === now?.eventId) || rows.find(row => row.id && row.date >= today) || rows.find(row => row.id && !row.date) || rows.at(-1) || practice)?.key ?? null;
    const id = games.find(row => row.key === picked)?.id || null;
    if (id !== chosen) { chosen = id; selected = null; void readLineup(); }
    // The rehearsal that is on can be chosen before the list that names it is read.
    const practising = !!id && id === catalog.rehearsal?.id; if (practising && !practised) void readMatchup(); practised = practising;
  }

  function validState(value) { return value && typeof value === 'object' && Number.isSafeInteger(value.expectedSelection) && value.expectedSelection >= 0 && (value.expectedEventId === null || typeof value.expectedEventId === 'string'); }
  // An answer asked for before a press never lands after it.
  // Asked for one at a time, and only while he can see the page: a slow connection gets fewer pictures, never late ones.
  async function lookLive() {
    const late = new AbortController(), timer = setTimeout(() => late.abort(), LIVE_LATE_MS);
    try {
      const response = await fetch('/game-day/live/' + live.seen.join('-'), { credentials: 'same-origin', cache: 'no-store', signal: late.signal });
      if (!response.ok || response.redirected || !response.headers.get('content-type')?.includes('octet-stream')) throw Error();
      const bytes = await response.arrayBuffer(), start = 4 + new DataView(bytes).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, start - 4)));
      let at = start;
      for (const { number, serial, size } of head.pictures) {
        const drawn = await createImageBitmap(new Blob([new Uint8Array(bytes, at, size)], { type: 'image/jpeg' })), canvas = part(number, 'live'); at += size;
        if (canvas.width !== drawn.width || canvas.height !== drawn.height) { canvas.width = drawn.width; canvas.height = drawn.height; }
        canvas.getContext('2d').drawImage(drawn, 0, 0); drawn.close(); live.seen[number - 1] = serial;
      }
      return { here: head.here === true, held: head.held, on: head.live.map((n, i) => [n, head.ages[i]]).filter(([n]) => OUTPUTS.includes(n) && live.seen[n - 1]) };
    } finally { clearTimeout(timer); }
  }
  let liveTimer = null, liveBusy = false, staleTimer = null;
  // Drawn again when the next picture gets too old, also when no further answer ever comes.
  function drawStages() {
    clearTimeout(staleTimer); for (const n of OUTPUTS) drawStage(n);
    const now = performance.now(), next = [...live.until.values()].filter(at => at > now);
    if (next.length) staleTimer = setTimeout(drawStages, Math.min(...next) - now + 20);
  }
  async function keepLive() {
    if (liveBusy) return;
    liveBusy = true; clearTimeout(liveTimer);
    const began = performance.now(), wanted = document.hidden || P.blocked() || videoOff() ? [] : OUTPUTS.filter(sends); let next = LIVE_IDLE_MS, on = [], held = 0;
    for (const n of OUTPUTS) if (!wanted.includes(n)) live.since.delete(n); else if (!live.since.has(n)) live.since.set(n, began);
    if (wanted.length) {
      try { const found = await lookLive(); live.here = found.here; on = found.on; held = found.held; next = found.here ? Math.max(0, LIVE_MS - (performance.now() - began)) : LIVE_AGAIN_MS; }
      catch { next = LIVE_IDLE_MS; }
    }
    // The time the answer was on its way makes a picture older; the time the server waited for it is in its age already.
    live.until = new Map(on.map(([n, age]) => [n, began + held + LIVE_FRESH_MS - age]));
    for (const [n, until] of live.until) if (until > performance.now()) live.since.set(n, performance.now());
    drawStages();
    liveBusy = false; liveTimer = setTimeout(keepLive, next);
  }
  document.addEventListener('visibilitychange', () => void keepLive());

  const readState = P.every(POLL_MS, async () => {
    const captured = epoch;
    try {
      const value = await P.read('state');
      if (captured !== epoch) { void readState(); return; }
      if (!value.ok || !validState(value.state)) throw Error();
      state = value.state; online = true; buildGames();
      if ($('notice').textContent === 'Reading what is on now…') notice('');
    } catch { if (captured === epoch) online = false; }
    draw();
  });

  const FIELDS = ['textfield', 'textarea', 'dropdown', 'color'];
  function graphicOf(value) {
    if (!value) return null;
    return { picture: typeof value.picture === 'string' && /^graphic-[a-f0-9]{64}$/.test(value.picture) ? value.picture : null,
      fields: Array.isArray(value.fields) ? value.fields.filter(field => field && str(field.name) && FIELDS.includes(field.kind) && typeof field.value === 'string')
        .map(field => ({ name: field.name, label: str(field.label) || 'Text', kind: field.kind, value: field.value, private: field.private === true, choices: Array.isArray(field.choices) ? field.choices : [] })) : null };
  }
  function videoOf(value) {
    return value ? { seconds: Number.isSafeInteger(value.seconds) && value.seconds >= 0 ? value.seconds : null, atEnd: W.own(W.VIDEO_END, value.atEnd) ? value.atEnd : 'black', sound: value.sound === true } : null;
  }
  async function readLineup() {
    const game = chosen, seq = ++lineupSeq; if (!game) { draw(); return; }
    if (game === catalog.rehearsal?.id) void readMatchup();
    const value = await P.read('lineup/' + game).catch(() => null);
    if (seq !== lineupSeq || game !== chosen) return;
    if (value?.ok && Array.isArray(value.lineup?.items)) {
      lineupOf = game;
      const about = value.lineup.graphics;
      lineup = { graphics: about ? { code: str(about.code), missingLogos: Array.isArray(about.missingLogos) ? about.missingLogos.filter(code => /^[A-Z0-9]{1,12}$/.test(code)) : [], missingNames: Array.isArray(about.missingNames) ? about.missingNames.map(name => str(name)) : [] } : null, items: value.lineup.items.filter(item => item && gameId(item.id) && str(item.name) && (item.output === null || OUTPUTS.includes(item.output)))
        .map(item => ({ id: item.id, name: item.name, output: item.output, pictures: whole(item.pictures), state: W.own(W.GAME, item.state) ? item.state : 'WAITING', code: str(item.code), graphic: graphicOf(item.graphic), video: videoOf(item.video) })) };
    } else if (value && !value.ok && value.code === 'NOT_FOUND') { lineupOf = game; lineup = { items: [] }; }
    draw();
  }

  // The Scheduler's games, all of them, read again only when its list changed.
  async function readCatalog(summary) {
    const events = []; let offset = 0;
    for (let page = 0; page < PAGES && offset !== null; page++) {
      const value = await P.read('source/events', { revision: summary.revision, offset, limit: PAGE });
      if (!value.ok || value.revision !== summary.revision || !Array.isArray(value.events)) { catalog.problem = value.ok ? 'CATALOG_UNAVAILABLE' : value.code; return; }
      events.push(...value.events.filter(row => row && str(row.eventKey, 128) && str(row.displayName))); offset = whole(value.nextOffset);
    }
    catalog.events = events; catalog.revision = summary.revision; catalog.problem = null;
  }
  // The list is asked for once by itself when this PC has not read it yet.
  let asked = false;
  async function askScheduler() {
    asked = true;
    const value = await P.read('source/refresh', {}).catch(error => ({ ok: false, code: error.code }));
    return value.ok || value.code === 'CATALOG_REFRESH_SUPERSEDED' ? null : value.code;
  }
  const readGames = P.every(GAMES_MS, async () => {
    const [own, turnOn, loading, status] = await Promise.all([P.read('events').catch(() => null), P.read('outputs').catch(() => null), ...(sourceMode ? [P.read('source/loading').catch(() => null), P.read('source/status').catch(() => null)] : [])]);
    if (turnOn?.ok) { const own = turnOn.rehearsal; catalog.rehearsal = gameId(own?.eventId) && str(own.displayName) ? { id: own.eventId, name: own.displayName } : null; catalog.video = str(turnOn.video); }
    if (turnOn?.ok && turnOn.outputs) { catalog.byItself = turnOn.outputs.mode !== 'manual'; /* One that could not turn on is tried again by itself. */ catalog.left = Array.isArray(turnOn.outputs.left) && ['LEFT_TO_OPERATOR', 'SEVERAL_TO_CHOOSE'].includes(turnOn.outputs.code) ? turnOn.outputs.left : []; catalog.several = turnOn.outputs.code === 'SEVERAL_TO_CHOOSE'; }
    if (own?.ok && Array.isArray(own.events)) {
      catalog.own = own.events.filter(row => row?.status === 'available' && gameId(row.eventId) && str(row.displayName)); catalog.ownBad = own.events.filter(row => row?.status === 'invalid').length;
      if (!sourceMode && catalog.ownBad) notice(catalog.ownBad === 1 ? 'One event on this PC could not be read. Correct it, then read the events again.' : catalog.ownBad + ' events on this PC could not be read. Correct them, then read the events again.', 'error');
    } else if (own && !sourceMode) notice(explain('CATALOG_INVALID'), 'error');
    if (sourceMode) {
      const value = loading?.ok ? loading.loading : null;
      catalog.loading = value && Array.isArray(value.games) && Array.isArray(value.selections) ? value : null;
      const summary = status?.ok && status.catalog?.available === true ? status.catalog.catalog : null;
      if (summary && HEX.test(summary.revision)) {
        catalog.setAside = Array.isArray(summary.setAsideEvents) ? summary.setAsideEvents.slice(0, 64).map(row => str(row?.displayName)) : [];
        if (summary.revision !== catalog.revision || catalog.problem) await readCatalog(summary).catch(() => { catalog.problem = 'CONNECTION_LOST'; });
      } else if (status?.ok) { catalog.events = []; catalog.revision = null; const code = status.status?.catalog?.code; catalog.problem = !code || code === 'CATALOG_NOT_READ' ? null : code; if (!asked && csrf) { const problem = await askScheduler(); if (problem) catalog.problem = problem; else void readGames(); } }
    }
    gamesRead = !!own || !!loading; buildGames(); await readLineup();
  });

  // One press at a time; Stop goes through the bar and never waits for one.
  function press(route, body, waiting, done, after) {
    if (!free()) return Promise.resolve();
    epoch++; busy = route; notice(waiting); draw();
    return P.read(route, body, true).catch(error => ({ ok: false, code: error.code })).then(value => {
      if (value.ok) notice(typeof done === 'function' ? done(value) : done, 'success'); else notice(explain(value.code), 'error');
      after?.(value);
    }).finally(() => { busy = null; epoch++; draw(); void readState(); void readLineup(); document.dispatchEvent(new Event('piraiders-changed')); });
  }
  const tuple = () => ({ expectedEventId: state.expectedEventId, expectedSelection: state.expectedSelection });
  const DONE = { previous: 'Previous picture on ', next: 'Next picture on ', auto: 'Pictures change by themselves on ', manual: 'Pictures change only when you press on ', reload: 'The newest pictures are ready on ' };
  function command(action, output) {
    if (action === 'stop') { void window.PiRaidersBar.stop(output); return; }
    void press('command', { action, output, ...tuple() }, 'Sending it to Output ' + output + '…', (['next', 'previous'].includes(action) && items().some(item => (item.graphic || item.video) && item.output === output) ? action === 'next' ? 'Next on ' : 'Previous on ' : DONE[action]) + 'Output ' + output + '.');
  }
  function play(id, output) {
    const item = items().find(value => value.id === id); if (!item || !state) return;
    selected = id;
    void press('command', { action: 'launch', output, item: id, ...tuple() }, 'Playing ' + item.name + ' on Output ' + output + '…', item.name + ' is on Output ' + output + '.');
  }
  // Not one of the page's presses: the other outputs stay in reach while this one starts.
  function startAgain(n) {
    if (restarting || !free() || lifecycle()) return;
    restarting = n; notice('Starting Output ' + n + ' again. This can take a minute.'); draw();
    void P.read('restart-output', { output: n, ...tuple() }, true).catch(error => ({ ok: false, code: error.code })).then(value => {
      if (value.ok) notice('Output ' + n + ' is starting again with its newest pictures. It stays black until you press Play on an item.', 'success'); else notice(W.say({ ...W.COMMAND, ...W.COMMAND_RESTART }, value.code), 'error');
    }).finally(() => { restarting = 0; epoch++; draw(); void readState(); document.dispatchEvent(new Event('piraiders-changed')); });
  }
  function move(id, output) {
    const item = items().find(value => value.id === id); if (!item || item.output === output) return;
    selected = id;
    if (showingItem(id)) { notice(explain('ON_AIR'), 'error'); draw(); return; }
    void press('move', { eventId: chosen, itemId: id, output }, 'Moving ' + item.name + '…', output === null ? item.name + ' is off the outputs.' : item.name + ' is lined up on ' + outputName(output) + '.', value => { if (value.ok) item.output = output; });
  }

  // To another place on an output: just before or just after an item there, by name, because the list may have changed since it was drawn.
  function place(id, output, { before: next, after: last }) {
    const item = items().find(value => value.id === id); if (!item) return;
    const drawnFrom = lineup, before = linedUp(output).map(value => value.id), order = before.filter(value => value !== id), at = next ? order.indexOf(next) : order.indexOf(last) + 1;
    if (next ? at < 0 : at < 1) { move(id, output); return; }
    order.splice(at, 0, id);
    if (item.output === output && order.every((value, index) => value === before[index])) return;
    selected = id;
    if (showingItem(id)) { notice(explain('ON_AIR'), 'error'); draw(); return; }
    void press('move', { eventId: chosen, itemId: id, output, order }, 'Moving ' + item.name + '…', item.name + ' is number ' + (at + 1) + ' on ' + outputName(output) + '.', value => {
      // Read again meanwhile, or another game now: the read that follows shows it.
      if (!value.ok || lineup !== drawnFrom) return;
      const all = lineup.items, own = order.map(key => all.find(row => row.id === key)); item.output = output;
      lineup.items = all.map(row => row.output === output ? own.shift() : row);
    });
  }

  // Dragging: a chip or a lineup item onto an output, or back onto the tray.
  const target = event => dragged ? event.target.closest?.('[data-drop]') : null;
  // Over an output's list: the place among its items. Over its picture or buttons: no place, so the item keeps its own.
  function spot(drop, y) {
    const list = drop?.querySelector('.lineup'); if (!list || y < list.getBoundingClientRect().top) return null;
    const rows = [...list.children].filter(row => { const own = row.querySelector('[data-item]'); return own && own.dataset.item !== dragged; });
    const at = rows.findIndex(row => { const box = row.getBoundingClientRect(); return y < box.top + box.height / 2; });
    return { before: rows[at] || null, after: at < 0 && rows.at(-1) || null };
  }
  function mark(element, y) {
    for (const drop of document.querySelectorAll('[data-drop]')) drop.classList.toggle('dropping', drop === element);
    const where = element ? spot(element, y) : null;
    for (const row of document.querySelectorAll('.lineup > li')) { row.classList.toggle('drop-before', row === where?.before); row.classList.toggle('drop-after', row === where?.after); }
  }
  document.addEventListener('dragstart', event => {
    const from = event.target.closest?.('[data-item]'); if (!from) return;
    dragged = from.dataset.item; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', from.querySelector('.item-name, .chip-name').textContent);
    document.body.dataset.dragging = 'true';
  });
  document.addEventListener('dragover', event => { const drop = target(event); mark(drop, event.clientY); if (drop) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } });
  document.addEventListener('drop', event => { const drop = target(event); if (!drop) return; event.preventDefault(); const n = drop.dataset.drop === 'tray' ? null : Number(drop.dataset.drop), where = spot(drop, event.clientY); const name = row => row?.querySelector('[data-item]').dataset.item; if (where) place(dragged, n, { before: name(where.before), after: name(where.after) }); else move(dragged, n); });
  document.addEventListener('dragend', () => { dragged = null; mark(null); delete document.body.dataset.dragging; draw(); });

  $('main').addEventListener('click', event => {
    const button = event.target.closest('button, [role=button]'); if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return;
    const { item, play: playing, move: to, shift, action, restart } = button.dataset;
    if (item) { docked = true; selected = item; draw(); }
    else if (restart) startAgain(Number(restart));
    else if (playing) play(playing, Number(button.dataset.output));
    else if (to) move(selected, to === 'none' ? null : Number(to));
    else if (shift) { const own = items().find(value => value.id === selected); const beside = linedUp(own.output)[linedUp(own.output).indexOf(own) + Number(shift)].id; place(selected, own.output, shift === '1' ? { after: beside } : { before: beside }); }
    else if (action) { const n = Number(button.closest('.output')?.dataset.output) || runsOn(selected); if (n) command(action, n); }
  });
  // Closed by its button or Escape: the keyboard goes back to the item.
  function undock() {
    const inside = $('selected').contains(document.activeElement); docked = false; draw();
    if (inside) (document.querySelector('.lineup [data-item="' + selected + '"], .chips [data-item="' + selected + '"]') || $('game-name')).focus({ preventScroll: true });
  }
  $('selected-close').addEventListener('click', undock);
  // In a very small window the open item can cover what Tab reaches: then it closes, so he sees which button Enter presses.
  $('main').addEventListener('keyup', event => {
    const at = document.activeElement; if (event.key !== 'Tab' || !docked || $('selected').contains(at)) return;
    const a = at.getBoundingClientRect(), over = $('selected').getBoundingClientRect(); if (a.bottom > over.top && a.right > over.left && a.left < over.right) undock();
  });
  $('main').addEventListener('keydown', event => { if (event.key === 'Escape' && docked && !$('selected').hidden) undock(); });
  $('main').addEventListener('keydown', event => { if ((event.key === 'Enter' || event.key === ' ') && event.target.dataset.item) { event.preventDefault(); event.target.click(); } });
  $('graphic-fields').addEventListener('input', event => { const name = event.target.dataset.field, key = chosen + ' ' + selected; if (name) { typing.set(key, { ...typing.get(key), [name]: event.target.value }); drawSelected(); } });
  $('graphic-form').addEventListener('submit', event => { event.preventDefault(); sendGraphic(); });
  for (const n of OUTPUTS) part(n, 'picture').addEventListener('error', event => { event.target.dataset.bad = 'true'; draw(); });
  $('game-select').addEventListener('change', event => look(event.target.value));
  $('games').addEventListener('click', event => { const key = event.target.closest('[data-game]')?.dataset.game; if (key) look(key); });
  $('elsewhere-back').addEventListener('click', () => { const row = games.find(value => value.id && value.id === active()?.eventId); if (row) look(row.key); });
  $('choose-games').addEventListener('click', event => { const id = event.target.closest('[data-choose]')?.dataset.choose; if (id) choose(id); });
  $('use-moves').addEventListener('click', () => { void press('use-moves', tuple(), 'Setting up the new lineup. This can take a minute.', 'The new lineup is in use. Press Play on an item.'); });
  $('end-dead').addEventListener('click', () => { endAsk = true; draw(); $('dead-event-text').focus({ preventScroll: true }); });
  $('end-dead-no').addEventListener('click', () => { endAsk = false; draw(); $('end-dead').focus(); });
  $('end-dead-yes').addEventListener('click', () => {
    const selection = state.expectedSelection; ending = true;
    void press('end-dead', tuple(), 'Ending the game…', 'Ended. The outputs stay black.', value => { ending = false; endAsk = false; if (value.ok) endedSelection = selection; }).then(() => { ($('dead-event').hidden ? $('game-name') : $('end-dead')).focus({ preventScroll: true }); });
  });
  $(sourceMode ? 'source-refresh' : 'refresh-events').addEventListener('click', async event => {
    const button = event.currentTarget; button.disabled = true; button.setAttribute('aria-busy', 'true');
    const code = sourceMode ? await askScheduler() : null;
    await readGames(); if (code) { catalog.problem = code; draw(); }
    button.disabled = false; button.removeAttribute('aria-busy');
    if (sourceMode && !code) notice('The Scheduler’s list is up to date.', 'success');
  });
  $('weather-open').addEventListener('click', () => { const board = $('weather-board'); board.open = !board.open; $('weather-open').setAttribute('aria-expanded', String(board.open)); if (board.open) { board.scrollIntoView({ block: 'nearest' }); board.querySelector('summary').focus({ preventScroll: true }); } });
  // Closed, the panel is gone; the button in the heading is its one way in.
  $('weather-board').addEventListener('toggle', event => { $('weather-open').setAttribute('aria-expanded', String(event.target.open)); if (!event.target.open && (event.target.contains(document.activeElement) || document.activeElement === document.body)) $('weather-open').focus({ preventScroll: true }); });
  $('reload-page').addEventListener('click', () => location.reload());
  document.addEventListener('piraiders-stopping', () => { epoch++; draw(); });
  document.addEventListener('piraiders-changed', () => { epoch++; void readState(); });
  void P.read('this-pc').then(value => {
    const buttons = value.ok ? value.pc?.switcherButtons : null; if (!buttons) return;
    for (const label of document.querySelectorAll('[data-gpi]')) { const gpi = buttons[label.closest('.output').dataset.output]?.[label.dataset.gpi]; if (Number.isSafeInteger(gpi)) { if (label.dataset.gpi === 'launch') label.append('From the top: '); label.append(make('small', '', 'GPI ' + gpi)); } }
  }, () => {});
  if (!csrf) P.showConnection('csrf');
  draw();
  void keepLive();
})();
