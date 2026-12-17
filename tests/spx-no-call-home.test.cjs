'use strict';
// Q-151 (part 1 of Q-091): the Engine never contacts SPX's maker. The owner's
// decision of Dec 3, 2026 removed the message service, the usage stats and the
// registration post; nothing reads the stats setting any more.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');

const root = path.resolve(__dirname, '..');
const packageVersion = require('../package.json').version;

// Hosts SPX's maker used for the message service, the stats and registration.
// They may never appear in anything the Engine serves or runs.
const CALL_HOME = [/smartpx\.fi/i, /messageservice/i, /spx-formbot/i, /\.run\.app\b/i];

async function reservePort() {
  const reservation = net.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  return port;
}

test('real SPX with the stats setting on contacts no outside host from the welcome page, heartbeat or registration', { timeout: 60000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piraiders-no-call-home-'));
  const dataRoot = path.join(dir, 'DATAROOT');
  const logRoot = path.join(dir, 'LOG');
  fs.mkdirSync(dataRoot); fs.mkdirSync(logRoot); fs.mkdirSync(path.join(dir, 'ASSETS'));
  // SPX reads its words from locales/ under the folder it starts in.
  fs.mkdirSync(path.join(dir, 'locales'));
  fs.copyFileSync(path.join(root, 'locales', 'english.json'), path.join(dir, 'locales', 'english.json'));
  // Every outbound HTTP or HTTPS request of the server goes to this catcher.
  let caught = 0;
  const catcher = net.createServer(socket => { caught += 1; socket.destroy(); });
  catcher.listen(0, '127.0.0.1');
  await once(catcher, 'listening');
  const proxy = 'http://127.0.0.1:' + catcher.address().port;
  const port = await reservePort();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    general: { port, hostname: 'automated-smoke-fixture', launchBrowser: false,
      loglevel: 'error', dataroot: dataRoot, logfolder: logRoot,
      templatesource: 'spx-ip-address', langfile: 'english.json',
      username: '', password: '', apikey: '', resolution: 'HD', allowstats: true },
    registration: {},
    casparcg: { servers: [] }, osc: { enable: false }, globalExtras: {}
  }));
  const { spawn } = require('node:child_process');
  const env = { ...process.env, npm_package_version: packageVersion,
    HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, NO_PROXY: '', no_proxy: '' };
  const child = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: dir, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe']
  });
  const closed = once(child, 'close'); closed.catch(() => {});
  let captured = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {
    if (captured.length < 16384) captured += data.toString().slice(0, 16384 - captured.length);
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill(process.platform === 'win32' ? undefined : 'SIGTERM');
    await Promise.race([closed, delay(8000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    catcher.close();
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const base = 'http://127.0.0.1:' + port;
  const deadline = performance.now() + 30000;
  let ready = false;
  while (!ready && performance.now() < deadline) {
    if (child.exitCode !== null) throw Error('SPX exited before readiness\n' + captured);
    try { ready = (await fetch(base + '/api/v1/version', { signal: AbortSignal.timeout(1000) })).ok; } catch { /* not yet */ }
    if (!ready) await delay(100);
  }
  assert.equal(ready, true, 'SPX did not start\n' + captured);
  const home = await fetch(base + '/', { signal: AbortSignal.timeout(5000) });
  assert.equal(home.status, 200, (await home.clone().text()).slice(0, 2000));
  const homeHtml = await home.text();
  assert.doesNotMatch(homeHtml, /getMessages\(/, 'the welcome page still asks the message service');
  const beat = await fetch(base + '/api/heartbeat', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ data: 'TS:0|302:1' }), signal: AbortSignal.timeout(5000) });
  assert.ok(beat.status < 500, 'heartbeat answered ' + beat.status);
  await fetch(base + '/register', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'country=XX&email=nobody%40example.invalid', signal: AbortSignal.timeout(5000) });
  // Give any detached outbound request time to reach the catcher.
  await delay(1500);
  assert.equal(caught, 0, 'the server opened ' + caught + ' outbound connection(s)');
});

// Files the browser is served (views, static scripts) and the server code.
function scannedFiles() {
  const out = [];
  const walk = (dir, keep) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== '_old' && entry.name !== 'node_modules') walk(rel, keep); }
      else if (keep(entry.name)) out.push(rel);
    }
  };
  walk('views', name => name.endsWith('.handlebars'));
  walk('static/js', name => name.endsWith('.js'));
  walk('static/css', name => name.endsWith('.css'));
  walk('routes', name => name.endsWith('.js'));
  walk('utils', name => name.endsWith('.js'));
  out.push('server.js');
  return out.sort();
}

// Third-party libraries copied into static/js as published: their outside
// addresses are comments and error texts, never requests the Engine makes.
const VENDORED = /(?:\.min\.(?:js|css)|socket\.io\.js|^static\/js\/lib\/)/;
const LOOPBACK = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$/i;

function outsideHosts(text) {
  const hosts = new Set();
  for (const match of text.matchAll(/\b(?:https?|wss?):\/\/([a-z0-9][a-z0-9.-]*\.[a-z]{2,})/gi)) {
    if (!LOOPBACK.test(match[1])) hosts.add(match[1].toLowerCase());
  }
  return [...hosts].sort();
}

test('no served page, static script or server file names a call-home host', () => {
  for (const file of scannedFiles()) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    for (const pattern of CALL_HOME) assert.doesNotMatch(text, pattern, file + ' names a call-home host');
  }
});

test('no served page or script makes a request to an outside host', () => {
  const request = [
    /\b(?:fetch|axios(?:\.\w+)?|\$\.(?:get|post|ajax|getJSON)|httpGet|httpPost)\(\s*[`'"](?:https?:)?\/\/(?!localhost|127\.0\.0\.1)/i,
    /<(?:script|img|iframe|source|video|audio)\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\/(?!localhost|127\.0\.0\.1)/i,
    /<link\b[^>]*\bhref\s*=\s*["']?(?:https?:)?\/\/(?!localhost|127\.0\.0\.1)/i,
    /@import\s+(?:url\()?["']?(?:https?:)?\/\//i,
    /url\(\s*["']?(?:https?:)?\/\/(?!localhost|127\.0\.0\.1)/i,
    /new\s+(?:WebSocket|EventSource)\(\s*[`'"](?:wss?|https?):\/\//i
  ];
  for (const file of scannedFiles()) {
    if (VENDORED.test(file)) continue;
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    for (const pattern of request) assert.doesNotMatch(text, pattern, file + ' requests an outside host');
  }
});

// Every outside address left in the scanned files, by file. These are links the
// operator can click, credit, comments and API examples, never requests. A new one fails here
// until it is reviewed and listed; part 2 of Q-091 removes the sales links.
const KNOWN_OUTSIDE = {
  'routes/routes-api-v1.js': ['api.endpoint.com', 'feeds.bbci.co.uk', 'spxgraphics.com'],
  'routes/routes-api.js': ['docs.spxgraphics.com'],
  'server.js': ['bit.ly', 'docs.spxgraphics.com', 'github.com', 'spxcloud.app', 'spxgraphics.com', 'spxzoom.com'],
  'static/css/spx_accents.css': ['codepen.io'],
  'static/css/spx_forms.css': ['www.w3.org'],
  'static/css/tree.css': ['www.w3.org'],
  'static/js/spx_fileBrowser.js': ['keycode.info'],
  'static/js/spx_gc.js': ['docs.spxgraphics.com', 'keycode.info', 'www.w3schools.com'],
  'utils/spx_getconf.js': ['spxgraphics.com'],
  'utils/spx_server_functions.js': ['docs.spxgraphics.com', 'en.wikipedia.org', 'spxgraphics.com', 'www.earthday.org'],
  'views/partials/copyright.handlebars': ['spxgraphics.com'],
  'views/partials/footer.handlebars': ['spxgc.tawk.help', 'spxgraphics.com'],
  'views/partials/header.handlebars': ['bit.ly', 'html.graphics', 'spxcloud.app', 'spxgc.tawk.help'],
  'views/partials/partial-genericfilebrowsermodal.handlebars': ['spxgraphics.com'],
  'views/partials/partial-templatebrowsermodal.handlebars': ['app.loopic.io', 'docs.loopic.io', 'docs.spxgraphics.com', 'spxgraphics.com', 'www.ferryman.streamshapers.com', 'www.streamshapers.com'],
  'views/view-api-v1.handlebars': ['docs.spxgraphics.com', 'spxgraphics.com'],
  'views/view-appconfig.handlebars': ['spxgraphics.com'],
  'views/view-authpolicy.handlebars': ['spxgraphics.com'],
  'views/view-game-day.handlebars': ['ndi.video'],
  'views/view-home.handlebars': ['spxgraphics.com'],
  'views/view-login.handlebars': ['spxgraphics.com'],
  'views/view-registration.handlebars': ['docs.spxgraphics.com', 'spxgraphics.com'],
  'views/view-renderer.handlebars': ['spxgraphics.com'],
  'views/view-showconfig.handlebars': ['www.w3schools.com']
};

test('every outside address in the served pages and server code is a known link, credit or comment', () => {
  const found = {};
  for (const file of scannedFiles()) {
    if (VENDORED.test(file)) continue;
    const hosts = outsideHosts(fs.readFileSync(path.join(root, file), 'utf8'));
    if (hosts.length) found[file] = hosts;
  }
  assert.deepEqual(found, KNOWN_OUTSIDE);
});

// Review finding on #264: the version check that used to clear the stored
// "new version" flag is gone, so the footer must clear a flag an older SPX left,
// or the bubble and the menu item would show on every page for good.
test('the footer clears an old stored "new version" flag and never shows the new-version notes', () => {
  const vm = require('node:vm');
  const footer = fs.readFileSync(path.join(root, 'views', 'partials', 'footer.handlebars'), 'utf8');
  const scripts = [...footer.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.ok(scripts.length > 0, 'the footer has no inline script');
  const stored = new Map([['SPX-GC-NewVersion', '9.9.9']]);
  const elements = {};
  const element = id => (elements[id] = elements[id] || { style: { display: 'inline' }, innerText: '' });
  const context = vm.createContext({
    localStorage: {
      getItem: key => (stored.has(key) ? stored.get(key) : null),
      setItem: (key, value) => { stored.set(key, String(value)); },
      removeItem: key => { stored.delete(key); }
    },
    document: { getElementById: element }
  });
  for (const script of scripts) vm.runInContext(script, context);
  assert.equal(stored.has('SPX-GC-NewVersion'), false, 'the stored new-version flag was not cleared');
  assert.equal(element('upgradeBubble').style.display, 'none');
  assert.equal(element('newVersionMenuItem').style.display, 'none');
});
