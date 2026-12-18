'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./fixtures/game-day-spx.cjs');

const SPX_PAGES = ['/shows', '/show/Bench', '/show/Bench/config', '/gc/Bench/Run', '/config', '/about'];

function header(html, page) {
  const match = html.match(/<header class="pr-tabs"[\s\S]*?<\/header>/);
  assert.ok(match, page + ' has no shared header');
  return match[0];
}

test('with Game Day on, every SPX page shows the shared header and the name opens Game Day', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  for (const page of SPX_PAGES) {
    const response = await f.request(page, { headers: { accept: 'text/html' } });
    assert.equal(response.status, 200, page + ' answered ' + response.status);
    const bar = header(response.text, page);
    assert.match(bar, /<a class="pr-brand" href="\/game-day">PiRaiders<span>Broadcast Engine<\/span><\/a>/, page);
    assert.match(bar, /<nav aria-label="Workspaces"><a href="\/game-day">Game Day<\/a><a href="\/shows"[^>]*>SPX Graphics<\/a><\/nav>/, page);
    assert.match(bar, /href="\/about"[^>]*>About<\/a>/, page);
  }
  const about = header((await f.request('/about', { headers: { accept: 'text/html' } })).text, '/about');
  assert.match(about, /<a href="\/about" class="pr-about" aria-current="page">About<\/a>/);
  assert.match(header((await f.request('/shows')).text, '/shows'), /<a href="\/shows" aria-current="page">SPX Graphics<\/a>/);

  const gameDay = await f.request('/game-day', { headers: { accept: 'text/html' } });
  assert.equal(gameDay.status, 200);
  assert.match(gameDay.text, /<a class="brand" href="\/game-day">PiRaiders<span>Broadcast Engine<\/span><\/a>/);
  assert.match(gameDay.text, /<nav aria-label="Workspaces"><a href="\/game-day" aria-current="page">Game Day<\/a><a href="\/shows">SPX Graphics<\/a><\/nav>/);
  assert.match(gameDay.text, /<a class="about" href="\/about">About<\/a>/);
});

test('with Game Day on, the bare address opens Game Day', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  const bare = await f.request('/', { headers: { accept: 'text/html' } });
  assert.equal(bare.status, 302);
  assert.equal(bare.headers.location, '/game-day');
  assert.doesNotMatch((await f.request('/shows')).text, /HREF="\/"><i class="fas fa-home"/i);
});

test('with Game Day on and a login, the bare address still asks for the login first', { timeout: 60000 }, async t => {
  const f = await fixture(t, { auth: true });
  const bare = await f.request('/', { headers: { accept: 'text/html' } });
  assert.equal(bare.status, 302);
  assert.equal(bare.headers.location, '/login');
});

test('plain SPX keeps its home page and shows only the SPX Graphics tab', { timeout: 60000 }, async t => {
  const f = await fixture(t, { appMode: false });
  const home = await f.request('/', { headers: { accept: 'text/html' } });
  assert.equal(home.status, 200);
  const bar = header(home.text, '/');
  assert.match(bar, /<a class="pr-brand" href="\/">/);
  assert.match(bar, /<nav aria-label="Workspaces"><a href="\/shows"[^>]*>SPX Graphics<\/a><\/nav>/);
  assert.doesNotMatch(bar, /game-day/);
});
