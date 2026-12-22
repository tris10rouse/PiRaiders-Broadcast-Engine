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
    // SPX's pages sit under Settings › Advanced, so Settings is the marked tab.
    assert.match(bar, /<nav aria-label="Pages"><a href="\/game-day">Game Day<\/a><a href="\/game-day\/library">Library<\/a><a href="\/game-day\/health">Health<\/a><a href="\/game-day\/settings" aria-current="page">Settings<\/a><\/nav>/, page);
    assert.match(bar, /<button id="stop" class="pr-stop danger" type="button" disabled>Stop · black output<\/button>/, page);
    assert.match(response.text, /<script src="\/js\/piraiders-top-bar\.js" defer><\/script>/, page);
  }
  for (const [page, tab] of [['/game-day', 'Game Day'], ['/game-day/library', 'Library'], ['/game-day/health', 'Health'], ['/game-day/settings', 'Settings']]) {
    const response = await f.request(page, { headers: { accept: 'text/html' } });
    assert.equal(response.status, 200, page);
    const bar = header(response.text, page);
    assert.deepEqual([...bar.matchAll(/aria-current="page">([^<]+)</g)].map(m => m[1]), [tab], page);
    assert.equal(response.text.match(/>Stop · black output</g).length, 1, page + ' has one Stop');
    assert.doesNotMatch(bar, /SPX Graphics/, page);
  }
  const settings = (await f.request('/game-day/settings', { headers: { accept: 'text/html' } })).text;
  for (const link of ['/shows', '/config', '/about']) assert.ok(settings.includes('<a href="' + link + '">'), link + ' opens from Settings');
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
