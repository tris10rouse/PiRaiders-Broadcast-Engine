'use strict';
// A scripted PiRaiders for the browser tests of the bar on top, Health and
// Settings: the real pages, and an API that answers from `model`. The
// diagnostics come from the real rules over stand-in inputs. Every name is synthetic.
const { switcherTable } = require('../../scripts/lib/switcher-table.cjs');
const fs = require('node:fs'), path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { servePage } = require('./game-day-page.cjs');
const { diagnose } = require('../../scripts/lib/game-day-diagnostics.cjs');
const { trayState } = require('../../scripts/lib/tray-state.cjs');
const { updateView } = require('../../scripts/lib/engine-update-words.cjs');

const { PNG } = require('pngjs');
const jpeg = require('jpeg-js');
const { packPictures } = require('../../scripts/lib/live-pictures.cjs');
// One flat 160 x 90 picture per number.
function picture(number) {
  const png = new PNG({ width: 160, height: 90 }), colour = [[43, 109, 163], [158, 42, 58], [233, 180, 76]][number % 3];
  for (let i = 0; i < png.data.length; i += 4) png.data.set([...colour, 255], i);
  return PNG.sync.write(png);
}
// One flat live picture, as the program sends it.
const livePicture = colour => jpeg.encode({ width: 640, height: 360, data: Buffer.alloc(640 * 360 * 4, Buffer.from([...colour, 255])) }, 90).data;
const REVISION = 'b'.repeat(64);
const day = n => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA');
const counts = extra => ({ ready: 0, loading: 0, waiting: 0, failed: 0, finished: 0, ...extra });
const output = (number, extra) => ({ number, label: 'Output ' + number, ndiName: 'Synthetic output ' + number, empty: false, state: 'black', item: null, ready: true, windowOpen: true, mode: 'manual', slideCount: 6, sending: true, deck: 'd'.repeat(15) + number, seenOnNetwork: 'not-checked', board: 'not-confirmed', lastError: null, gaveUp: false, ...extra });
const item = (id, name, output, pictures, extra) => ({ id, name, output, media: null, pictures, state: 'READY', code: null, moved: false, ...extra });
// What the game on now was started with: two items on Output 1, one on Output 2.
const LINEUP = [{ id: 'item-loop', output: 1, count: 3 }, { id: 'item-starters', output: 1, count: 3 }, { id: 'item-halftime', output: 2, count: 6 }];
function game(outputs) {
  return { eventId: 'game-a', displayName: 'Synthetic home game', revision: 'a'.repeat(64), cleanup: 'open',
    productionWindow: { start: new Date(Date.now() - 600000).toISOString(), end: new Date(Date.now() + 3600000).toISOString(), prewarmMinutes: 15 },
    runtime: { state: 'ready', ready: true, windowAllowed: true, preparing: false, autoMs: 20000, lineup: LINEUP, output: 'ndi', slideCount: 6, mode: 'manual', index: 1, sourceName: 'Synthetic output 1', restartsExhausted: false, lastError: null, outputs } };
}
function scriptedModel(sourceMode = true) {
  return {
    revision: REVISION, root: { code: null }, catalog: { available: true, catalog: { catalogSequence: 7, setAside: [] } }, status: { catalog: { code: null }, approvals: { read: true } },
    firewall: { state: 'ready', here: true, asking: false, said: null }, active: null, selection: 4, lastButton: null, operation: null, state: null, candidate: null, tray: undefined, override: null,
    caspar: { from: 'bundle', renderer: 'gpu', layout: 'not-needed', code: null }, logos: undefined,
    update: updateView({ code: 'UPDATE_NONE', installed: '1.4.2', offered: null, mode: 'fast', refused: [], wentBack: null, failed: null }),
    games: [{ eventKey: 'EV-A', displayName: 'Synthetic home game', eventDate: day(0) }, { eventKey: 'EV-B', displayName: 'Synthetic away game', eventDate: day(4) }],
    loading: { code: null, loading: false, games: [{ eventKey: 'EV-A', state: 'READY', code: null, counts: counts({ ready: 3 }) }, { eventKey: 'EV-B', state: 'READY', code: null, counts: counts({ ready: 1 }) }],
      selections: [{ eventKey: 'EV-A', state: 'READY', gameId: 'game-a' }] },
    events: [{ eventId: 'game-a', displayName: 'Synthetic home game', status: 'available' }], outputs: { mode: 'automatic', code: 'WAITING' },
    pc: { playbackSystems: sourceMode ? ['Synthetic playback system'] : [], ndiNames: ['Synthetic output 1', 'Synthetic output 2', 'Synthetic output 3'], startsWithWindows: 'on', switcherButtons: { 1: { launch: 1, next: 2, previous: 3, stop: 8 }, 2: { launch: 11, next: 12, previous: 13, stop: 18 }, 3: { launch: 21, next: 22, previous: 23, stop: 28 }, all: { stop: 99 } } },
    switcher: { table: switcherTable({ 1: 'launch', 2: 'next', 3: 'previous', 4: 'auto', 5: 'reload', 6: 'manual', 8: 'stop' }).map(row => ({ ...row })), port: 7788, addresses: ['192.0.2.10'], thisPcOnly: false, here: true, senders: ['192.0.2.20'] }, refusedAt: null, listening: true,
    library: { media: [{ id: 'media-' + '1'.repeat(40), name: 'Synthetic sponsor loop', pictures: 3, games: 2 }, { id: 'media-' + '2'.repeat(40), name: 'Synthetic starting lineup', pictures: 1, games: 1 }, { id: 'media-' + '3'.repeat(40), name: 'Synthetic halftime', pictures: 2, games: 0 }], more: 0 },
    lineups: { 'game-a': { name: 'Synthetic home game', date: day(0), items: [item('item-loop', 'Synthetic sponsor loop', 1, 3), item('item-starters', 'Synthetic starting lineup', 1, 3), item('item-halftime', 'Synthetic halftime', 2, 6)] } }, moves: {}, orders: {},
    reports: { setUp: true, paired: true, keyId: 'k3', problem: null },
    // answers: what a route says next ([status, value]); fail: a status for every read of a route; hold: { route, entered, release }.
    weather: { phase: 'live', code: null, frame: 'a'.repeat(16), crop: { x: 100, y: 200, width: 400, height: 160 }, boards: false, view: { width: 1280, height: 1600 }, title: 'LIGHTNING DELAY', message: 'Please follow the directions of event staff.', here: true },
    clearOut: { code: null, more: 0, files: [], reading: false, clearing: false, last: null, here: true },
    // The media that is always ready, once a test gives it.
    rehearsal: null, matchup: null, video: 'ndi', played: [], answers: {}, fail: {}, hold: null, reads: {}, posts: [], pictures: [], badPicture: null, live: null, liveReads: []
  };
}
// His moves and orders on top of the lineup, as the application answers it.
function arranged(model, items) {
  const all = items.map(row => Object.hasOwn(model.moves, row.id) ? { ...row, output: model.moves[row.id], moved: true } : row);
  for (const [output, order] of Object.entries(model.orders)) {
    const own = all.filter(row => row.output === Number(output)), place = row => order.includes(row.id) ? order.indexOf(row.id) : order.length;
    const sorted = [...own].sort((a, b) => place(a) - place(b)); all.forEach((row, index) => { if (own.includes(row)) all[index] = sorted.shift(); });
  }
  return all;
}
// What a playback command does to the scripted outputs.
function play(runtime, { action, output: number, item: id }) {
  for (const row of runtime.outputs.filter(value => !value.empty && (number === undefined || value.number === number))) {
    const own = runtime.lineup.filter(value => value.output === row.number), all = own.reduce((sum, value) => sum + value.count, 0);
    if (action === 'stop') Object.assign(row, { state: 'black', item: null });
    if (action === 'launch') Object.assign(row, { state: 'showing', item: 1 + own.slice(0, Math.max(0, own.findIndex(value => value.id === id))).reduce((sum, value) => sum + value.count, 0) });
    if (action === 'next') row.item = row.item % all + 1;
    if (action === 'previous') row.item = (row.item + all - 2) % all + 1;
    if (action === 'auto' || action === 'manual') row.mode = action;
  }
}
async function scriptedPages({ sourceMode = true, pairHere = true, updateHere = true, remoteLine = null } = {}) {
  const model = scriptedModel(sourceMode);
  const snapshot = () => ({ state: model.state ?? (model.active ? 'active' : 'idle'), closed: false, expectedEventId: model.active ? model.active.eventId : null, expectedSelection: model.selection, lastError: null,
    lastButton: model.lastButton, switcher: { listening: !!model.active && model.listening, refusedAt: model.refusedAt }, active: model.active, candidate: model.candidate, operation: model.operation, preparing: false, listing: false, physicalBarrier: false });
  async function diagnostics() {
    if (model.override) return model.override;
    const source = { rootState: async () => model.root, catalogState: () => model.catalog, status: () => model.status, loadingState: () => model.loading };
    const value = { ...await diagnose({ source: sourceMode ? source : null, manager: { snapshot } }), caspar: model.caspar, update: model.update, ...(model.logos === undefined ? {} : { logos: model.logos }) };
    return { ...value, tray: model.tray === undefined ? trayState({ app: 'ready', diagnostics: value, playback: snapshot() }) : model.tray };
  }
  const catalog = () => ({ revision: model.revision, schoolYear: '2026-2027', eventCount: model.games.length, catalogSequence: 7, setAsideEvents: [] });
  const READS = {
    firewall: () => ({ firewall: model.firewall }),
    state: () => ({ state: snapshot() }), matchup: () => ({ matchup: model.matchup }), weather: () => ({ weather: model.weather }), played: () => ({ games: model.played.map(({ eventId, name, startMs }) => ({ eventId, name, startMs })) }), library: () => ({ library: model.library }), 'clear-out': () => ({ clearOut: model.clearOut }), diagnostics: async () => ({ diagnostics: await diagnostics() }), events: () => ({ events: model.events }), outputs: () => ({ outputs: model.outputs, rehearsal: model.rehearsal, video: model.video }), switcher: () => ({ switcher: model.switcher }), 'this-pc': () => ({ pc: model.pc }),
    'source/status': () => ({ status: { catalog: { code: null } }, catalog: { available: model.catalog.available, catalog: model.catalog.available ? catalog() : null } }),
    'source/loading': () => ({ loading: model.loading }), 'source/reports': () => ({ reports: model.reports })
  };
  const server = http.createServer(async (req, res) => {
    try {
      if (await servePage(req, res, { sourceMode, pairHere, updateHere, remoteLine })) return;
      const live = /^\/game-day\/output\/([1-3])\/([1-9])\/[a-f0-9]{16}$/.exec(req.url);
      if (live) { model.pictures.push(live[1] + '/' + live[2]); const bad = model.badPicture === live[2]; res.writeHead(bad ? 404 : 200, { 'Content-Type': 'image/png' }); return res.end(bad ? '' : picture(Number(live[2]))); }
      // model.live: null (this PC can't), or what each output sends now: { 1: { serial, bytes } }.
      const seen = /^\/game-day\/live\/(\d+)-(\d+)-(\d+)$/.exec(req.url);
      if (seen) {
        model.liveReads.push(Date.now()); if (model.live === 'hang') return; if (model.live === 'refuse') { res.writeHead(503); return res.end(); }
        const rows = Object.entries(model.live || {}).map(([number, row]) => ({ number: Number(number), ...row }));
        const held = model.liveHeld || 50, asked = performance.now(); if (model.live) await new Promise(resolve => setTimeout(resolve, held + (model.liveWay || 0)));
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return res.end(packPictures({ here: !!model.live, live: rows.map(row => row.number), ages: rows.map(row => row.age || 0), held: Math.min(held, Math.floor(performance.now() - asked)), pictures: rows.filter(row => String(row.serial) !== seen[row.number]) }));
      }
      const graphic = /^\/game-day\/graphic\/graphic-[a-f0-9]{64}$/.test(req.url);
      if (graphic) { model.pictures.push('graphic'); res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(picture(2)); }
      // The browser of the tests has no H.264, so the made-up video it can play is a WebM.
      if (/^\/game-day\/video\/video-[a-f0-9]{64}$/.test(req.url)) { model.pictures.push('video'); const bad = model.badPicture === 'video'; res.writeHead(bad ? 404 : 200, { 'Content-Type': 'video/webm' }); return res.end(bad ? '' : fs.readFileSync(path.join(__dirname, 'videos', 'test-play.webm'))); }
      const weather = /^\/game-day\/weather\/(picture|page)\/([a-f0-9]{1,16})$/.exec(req.url);
      if (weather) { model.pictures.push(weather[1]); res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(picture(weather[1] === 'page' ? 0 : 1)); }
      const shown = /^\/game-day\/library\/(media-[a-f0-9]{40})\/([1-9])$/.exec(req.url);
      if (shown) { model.pictures.push(shown[2]); const bad = model.badPicture === shown[2]; res.writeHead(bad ? 404 : 200, { 'Content-Type': 'image/png' }); return res.end(bad ? '' : picture(Number(shown[2]))); }
      let bytes = ''; for await (const part of req) bytes += part;
      const route = new URL(req.url, 'http://fixture').pathname.replace('/game-day/api/', ''), body = !bytes ? null : req.headers['content-type'] === 'application/zip' ? { zip: bytes } : JSON.parse(bytes);
      const answer = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); };
      model.reads[route] = (model.reads[route] || 0) + 1;
      if (model.hold?.route === route) { const hold = model.hold; model.hold = null; hold.entered.resolve(); await hold.release.promise; }
      if (body && route !== 'source/events') model.posts.push({ route, body, csrf: req.headers['x-piraiders-csrf'] });
      if (model.fail[route]) return answer(model.fail[route], { ok: false, code: 'STATE_UNAVAILABLE' });
      const next = model.answers[route]?.shift(); if (next) return answer(...next);
      if (route === 'rehearse') { model.active = { ...game([output(1), output(2), output(3)]), rehearsal: true, productionWindow: { start: new Date().toISOString(), end: new Date(Date.now() + 1800000).toISOString(), prewarmMinutes: 0 } };
        if (body.eventId === model.rehearsal?.eventId) { Object.assign(model.active, model.rehearsal); model.active.runtime.output = model.video; model.active.runtime.lineup = model.lineups[body.eventId].items.map(row => ({ id: row.id, output: row.output, count: row.pictures })); }
        model.selection++; return answer(200, { ok: true, eventId: body.eventId, expectedSelection: model.selection }); }
      if (route === 'matchup' && body) { Object.assign(model.matchup, body); return answer(200, { ok: true }); }
      if (route === 'matchup-graphic') { model.matchup.graphics++; return answer(200, { ok: true, name: 'Synthetic matchup' }); }
      if (route === 'end-rehearsal') { model.active = null; model.selection++; return answer(200, { ok: true, expectedSelection: model.selection }); }
      if (route === 'switcher' && body) { model.switcher.table = [...body.table].sort((a, b) => a.gpi - b.gpi); return answer(200, { ok: true, switcher: model.switcher }); }
      if (route === 'clear-out' && body) { model.clearOut = { ...model.clearOut, clearing: true }; return answer(200, { ok: true }); }
      if (route === 'switcher-senders') { model.switcher.senders = body.senders; model.switcher.thisPcOnly = !body.senders.length; return answer(200, { ok: true, switcher: model.switcher }); }
      if (route === 'switcher-try') return answer(200, { ok: true, gpi: body.gpi });
      if (READS[route]) return answer(200, { ok: true, ...await READS[route]() });
      if (route === 'source/events') return answer(200, { ok: true, ...catalog(), offset: 0, nextOffset: null, events: model.games });
      if (route.startsWith('played/')) { const found = model.played.find(row => row.eventId === route.slice(7)); return found ? answer(200, { ok: true, played: found }) : answer(404, { ok: false, code: 'NOT_FOUND' }); }
      if (route.startsWith('lineup/')) {
        const found = model.lineups[route.slice(7)]; if (!found) return answer(404, { ok: false, code: 'NOT_FOUND' });
        return answer(200, { ok: true, lineup: { ...found, items: arranged(model, found.items) } });
      }
      if (route === 'source/refresh') return answer(200, { ok: true, catalog: catalog() });
      if (route === 'graphic') {
        const own = model.lineups[body.eventId].items.find(row => row.id === body.itemId);
        for (const field of own.graphic.fields) if (Object.hasOwn(body.values, field.name)) field.value = body.values[field.name];
        return answer(200, { ok: true });
      }
      if (route === 'move') { model.moves[body.itemId] = body.output; if (body.order) model.orders[body.output] = body.order; return answer(200, { ok: true }); }
      if (route === 'restart-output') { Object.assign(model.active.runtime.outputs[body.output - 1], { state: 'black', gaveUp: false, ready: true, sending: true, windowOpen: true, lastError: null }); return answer(200, { ok: true }); }
      if (route === 'weather-show') { for (const row of model.active.runtime.outputs) if (row.sending && [row.number, 'all'].includes(body.output)) Object.assign(row, { state: 'delay', item: null }); return answer(200, { ok: true }); }
      if (route === 'weather-window') { Object.assign(model.weather, { phase: 'hands', code: 'WEATHER_HANDS', frame: null }); return answer(200, { ok: true }); }
      if (route === 'weather-use') { Object.assign(model.weather, { phase: 'live', code: 'WEATHER_NO_CROP', frame: null }); return answer(200, { ok: true }); }
      if (route === 'weather-crop') { model.weather.crop = body; return answer(200, { ok: true }); }
      if (route === 'weather-words') { Object.assign(model.weather, body); return answer(200, { ok: true }); }
      if (route === 'test-pattern') { Object.assign(model.active.runtime.outputs[body.output - 1], { state: 'pattern', item: null }); return answer(200, { ok: true, output: body.output }); }
      if (route === 'use-moves') {
        const items = arranged(model, model.lineups[model.active.eventId].items).map(row => ({ id: row.id, output: row.output, count: row.pictures ?? 1 })).filter(row => row.output !== null);
        model.selection++; model.active.runtime.lineup = items;
        for (const row of model.active.runtime.outputs) { row.empty = !items.some(value => value.output === row.number); row.state = row.empty ? 'off' : 'black'; row.windowOpen = row.ready = row.sending = !row.empty; }
        return answer(200, { ok: true });
      }
      if (route === 'command' && model.active && model.active.runtime.outputs) { play(model.active.runtime, body); return answer(200, { ok: true }); }
      if (route === 'firewall-allow') { model.firewall.asking = true; return answer(200, { ok: true }); }
      if (route === 'output-mode') { model.outputs = { mode: body.mode, code: body.mode === 'manual' ? 'MANUAL' : 'WAITING' }; return answer(200, { ok: true, outputs: model.outputs }); }
      if (route === 'command') return answer(model.active ? 200 : 409, model.active ? { ok: true } : { ok: false, code: 'NOT_READY' });
      if (route === 'start') { model.selection++; model.active = game([output(1), output(2), output(3, { empty: true, state: 'off', sending: false })]); const named = model.events.find(row => row.eventId === body.eventId); if (named) Object.assign(model.active, { eventId: named.eventId, displayName: named.displayName }); return answer(200, { ok: true }); }
      return answer(404, { ok: false, code: 'NOT_FOUND' });
    } catch { res.statusCode = 500; res.end(JSON.stringify({ ok: false, code: 'FIXTURE_FAILED' })); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return { model, origin: 'http://127.0.0.1:' + server.address().port, close: () => { model.hold?.release.resolve(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } };
}
// Issue #357: a page that opens but never gets going says what its browser saw.
async function openPage(page, url, sign) {
  const seen = [], note = text => { if (seen.length < 40) seen.push(text); };
  page.on('requestfailed', request => note(new URL(request.url()).pathname + ' ' + request.failure()?.errorText));
  page.on('response', response => note(new URL(response.url()).pathname + ' ' + response.status()));
  page.on('pageerror', error => note('error ' + error.message)); page.on('console', message => note(message.type() + ' ' + message.text()));
  await page.goto(url);
  try { await sign.waitFor(); } catch (error) { throw Error(error.message + '\nThe browser saw: ' + seen.join('; ')); }
}
// The rehearsal media as the application answers it.
function withRehearsal(model) {
  const { REHEARSAL_ID, REHEARSAL_ITEMS } = require('../../scripts/lib/rehearsal-media.cjs');
  model.rehearsal = { eventId: REHEARSAL_ID, displayName: 'Rehearsal media' };
  model.lineups[REHEARSAL_ID] = { name: 'Rehearsal media', date: null, items: REHEARSAL_ITEMS.map(row => item(row.id, row.name, row.output, row.pictures)) };
}
module.exports = { livePicture, withRehearsal, scriptedPages, openPage, game, item, output, counts, day };
