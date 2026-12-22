'use strict';
// A test play of one graphic in the Library: its real package in a frame of its own, on that screen only. A package's
// script comes from outside, so the frame has no origin (it can't use the page, its session or a playback command)
// and its files open by an address nobody can guess, for a short time. ADR: docs/adr/graphics.md
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { graphicPart, createGraphicMediaHandler } = require('./graphics-media.cjs');
const { sampleData } = require('./graphics-lineup.cjs');

const OPEN_MS = 30 * 60000, MOST = 8, PLACE = /^\/piraiders\/media\/(test-[a-f0-9]{64})(\/|$)/;
const LAYER = path.resolve(__dirname, '../../ASSETS/templates/piraiders/slideshow/graphic-layer.js');
// Runs in the frame: plays when it opens and when it is told to, and tells the Library what happened.
function driver(graphic) {
  const layer = window.piraidersGraphics, say = word => parent.postMessage({ graphicTest: word }, '*');
  let now = null;
  async function play() {
    now?.abort(); const own = now = new AbortController(); layer.clear();
    try { await layer.show({ ...graphic, signal: own.signal }); if (now === own) say('playing'); } catch { if (now === own) say('failed'); }
  }
  async function stop() { now?.abort(); now = null; await layer.leave(); if (!now) say('stopped'); }
  addEventListener('message', event => { if (event.source !== parent) return; if (event.data === 'play') void play(); if (event.data === 'stop') void stop(); });
  void play();
}

function createGraphicTestPlay({ now = Date.now } = {}) {
  const open = new Map();
  let script = null;
  function page(res, { handler }) {
    script ??= fs.readFileSync(LAYER, 'utf8');
    const nonce = crypto.randomBytes(18).toString('base64'), slide = handler.deck.slides[0];
    const graphic = JSON.stringify({ src: slide.src, tag: handler.spec.tag, data: handler.spec.data }).replace(/[<\u2028\u2029]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "sandbox allow-scripts; default-src 'none'; script-src 'self' 'wasm-unsafe-eval' 'nonce-" + nonce + "'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
    res.end('<!doctype html><html lang="en"><meta charset="utf-8"><title>Test play</title><style>html,body,#slideshow,.piraiders-graphic{position:absolute;inset:0;width:100%;height:100%;margin:0;overflow:hidden}html{background:#000}</style><body><div id="slideshow"></div>' +
      '<script nonce="' + nonce + '">' + script + '</script><script nonce="' + nonce + '">(' + driver + ')(' + graphic + ')</script></body></html>');
  }
  /** Opens one graphic for a while. Answers the address of its frame. */
  function start(graphic) {
    const at = now();
    for (const [key, value] of open) if (value.until <= at || open.size >= MOST) open.delete(key);
    const deckId = 'test-' + crypto.randomBytes(32).toString('hex');
    open.set(deckId, { until: at + OPEN_MS, handler: createGraphicMediaHandler({ spec: graphicPart({ item: 'test-play', graphic, data: sampleData(graphic), deckId }), authorize: () => true }) });
    return '/piraiders/media/' + deckId;
  }
  function handle(req, res, next) {
    const place = PLACE.exec(req.url); if (!place) return next();
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
    const found = open.get(place[1]);
    if (!found || found.until <= now() || req.method !== 'GET') { res.statusCode = 404; return res.end(); }
    if (req.url === '/piraiders/media/' + place[1]) return page(res, found);
    // The frame has no origin, so its scripts and fonts are asked for from elsewhere.
    res.setHeader('Access-Control-Allow-Origin', '*'); res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    void found.handler.handle(req, res);
  }
  return Object.freeze({ start, handle });
}
module.exports = { createGraphicTestPlay };
