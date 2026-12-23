'use strict';
// Tells a request of this PC's own programs and pages from one that another website's page makes
// through this PC's browser. ADR: docs/adr/spx-requests.md
const os = require('node:os');
const net = require('node:net');

const bare = name => name.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
const loopback = name => name === 'localhost' || name.endsWith('.localhost') || name === '::1' || (net.isIPv4(name) && name.startsWith('127.'));
// This PC's name alone, or with the ending of its own network. Anyone can own a longer name that starts with it.
function ownName(name, { hostname, domain }) {
  const own = hostname.toLowerCase();
  return own !== '' && [own, own + '.local', ...(domain ? [own + '.' + domain.toLowerCase()] : [])].includes(name);
}
function urlHost(value) {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) ? bare(url.hostname) : null; } catch { return null; }
}
function ownHost(name, own) {
  if (!name) return false;
  if (loopback(name) || ownName(name, own)) return true;
  return net.isIP(name) !== 0 && Object.values(own.interfaces() || {}).flat().some(entry => entry && bare(String(entry.address)).split('%')[0] === name);
}
// A website can point its own name at this PC, so only a number or a name of this PC is taken.
function hostTaken(header, own) {
  if (header === undefined) return true;
  const name = urlHost('http://' + header);
  return !!name && (net.isIP(name) !== 0 || loopback(name) || ownName(name, own));
}
// The browser writes these headers itself; a page can leave its address out but can't write another one.
function fromForeignPage(req, own) {
  const { origin, referer, 'sec-fetch-site': site } = req.headers;
  // 'same-site' may be another website under the same parent name, so its address decides.
  if (['same-origin', 'none'].includes(site)) return false;
  if (origin !== undefined) return !ownHost(urlHost(origin), own);
  if (referer !== undefined) return !ownHost(urlHost(referer), own);
  return site !== undefined;
}
// What a page elsewhere may still do: show a picture or an output of SPX, or link to one of its pages.
const SHOWN = /^\/(?:css|fonts|img|js|media|plugins|renderer|renderwindow|templates|webfonts)(?:\/|$)/i;
const ACTS = /^\/(?:api|ccg|gc|logout|socket\.io)(?:\/|$)/i;
function harmless(req) {
  if (!['GET', 'HEAD'].includes(req.method)) return false;
  let where; try { where = decodeURIComponent((req.originalUrl || req.url).split('?')[0]).replace(/[\\/]+/g, '/'); } catch { return false; }
  if (where.includes('/..')) return false;
  if (SHOWN.test(where)) return true;
  const { 'sec-fetch-mode': mode, 'sec-fetch-dest': dest, accept } = req.headers;
  return !ACTS.test(where) && (mode === undefined && dest === undefined ? /text\/html/i.test(accept || '') : mode === 'navigate' && dest === 'document');
}
/** The code to refuse with, or null. */
function foreignRefusal(req, { hostname = os.hostname(), domain = process.env.USERDNSDOMAIN, interfaces = os.networkInterfaces } = {}) {
  const own = { hostname, domain, interfaces };
  if (!hostTaken(req.headers.host, own)) return 'LOCAL_ONLY';
  return fromForeignPage(req, own) && !harmless(req) ? 'ORIGIN_DENIED' : null;
}
module.exports = { foreignRefusal };
