'use strict';
// The Game Day pages as the app renders them, and the files they load, for browser tests with a scripted API.
const fs = require('node:fs/promises');
const path = require('node:path');
const exphbs = require('express-handlebars');
const root = path.resolve(__dirname, '../..');
const TABS = { 'game-day': 'tabGameDay', library: 'tabLibrary', health: 'tabHealth', settings: 'tabSettings' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const ASSET = /^\/(css|js)\/piraiders-[a-z-]+\.(css|js)$/;
const pageOf = pathname => pathname === '/game-day' ? 'game-day' : /^\/game-day\/(library|health|settings)$/.exec(pathname)?.[1] ?? null;

function renderPage(page, data = {}) {
  const hbs = exphbs.create({ extname: '.handlebars', partialsDir: path.join(root, 'views', 'partials') });
  return hbs.render(path.join(root, 'views', 'view-' + page + '.handlebars'), { csrfToken: 'c'.repeat(64), ...data, piraidersGameDay: true, [TABS[page]]: true }, { layout: false });
}
// Answers a page or one of its files; false for anything else.
async function servePage(req, res, data = {}) {
  const { pathname } = new URL(req.url, 'http://fixture'), page = pageOf(pathname);
  if (page) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': page === 'library' ? CSP + "; media-src 'self'" : CSP }); res.end(await renderPage(page, data)); return true; }
  if (!ASSET.test(pathname)) return false;
  const bytes = await fs.readFile(path.join(root, 'static', pathname));
  res.writeHead(200, { 'Content-Type': pathname.endsWith('.css') ? 'text/css' : 'text/javascript' }); res.end(bytes); return true;
}
module.exports = { renderPage, servePage };
