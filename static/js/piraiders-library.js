'use strict';
// Library: every media on this PC, and a test play in this browser. The page only
// reads; it has no way to send anything to an output.
(() => {
  const P = window.PiRaidersPage, { setText, sourceMode } = P;
  const $ = id => document.getElementById(id);
  const RUN_MS = 5000;
  const picture = (id, number) => '/game-day/library/' + id + '/' + number;
  const pictures = count => count === 1 ? '1 picture' : count + ' pictures';
  const games = count => count === null ? 'Games not known now' : count === 0 ? 'Not lined up in a coming game' : 'Lined up in ' + (count === 1 ? '1 game' : count + ' games');
  const valid = row => row && /^media-[a-f0-9]{40}$/.test(row.id) && typeof row.name === 'string' && Number.isSafeInteger(row.pictures) && row.pictures > 0 && (row.games === null || Number.isSafeInteger(row.games) && row.games >= 0);
  const validGraphic = row => row && /^graphic-[a-f0-9]{64}$/.test(row.id) && typeof row.name === 'string' && (row.games === null || Number.isSafeInteger(row.games) && row.games >= 0);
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
    leaveGraphic(); Object.assign(test, { id: row.id, count: row.pictures });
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
    run(false); test.id = graphic.id = row.id; graphic.row = row; graphic.on = graphic.open = false;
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

  function close() {
    if ($('test-play').hidden) return;
    const id = test.id; run(false); leaveGraphic(); test.id = null; $('test-play').hidden = true; $('test-picture').removeAttribute('src');
    ($('library-list').querySelector('[data-media="' + id + '"]') || $('main')).focus();
  }
  $('test-picture').addEventListener('error', () => { if (test.id) { $('test-picture').hidden = true; $('test-problem').hidden = false; } });
  $('test-previous').addEventListener('click', () => show(test.number - 1));
  $('test-next').addEventListener('click', () => show(test.number + 1));
  $('test-run').addEventListener('click', () => run(!test.timer));
  $('test-close').addEventListener('click', close);
  $('test-play').addEventListener('keydown', event => { if (event.key === 'Escape') close(); });

  function line(row) {
    const item = document.createElement('li'), image = document.createElement('img'), text = document.createElement('div'), name = document.createElement('h2'), about = document.createElement('p'), button = document.createElement('button');
    image.src = row.graphic ? '/game-day/graphic/' + row.id : picture(row.id, 1); image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
    name.textContent = row.name; about.textContent = (row.graphic ? 'Graphic' : pictures(row.pictures)) + ' · ' + games(row.games);
    button.type = 'button'; button.textContent = 'Test play'; button.dataset.media = row.id; button.setAttribute('aria-label', 'Test play ' + row.name);
    button.addEventListener('click', () => row.graphic ? void openGraphic(row) : open(row));
    text.append(name, about); item.append(image, text, button); return item;
  }
  function draw(library) {
    const media = Array.isArray(library?.media) ? library.media.filter(valid) : [], rows = [...media, ...(Array.isArray(library?.graphics) ? library.graphics.filter(validGraphic).map(row => ({ ...row, graphic: true })) : [])], key = JSON.stringify([rows, library?.more]);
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
  $('reload-page').addEventListener('click', () => location.reload());
})();
