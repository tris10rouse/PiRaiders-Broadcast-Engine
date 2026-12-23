'use strict';
// One graphic as a part of an output's lineup: a deck of one item, and its files for the output's own page.
// Only the files its package listed are served, each checked against its hash on every read. ADR: docs/adr/graphics.md
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const ROOT = '/piraiders/media/', READS = 16;
const TYPES = new Map(Object.entries({ html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', wasm: 'application/wasm', txt: 'text/plain; charset=utf-8' }));
const specs = new WeakSet();

// item: the lineup item's id on this PC. graphic: the store's record. data: what its fields hold now. table(): does it need standings to play, as the lineup is now?
// deckId: only a test play brings its own.
function graphicPart({ item, graphic, data, deckId, table = () => false }) {
  const spec = Object.freeze({ item, sha256: graphic.sha256, folder: graphic.folder, files: graphic.files, main: graphic.main, tag: graphic.id + '-v' + graphic.version, data: Object.freeze({ ...data }), table,
    deckId: deckId || 'graphic-' + crypto.createHash('sha256').update(JSON.stringify([item, graphic.sha256])).digest('hex').slice(0, 40) });
  specs.add(spec);
  return spec;
}
// The same graphic with what its fields hold now; its deck stays the same.
const withData = (spec, data) => { const next = Object.freeze({ ...spec, data: Object.freeze({ ...data }) }); specs.add(next); return next; };
const isGraphicPart = value => !!value && typeof value === 'object' && specs.has(value);

const noTable = data => !String(data.standings ?? '').trim();

function rangeOf(header, size) {
  const match = /^bytes=(\d+)-(\d*)$/.exec(header || '');
  if (!match) return null;
  const start = Number(match[1]), end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  return start <= end && start < size ? { start, end } : null;
}

// The page keeps a graphic's script for good, so its address is its own in every lineup and outlives a reload.
function createGraphicMediaHandler({ spec, authorize }) {
  const prefix = ROOT + spec.deckId + '/', files = new Map(spec.files.map(file => [file.path, file]));
  const src = prefix + spec.main.split('/').map(encodeURIComponent).join('/');
  let reads = 0;
  function empty(res, status) { if (res.destroyed || res.writableEnded) return; res.statusCode = status; res.setHeader('Content-Length', '0'); res.end(); }
  async function handle(req, res) {
    const url = req.url;
    if (authorize(req) !== true) return empty(res, 403);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.setHeader('Allow', 'GET, HEAD'); return empty(res, 405); }
    let name; try { name = decodeURIComponent(url.split('?')[0].slice(prefix.length)); } catch { return empty(res, 404); }
    const file = url.startsWith(prefix) ? files.get(name) : undefined;
    if (!file) return empty(res, 404);
    if (reads >= READS) return empty(res, 503);
    reads++;
    try {
      const bytes = await fs.readFile(path.join(spec.folder, ...file.path.split('/')));
      if (bytes.length !== file.bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== file.sha256) return empty(res, 503);
      const range = rangeOf(req.headers.range, bytes.length), body = range ? bytes.subarray(range.start, range.end + 1) : bytes;
      res.statusCode = range ? 206 : 200;
      if (range) res.setHeader('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + bytes.length);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', TYPES.get(path.extname(file.path).slice(1).toLowerCase()) || 'application/octet-stream');
      res.setHeader('Content-Length', String(body.length));
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch { empty(res, 503); } finally { reads--; }
  }
  const handler = { deck: Object.freeze({ id: spec.deckId, slides: Object.freeze([Object.freeze({ id: spec.deckId, src, hold: true })]) }), handle, spec, close() {} };
  handler.graphics = Object.freeze([handler]);
  return Object.freeze(handler);
}

module.exports = { graphicPart, withData, isGraphicPart, noTable, createGraphicMediaHandler };
