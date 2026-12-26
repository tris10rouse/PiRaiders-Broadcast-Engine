'use strict';
// Rehearsal: any two schools this PC knows, in every matchup graphic it has, without a game. It reads what the Scheduler
// sent here (names, colours, logos) and keeps its own copies of the graphics, so a game's own are never touched or held and
// nothing goes back to the Scheduler. ADR: docs/adr/game-outputs.md, "Rehearsal"
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { readGraphicPackage } = require('./graphics-package.cjs');
const { createGraphicsStore, previewOf, refusal, tagOf } = require('./graphics-store.cjs');
const { graphicPart } = require('./graphics-media.cjs');
const { graphicData } = require('./graphics-lineup.cjs');

const MOST = 12, PREFIX = 'rehearsal-graphic-';
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function fault(code) { return Object.assign(Error(code), { code }); }
// A graphic that draws two schools. One for a table or a person has nothing true to show here.
const forTwoSchools = graphic => ['homeName', 'homeLogo'].some(name => graphic.fields.some(field => field.name === name)) && ['awayName', 'awayLogo'].some(name => graphic.fields.some(field => field.name === name)) &&
  !graphic.needs.some(need => ['standings', 'person'].includes(need));
/** Which version is newer, for a sort: by its numbers (1.10 after 1.9), and 1.2.0-beta before 1.2.0. */
function byVersion(a, b) {
  const [one, two] = [a, b].map(version => /^v?(\d+(?:\.\d+)*)?(.*)$/.exec(version)), numbers = [one, two].map(part => (part[1] || '0').split('.').map(BigInt));
  for (let n = 0; n < Math.max(numbers[0].length, numbers[1].length); n++) { const [left, right] = numbers.map(list => list[n] ?? 0n); if (left !== right) return left < right ? -1 : 1; }
  return Number(two[2].startsWith('-')) - Number(one[2].startsWith('-')) || one[2].localeCompare(two[2], 'en', { numeric: true });
}
/** Every school of this PC. `listed`: the board lists' own, with the names the Scheduler sends for every school. `said`: what
 * the games' graphics call a school, by code, for one the Scheduler sent no name for. One with neither has no name (null) and is last. */
function joinSchools(listed, said) {
  const all = new Map(listed.map(school => [school.code, school]));
  for (const [code, own] of said) { const sent = all.get(code); if (!sent?.name) all.set(code, { code, primary: null, secondary: null, logo: false, ...sent, name: own.name, mascot: own.mascot ?? null }); }
  return [...all.values()].sort((a, b) => Number(!a.name) - Number(!b.name) || (a.name || a.code).localeCompare(b.name || b.code));
}
// Said in the graphic too: a school's code is never shown as its name.
const NO_NAME = 'No name yet';
const facts = (side, school) => ({ [side + 'Name']: school.name || NO_NAME, [side + 'Mascot']: school.mascot || '', [side + 'Logo']: school.logo ? school.code : '',
  ...(school.primary ? { [side + 'Color']: school.primary } : {}), ...(school.secondary ? { [side + 'Color2']: school.secondary } : {}) });

/** `source()`: this PC's exchange source service, or null. `busy()`: is an output in use, or a rehearsal being prepared? */
function createRehearsalMatchup({ root, source, busy }) {
  const store = createGraphicsStore({ root });
  let pair = { home: null, away: null }, chain = Promise.resolve();
  const inTurn = work => { const done = chain.then(work); chain = done.catch(() => {}); return done; };
  const free = () => { if (busy()) throw fault('OUTPUTS_IN_USE'); };
  const schools = async () => (await source()?.schools()) ?? [];
  const games = async () => ((await source()?.graphicsHere()) ?? []).filter(forTwoSchools);
  // Only copies of its own are ever played, so a rehearsal never holds on to a game's. One per name and version, the
  // newest: a page can't have two, and an old one that could not be deleted may still be here.
  async function copies() {
    const newest = new Map();
    for (const graphic of (await store.list()).filter(forTwoSchools)) { const at = await store.since(graphic), before = newest.get(tagOf(graphic)); if (!before || at > before.at) newest.set(tagOf(graphic), { graphic, at }); }
    return [...newest.values()].map(value => value.graphic).sort((a, b) => a.name.localeCompare(b.name) || (a.sha256 < b.sha256 ? -1 : 1));
  }
  // What a rehearsal shows: of every graphic only its newest version. The older ones stay on the PC.
  async function graphics() {
    const newest = new Map();
    for (const graphic of await copies()) {
      const before = newest.get(graphic.id), order = before ? byVersion(graphic.version, before.version) : 1;
      if (order > 0 || (order === 0 && await store.since(graphic) > await store.since(before))) newest.set(graphic.id, graphic);
    }
    return [...newest.values()];
  }
  // The newest stay, and besides them all that games bring now. An older version goes before any graphic that is shown.
  async function tidy() {
    const now = new Set((await games()).map(value => value.sha256)), shown = new Set((await graphics()).map(value => value.sha256)), others = [], all = await store.list();
    for (const graphic of all) if (!now.has(graphic.sha256)) others.push({ sha: graphic.sha256, shown: shown.has(graphic.sha256), at: await store.since(graphic) });
    const old = new Set(others.sort((a, b) => Number(b.shown) - Number(a.shown) || b.at - a.at).slice(MOST).map(value => value.sha));
    if (old.size) await store.prune(new Set(all.map(graphic => graphic.sha256).filter(sha => !old.has(sha))));
  }
  // What games brought, unless a newer one of its name and version is here. What did not fit in now is tried again next time.
  const keep = () => inTurn(async () => {
    for (const graphic of await games()) {
      if (busy()) return;
      try {
        const here = (await copies()).find(other => tagOf(other) === tagOf(graphic));
        if (!here || (here.sha256 !== graphic.sha256 && await store.since(here) < await store.since(graphic))) await store.copy(graphic, { active: free });
      } catch { /* The others don't wait for this one. */ }
    }
    if (!busy()) await tidy();
  }).catch(() => {});
  // The two he chose, as long as this PC knows them, else the first two, with a logo when there are.
  function chosen(all) {
    const known = code => all.find(school => school.code === code), withLogo = all.filter(school => school.logo), first = withLogo.length > 1 ? withLogo : all;
    const home = known(pair.home) ?? first.find(school => school.code !== pair.away), away = known(pair.away) ?? first.find(school => school.code !== home?.code);
    return home && away ? { home, away } : null;
  }
  const idOf = graphic => PREFIX + graphic.sha256.slice(0, 40);
  function dataOf(graphic, two) {
    const fields = two ? { ...facts('home', two.home), ...facts('away', two.away) } : {};
    return graphicData(graphic, { fields: { sport: 'Football', date: 'Rehearsal', time: '7:00 PM', venue: 'Rehearsal', eventName: 'Rehearsal', ...fields }, typed: {} });
  }
  async function rows() {
    const two = chosen(await schools()); if (!two) return [];
    return (await graphics()).map(graphic => ({ id: idOf(graphic), name: graphic.name, output: 1, graphic, data: dataOf(graphic, two) }));
  }
  return Object.freeze({
    /** What a rehearsal plays beside its made-up media. */
    async parts() {
      return (await inTurn(rows)).map(({ id, name, output, graphic, data }) => ({ id, name, output, graphic: graphicPart({ item: id, graphic, data }) }));
    },
    keep,
    lineup: async () => (await inTurn(rows)).map(({ id, name, output, graphic }) => ({ id, name, output, media: null, pictures: null, state: 'READY', code: null, graphic: { picture: 'graphic-' + graphic.sha256, fields: null } })),
    async state() {
      await keep();
      const all = await schools(), two = chosen(all);
      return { home: two?.home.code ?? null, away: two?.away.code ?? null, graphics: (await graphics()).length, schools: all.map(({ code, name, mascot, logo }) => ({ code, name: name || null, mascot: mascot || null, logo })) };
    },
    /** Two schools by code. Answers what each graphic's fields hold now. */
    async choose(home, away) {
      const all = await schools();
      if (home === away || ![home, away].every(code => all.some(school => school.code === code))) throw fault('MATCHUP_SCHOOL_UNKNOWN');
      pair = { home, away };
      return (await rows()).map(({ id, data }) => ({ id, data }));
    },
    /** A package from him. It takes the place of an older one of its name and version. `newer`: the version shown instead, when a newer one is here. */
    add: bytes => inTurn(async () => {
      free();
      let graphic;
      try { graphic = await readGraphicPackage(bytes, { active: free, save: async () => {} }); } catch (error) { throw error?.code === 'OUTPUTS_IN_USE' ? error : fault(refusal(error) ? 'GRAPHIC_REFUSED' : 'GRAPHIC_NOT_SAVED'); }
      if (!forTwoSchools(graphic)) throw fault('GRAPHIC_NOT_MATCHUP');
      const sha = sha256(bytes);
      // The one it replaces goes only when it is whole and in place.
      try { await store.put(sha, bytes, { active: free, replace: true }); } catch (error) { throw error?.code === 'OUTPUTS_IN_USE' ? error : fault('GRAPHIC_NOT_SAVED'); }
      await tidy().catch(() => {});
      const shown = (await graphics()).find(other => other.id === graphic.id);
      return { name: graphic.name, newer: shown && byVersion(shown.version, graphic.version) > 0 ? shown.version : null };
    }),
    async picture(sha) { const graphic = await store.find(sha); return graphic ? previewOf(graphic) : null; }
  });
}
module.exports = { byVersion, createRehearsalMatchup, joinSchools };
