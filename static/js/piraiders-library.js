'use strict';
// Library: every media on this PC, and a test play in this browser. The page only
// reads; it has no way to send anything to an output.
(() => {
  const P = window.PiRaidersPage, { setText, sourceMode } = P;
  const $ = id => document.getElementById(id);
  const RUN_MS = 5000;
  const whole = value => Number.isSafeInteger(value) && value >= 0;
  const picture = (id, number) => '/game-day/library/' + id + '/' + number;
  const pictures = count => count === 1 ? '1 picture' : count + ' pictures';
  const games = count => count === null ? 'Games not known now' : count === 0 ? 'Not lined up in a coming game' : 'Lined up in ' + (count === 1 ? '1 game' : count + ' games');
  const valid = row => row && /^media-[a-f0-9]{40}$/.test(row.id) && typeof row.name === 'string' && Number.isSafeInteger(row.pictures) && row.pictures > 0 && (row.games === null || Number.isSafeInteger(row.games) && row.games >= 0);
  const validGraphic = row => row && /^graphic-[a-f0-9]{64}$/.test(row.id) && typeof row.name === 'string' && (row.games === null || Number.isSafeInteger(row.games) && row.games >= 0);
  const validVideo = row => row && /^video-[a-f0-9]{64}$/.test(row.id) && typeof row.name === 'string' && whole(row.seconds) && (row.games === null || whole(row.games));
  const span = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  let shown = null;

  const test = { id: null, count: 0, number: 1, timer: null };
  function show(number) {
    test.number = (number - 1 + test.count) % test.count + 1;
    $('test-problem').hidden = true; $('test-picture').hidden = false;
    $('test-picture').src = picture(test.id, test.number); $('test-picture').alt = 'Picture ' + test.number;
    setText('test-place', 'Picture ' + test.number + ' of ' + test.count);
    if (test.count > 1) new Image().src = picture(test.id, test.number % test.count + 1);
  }
  function run(on) {
    clearInterval(test.timer); test.timer = on ? setInterval(() => show(test.number + 1), RUN_MS) : null;
    $('test-run').setAttribute('aria-pressed', String(on)); setText('test-run', on ? 'Pause' : 'Play');
    // While it runs by itself a screen reader is not told every picture.
    $('test-place').setAttribute('aria-live', on ? 'off' : 'polite');
  }
  function open(row) {
    leaveGraphic(); leaveVideo(); Object.assign(test, { id: row.id, count: row.pictures });
    setText('test-heading', 'Test play: ' + row.name);
    for (const id of ['test-previous', 'test-run', 'test-next']) $(id).hidden = row.pictures === 1;
    $('test-play').hidden = false; run(false); show(1);
    $('test-heading').focus({ preventScroll: true }); $('test-play').scrollIntoView({ block: 'nearest' });
  }
  // A graphic plays its real package in a frame of its own; the frame says what happened.
  const GRAPHIC_SAYS = { playing: 'Playing with sample words.', stopped: 'Stopped.', failed: 'This graphic did not play here. Press Play to try again.' };
  const graphic = { on: false, timer: null };
  new ResizeObserver(([stage]) => { $('graphic-frame').style.transform = 'scale(' + Math.min(stage.contentRect.width / 1920, stage.contentRect.height / 1080) + ')'; }).observe($('graphic-frame').parentElement);
  function toFrame(word) { clearTimeout(graphic.timer); $('graphic-frame').contentWindow.postMessage(word, '*'); }
  function said(word) { if (word === 'playing' || word === 'stopped') { graphic.on = word === 'playing'; graphic.open = true; } else graphic.on = graphic.open = false; clearTimeout(graphic.timer); setText('graphic-run', graphic.on ? 'Stop' : 'Play'); setText('test-place', GRAPHIC_SAYS[word]); }
  addEventListener('message', event => { if (graphic.id && event.source === $('graphic-frame').contentWindow && Object.hasOwn(GRAPHIC_SAYS, event.data?.graphicTest)) said(event.data.graphicTest); });
  async function openGraphic(row) {
    run(false); leaveVideo(); test.id = graphic.id = row.id; graphic.row = row; graphic.on = graphic.open = false;
    setText('test-heading', 'Test play: ' + row.name); setText('test-place', 'Loading…'); setText('graphic-run', 'Play');
    for (const id of ['test-previous', 'test-run', 'test-next', 'test-picture', 'test-problem']) $(id).hidden = true;
    $('graphic-run').hidden = false; $('test-play').hidden = false; $('graphic-frame').hidden = false;
    $('test-heading').focus({ preventScroll: true }); $('test-play').scrollIntoView({ block: 'nearest' });
    const value = await P.read('graphic-test/' + row.id).catch(() => null); if (graphic.id !== row.id) return;
    if (value?.ok && /^\/piraiders\/media\/test-[a-f0-9]{64}$/.test(value.frame)) { frame(value.frame); graphic.timer = setTimeout(() => said('failed'), 15000); graphic.open = true; } else said('failed');
  }
  // A new frame each time: changing the address of one would add a step to the browser's Back button.
  function frame(src) {
    const old = $('graphic-frame'), next = old.cloneNode(false); next.removeAttribute('src'); if (src) next.src = src; old.replaceWith(next);
  }
  function leaveGraphic() { clearTimeout(graphic.timer); graphic.id = null; graphic.open = false; $('graphic-frame').hidden = $('graphic-run').hidden = true; frame(null); }
  $('graphic-run').addEventListener('click', () => graphic.open ? toFrame(graphic.on ? 'stop' : 'play') : void openGraphic(graphic.row));

  // A browser plays most MP4 files; what it can't show may still play on the outputs.
  function openVideo(row) {
    run(false); leaveGraphic(); test.id = row.id;
    setText('test-heading', 'Test play: ' + row.name); setText('test-place', 'Video, ' + span(row.seconds));
    for (const id of ['test-previous', 'test-run', 'test-next', 'test-picture', 'test-problem', 'video-problem']) $(id).hidden = true;
    $('test-play').hidden = false; $('test-video').hidden = false; $('test-video').src = '/game-day/video/' + row.id;
    $('test-heading').focus({ preventScroll: true }); $('test-play').scrollIntoView({ block: 'nearest' });
  }
  function leaveVideo() { $('test-video').hidden = $('video-problem').hidden = true; if ($('test-video').hasAttribute('src')) { $('test-video').pause(); $('test-video').removeAttribute('src'); $('test-video').load(); } }
  const noVideo = () => { if ($('test-video').hasAttribute('src')) { $('test-video').hidden = true; $('video-problem').hidden = false; } };
  $('test-video').addEventListener('error', noVideo);
  // Some browsers play only the sound of a kind they don't know.
  $('test-video').addEventListener('loadedmetadata', () => { if (!$('test-video').videoWidth) noVideo(); });

  function close() {
    if ($('test-play').hidden) return;
    const id = test.id; run(false); leaveGraphic(); leaveVideo(); test.id = null; $('test-play').hidden = true; $('test-picture').removeAttribute('src');
    ($('library-list').querySelector('[data-media="' + id + '"]') || $('main')).focus();
  }
  $('test-picture').addEventListener('error', () => { if (test.id) { $('test-picture').hidden = true; $('test-problem').hidden = false; } });
  $('test-previous').addEventListener('click', () => show(test.number - 1));
  $('test-next').addEventListener('click', () => show(test.number + 1));
  $('test-run').addEventListener('click', () => run(!test.timer));
  $('test-close').addEventListener('click', close);
  $('test-play').addEventListener('keydown', event => { if (event.key === 'Escape') close(); });

  function line(row) {
    const item = document.createElement('li'), image = document.createElement(row.video ? 'span' : 'img'), text = document.createElement('div'), name = document.createElement('h2'), about = document.createElement('p'), button = document.createElement('button');
    if (row.video) { image.className = 'library-video'; image.textContent = 'Video'; image.setAttribute('aria-hidden', 'true'); }
    else { image.src = row.graphic ? '/game-day/graphic/' + row.id : picture(row.id, 1); image.alt = ''; image.loading = 'lazy'; image.decoding = 'async'; }
    name.textContent = row.name; about.textContent = (row.video ? 'Video, ' + span(row.seconds) : row.graphic ? 'Graphic' : pictures(row.pictures)) + ' · ' + games(row.games);
    button.type = 'button'; button.textContent = 'Test play'; button.dataset.media = row.id; button.setAttribute('aria-label', 'Test play ' + row.name);
    button.addEventListener('click', () => row.video ? openVideo(row) : row.graphic ? void openGraphic(row) : open(row));
    text.append(name, about); item.append(image, text, button); return item;
  }
  function draw(library) {
    const media = Array.isArray(library?.media) ? library.media.filter(valid) : [], rows = [...media, ...(Array.isArray(library?.graphics) ? library.graphics.filter(validGraphic).map(row => ({ ...row, graphic: true })) : []), ...(Array.isArray(library?.videos) ? library.videos.filter(validVideo).map(row => ({ ...row, video: true })) : [])], key = JSON.stringify([rows, library?.more]);
    if (key === shown) return;
    const focused = document.activeElement?.dataset?.media; shown = key;
    $('library-list').replaceChildren(...rows.map(line));
    setText('library-note', !sourceMode ? 'This PC plays its own events. They are on Game Day.' : !rows.length ? 'No media is on this PC yet. It is copied here by itself once the Scheduler lines it up.'
      : rows.length === 1 && !library.more ? '1 media on this PC' : (rows.length + (library.more || 0)) + ' media on this PC' + (library.more ? '. The first ' + rows.length + ' are listed.' : ''));
    if (focused) $('library-list').querySelector('[data-media="' + focused + '"]')?.focus();
  }
  P.every(10000, async () => {
    const value = await P.read('library').catch(() => null);
    if (value?.ok) draw(value.library); else if (shown === null) setText('library-note', 'The media on this PC could not be read. PiRaiders tries again by itself.');
  });

  // What played: one game's record. The numbers are the PC's; the page only adds them up.
  const played = { games: '', chosen: null, value: null, shown: '' };
  const clock = at => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const exact = at => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const day = at => new Date(at).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const short = at => new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' });
  function length(ms) {
    const all = Math.round(ms / 1000), hours = Math.floor(all / 3600), minutes = Math.floor(all / 60) % 60, seconds = all % 60;
    return [hours && hours + ' h', minutes && minutes + ' min', (seconds || !all) && !hours && seconds + ' sec'].filter(Boolean).join(' ');
  }
  const validPlayed = value => value && typeof value.name === 'string' && whole(value.startMs) && Array.isArray(value.items) && value.items.every(name => typeof name === 'string') && Array.isArray(value.runs) && value.runs.every(run => Array.isArray(run) && run.length === 4 && run.every(whole) && run[0] < value.items.length);
  function make(tag, text) { const element = document.createElement(tag); if (text !== undefined) element.textContent = text; return element; }
  function drawPlayed() {
    const { value } = played, key = JSON.stringify(value); if (key === played.shown) return; played.shown = key;
    const totals = new Map(), date = at => new Date(at).toDateString();
    // A game that was moved to another day after something had played says the day with each time.
    const days = (value?.runs || []).some(run => date(run[2]) !== date(value.runs[0][2])), on = (at, how) => (days ? short(at) + ', ' : '') + how(at);
    for (const [item, output, from, to] of value?.runs || []) {
      const row = totals.get(item) || { name: value.items[item], outputs: new Set(), times: 0, first: from, last: to, ms: 0 }; totals.set(item, row);
      row.outputs.add(output); row.times++; row.first = Math.min(row.first, from); row.last = Math.max(row.last, to); row.ms += to - from;
    }
    $('played-items').replaceChildren(...[...totals.values()].sort((a, b) => b.ms - a.ms).map(row => {
      const item = make('li'), text = make('div');
      text.append(make('h3', row.name), make('p', 'Output ' + [...row.outputs].sort().join(' and ') + ' · ' + (row.times === 1 ? 'once' : row.times + ' times') + ' · ' + on(row.first, clock) + ' to ' + on(row.last, clock)));
      item.append(text, make('b', length(row.ms))); return item;
    }));
    $('played-each').hidden = !totals.size;
    $('played-runs').replaceChildren(...(value?.runs || []).map(([item, output, from, to]) => make('li', on(from, exact) + ' to ' + exact(to) + ' · ' + value.items[item] + ' · Output ' + output)));
  }
  async function readPlayed() {
    const list = await P.read('played').catch(() => null);
    if (!list?.ok || !Array.isArray(list.games)) { setText('played-note', played.value ? 'This may be old: it could not be read now. PiRaiders tries again by itself.' : 'This could not be read. PiRaiders tries again by itself.'); return; }
    const games = list.games.filter(game => game && typeof game.eventId === 'string' && /^[a-z0-9-]{1,64}$/.test(game.eventId) && typeof game.name === 'string' && whole(game.startMs)), key = JSON.stringify(games);
    if (!games.some(game => game.eventId === played.chosen)) played.chosen = games[0]?.eventId || null;
    if (key !== played.games) { played.games = key; $('played-game').replaceChildren(...games.map(game => { const option = make('option', game.name + ' · ' + day(game.startMs)); option.value = game.eventId; return option; })); }
    $('played-controls').hidden = !games.length; if (!played.chosen) { played.value = null; drawPlayed(); setText('played-note', 'Nothing has played in a game yet.'); return; }
    $('played-game').value = played.chosen;
    const chosen = played.chosen, value = await P.read('played/' + chosen).catch(() => null); if (chosen !== played.chosen) return;
    if (!value?.ok || !validPlayed(value.played)) { played.value = null; drawPlayed(); $('played-save').disabled = true; setText('played-note', 'This game’s list could not be read. PiRaiders tries again by itself.'); return; }
    played.value = value.played; $('played-save').disabled = false; drawPlayed(); setText('played-note', value.played.full === true ? 'The list is full, so what played after ' + clock(Math.max(...value.played.runs.map(run => run[2]))) + ' is not in it.' : '');
  }
  const againPlayed = P.every(10000, readPlayed);
  $('played-game').addEventListener('change', event => { played.chosen = event.target.value; void againPlayed(); });
  // A name that a spreadsheet would run as a formula is kept as text.
  const cell = value => '"' + String(value).replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""') + '"';
  $('played-save').addEventListener('click', () => {
    const { value } = played; if (!value) return;
    const stamp = at => { const date = new Date(at); return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0'); };
    const rows = [['Game', 'Date', 'Item', 'Output', 'On', 'Off', 'Seconds'], ...value.runs.map(([item, output, from, to]) => [value.name, stamp(from), value.items[item], output, exact(from), exact(to), Math.round((to - from) / 1000)])];
    const link = make('a'); link.href = URL.createObjectURL(new Blob(['\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n') + '\r\n'], { type: 'text/csv' })); link.download = 'What played ' + stamp(value.startMs) + '.csv';
    link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  });
  $('reload-page').addEventListener('click', () => location.reload());
})();
