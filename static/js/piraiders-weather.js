'use strict';
// The weather delay. On Game Day: what a board would show, seen first, then put on and taken down by hand.
// In Settings: the window he signs in to himself, the part of the page to show, and the notice's words.
(() => {
  const W = window.PiRaidersWords, P = window.PiRaidersPage, { csrf, setText } = P, $ = id => document.getElementById(id);
  const HEX = /^[a-f0-9]{16}$/, why = code => W.say(W.WEATHER, code, W.WEATHER_GENERAL), refused = code => W.say({ ...W.COMMAND, ...W.WEATHER }, code);
  let now = null, busy = false, seen = null;
  function say(text, tone = '') { const line = $('weather-message'); line.hidden = !text; line.dataset.tone = tone; setText('weather-message', text); }
  async function press(route, body, waiting, done) {
    if (busy || !csrf || P.blocked()) return false;
    busy = true; say(waiting); draw();
    const value = await P.read(route, body, true).catch(error => ({ ok: false, code: error.code }));
    busy = false; say(value.ok ? done : refused(value.code), value.ok ? 'success' : 'warning'); void read(); return value.ok;
  }
  const board = $('weather-board'), setup = $('weather');
  const wanted = () => board ? board.open : !setup.hidden;

  // The picture he looks at is the one he agrees to, so its name changes only once it is on the screen.
  async function picture(id) {
    if (!board) return;
    const shown = $('weather-picture');
    if (!id) { seen = null; shown.hidden = true; shown.removeAttribute('src'); $('weather-covered').hidden = false; return; }
    if (id === seen) return;
    const next = new Image(); next.src = '/game-day/weather/picture/' + id;
    try { await next.decode(); } catch { return; }
    if (now?.frame !== id) return;
    shown.src = next.src; shown.hidden = false; $('weather-covered').hidden = true; seen = id;
  }
  // As on the board: long words get smaller, never the countdown.
  function fit() {
    const box = $('weather-board').querySelector('.weather-preview'), shrink = (element, from, to, over) => { for (let size = from; size >= to; size -= .5) { element.style.fontSize = size + 'cqh'; if (!over(element)) return; } };
    shrink($('weather-title'), 14, 4, element => element.scrollWidth > element.clientWidth); shrink($('weather-says'), 7, 2, element => element.offsetHeight > box.clientHeight * .23);
  }
  const outputs = () => { const active = state?.active; return active?.cleanup === 'open' && Array.isArray(active.runtime?.outputs) ? active.runtime.outputs : []; };
  let state = null;
  function draw() {
    if (!now) return;
    setText('weather-why', now.code ? why(now.code) : board ? 'The countdown is live.' : 'The page is live and its countdown can be shown.');
    $('weather-why').dataset.tone = now.code ? 'warning' : 'success';
    if (board) {
      setText('weather-title', now.title); setText('weather-says', now.message); fit();
      const sending = outputs().filter(row => row.sending === true), on = sending.filter(row => row.state === 'delay'), select = $('weather-output');
      for (const option of select.options) option.disabled = option.value !== 'all' && !sending.some(row => String(row.number) === option.value);
      if (select.selectedOptions[0]?.disabled) select.value = 'all';
      const put = $('weather-put'); setText('weather-put', seen ? 'Put it on' : 'Put it on without the countdown'); put.setAttribute('aria-disabled', String(busy || !sending.length || !csrf));
      setText('weather-on', on.length ? 'On ' + on.map(row => 'Output ' + row.number).join(', ') + ' now. Taking it down leaves the output black.' : sending.length ? 'Not on an output.' : 'No output is sending now, so it can’t be put on.');
      const down = $('weather-down'); if (!on.length && document.activeElement === down) $('weather-put').focus({ preventScroll: true }); down.hidden = !on.length;
      // On already: taking it down is what he needs next.
      down.classList.toggle('primary', !!on.length); put.classList.toggle('primary', !on.length);
    } else {
      const live = now.phase === 'live';
      $('weather-here').hidden = now.here !== false; $('weather-window').hidden = $('weather-use').hidden = $('weather-choose').hidden = now.here === false;
      setText('weather-window', now.phase === 'closed' ? 'Open the weather window' : live ? 'Go back to the weather window' : 'Show the weather window');
      $('weather-window').setAttribute('aria-disabled', String(busy)); $('weather-use').setAttribute('aria-disabled', String(busy || now.phase !== 'hands')); $('weather-choose').setAttribute('aria-disabled', String(busy || !live));
      if (!live) $('weather-crop').hidden = true;
      if (!edited) { $('weather-word-title').value = now.title; $('weather-word-message').value = now.message; }
    }
  }
  const read = P.every(1000, async () => {
    if (!wanted()) return;
    const [value, game] = await Promise.all([P.read('weather').catch(() => null), board ? P.read('state').catch(() => null) : null]);
    if (game?.ok) state = game.state; else if (board) state = null;
    if (!value?.ok) { now = null; void picture(null); setText('weather-why', why(value?.code)); $('weather-why').dataset.tone = 'warning'; if (board) $('weather-put').setAttribute('aria-disabled', 'true'); return; }
    now = value.weather; await picture(typeof now.frame === 'string' && HEX.test(now.frame) ? now.frame : null); draw();
  });

  let edited = false;
  if (board) {
    board.addEventListener('toggle', () => { if (board.open) void read(); else void picture(null); });
    $('weather-put').addEventListener('click', event => {
      if (event.currentTarget.getAttribute('aria-disabled') === 'true' || !state) return;
      const output = $('weather-output').value, withPage = seen;
      void press('weather-show', { output: output === 'all' ? 'all' : Number(output), picture: withPage, expectedEventId: state.expectedEventId, expectedSelection: state.expectedSelection }, 'Putting it on…',
        withPage ? 'The weather delay is on. Look at the display.' : 'The weather delay is on, without the countdown. Look at the display.').then(() => document.dispatchEvent(new Event('piraiders-changed')));
    });
    $('weather-down').addEventListener('click', async () => {
      // The bar says how each Stop went, and is right about it.
      say(''); await Promise.all(outputs().filter(row => row.state === 'delay').map(row => window.PiRaidersBar.stop(row.number))); void read();
    });
    return;
  }

  $('weather-window').addEventListener('click', event => { if (event.currentTarget.getAttribute('aria-disabled') !== 'true') void press('weather-window', {}, 'Opening the window…', 'The window is open. Sign in there and open the page with the countdown. Then come back and press Use this page.'); });
  $('weather-use').addEventListener('click', event => { if (event.currentTarget.getAttribute('aria-disabled') !== 'true') void press('weather-use', {}, 'Reading the page…', 'PiRaiders shows this page now. Leave its window open.'); });

  // The part of the page to show: drawn with the mouse, or typed as four numbers.
  const FIELDS = ['x', 'y', 'width', 'height'], field = name => $('weather-crop-' + name), sheet = $('weather-page'), box = $('weather-box');
  const view = () => now?.view || { width: 1280, height: 1600 };
  const typed = () => Object.fromEntries(FIELDS.map(name => [name, Number(field(name).value)]));
  function drawBox() { const crop = typed(), all = view(); box.setAttribute('x', crop.x / all.width * 100 + '%'); box.setAttribute('y', crop.y / all.height * 100 + '%'); box.setAttribute('width', crop.width / all.width * 100 + '%'); box.setAttribute('height', crop.height / all.height * 100 + '%'); }
  $('weather-choose').addEventListener('click', async event => {
    if (event.currentTarget.getAttribute('aria-disabled') === 'true') return;
    say('Taking a picture of the page…'); const next = new Image(); next.src = '/game-day/weather/page/' + Date.now();
    try { await next.decode(); } catch { say(why('WEATHER_NOT_READ'), 'warning'); return; }
    sheet.src = next.src; const crop = now?.crop || { x: 0, y: 0, width: 400, height: 200 }; for (const name of FIELDS) field(name).value = crop[name];
    $('weather-crop').hidden = false; drawBox(); say('Draw a box around the countdown, then press Save this part. Leave out everything the public should not see.');
  });
  let from = null;
  const point = event => { const rect = sheet.getBoundingClientRect(), all = view(); return { x: Math.max(0, Math.min(all.width, Math.round((event.clientX - rect.left) / rect.width * all.width))), y: Math.max(0, Math.min(all.height, Math.round((event.clientY - rect.top) / rect.height * all.height))) }; };
  const surface = $('weather-surface');
  surface.addEventListener('pointerdown', event => { from = point(event); surface.setPointerCapture(event.pointerId); event.preventDefault(); });
  surface.addEventListener('pointermove', event => { if (!from) return; const to = point(event); field('x').value = Math.min(from.x, to.x); field('y').value = Math.min(from.y, to.y); field('width').value = Math.abs(to.x - from.x); field('height').value = Math.abs(to.y - from.y); drawBox(); });
  for (const name of ['pointerup', 'pointercancel']) surface.addEventListener(name, () => { from = null; });
  $('weather-crop').addEventListener('input', drawBox);
  $('weather-crop').addEventListener('submit', async event => {
    event.preventDefault(); const crop = typed(), all = view();
    if (!FIELDS.every(name => Number.isSafeInteger(crop[name]) && crop[name] >= 0) || crop.width < 40 || crop.height < 20 || crop.x + crop.width > all.width || crop.y + crop.height > all.height) { say('Draw a larger box, inside the page.', 'warning'); return; }
    if (await press('weather-crop', crop, 'Saving…', 'Saved. Check it on Game Day, under Weather delay, before a game needs it.')) $('weather-crop').hidden = true;
  });
  $('weather-words').addEventListener('input', () => { edited = true; });
  $('weather-words').addEventListener('submit', async event => {
    event.preventDefault(); const title = $('weather-word-title').value.trim(), message = $('weather-word-message').value.replace(/\r/g, '').trim();
    if (!title || !message) { say('The notice needs a title and a message.', 'warning'); return; }
    if (message.split('\n').length > 4) { say('The message can have four lines at most.', 'warning'); return; }
    if (await press('weather-words', { title, message }, 'Saving…', 'Saved. An output that shows the notice changes at once.')) edited = false;
  });
})();
