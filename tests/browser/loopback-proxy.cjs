'use strict';
// Q-044: the "other computer" for the remote Game Day browser test. Chromium
// reaches the stadium PC (127.0.0.1) through this forwarding proxy, whose
// outgoing connections start from a second loopback address, so the server
// sees that peer while the browser keeps the PC's own Host and Origin. Plain
// requests are forwarded with their own Host; CONNECT is tunnelled.
// Q-137: once on hosted Windows Chromium answered ERR_PROXY_CONNECTION_FAILED
// on a test's first page load, about 0.5 s in, and the log showed only
// Chromium's words. A page load that fails now says, in fixed words and
// numbers only, what the proxy saw: its port, whether it was still listening,
// whether a fresh connection reached it after the failure, how many
// connections and requests it had taken, and its error codes. The load is
// not retried and the failure still fails the test.
const http = require('node:http');
const net = require('node:net');

const PROBE_MS = 2000;
const code = error => {
  const value = error && error.code;
  return typeof value === 'string' && /^E[A-Z_]{2,30}$/.test(value) ? value : 'other';
};
const list = codes => codes.length ? codes.slice(0, 8).join(',') + (codes.length > 8 ? ',+' + (codes.length - 8) : '') : 'none';

async function proxyFrom(t, from, { now = () => Date.now() } = {}) {
  const sockets = new Set(), seen = [];
  const stats = { accepted: 0, requests: 0, tunnels: 0, upstreamErrors: [], socketErrors: [], serverErrors: [], listenedAt: null };
  const server = http.createServer((req, res) => {
    stats.requests += 1;
    let target; try { target = new URL(req.url); } catch { res.writeHead(400); res.end(); return; }
    seen.push(target.pathname);
    const headers = { ...req.headers }; delete headers['proxy-connection'];
    const out = http.request({ hostname: target.hostname, port: target.port, path: target.pathname + target.search, method: req.method, headers, localAddress: from, agent: false }, answer => {
      res.writeHead(answer.statusCode, answer.headers); answer.pipe(res);
    });
    out.on('error', error => { stats.upstreamErrors.push(code(error)); if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(out);
  });
  server.on('connect', (req, client, head) => {
    stats.tunnels += 1;
    const [host, port] = req.url.split(':');
    const upstream = net.connect({ host, port: Number(port), localAddress: from }, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); upstream.write(head); upstream.pipe(client); client.pipe(upstream);
    });
    upstream.on('error', error => { stats.upstreamErrors.push(code(error)); client.destroy(); });
    client.on('error', () => upstream.destroy());
  });
  server.on('connection', socket => {
    stats.accepted += 1; sockets.add(socket);
    socket.on('error', error => stats.socketErrors.push(code(error)));
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('error', error => stats.serverErrors.push(code(error)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  stats.listenedAt = now();
  const port = server.address().port;
  const close = async () => {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  };
  if (t) t.after(close);
  return { server: 'http://127.0.0.1:' + port, seen, port, stats, close, listening: () => server.listening, now };
}

// After a failure: can a fresh connection still reach the proxy's port?
function probe(port, ms = PROBE_MS) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const timer = setTimeout(() => { socket.destroy(); resolve('TIMEOUT'); }, ms);
    socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve('ok'); });
    socket.once('error', error => { clearTimeout(timer); socket.destroy(); resolve(code(error)); });
  });
}

async function describeProxy(proxy) {
  const s = proxy.stats;
  // Read before the probe, which the proxy counts as one more connection.
  const words = ['PROXY port', String(proxy.port), 'listening', proxy.listening() ? 'yes' : 'no',
    'accepted', String(s.accepted), 'requests', String(s.requests), 'tunnels', String(s.tunnels),
    'upstreamErrors', list(s.upstreamErrors), 'socketErrors', list(s.socketErrors), 'serverErrors', list(s.serverErrors),
    'listenedMsAgo', String(Math.max(0, Math.round(proxy.now() - s.listenedAt)))];
  return words.concat('probe', await probe(proxy.port)).join(' ');
}

function netError(error) {
  const match = /net::(ERR_[A-Z_]{2,60})/.exec(String(error && error.message || ''));
  return match ? match[1] : 'NOT_NET_ERROR';
}

// page.goto through the proxy: the answer unchanged, or a failure naming
// Chromium's net error and what the proxy saw.
async function gotoThrough(page, proxy, url) {
  try { return await page.goto(url); } catch (error) {
    throw new Error('REMOTE_PAGE_LOAD_FAILED ' + netError(error) + ' ' + await describeProxy(proxy), { cause: error });
  }
}

module.exports = { proxyFrom, gotoThrough, describeProxy, probe };
