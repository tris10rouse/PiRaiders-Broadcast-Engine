'use strict';
// The Scheduler's graphics lineups on this PC: read beside the event catalog, checked, and kept so a start without the
// exchange folder still has them. What he types at this PC for a game is kept apart. ADR: docs/adr/graphics.md
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { safeReadFile } = require('./exchange-safe-read.cjs');
const { parseExchangeJSON } = require('./exchange-json.cjs');
const { createGraphicsGate, checkCurrent, checkPinned, itemProblem, needsTable, logosOf, graphicData, openFields, typedHereOk } = require('./graphics-lineup.cjs');
const { createGraphicsStore, previewOf, refusal, tagOf } = require('./graphics-store.cjs');
const { graphicPart, noTable } = require('./graphics-media.cjs');

const LIMITS = Object.freeze({ catalog: 5242880, current: 65536, lineup: 1048576, state: 64 * 1024 * 1024, typed: 8 * 1024 * 1024 });
const READ_MS = 30000, HASH = /^[a-f0-9]{64}$/, LINEUP = /^gfx_[0-9a-f]{32}$/;
const REFUSED = new Map([['unsupported_field', 'GRAPHIC_FIELD_UNKNOWN'], ['version_conflict', 'GRAPHIC_SAME_VERSION']]);
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
function fault(code) { return Object.assign(Error(code), { code }); }
function itemId(lineup, key) { return 'gfx-' + sha256(JSON.stringify([lineup, key])).slice(0, 40); }

async function writeWhole(file, text) {
  const temp = path.join(path.dirname(file), '.' + path.basename(file) + '.' + crypto.randomBytes(6).toString('hex') + '.tmp');
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    const handle = await fs.open(temp, 'wx');
    try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
    await fs.rename(temp, file);
  } catch (error) { await fs.rm(temp, { force: true }).catch(() => {}); throw error; }
}
// A file of this PC's own: null when there is none or it is not what was written; throws when it can't be read now.
async function readOwn(file, limit) {
  let text; try { text = await fs.readFile(file, 'utf8'); } catch (error) { if (error?.code === 'ENOENT') return null; throw fault('GRAPHICS_STATE_UNREADABLE'); }
  try { return Buffer.byteLength(text) > limit ? null : JSON.parse(text); } catch { return null; }
}

function createGraphicsExchange({ root, storeRoot, stateFile, typedFile, binding, installationId, gameId }) {
  const store = createGraphicsStore({ root: storeRoot }), feed = binding.feedId + '/' + binding.epoch;
  let gate = null, state = { catalog: null, seen: {}, lineups: {}, kept: {} }, typed = new Map(), loading = null, code = 'GRAPHICS_NOT_READ', chain = Promise.resolve(), typing = Promise.resolve(), unsaved = false, missing = false;
  const graphics = new Map();   // SHA-256 of a package -> its graphic, once ready here
  const used = new Set();       // packages a prepared game plays from: their folders stay
  let freed = false;            // a package is no longer needed, so one it could not stand beside may come in
  let needed = new Set();       // the packages the lineups named at the last pass
  const failures = new Map();   // SHA-256 of a package -> why this PC refused it
  const refused = new Map();    // lineup -> why its newest generation is not used, or that it waits

  let unread = new Map();       // a lineup listed for this PC that could not be read yet -> its game

  function load() {
    if (!loading) loading = (async () => {
      const [own, words] = [await readOwn(stateFile, LIMITS.state), await readOwn(typedFile, LIMITS.typed)];
      // The last school year of each package stays with it, also when the Scheduler's feed starts over.
      if (own?.schemaVersion === 1 && own.kept && typeof own.kept === 'object') state.kept = own.kept;
      if (own?.schemaVersion === 1 && own.feed === feed && own.lineups && own.seen) {
        gate ??= createGraphicsGate();
        const lineups = {};
        for (const [id, doc] of Object.entries(own.lineups)) try { if (LINEUP.test(id)) lineups[id] = gate.check('lineup', doc); } catch { /* It is read from the Scheduler again. */ }
        state = { catalog: own.catalog ?? null, seen: own.seen, lineups, kept: state.kept };
      }
      if (words?.schemaVersion === 1 && Array.isArray(words.games)) typed = new Map(words.games.filter(game => typeof game?.game === 'string' && Number.isFinite(game.until) && game.items && typeof game.items === 'object').map(game => [game.game, { until: game.until, items: game.items }]));
      for (const graphic of await store.list()) graphics.set(graphic.sha256, graphic);
    })().catch(error => { loading = null; throw error; });
    return loading;
  }
  const saveState = () => writeWhole(stateFile, JSON.stringify({ schemaVersion: 1, feed, catalog: state.catalog, seen: state.seen, lineups: state.lineups, kept: state.kept }));
  const saveTyped = next => writeWhole(typedFile, JSON.stringify({ schemaVersion: 1, games: [...next].map(([game, value]) => ({ game, ...value })) }));

  async function read(relative, kind) {
    const file = await safeReadFile({ root, relative, limit: LIMITS[kind], timeoutMs: READ_MS });
    return { value: gate.check(kind, parseExchangeJSON(file.bytes)), sha256: file.sha256 };
  }
  // A number that goes back, or comes again with other contents, is never followed.
  function newer(before, sequence, digest) {
    if (!before || sequence > before.sequence) return true;
    if (sequence < before.sequence || digest !== before.sha256) throw fault('GRAPHICS_SEQUENCE_REFUSED');
    return false;
  }

  /** One pass after an accepted event catalog. `heldGame(eventKey)`: that game is on now. `anyGameOn()`: some game is. */
  function refresh(pass) { const work = chain.then(() => refreshOnce(pass)); chain = work.catch(() => {}); return work; }
  async function refreshOnce({ stopped, heldGame, anyGameOn }) {
    try { gate ??= createGraphicsGate(); await load(); } catch (error) { code = error.code || 'GRAPHICS_STATE_UNREADABLE'; return; }
    if (stopped()) return;
    let catalog;
    try {
      await fs.lstat(path.join(root, 'graphics', 'catalog.json')).catch(error => { throw ['ENOENT', 'ENOTDIR'].includes(error?.code) ? fault('GRAPHICS_NONE') : error; });
      catalog = await read('graphics/catalog.json', 'catalog');
      if (catalog.value.feedId !== binding.feedId || catalog.value.epoch !== binding.epoch) throw fault('GRAPHICS_OTHER_FEED');
      newer(state.catalog, catalog.value.graphicsCatalogSequence, catalog.sha256);
    } catch (error) {
      // What was accepted stays: a file that is missing or wrong takes nothing away.
      missing = error.code === 'GRAPHICS_NONE'; code = missing ? null : /^GRAPHICS_[A-Z_]+$/.test(error.code || '') ? error.code : 'GRAPHICS_CATALOG_UNREADABLE';
      if (!stopped()) await fetchPackages({ stopped, anyGameOn });
      return;
    }
    const mine = new Set(catalog.value.systems.filter(system => installationId && system.installationIds.includes(installationId)).map(system => system.systemKey)), listed = new Set();
    const late = new Map(); let changed = unsaved || state.catalog?.sha256 !== catalog.sha256;
    for (const event of catalog.value.events) for (const entry of event.lineups) {
      if (!mine.has(entry.systemKey)) continue;
      if (stopped()) return;
      listed.add(entry.lineupId);
      try { if (await acceptLineup(entry, heldGame(event.eventKey))) changed = unsaved = true; }
      catch (error) {
        const why = /^GRAPHICS_[A-Z_]+$/.test(error.code || '') ? error.code : 'GRAPHICS_LINEUP_UNREADABLE'; refused.set(entry.lineupId, why);
        if (why === 'GRAPHICS_LINEUP_UNREADABLE' && !state.lineups[entry.lineupId]) late.set(entry.lineupId, event.eventKey);
      }
    }
    if (stopped()) return;
    unread = late;
    for (const doc of Object.values(state.lineups)) for (const item of doc.packages) if (!(state.kept[item.sha256] >= doc.lineupTuple[0])) { state.kept[item.sha256] = doc.lineupTuple[0]; changed = true; }
    for (const [id, doc] of Object.entries(state.lineups)) if (!listed.has(id) && !heldGame(doc.event.eventKey)) { delete state.lineups[id]; refused.delete(id); changed = true; }
    // One that never got here and is no longer listed is nothing to wait for.
    for (const id of [...refused.keys()]) if (!listed.has(id) && !state.lineups[id]) refused.delete(id);
    state.catalog = { sequence: catalog.value.graphicsCatalogSequence, sha256: catalog.sha256 };
    code = null; missing = false;
    if (changed) try { unsaved = true; await saveState(); unsaved = false; } catch { code = 'GRAPHICS_NOT_SAVED'; }
    await fetchPackages({ stopped, anyGameOn });
  }
  async function acceptLineup(entry, held) {
    const id = entry.lineupId, base = 'graphics/lineups/' + id, before = state.lineups[id];
    const current = await read(base + '/current.json', 'current');
    checkCurrent(current.value, entry, binding);
    const { generation, generationSequence, lineupPath, lineupSha256 } = current.value;
    newer(state.seen[id], generationSequence, lineupSha256);
    if (before?.generation === generation) { refused.delete(id); return false; }
    // A change waits while its game is on; a lineup this PC never had does not.
    if (held && before) { refused.set(id, 'GRAPHICS_CHANGE_WAITS'); return false; }
    const file = await read(lineupPath, 'lineup');
    checkPinned(file.value, file.sha256, current.value);
    state.lineups[id] = file.value; state.seen[id] = { sequence: generationSequence, sha256: lineupSha256 }; refused.delete(id);
    return true;
  }
  const wanted = () => new Map(Object.values(state.lineups).flatMap(doc => doc.packages.map(item => [item.sha256, item])));
  // Packages come in only while no game is on: unpacking one must never take the PC's time from an output.
  async function fetchPackages({ stopped, anyGameOn }) {
    const all = wanted();
    // Two of one name and version can't be here together: one that nothing needs now gives way.
    const spare = sha => !wanted().has(sha) && !used.has(sha);
    if (!anyGameOn() && !stopped()) {
      // A package stays all season, also when no lineup names it any more (owner, Dec 26, 2026).
      // One that gave way but could not be deleted then goes now.
      const here = await store.list().catch(() => []), needs = new Set(here.filter(graphic => all.has(graphic.sha256)).map(tagOf));
      const gaveWay = new Set(here.filter(graphic => needs.has(tagOf(graphic)) && spare(graphic.sha256)).map(graphic => graphic.sha256));
      await store.tidy(gaveWay); for (const sha of gaveWay) graphics.delete(sha);
      if ([...needed].some(sha => !all.has(sha))) freed = true;
      needed = new Set(all.keys());
      if (freed) for (const [sha, why] of [...failures]) if (why === 'GRAPHIC_SAME_VERSION') failures.delete(sha);
      freed = false;
    }
    for (const [sha, item] of all) {
      if (graphics.has(sha) || (failures.has(sha) && failures.get(sha) !== 'GRAPHIC_NOT_SAVED')) continue;
      if (stopped() || anyGameOn()) return;
      let bytes;
      // Shorter than it will be, or not here at all: it is still arriving.
      try { const file = await safeReadFile({ root, relative: item.deliveryPath, limit: item.byteLength, timeoutMs: READ_MS }); if (file.sha256 !== sha) continue; bytes = file.bytes; } catch { continue; }
      try {
        const graphic = await store.put(sha, bytes, { active() { if (stopped() || anyGameOn()) throw fault('GRAPHICS_PAUSED'); }, replace: spare });
        for (const other of [...graphics.values()]) if (other.sha256 !== sha && tagOf(other) === tagOf(graphic) && spare(other.sha256)) graphics.delete(other.sha256);
        graphics.set(sha, graphic); failures.delete(sha);
      }
      catch (error) {
        if (error?.code === 'GRAPHICS_PAUSED') return;
        const word = refusal(error); failures.set(sha, word ? REFUSED.get(word) || 'GRAPHIC_REFUSED' : 'GRAPHIC_NOT_SAVED');
      }
    }
  }

  // One item as Game Day shows it, and its graphic when this PC can play it.
  function describe(doc, item, game) {
    const id = itemId(doc.lineupId, item.itemKey), base = { id, name: item.displayName || 'A graphic with no name', output: item.output };
    const not = (state, why) => ({ ...base, state, code: why, graphic: null, item });
    if (item.problem) return not('FAILED', item.problem.code === 'MISSING_FILE' ? 'GRAPHIC_MISSING' : REFUSED.get(item.problem.detail) || 'GRAPHIC_REFUSED');
    const sha = doc.packages.find(value => value.packageKey === item.packageKey).sha256, graphic = graphics.get(sha);
    if (!graphic) return failures.has(sha) ? not('FAILED', failures.get(sha)) : not('WAITING', 'GRAPHIC_ARRIVING');
    const problem = itemProblem(item, graphic);
    if (problem) return not('FAILED', REFUSED.get(problem) || 'GRAPHIC_REFUSED');
    const row = { ...base, state: 'READY', code: null, graphic, item, table: needsTable(doc, item, graphic) };
    // Its fields stay open, so a table can be typed here.
    return row.table && noTable(dataOf(game, row)) ? { ...row, state: 'WAITING', code: 'GRAPHIC_NO_STANDINGS' } : row;
  }
  function lineupsOf(game) { return Object.values(state.lineups).filter(doc => gameId([doc.lineupTuple[0], doc.lineupTuple[1]]) === game).sort((a, b) => (a.lineupId < b.lineupId ? -1 : 1)); }
  function rows(game) { return lineupsOf(game).flatMap(doc => doc.items.map(item => describe(doc, item, game))); }
  // What was typed for an item, without what its graphic no longer takes.
  function wordsOf(game, row) {
    const own = typed.get(game)?.items?.[row.id]; if (!own || typeof own !== 'object') return {};
    const fields = new Map(row.graphic.fields.map(field => [field.name, field]));
    return Object.fromEntries(Object.entries(own).filter(([name, value]) => typedHereOk(fields.get(name), value)));
  }
  const dataOf = (game, row) => graphicData(row.graphic, row.item, wordsOf(game, row));

  /** Every game with a graphic lined up, ready or not: [school year, event key]. */
  function lined() { return [...new Map(Object.values(state.lineups).filter(doc => doc.items.length).map(doc => [doc.lineupTuple[1], [doc.lineupTuple[0], doc.lineupTuple[1]]])).values()]; }

  /** What a start of the game plays: only the graphics that are ready. Two of one name and version can't be on one page. */
  const parts = game => partsOf(game, row => row.state === 'READY');
  /** What the graphics of a game that is already built hold now, also one whose table was taken back since. */
  const newest = game => partsOf(game, row => row.graphic);
  function partsOf(game, wanted) {
    const tags = new Map();
    return Object.freeze(rows(game).filter(row => wanted(row) && (tags.get(tagOf(row.graphic)) ?? row.graphic.sha256) === row.graphic.sha256 && tags.set(tagOf(row.graphic), row.graphic.sha256))
      .map(row => { used.add(row.graphic.sha256); return Object.freeze({ id: row.id, output: row.output, graphic: graphicPart({ item: row.id, graphic: row.graphic, data: dataOf(game, row), table: () => { const now = rows(game).find(value => value.id === row.id); return now?.graphic?.sha256 === row.graphic.sha256 ? now.table : row.table; } }) }); }));
  }
  /** Only these packages are still played from; another of the same name and version may take the place of the others. */
  function release(playing) { for (const sha of [...used]) if (!playing.has(sha)) { used.delete(sha); freed = true; } }
  function logoCodes(game) {
    return [...new Set(rows(game).filter(row => row.graphic).flatMap(row => logosOf(dataOf(game, row))))];
  }
  /** The game's graphics for its page. The fields carry what he typed: they go to his page and nowhere else. */
  function gameGraphics(game) {
    const docs = lineupsOf(game), note = docs.map(doc => refused.get(doc.lineupId) || (doc.problems.length ? 'GRAPHICS_TOO_LARGE' : null)).find(Boolean) ?? (code === 'GRAPHICS_NOT_READ' ? null : code);
    return Object.freeze({ code: note, items: Object.freeze(rows(game).map(row => Object.freeze({ id: row.id, name: row.name, output: row.output, state: row.state, code: row.code,
      picture: row.graphic?.sha256 ?? null, fields: row.graphic ? Object.freeze(openFields(row.graphic, row.item, wordsOf(game, row))) : null }))) });
  }
  // Apart from the reading of the exchange folder: a folder that hangs must never hold up an Update.
  function inTurn(work) { const done = typing.then(work); typing = done.catch(() => {}); return done; }
  const setTyped = (game, id, values, until) => inTurn(() => setTypedOnce(game, id, values, until));
  // Keeps only what differs from what was sent, so a newer lineup's words still arrive where he typed nothing.
  async function setTypedOnce(game, id, values, until) {
    await load();
    const row = rows(game).find(value => value.id === id); if (!row?.graphic) throw fault('GRAPHIC_NOT_READY');
    const open = new Map(openFields(row.graphic, row.item).map(field => [field.name, field])), fields = new Map(row.graphic.fields.map(field => [field.name, field]));
    if (!values || typeof values !== 'object' || Object.keys(values).some(name => !open.has(name))) throw fault('GRAPHIC_FIELD_UNKNOWN');
    const own = { ...wordsOf(game, row) };
    for (const [name, value] of Object.entries(values)) {
      if (value === open.get(name).sent) { delete own[name]; continue; }
      if (!typedHereOk(fields.get(name), value)) throw fault('GRAPHIC_TEXT_REFUSED');
      own[name] = value;
    }
    // A graphic with a table is never emptied, because it may be on an output now.
    if (row.state === 'READY' && row.table && noTable(graphicData(row.graphic, row.item, own))) throw fault('GRAPHIC_NEEDS_STANDINGS');
    const next = new Map(typed); next.set(game, { until, items: { ...next.get(game)?.items, [id]: own } });
    await saveTyped(next); typed = next;
    return dataOf(game, row);
  }
  /** What was typed for a game goes when the game is over, also while the exchange folder is away. `endOf(eventKey)`: when it ends as far as is known now, or null. */
  const forget = ({ nowMs, endOf = () => null }) => inTurn(async () => {
    await load();
    const next = new Map(); let changed = false;
    for (const [game, value] of typed) {
      const doc = lineupsOf(game)[0], until = (doc && endOf(doc.event.eventKey)) ?? value.until;
      if (until <= nowMs) { changed = true; continue; }
      if (until !== value.until) changed = true;
      next.set(game, { ...value, until });
    }
    if (changed) { await saveTyped(next); typed = next; }
  });
  /** Every graphic on this PC, for the Library, with the games each is lined up in. */
  function library() {
    const games = new Map();
    for (const doc of Object.values(state.lineups)) for (const item of doc.packages) { if (!games.has(item.sha256)) games.set(item.sha256, new Set()); games.get(item.sha256).add(gameId([doc.lineupTuple[0], doc.lineupTuple[1]])); }
    return [...graphics.values()].map(graphic => ({ graphic, games: games.get(graphic.sha256) || new Set() }));
  }
  /** Every graphic on this PC, for clearing out. `needed`: a lineup here names it, or something plays from it. */
  function stored() {
    // Which are needed is only known from a list that was read whole. With none, or a broken one, there is no answer.
    if (graphics.size && !(!missing && refused.size === 0 && state.catalog && [null, 'GRAPHICS_NOT_SAVED'].includes(code))) return null;
    const all = wanted();
    return [...graphics.values()].map(graphic => ({ sha256: graphic.sha256, name: graphic.name, year: state.kept[graphic.sha256] ?? null, bytes: graphic.files.reduce((sum, file) => sum + file.bytes, 0), needed: all.has(graphic.sha256) || used.has(graphic.sha256) }));
  }
  /** Takes one graphic off this PC because he said so. Answers false for one that is needed after all, or is in use. */
  async function remove(sha) {
    const graphic = graphics.get(sha); if (!graphic || used.has(sha) || wanted().has(sha)) return false;
    // First out of what a game can start with, so nothing can begin to play from it while it goes.
    graphics.delete(sha);
    if (await store.remove(sha).catch(() => false)) return true;
    graphics.set(sha, graphic); return false;
  }
  /** Every game with a lineup and its graphics that are ready as they were sent, for SPX's own rundowns. */
  function games() {
    const known = new Map(Object.values(state.lineups).map(doc => [gameId([doc.lineupTuple[0], doc.lineupTuple[1]]), doc]));
    return [...known].map(([game, doc]) => ({ game, year: doc.lineupTuple[0], date: doc.event.eventDate, name: doc.event.displayName, rows: rows(game).filter(row => row.graphic && !(row.table && noTable(graphicData(row.graphic, row.item)))) }));
  }
  async function picture(sha) { const graphic = HASH.test(sha) ? graphics.get(sha) : null; return graphic ? previewOf(graphic) : null; }
  /** What the lineups here say of each school, by its code: the newest game's words. */
  function schools() {
    const known = new Map();
    for (const doc of Object.values(state.lineups).sort((a, b) => (a.event.eventDate < b.event.eventDate ? -1 : 1))) for (const { fields } of doc.items) for (const side of ['home', 'away']) {
      const code = fields[side + 'Logo'], name = fields[side + 'Name']; if (code && name) known.set(code, { ...known.get(code), name, ...(fields[side + 'Mascot'] ? { mascot: fields[side + 'Mascot'] } : {}) });
    }
    return known;
  }
  /** Whether a lineup of this game is listed for this PC and not here yet: Drive still brings it. */
  const arriving = eventKey => [...unread.values()].includes(eventKey);
  return Object.freeze({ load, refresh, forget, lined, arriving, parts, newest, release, gameGraphics, setTyped, logoCodes, library, stored, remove, games, picture, schools, graphic: sha => graphics.get(sha) ?? null, status: () => Object.freeze({ code, lineups: Object.keys(state.lineups).length, ready: graphics.size }) });
}
module.exports = { createGraphicsExchange };
