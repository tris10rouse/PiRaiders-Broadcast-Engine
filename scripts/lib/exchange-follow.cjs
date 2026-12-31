'use strict';
// ADR: docs/adr/exchange-place.md
const fsModule = require('node:fs');
const path = require('node:path');
const { machineAtPlace } = require('./game-day-catalog.cjs');

const core = () => require('../../vendor/courier/core/boardlist.js');
const courier = () => require('./courier-module.cjs');
const OWN = Object.freeze({ canonical: 'To Engine', reports: 'From Engine' });
const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const comparable = v => process.platform === 'win32' ? path.resolve(v).toLowerCase() : path.resolve(v);

function splitExchange(value, own) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) return null;
  const parts = path.resolve(value).split(path.sep);
  const { EXCHANGE_DIR, EXCHANGE_PLACES } = core(), APPDATA = EXCHANGE_PLACES[0].split('/')[0];
  let i = -1;
  for (let k = parts.length - 2; k >= 1; k--) if (same(parts[k], EXCHANGE_DIR)) { i = k; break; }
  if (i < 0 || !same(parts[i + 1], own)) return null;
  const inAppData = i >= 2 && same(parts[i - 1], APPDATA);
  const base = parts.slice(0, inAppData ? i - 1 : i), rest = parts.slice(i + 1);
  if (base.join(path.sep) === '' || courier().winAlias([...rest, '-'])) return null;
  return { base: base.join(path.sep), place: inAppData ? EXCHANGE_PLACES[0] : EXCHANGE_DIR, rest };
}
const join = (base, place, rest) => [base, ...place.split('/'), ...rest].join(path.sep);

function atTop(value) {
  for (const own of Object.values(OWN)) {
    const at = splitExchange(value, own);
    if (at) return at.place === core().EXCHANGE_DIR ? value : join(at.base, core().EXCHANGE_DIR, at.rest);
  }
  return value;
}

async function followMachine(machine, { fs = fsModule.promises } = {}) {
  const s = machine && machine.source;
  if (!s || typeof s.expectedCanonicalRoot !== 'string') return machine;
  const at = splitExchange(s.expectedCanonicalRoot, OWN.canonical);
  if (!at) return machine;
  const place = await courier().exchangeOf(at.base, fs);
  // Neither place is there (Google Drive has not started yet): exchangeOf then says the top. As written is the better
  // guess, since a source service keeps the place it starts with.
  if (place !== at.place && !await fs.stat(join(at.base, place, [])).then(x => x.isDirectory(), () => false)) return machine;
  const canonical = join(at.base, place, at.rest);
  const direct = typeof machine.mediaRoot === 'string' && comparable(machine.mediaRoot) === comparable(s.expectedCanonicalRoot);
  let folder = s.reports ? s.reports.folder : null;
  if (s.reports) {
    const r = splitExchange(s.reports.folder, OWN.reports);
    if (r && comparable(r.base) === comparable(at.base)) folder = join(r.base, place, r.rest);
  }
  if (comparable(canonical) === comparable(s.expectedCanonicalRoot) && (!folder || comparable(folder) === comparable(s.reports.folder))) return machine;
  try { return machineAtPlace(machine, { mediaRoot: direct ? canonical : machine.mediaRoot, expectedCanonicalRoot: canonical, reportsFolder: folder }); }
  catch { return machine; }
}

module.exports = { followMachine, atTop, splitExchange };
