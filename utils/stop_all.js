'use strict';
// ADR: docs/adr/stop-all.md
const word = value => String(value ?? '').trim();
const used = value => word(value) !== '' && word(value) !== '-';

// One stop for each layer that the rows use, however many rows share it. A web layer and a CasparCG
// layer are different targets. Each entry has the fields that playoutSTOP reads, with '-' for no target.
// The row that is on air speaks for its layer, else the last one.
function stopTargets(rows, projectFormat = 'SPX') {
  const web = new Map(), caspar = new Map();
  const keep = (map, key, row) => {
    if (!map.has(key) || word(row.onair) === 'true' || word(map.get(key).onair) !== 'true') map.set(key, row);
  };
  for (const row of rows) {
    if (used(row.webplayout)) keep(web, word(row.webplayout), row);
    if (used(row.playserver)) keep(caspar, JSON.stringify([row.playserver, row.playchannel, row.playlayer].map(word)), row);
  }
  const target = (row, own) => {
    const relpath = String(row.relpath || '');
    return { ografProps: row.ografProps, projectFormat, graphicPath: row.graphicPath, relpath,
      relpathCCG: relpath.split('.htm')[0], dataformat: row.dataformat || 'json', fields: [],
      playserver: '-', playchannel: row.playchannel, playlayer: row.playlayer, webplayout: '-', ...own };
  };
  return [...[...caspar.values()].map(row => target(row, { playserver: row.playserver })),
    ...[...web.values()].map(row => target(row, { webplayout: row.webplayout }))];
}

// The rows with these ids, and how many ids have no row.
function rowsOf(rundown, ids) {
  const wanted = new Set(ids.map(String)), rows = (rundown?.templates || []).filter(row => wanted.has(String(row.itemID)));
  return { rows, missing: wanted.size - new Set(rows.map(row => String(row.itemID))).size };
}

module.exports = { stopTargets, rowsOf };
