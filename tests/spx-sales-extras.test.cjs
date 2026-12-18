'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');

const root = path.resolve(__dirname, '..');

const EXTRAS = [
  ['register', /Register for free|href="\/register|view-registration|newsletter/i],
  ['store', /html\.graphics|spxgraphics\.com\/store|SPX Store\b|storeicon/i],
  ['Discord', /joinspx|discord/i],
  ['cloud', /spxcloud|Run SPX in the Cloud|spxzoom/i],
  ['knowledge base', /tawk\.help/i],
  ['new version', /New version available|upgradeBubble|newVersionMenuItem/i],
  ['paid tiers', /welcome-splash-tiers|homepagepromo|software\/?#compare|SPX Production|SPX Broadcast/i],
  ['news boxes', /upgradeinfo|messageinfo|getMessages\(/],
  ['contact', /spxgraphics\.com\/contact|Contact us|custom development/i],
  ['template promos', /loopic|ferryman|streamshapers|promoBox/i],
  ['seasonal greeting', /easteregg|easterText|getEasterEggImage|\/img\/easter\//i],
  ['welcome pop-up', /Questions or comments\?|WelcomeScreenDisplayed/i],
  ['resource links', /Explore SPX resources|HTML Marketplace/i]
];

function files() {
  const out = [];
  const walk = (dir, keep) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== '_old') walk(rel, keep); }
      else if (keep(entry.name)) out.push(rel);
    }
  };
  walk('views', name => name.endsWith('.handlebars'));
  walk('static/js', name => name.endsWith('.js') && !/\.min\.js$|socket\.io\.js$/.test(name) && !name.startsWith('lib'));
  walk('static/css', name => name.endsWith('.css'));
  walk('routes', name => name.endsWith('.js'));
  walk('ASSETS/plugins', name => name.endsWith('.js') && !name.startsWith('_'));
  out.push('utils/spx_server_functions.js');
  return out.filter(file => !file.startsWith('static/js/lib/')).sort();
}

test('no view, script, style or route carries an SPX sales extra', () => {
  for (const file of files()) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    for (const [what, pattern] of EXTRAS) assert.doesNotMatch(text, pattern, file + ' still has the ' + what + ' extra');
  }
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  for (const [what, pattern] of EXTRAS.filter(([what]) => what === 'cloud' || what === 'paid tiers')) {
    assert.doesNotMatch(server, pattern, 'server.js still has the ' + what + ' extra');
  }
  assert.equal(fs.existsSync(path.join(root, 'views', 'view-registration.handlebars')), false);
  assert.equal(fs.existsSync(path.join(root, 'static', 'img', 'easter')), false);
  assert.equal(fs.existsSync(path.join(root, 'ASSETS', 'plugins', 'welcomeOverlay')), false);
});

test('SPX\'s licence file is in the Windows package', () => {
  const { REQUIRED_RUNTIME_SOURCES } = require('../scripts/lib/windows-bundle.cjs');
  assert.ok(REQUIRED_RUNTIME_SOURCES.includes('LICENSE.txt'));
  assert.match(fs.readFileSync(path.join(root, 'LICENSE.txt'), 'utf8'), /Permission is hereby granted, free of charge/);
});

async function reservePort() {
  const reservation = net.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  return port;
}

async function startSpx(t, general = {}, recents = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piraiders-sales-extras-'));
  const dataRoot = path.join(dir, 'DATAROOT');
  fs.mkdirSync(path.join(dataRoot, 'Demo', 'data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'LOG')); fs.mkdirSync(path.join(dir, 'ASSETS')); fs.mkdirSync(path.join(dir, 'locales'));
  fs.copyFileSync(path.join(root, 'locales', 'english.json'), path.join(dir, 'locales', 'english.json'));
  fs.writeFileSync(path.join(dataRoot, 'Demo', 'profile.json'), JSON.stringify({ general: {}, templates: [] }));
  fs.writeFileSync(path.join(dataRoot, 'Demo', 'data', 'Rundown.json'), JSON.stringify({ comment: '', templates: [] }));
  const port = await reservePort();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    general: { port, hostname: 'automated-smoke-fixture', launchBrowser: false, loglevel: 'error',
      dataroot: dataRoot, logfolder: path.join(dir, 'LOG'), templatesource: 'spx-ip-address',
      langfile: 'english.json', username: '', password: '', apikey: '', resolution: 'HD', recents, ...general },
    casparcg: { servers: [] }, osc: { enable: false }, globalExtras: {}
  }));
  const child = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: dir, env: { ...process.env, npm_package_version: require('../package.json').version },
    windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe']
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
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const base = 'http://127.0.0.1:' + port;
  const deadline = performance.now() + 30000;
  let ready = false;
  while (!ready && performance.now() < deadline) {
    if (child.exitCode !== null) throw Error('SPX exited before readiness\n' + captured);
    try { ready = (await fetch(base + '/api/v1/version', { signal: AbortSignal.timeout(1000) })).ok; } catch { ready = false; }
    if (!ready) await delay(100);
  }
  assert.equal(ready, true, 'SPX did not start\n' + captured);
  return base;
}

test('every served SPX page is free of the extras, and About names SPX and its licence', { timeout: 60000 }, async t => {
  const base = await startSpx(t);
  const get = async page => {
    const response = await fetch(base + page, { signal: AbortSignal.timeout(5000) });
    return { status: response.status, html: await response.text() };
  };
  for (const page of ['/', '/shows', '/show/Demo', '/show/Demo/config', '/gc/Demo/Rundown', '/config', '/about', '/api/v1']) {
    const { status, html } = await get(page);
    assert.equal(status, 200, page + ' answered ' + status + '\n' + html.slice(0, 500));
    for (const [what, pattern] of EXTRAS) assert.doesNotMatch(html, pattern, page + ' still shows the ' + what + ' extra');
    if (page !== '/api/v1') assert.match(html, /href="\/about"/, page + ' has no way to About');
  }
  assert.equal((await get('/register')).status, 404);
  const about = (await get('/about')).html;
  assert.match(about, /SPX Graphics Controller/);
  assert.match(about, /copyright &copy; 2020- SPX Graphics/);
  assert.match(about, /MIT licence/);
  assert.match(about, /Permission is hereby granted, free of charge/);
});

function spxHash(text) {
  const crypto = require('node:crypto');
  const key = crypto.scryptSync('Password used to generate key', 'salt', 24);
  const cipher = crypto.createCipheriv('aes-192-cbc', key, Buffer.alloc(16, 0));
  return cipher.update(text, 'utf8', 'hex') + cipher.final('hex');
}

test('About shows no show names or menu to someone not signed in', { timeout: 60000 }, async t => {
  const base = await startSpx(t, { username: 'coach', password: spxHash('fixture-pass') }, ['Demo/SecretRecentShow']);
  const menu = /SecretRecentShow|href="\/config"|href="\/game-day"|href="\/api\/v1"|restartServer|openWebRenderer|\/logout/i;
  const outside = await fetch(base + '/about', { signal: AbortSignal.timeout(5000) });
  assert.equal(outside.status, 200);
  const outsideHtml = await outside.text();
  assert.doesNotMatch(outsideHtml, menu);
  assert.match(outsideHtml, /SPX Graphics Controller/);
  assert.match(outsideHtml, /Permission is hereby granted, free of charge/);
  assert.match(outsideHtml, /href="\/login"/i);
  const login = await fetch(base + '/', {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: 'coach', password: 'fixture-pass' })
  });
  const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  assert.match(cookie, /^connect\.sid=/);
  const insideHtml = await (await fetch(base + '/about', { headers: { cookie }, signal: AbortSignal.timeout(5000) })).text();
  assert.match(insideHtml, /SecretRecentShow/);
  assert.match(insideHtml, /href="\/config"/i);
});
