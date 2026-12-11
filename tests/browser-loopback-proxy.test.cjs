'use strict';
// Q-137: the remote Game Day browser test's forwarding proxy. A page load
// through it that fails (seen once on hosted Windows:
// `net::ERR_PROXY_CONNECTION_FAILED`, cause not shown) must say, in fixed
// words and numbers only, what the proxy saw. The load is not retried and the
// failure still fails.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { proxyFrom, gotoThrough, describeProxy } = require('./browser/loopback-proxy.cjs');

async function origin(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { url: 'http://127.0.0.1:' + server.address().port, port: server.address().port };
}
// A plain GET through the proxy, the way Chromium sends one (absolute URL).
function through(proxy, url) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxy.port, path: url, agent: false }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', d => { body += d; }); res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject); req.end();
  });
}
const failingPage = message => ({ goto: async () => { throw new Error(message); } });
const CHROMIUM = 'page.goto: net::ERR_PROXY_CONNECTION_FAILED at http://127.0.0.1:55657/game-day\nCall log:\n  - navigating to "http://127.0.0.1:55657/game-day", waiting until "load"';

test('the proxy forwards from its own loopback address and counts what it took', async t => {
  const peers = [], pc = await origin(t, (req, res) => { peers.push(req.socket.remoteAddress); res.end('hello'); });
  const proxy = await proxyFrom(t, '127.0.0.2');
  assert.deepEqual(await through(proxy, pc.url + '/game-day?x=1'), { status: 200, body: 'hello' });
  assert.deepEqual(peers, ['127.0.0.2']);
  assert.deepEqual(proxy.seen, ['/game-day']);
  assert.equal(proxy.stats.accepted, 1); assert.equal(proxy.stats.requests, 1);
  assert.equal(proxy.server, 'http://127.0.0.1:' + proxy.port);
});

test('a page load that fails names Chromium’s net error and the proxy’s port, listening, counts and probe', async t => {
  let clock = 1000;
  const proxy = await proxyFrom(t, '127.0.0.3', { now: () => clock });
  clock = 1512;
  const error = await gotoThrough(failingPage(CHROMIUM), proxy, 'http://127.0.0.1:55657/game-day').then(() => null, e => e);
  assert.ok(error, 'the failure still fails');
  assert.equal(error.message, 'REMOTE_PAGE_LOAD_FAILED ERR_PROXY_CONNECTION_FAILED PROXY port ' + proxy.port +
    ' listening yes accepted 0 requests 0 tunnels 0 upstreamErrors none socketErrors none serverErrors none listenedMsAgo 512 probe ok');
  assert.equal(error.cause.message, CHROMIUM, 'Chromium’s own words kept as the cause');
});

test('a proxy no longer listening says so, and the probe is refused', async t => {
  const proxy = await proxyFrom(t, '127.0.0.3');
  await proxy.close();
  const line = await describeProxy(proxy);
  assert.match(line, new RegExp('^PROXY port ' + proxy.port + ' listening no accepted 0 requests 0 '));
  assert.match(line, / probe ECONNREFUSED$/);
});

test('an upstream that refuses is a 502 and its code is named, never a path', async t => {
  const proxy = await proxyFrom(t, '127.0.0.2');
  // A port that was free a moment ago: the forward is refused.
  const spare = http.createServer(); await new Promise(resolve => spare.listen(0, '127.0.0.1', resolve));
  const freePort = spare.address().port; await new Promise(resolve => spare.close(resolve));
  assert.equal((await through(proxy, 'http://127.0.0.1:' + freePort + '/private/x')).status, 502);
  const line = await describeProxy(proxy);
  assert.match(line, / accepted 1 requests 1 tunnels 0 upstreamErrors ECONNREFUSED socketErrors none /);
  assert.ok(!line.includes('/private/x') && !line.includes(':' + freePort), line);
});

test('a page load that succeeds answers unchanged; an error that is not Chromium’s net error says NOT_NET_ERROR', async t => {
  const proxy = await proxyFrom(t, '127.0.0.2');
  const answer = { status: () => 403 };
  assert.equal(await gotoThrough({ goto: async () => answer }, proxy, 'http://127.0.0.1:1/'), answer);
  const error = await gotoThrough(failingPage('page.goto: Timeout 30000ms exceeded.'), proxy, 'http://127.0.0.1:1/').then(() => null, e => e);
  assert.match(error.message, /^REMOTE_PAGE_LOAD_FAILED NOT_NET_ERROR PROXY port \d+ listening yes /);
});

test('a CONNECT is tunnelled from the proxy’s own loopback address and counted as a tunnel', async t => {
  const net = require('node:net');
  const peers = [];
  const pc = net.createServer(socket => { peers.push(socket.remoteAddress); socket.on('data', d => socket.end('echo:' + d)); });
  await new Promise(resolve => pc.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => pc.close(resolve)));
  const proxy = await proxyFrom(t, '127.0.0.2');
  const reply = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxy.port, method: 'CONNECT', path: '127.0.0.1:' + pc.address().port, agent: false });
    req.on('connect', (res, socket) => {
      let body = ''; socket.setEncoding('utf8'); socket.on('data', d => { body += d; });
      socket.on('end', () => resolve({ status: res.statusCode, body })); socket.on('error', reject);
      socket.write('ping');
    });
    req.on('error', reject); req.end();
  });
  assert.deepEqual(reply, { status: 200, body: 'echo:ping' });
  assert.deepEqual(peers, ['127.0.0.2']);
  assert.equal(proxy.stats.tunnels, 1); assert.equal(proxy.stats.requests, 0);
  assert.match(await describeProxy(proxy), / requests 0 tunnels 1 upstreamErrors none /);
});
