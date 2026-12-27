'use strict';
// The Scheduler's videos on this PC: the list is read beside the event catalog and kept, so a start without the exchange
// folder still has them, and their files are copied here before the game. ADR: docs/adr/videos.md
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { safeReadFile } = require('./exchange-safe-read.cjs');
const { parseExchangeJSON } = require('./exchange-json.cjs');
const { createVideosGate, videosFor } = require('./videos-lineup.cjs');
const { createVideosStore } = require('./videos-store.cjs');
const { videoPart } = require('./videos-media.cjs');

const LIST_BYTES = 5242880, STATE_BYTES = 64 * 1024 * 1024, READ_MS = 30000;
const PROBLEMS = new Map([['WAITING', 'VIDEO_ARRIVING'], ['MISSING_FILE', 'VIDEO_MISSING'], ['UNSUPPORTED_VIDEO', 'VIDEO_KIND'], ['LIMIT_EXCEEDED', 'VIDEO_OVER_LIMIT']]);
const canonical = value => JSON.stringify(value);
function fault(code) { return Object.assign(Error(code), { code }); }
const itemId = videoId => 'vid-' + videoId.slice(4);

function createVideosExchange({ root, storeRoot, stateFile, binding, installationId, gameId, store = createVideosStore({ root: storeRoot }) }) {
  const feed = binding.feedId + '/' + binding.epoch;
  let gate = null, state = { catalog: null, games: {}, kept: {} }, loading = null, code = 'VIDEOS_NOT_READ', chain = Promise.resolve(), copying = null, now = null, missing = false;
  const videos = new Map();     // SHA-256 of a file -> the video, once it is here
  const failures = new Map();   // SHA-256 of a file -> why this PC can't play it, or could not keep it
  const waits = new Set();      // event keys whose change waits for the end of their game
  const used = new Set();       // files a prepared game plays from

  function load() {
    if (!loading) loading = (async () => {
      let text = null; try { text = await fs.readFile(stateFile, 'utf8'); } catch (error) { if (error?.code !== 'ENOENT') throw fault('VIDEOS_STATE_UNREADABLE'); }
      let own = null; try { own = text !== null && text.length <= STATE_BYTES ? JSON.parse(text) : null; } catch { /* It is read from the Scheduler again. */ }
      // The names stay with the videos, also when the Scheduler's feed starts over.
      if (own?.schemaVersion === 1 && own.kept && typeof own.kept === 'object') state = { ...state, kept: own.kept };
      if (own?.schemaVersion === 1 && own.feed === feed && own.games && typeof own.games === 'object') state = { catalog: own.catalog ?? null, games: own.games, kept: state.kept };
      for (const [sha, { video, refused }] of await store.list()) { if (video) videos.set(sha, video); else failures.set(sha, refused); }
    })().catch(error => { loading = null; throw error?.code === 'VIDEOS_STATE_UNREADABLE' ? error : fault('VIDEOS_STATE_UNREADABLE'); });
    return loading;
  }
  async function save(next) {
    const temp = path.join(path.dirname(stateFile), '.' + path.basename(stateFile) + '.' + crypto.randomBytes(6).toString('hex') + '.tmp');
    await fs.mkdir(path.dirname(stateFile), { recursive: true });
    try {
      const handle = await fs.open(temp, 'wx');
      try { await handle.writeFile(JSON.stringify({ schemaVersion: 1, feed, ...next })); await handle.sync(); } finally { await handle.close(); }
      await fs.rename(temp, stateFile);
    } catch (error) { await fs.rm(temp, { force: true }).catch(() => {}); throw error; }
  }

  /** Reads the list after an accepted event catalog. `heldGame(eventKey)`: that game is on now, so its change waits. */
  function refresh(pass) { const work = chain.then(() => refreshOnce(pass)); chain = work.catch(() => {}); return work; }
  async function refreshOnce({ stopped, heldGame }) {
    try { gate ??= createVideosGate(); await load(); } catch (error) { code = error.code === 'VIDEOS_SCHEMA_MISMATCH' ? error.code : 'VIDEOS_STATE_UNREADABLE'; return; }
    if (stopped()) return;
    let doc, digest;
    try {
      await fs.lstat(path.join(root, 'videos', 'catalog.json')).catch(error => { throw ['ENOENT', 'ENOTDIR'].includes(error?.code) ? fault('VIDEOS_NONE') : error; });
      const file = await safeReadFile({ root, relative: 'videos/catalog.json', limit: LIST_BYTES, timeoutMs: READ_MS });
      doc = gate.check(parseExchangeJSON(file.bytes)); digest = file.sha256;
      if (doc.feedId !== binding.feedId || doc.epoch !== binding.epoch) throw fault('VIDEOS_OTHER_FEED');
      // A number that goes back, or comes again with other contents, is never followed.
      const before = state.catalog;
      if (before && (doc.videosSequence < before.sequence || (doc.videosSequence === before.sequence && digest !== before.sha256))) throw fault('VIDEOS_SEQUENCE_REFUSED');
    } catch (error) {
      // What was accepted stays: a file that is missing or wrong takes nothing away.
      missing = error.code === 'VIDEOS_NONE'; code = missing ? null : /^VIDEOS_[A-Z_]+$/.test(error.code || '') ? error.code : 'VIDEOS_CATALOG_UNREADABLE';
      return;
    }
    if (stopped()) return;
    const sent = videosFor(doc, installationId), games = {}; waits.clear();
    for (const eventKey of new Set([...Object.keys(state.games), ...Object.keys(sent)])) {
      const before = state.games[eventKey], next = sent[eventKey];
      // A game that is on keeps what it has; videos this PC never had for it do not wait.
      const held = before && canonical(before) !== canonical(next) && heldGame(eventKey);
      if (held) waits.add(eventKey);
      if (held || next) games[eventKey] = held ? before : next;
    }
    // A video stays after its games are over: what it was called, and its last school year, stay with it.
    const kept = { ...state.kept };
    for (const { year, videos: own } of [...Object.values(state.games), ...Object.values(games)]) for (const { name, file } of own) if (file && !(kept[file.sha256]?.year > year)) kept[file.sha256] = { name, year };
    const next = { catalog: { sequence: doc.videosSequence, sha256: digest }, games, kept }, changed = canonical(next) !== canonical(state);
    code = null; missing = false;
    if (changed) { state = next; try { await save(next); } catch { code = 'VIDEOS_NOT_SAVED'; } }
  }
  const wanted = () => new Map(Object.values(state.games).flatMap(game => game.videos).filter(video => video.file).map(video => [video.file.sha256, video.file]));

  /** Copies what is missing, one file after another, only while no game is on. A long copy goes on over later passes: one runs at a time. */
  function copy(pass) { return copying ??= copyAll(pass).catch(() => {}).finally(() => { copying = null; now = null; }); }
  async function copyAll({ stopped, anyGameOn }) {
    await load();
    const idle = () => !stopped() && !anyGameOn();
    if (!idle()) return;
    const listed = new Set([...wanted().keys(), ...used]);
    // A video stays all season, also when no game names it any more (owner, Dec 26, 2026). Only what could not play is forgotten.
    const over = new Set([...failures.keys()].filter(sha => !listed.has(sha)));
    await store.tidy(over); for (const sha of over) failures.delete(sha);
    const tried = new Set();
    for (;;) {
      const next = [...wanted().values()].find(file => !tried.has(file.sha256) && !videos.has(file.sha256) && (!failures.has(file.sha256) || ['VIDEO_NOT_SAVED', 'VIDEO_NO_ROOM'].includes(failures.get(file.sha256))));
      if (!next || !idle()) return;
      tried.add(next.sha256); now = next.sha256;
      try {
        videos.set(next.sha256, await store.put({ from: root, relative: 'videos/files/' + next.sha256 + '.' + next.type, ...next }, { active() { if (!idle()) throw fault('VIDEOS_PAUSED'); } }));
        failures.delete(next.sha256);
      } catch (error) {
        if (error?.code === 'VIDEOS_PAUSED') return;
        // Not here yet, not whole yet, or Drive does not answer: it is still arriving.
        if (['ENOENT', 'ENOTDIR', 'VIDEO_ARRIVING', 'VIDEO_SOURCE_STALLED', 'VIDEO_SOURCE_UNSAFE'].includes(error?.code)) continue;
        failures.set(next.sha256, /^VIDEO_[A-Z_]+$/.test(error?.code || '') ? error.code : 'VIDEO_NOT_SAVED');
      }
    }
  }

  function describe(item) {
    const base = { id: itemId(item.videoId), name: item.name, output: item.output, item, video: null };
    if (item.problem) { const why = PROBLEMS.get(item.problem.split('/')[0]); return { ...base, state: why === 'VIDEO_ARRIVING' ? 'WAITING' : 'FAILED', code: why }; }
    const video = videos.get(item.file.sha256);
    if (video) return { ...base, state: 'READY', code: null, video };
    return failures.has(item.file.sha256) ? { ...base, state: 'FAILED', code: failures.get(item.file.sha256) } : { ...base, state: 'WAITING', code: 'VIDEO_ARRIVING' };
  }
  const gamesOf = game => Object.entries(state.games).filter(([eventKey, { year }]) => gameId([year, eventKey]) === game);
  const rows = game => gamesOf(game).flatMap(([, { videos: own }]) => own.map(describe));

  /** Every game with a video lined up, ready or not: [school year, event key]. */
  function lined() { return Object.entries(state.games).map(([eventKey, { year }]) => [year, eventKey]); }
  /** What a start of the game plays: only the videos that are ready. */
  function parts(game) {
    return Object.freeze(rows(game).filter(row => row.video).map(row => { used.add(row.video.sha256);
      return Object.freeze({ id: row.id, output: row.output, graphic: videoPart({ item: row.id, video: row.video, atEnd: row.item.atEnd, sound: row.item.sound }) }); }));
  }
  /** Only these files are still played from. */
  function release(playing) { for (const sha of [...used]) if (!playing.has(sha)) used.delete(sha); }
  /** The game's videos for its page. */
  function gameVideos(game) {
    return Object.freeze({ code: gamesOf(game).some(([eventKey]) => waits.has(eventKey)) ? 'VIDEOS_CHANGE_WAITS' : code === 'VIDEOS_NOT_READ' ? null : code,
      items: Object.freeze(rows(game).map(({ id, name, output, state: how, code: why, video, item }) => Object.freeze({ id, name, output, state: how, code: why,
        video: Object.freeze({ seconds: video ? Math.round(video.durationMs / 1000) : null, atEnd: item.atEnd, sound: item.sound && video?.sound !== false }) }))) });
  }
  /** Every video a game here has now, for the Library, with its name and the games each is lined up in. */
  function library() {
    const found = new Map([...videos.values()].map(video => [video.sha256, { video, name: null, games: new Set() }]));
    for (const [eventKey, { year, videos: own }] of Object.entries(state.games)) for (const { name, file } of own) { const row = file && found.get(file.sha256); if (row) { row.name ??= name; row.games.add(gameId([year, eventKey])); } }
    return [...found.values()].filter(row => row.name !== null);
  }
  /** Every video on this PC, for clearing out. `needed`: a game here names it, or something plays from it. */
  function stored() {
    // Which are needed is only known from a list that was read whole. With none, or a broken one, there is no answer.
    if (videos.size && !(!missing && waits.size === 0 && state.catalog && [null, 'VIDEOS_NOT_SAVED'].includes(code))) return null;
    const needs = new Set([...wanted().keys(), ...used]);
    return [...videos.values()].map(video => ({ sha256: video.sha256, name: state.kept[video.sha256]?.name ?? null, year: state.kept[video.sha256]?.year ?? null, bytes: video.byteLength, needed: needs.has(video.sha256) }));
  }
  /** Takes one video off this PC because he said so. Answers false for one that is needed after all, or is in use. */
  async function remove(sha) {
    const video = videos.get(sha); if (!video || used.has(sha) || wanted().has(sha)) return false;
    // First out of what a game can start with, so nothing can begin to play from it while it goes.
    videos.delete(sha);
    try { await store.remove(sha); return true; } catch { videos.set(sha, video); return false; }
  }
  return Object.freeze({ load, refresh, copy, lined, parts, release, gameVideos, library, stored, remove, md5Of: store.md5Of, video: sha => videos.get(sha) ?? null,
    status: () => Object.freeze({ code, games: Object.keys(state.games).length, ready: videos.size, copying: now !== null }) });
}
module.exports = { createVideosExchange };
