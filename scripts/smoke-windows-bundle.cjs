#!/usr/bin/env node
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');
const { verifyManifest } = require('./lib/windows-bundle.cjs');
const { processTable, descendants, treeState, observeTree } = require('./windows-process-evidence.cjs');

async function reservePort() {
  const server = net.createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}
async function waitUntil(predicate, label, timeoutMs = 15000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) { if (await predicate()) return; await delay(25); }
  throw Error('Bundle smoke timed out: ' + label);
}
function get(port, urlPath) {
  return new Promise((resolve, reject) => {
    let bytes = 0; const chunks = [];
    const request = http.get({ host: '127.0.0.1', port, path: urlPath, agent: false }, response => {
      response.on('data', data => {
        bytes += data.length;
        if (bytes > 2 * 1024 * 1024) request.destroy(Error('Fixture response exceeds limit'));
        else chunks.push(data);
      });
      response.once('error', reject);
      response.once('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    const timer = setTimeout(() => request.destroy(Error('Fixture HTTP timeout')), 3000);
    request.once('error', reject); request.once('close', () => clearTimeout(timer));
  });
}

// Select the unique outermost bundled Node generation under our containment
// host. SPX and its nested workers must not be mistaken for the actual CLI.
function findOwnedAppParent(rows, outerPid, nodeExecutable, { realpath = fs.realpathSync.native } = {}) {
  const tree=descendants(rows,outerPid),byPid=new Map(tree.map(row=>[row.ProcessId,row]));
  const canonical=value=>{try{const resolved=realpath(value);if(typeof resolved!=='string'||!path.win32.isAbsolute(resolved))throw Error();return path.win32.toNamespacedPath(path.win32.normalize(resolved)).toLowerCase();}catch{throw Error('APP_IMAGE_IDENTITY_UNVERIFIED');}};
  const image=canonical(nodeExecutable);
  // WMI can report a short-name path even when CMD was launched with a long
  // Unicode path. Resolve both sides; raw spelling never proves file identity.
  const nodes=tree.filter(row=>canonical(row.ExecutablePath)===image),nodeIds=new Set(nodes.map(row=>row.ProcessId));
  const parents=nodes.filter(row=>{let cursor=byPid.get(row.ParentProcessId),seen=new Set();while(cursor){
    if(seen.has(cursor.ProcessId))throw Error('APP_TREE_CYCLE');seen.add(cursor.ProcessId);
    if(nodeIds.has(cursor.ProcessId))return false;cursor=byPid.get(cursor.ParentProcessId);
  }return true;});
  assert.equal(parents.length,1,'one exact bundled Node CLI parent must own SPX');
  assert.ok(nodes.length>=2,'actual CLI parent and actual SPX are distinct owned processes');
  return Object.freeze({parent:parents[0],tree});
}

async function smokeWindowsBundle(archive) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Windows x64 is required for artifact smoke validation');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'PiRaiders smoke 鷹 ! '));
  const extraction = path.join(work, 'Extracted package');
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const root = path.join(extraction, 'PiRaiders-Development'), app = path.join(root, 'app');
  const hosts = new Set(); let outer;
  const stopOuter = async child => {
    if (!child || !Number.isSafeInteger(child.pid) || child.exitCode !== null || child.signalCode !== null) return;
    child.stdin.end();
    try { await waitUntil(() => child.exitCode !== null || child.signalCode !== null, 'outer job cleanup', 10000); }
    catch (error) { child.kill('SIGKILL'); await waitUntil(() => !alive(child.pid), 'forced outer job cleanup', 10000); throw error; }
  };
  try {
    fs.mkdirSync(extraction);
  // Paths enter PowerShell only as environment data, never executable source.
  execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory($env:PIRAIDERS_SMOKE_ARCHIVE, $env:PIRAIDERS_SMOKE_EXTRACT)'], {
    env: { ...process.env, PIRAIDERS_SMOKE_ARCHIVE: path.resolve(archive), PIRAIDERS_SMOKE_EXTRACT: extraction },
    stdio: 'inherit', windowsHide: true, timeout: 900000
  });
    const manifest = verifyManifest(root);
    assert.equal(manifest.developmentOnly, true);
    // Q-018: the pinned third-party runtime, its licences and notices are in
    // the extracted ZIP, listed in the manifest, laid out by the rule.
    const { componentsFor, carriesVcRedist, renderNotices, checkRuntimeLayout } = require('./lib/bundled-components.cjs');
    const listed = manifest.files.map(item => item.path);
    // Q-114: the build's kind from its file list (a published build has no installer).
    const withVcRedist = carriesVcRedist(listed);
    assert.deepEqual(checkRuntimeLayout(listed.filter(file => file.startsWith('runtime/')), { withVcRedist }), []);
    assert.equal(fs.readFileSync(path.join(root, 'THIRD-PARTY-NOTICES.md'), 'utf8'), renderNotices(componentsFor({ withVcRedist })));
    for (const file of ['THIRD-PARTY-NOTICES.md', 'licenses/CasparCG-LICENSE.txt', 'licenses/Mesa/MIT.txt',
      'licenses/NDI/NDI License Agreement.pdf', 'licenses/NDI/Processing.NDI.Lib.Licenses.txt',
      'runtime/caspar/casparcg.exe', 'runtime/mesa/opengl32.dll', 'runtime/mesa/libgallium_wgl.dll',
      'runtime/ndi/Processing.NDI.Lib.x64.dll']) assert.ok(listed.includes(file), 'bundled runtime file missing: ' + file);
    assert.deepEqual(listed.filter(file => file.startsWith('runtime/ndi/')), ['runtime/ndi/Processing.NDI.Lib.x64.dll']);
    assert.ok(!listed.some(file => /ndi tools|ndi studio monitor/i.test(file)), 'NDI Tools must not ship');
    // Q-026: Microsoft's VC++ installer, the pinned bytes, unchanged; every
    // runtime file's imports are provided by the bundle, Windows or it.
    if (withVcRedist) {
      assert.deepEqual(listed.filter(file => file.startsWith('runtime/vcredist/')), ['runtime/vcredist/VC_redist.x64.exe']);
      const vcPin = require('./lib/bundled-components.cjs').COMPONENTS.find(item => item.id === 'vc-redist').sha256;
      assert.equal(require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(root, 'runtime', 'vcredist', 'VC_redist.x64.exe'))).digest('hex'), vcPin);
    }
    assert.deepEqual(require('./lib/pe-imports.cjs').checkRuntimeImports(path.join(root, 'runtime'), { systemVcRuntime: !withVcRedist }), []);
    assert.ok(fs.existsSync(path.join(app, 'locales', 'english.json')));
    for (const dependency of ['nodemon', 'playwright', 'playwright-core']) {
      assert.equal(fs.existsSync(path.join(app, 'node_modules', dependency)), false, 'development dependencies must not ship');
    }
    const original = fs.readFileSync(path.join(app, 'server.js'));
    fs.appendFileSync(path.join(app, 'server.js'), '\n// smoke tamper');
    assert.throws(() => verifyManifest(root), /hash|checksum|size|integrity/i);
    fs.writeFileSync(path.join(app, 'server.js'), original); verifyManifest(root);

    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^path$/i.test(key) || /^node_(?:options|path)$/i.test(key) || /^npm_/i.test(key)) delete env[key];
    env.Path = [path.join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].join(';');
    env.PIRAIDERS_SMOKE_ENTRY = path.join(root, 'Launch-PiRaiders.cmd');
    env.PIRAIDERS_SMOKE_NODE = path.join(root, 'runtime', 'node.exe');
    env.PIRAIDERS_SMOKE_LEGACY_ENTRY = path.join(app, 'scripts', 'piraiders-launcher.cjs');
    env.PIRAIDERS_SMOKE_LEGACY_CONFIG = path.join(app, 'config', 'piraiders-launcher.json');
    for (const notice of ['PNGJS-LICENSE.txt', 'JPEG-JS-LICENSE.txt']) {
      assert.ok(fs.statSync(path.join(root, 'licenses', notice)).size > 500);
    }
    // Exercise workers and production-only decoder resolution from the actual
    // archive, with no global Node or NODE_PATH and no repository dependency.
    const mediaBench = path.join(work, 'bundled-media-bench.cjs');
    fs.writeFileSync(mediaBench, String.raw`
'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const app = process.argv[2], work = process.argv[3];
const bundledRequire = require('node:module').createRequire(path.join(app, 'package.json'));
const { PNG } = bundledRequire('pngjs'), jpeg = bundledRequire('jpeg-js');
assert.equal(bundledRequire('pngjs/package.json').version, '7.0.0');
assert.equal(bundledRequire('jpeg-js/package.json').version, '0.4.4');
const { stageSnapshot, loadSnapshot } = bundledRequire('./scripts/lib/media-snapshot.cjs');
async function main() {
  const sourceDir = path.join(work, 'Simulated synced media'), cacheDir = path.join(work, 'Immutable media cache');
  fs.mkdirSync(sourceDir);
  const image = { width: 2, height: 2, data: Buffer.from([255,0,0,255, 0,255,0,255, 0,0,255,255, 255,255,255,128]) };
  fs.writeFileSync(path.join(sourceDir, '01.png'), PNG.sync.write(image));
  fs.writeFileSync(path.join(sourceDir, '02.jpg'), jpeg.encode(image, 90).data);
  const prepared = await stageSnapshot({ sourceDir, cacheDir, quietMs: 0 });
  assert.equal(prepared.deck.slides.length, 2);
  assert.deepEqual(prepared.manifest.files.map(file => [file.format, file.width, file.height]), [['png',2,2],['jpeg',2,2]]);
  fs.rmSync(sourceDir, { recursive: true });
  const offline = await loadSnapshot(prepared.snapshotDir);
  assert.deepEqual(offline.deck, prepared.deck);
  assert.equal(offline.manifest.contentHash, prepared.manifest.contentHash);
  const http = require('node:http');
  const { createSnapshotMediaHandler } = bundledRequire('./scripts/lib/snapshot-media-handler.cjs');
  const media = await createSnapshotMediaHandler({ snapshotDir: prepared.snapshotDir,
    authorize: request => request.headers.authorization === 'Bearer fixture-only' });
  const server = http.createServer(media.handle);
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    for (const file of prepared.manifest.files) {
      const url = origin + '/piraiders/media/' + prepared.manifest.id + '/' + file.src;
      assert.equal((await fetch(url)).status, 403);
      const response = await fetch(url, { headers: { Authorization: 'Bearer fixture-only' } });
      assert.equal(response.status, 200);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), fs.readFileSync(path.join(prepared.snapshotDir, file.src)));
    }
    media.close();
    assert.equal((await fetch(origin + media.deck.slides[0].src, { headers: { Authorization: 'Bearer fixture-only' } })).status, 503);
  } finally { media.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  const { createPresentationHost } = bundledRequire('./scripts/lib/presentation-host.cjs');
  const { WebSocket } = bundledRequire('ws');
  const host = await createPresentationHost({ snapshotDir: prepared.snapshotDir, commandTimeoutMs: 2000, controllerOptions: { mode: 'manual' } });
  let wire, transportError;
  try {
    const credential = new URL(host.getProgramURL()).hash.slice('#piraiders='.length);
    const bootstrap = await fetch(host.origin + '/piraiders/session', { method: 'POST', headers: { Origin: host.origin, Authorization: 'Bearer ' + credential } });
    assert.equal(bootstrap.status, 204);
    const cookie = bootstrap.headers.get('set-cookie').split(';')[0];
    wire = new WebSocket(host.origin.replace('http:', 'ws:') + '/piraiders/socket.io/?EIO=4&transport=websocket', { headers: { Origin: host.origin, Cookie: cookie } });
    wire.on('error', () => { transportError = true; });
    wire.on('message', raw => {
      const message = raw.toString();
      if (message.startsWith('0')) wire.send('40' + JSON.stringify({ token: credential }));
      else if (message === '2') wire.send('3');
      else if (message.startsWith('44')) transportError = true;
      else if (message.startsWith('42')) {
        void (async () => {
          const [event, value] = JSON.parse(message.slice(2));
          if (event === 'init') wire.send('42' + JSON.stringify(['ready', { epoch: value.epoch }]));
          if (event === 'command') {
            if (value.type === 'show') {
              const image = await fetch(host.origin + value.src, { headers: { Cookie: cookie } });
              assert.equal(image.status, 200); assert.ok((await image.arrayBuffer()).byteLength > 0);
            }
            // This package probe simulates ACKs; actual painted output is covered
            // by the separate real Chromium CI suite, never by this simulator.
            wire.send('42' + JSON.stringify(['ack', { epoch: value.epoch, id: value.id, ok: true }]));
          }
        })().catch(() => { transportError = true; });
      }
    });
    const deadline = Date.now() + 5000;
    while (!host.snapshot().renderer.ready && !transportError && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(transportError, undefined); assert.equal(host.snapshot().renderer.ready, true);
    assert.equal((await host.dispatch('launch')).ok, true); assert.equal(host.snapshot().controller.index, 0);
    assert.equal((await host.dispatch('next')).ok, true); assert.equal(host.snapshot().controller.index, 1);
    assert.equal((await host.dispatch('auto')).ok, true); assert.equal(host.snapshot().controller.mode, 'auto');
    assert.equal((await host.dispatch('manual')).ok, true); assert.equal(host.snapshot().controller.mode, 'manual');
    const replacementSource = path.join(work, 'Replacement media'); fs.mkdirSync(replacementSource);
    fs.writeFileSync(path.join(replacementSource, '02.jpg'), jpeg.encode(image, 90).data);
    const replacement = await stageSnapshot({ sourceDir: replacementSource, cacheDir, quietMs: 0 });
    fs.rmSync(replacementSource, { recursive: true });
    assert.equal((await host.reloadSnapshot(replacement.snapshotDir)).ok, true);
    assert.equal(host.snapshot().controller.deckId, replacement.deck.id); assert.equal(host.snapshot().controller.index, 0);
    assert.equal((await host.dispatch('stop')).ok, true); assert.equal(host.snapshot().controller.state, 'stopped');
    assert.equal((await host.reloadSnapshot(prepared.snapshotDir)).ok, true);
    assert.equal(host.snapshot().controller.deckId, prepared.deck.id); assert.equal(host.snapshot().controller.index, null);
    assert.equal(host.snapshot().media.registered, 1);
  } finally { wire?.terminate(); await host.close(); }
  const { createRossTalkSession } = bundledRequire('./scripts/lib/rosstalk-session.cjs');
  const net = require('node:net');
  const control = await createRossTalkSession({ presentation: { snapshotDir: prepared.snapshotDir, commandTimeoutMs: 2000, prepareTimeoutMs: 3000, controllerOptions: { mode: 'manual' } },
    rossTalk: { host: '127.0.0.1', port: 0, allowedSenders: ['127.0.0.1'], commandMap: {1:'launch',2:'next',5:'reload',8:'stop'}, acknowledgements: true },
    canControl: () => true, resolvePreparedSnapshot: async () => prepared.snapshotDir, resolverTimeoutMs: 1000 }, { allowEphemeral: true });
  let controlWire, input, controlError;
  try {
    await control.start();
    const capability = new URL(control.getProgramURL()).hash.slice('#piraiders='.length);
    const session = await fetch(control.origin + '/piraiders/session', { method: 'POST', headers: { Origin: control.origin, Authorization: 'Bearer ' + capability } });
    assert.equal(session.status, 204); const credentialCookie = session.headers.get('set-cookie').split(';')[0];
    controlWire = new WebSocket(control.origin.replace('http:', 'ws:') + '/piraiders/socket.io/?EIO=4&transport=websocket', { headers: { Origin: control.origin, Cookie: credentialCookie } });
    controlWire.on('error', () => { controlError = true; });
    controlWire.on('message', raw => {
      const packet = raw.toString();
      if (packet.startsWith('0')) controlWire.send('40' + JSON.stringify({ token: capability }));
      else if (packet === '2') controlWire.send('3');
      else if (packet.startsWith('44')) controlError = true;
      else if (packet.startsWith('42')) {
        const [event, value] = JSON.parse(packet.slice(2));
        if (event === 'init') controlWire.send('42' + JSON.stringify(['ready', { epoch: value.epoch }]));
        if (event === 'command') controlWire.send('42' + JSON.stringify(['ack', { epoch: value.epoch, id: value.id, ok: true }]));
      }
    });
    const deadline = Date.now() + 5000;
    while (!control.snapshot().presentation.renderer.ready && !controlError && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(controlError, undefined); assert.equal(control.snapshot().presentation.renderer.ready, true);
    input = net.createConnection({ host: '127.0.0.1', port: control.address().port });
    await new Promise((resolve, reject) => { input.once('connect', resolve); input.once('error', reject); });
    let text = ''; const replies = [];
    input.on('data', bytes => { text += bytes; for (let index; (index = text.indexOf('\r\n')) >= 0;) { replies.push(text.slice(0, index)); text = text.slice(index + 2); } });
    for (const gpi of [1, 2, 5, 8]) {
      const count = replies.length; input.write('GPI ' + gpi + '\r\n');
      const end = Date.now() + 5000;
      while (replies.length === count && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(replies.length, count + 1); assert.ok(replies[count].startsWith('OK '));
    }
    assert.equal(control.snapshot().presentation.controller.state, 'stopped');
  } finally { input?.destroy(); controlWire?.terminate(); await control.close(); }
  console.log(JSON.stringify({ event: 'media-snapshot-smoke-passed', platform: process.platform, decoded: ['png','jpeg'], offlineHashAndDecode: true, trustedHttpServing: true, presentationHostTransport: true, runtimeReloadAndFeedback: true, managedRossTalkControl: true, simulatedPresentationAck: true }));
}
main().catch(() => { console.error('Bundled media validation failed'); process.exitCode = 1; });
`);
    const mediaOutput = execFileSync(path.join(root, 'runtime', 'node.exe'), [mediaBench, app, work], {
      cwd: work, env, windowsHide: true, shell: false, timeout: 30000, encoding: 'utf8', maxBuffer: 65536
    });
    assert.match(mediaOutput, /media-snapshot-smoke-passed/);
    process.stdout.write(mediaOutput);

    const start = (mode = 'app') => {
      const events = [], errors = [];
      const child = spawn(path.join(app, 'build', 'windows', 'PiRaiders.JobHost.exe'), [powershell,
        '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', mode === 'legacy'
          ? '& $env:PIRAIDERS_SMOKE_NODE $env:PIRAIDERS_SMOKE_LEGACY_ENTRY $env:PIRAIDERS_SMOKE_LEGACY_CONFIG; exit $LASTEXITCODE'
          : mode === 'app-held'
            ? '& $env:PIRAIDERS_SMOKE_ENTRY --no-browser; $appExit=$LASTEXITCODE; Start-Sleep -Seconds 60; exit $appExit'
            : '& $env:PIRAIDERS_SMOKE_ENTRY --no-browser; exit $LASTEXITCODE'], {
        cwd: work, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe']
      });
      let text = '', buffered = '';
      child.stdin.on('error', () => {}); // Host exit races with deliberate EOF.
      child.on('error', error => errors.push(error));
      const exited = once(child, 'exit'); exited.catch(() => {});
      child.stdout.on('data', data => {
        if (text.length < 65536) text += data.toString().slice(0, 65536 - text.length);
        buffered += data.toString();
        if (buffered.length > 65536) buffered = buffered.slice(-65536);
        let newline;
        while ((newline = buffered.indexOf('\n')) >= 0) {
          const line = buffered.slice(0, newline).trim(); buffered = buffered.slice(newline + 1);
          if (line.startsWith('{')) try {
            const event = JSON.parse(line); events.push(event);
            if (event.event === 'started' && Number.isSafeInteger(event.pid)) hosts.add(event.pid);
          } catch { /* SPX splash output is not a structured launcher event. */ }
        }
      });
      child.stderr.on('data', data => { if (text.length < 65536) text += data.toString().slice(0, 65536 - text.length); });
      return { child, events, errors, exited, output: () => text };
    };
    let missing = start(); outer = missing.child;
    const [missingCode] = await Promise.race([missing.exited, delay(10000, undefined, { ref: false }).then(() => { throw Error('Missing-config launcher did not exit'); })]);
    assert.equal(missingCode, 2); assert.equal(missing.events.length, 0);
    assert.equal(fs.existsSync(path.join(app, 'config.json')), false, 'SPX must not start without launcher settings');

    const spxPort = await reservePort(); let amcpPort = await reservePort();
    while (amcpPort === spxPort) amcpPort = await reservePort();
    const dataRoot = path.join(app, 'DATAROOT-smoke'), logRoot = path.join(app, 'LOG-smoke');
    fs.mkdirSync(path.join(dataRoot, 'SmokeProject', 'data'), { recursive: true }); fs.mkdirSync(logRoot);
    fs.writeFileSync(path.join(dataRoot, 'SmokeProject', 'profile.json'), JSON.stringify({ general: {}, templates: [], showExtras: { CustomControls: [] } }));
    fs.writeFileSync(path.join(dataRoot, 'SmokeProject', 'data', 'SmokeRundown.json'), JSON.stringify({ templates: [] }));
    fs.writeFileSync(path.join(app, 'config.json'), JSON.stringify({
      general: { port: spxPort, hostname: 'bundled-smoke-fixture', launchBrowser: false, loglevel: 'error',
        dataroot: dataRoot, logfolder: logRoot, username: '', password: '', apikey: '', langfile: 'english.json',
        resolution: 'HD', recents: [], renderer: 'normal', preview: 'none', templatesource: 'spx-ip-address' },
      casparcg: { servers: [] }, osc: { enable: false }, globalExtras: { CustomControls: [] }
    }));
    // The single packaged command now runs the actual persistent parent. No
    // native spawner, runtime factory, HMAC response or application API is mocked.
    fs.mkdirSync(path.join(app, 'events'));
    const appMachineFile = path.join(app, 'config', 'piraiders-app.json');
    fs.writeFileSync(appMachineFile, JSON.stringify({schemaVersion:1,spxConfigFile:'config.json',catalogDirectory:'events',
      mediaRoot:'media',cacheRoot:'cache',runtimeRoot:'event-runtime',
      caspar:{executable:'components/casparcg.exe',cwd:'components'},output:{type:'none'},
      rossTalk:{host:'127.0.0.1',port:7788,allowedSenders:['127.0.0.1'],commandMap:{1:'launch',8:'stop'}}}));
    const spxConfigBytes = fs.readFileSync(path.join(app, 'config.json'));
    const appRunning = start('app-held'); outer = appRunning.child;
    await waitUntil(() => {
      if (appRunning.errors.length || outer.exitCode !== null) throw Error('Extracted persistent application startup failed');
      return appRunning.events.some(event => event.component === 'piraiders-app' && event.event === 'controller-available' &&
        event.url === 'http://127.0.0.1:' + spxPort + '/game-day' && event.browserOpened === false);
    }, 'actual persistent application HMAC startup', 30000);
    const gameDay = await get(spxPort, '/game-day'); assert.equal(gameDay.status, 200); assert.match(gameDay.body, /name="piraiders-csrf"/);
    assert.deepEqual(JSON.parse((await get(spxPort, '/game-day/api/events')).body), {ok:true,events:[]});
    assert.equal((await get(spxPort, '/shows')).status, 200, 'actual bundled SPX graphics remains available');
    assert.deepEqual(fs.readFileSync(path.join(app, 'config.json')), spxConfigBytes, 'application startup must not rewrite SPX config');
    const {tree:benchTree,parent:appParent}=findOwnedAppParent(processTable(),outer.pid,fs.realpathSync.native(path.join(root,'runtime','node.exe')));
    const appTree=descendants(benchTree,appParent.ProcessId);
    const benchRoots=benchTree.filter(row=>row.ParentProcessId===outer.pid&&row.ExecutablePath===path.win32.normalize(fs.realpathSync.native(powershell)).toLowerCase());
    assert.equal(benchRoots.length,1,'identify held outer PowerShell bench root');
    assert.equal(treeState(processTable(),[appParent]).surviving,1,'verify CLI generation immediately before crash');
    execFileSync('taskkill.exe',['/PID',String(appParent.ProcessId),'/F'],{stdio:'ignore',windowsHide:true,timeout:15000});
    let appProcessEvidence;
    await waitUntil(() => {appProcessEvidence=observeTree(processTable(),appTree);return appProcessEvidence.surviving===0&&appProcessEvidence.unknown===0;}, 'actual persistent parent death removes all owned generations', 15000);
    // The outer fallback cannot explain this result: its actual root remains
    // alive after inner cleanup, rather than exiting and killing the whole job.
    assert.equal(treeState(processTable(),benchRoots).surviving,1,'outer bench must remain alive through inner cleanup');
    assert.equal(outer.exitCode,null,'outer containment host remains alive');
    await assert.rejects(get(spxPort, '/game-day'));
    assert.deepEqual(fs.readFileSync(path.join(app, 'config.json')), spxConfigBytes, 'parent death must not rewrite SPX config');
    await stopOuter(outer);

    const stateFile = path.join(work, 'simulator-pid.json'), commandsFile = path.join(work, 'amcp-commands.json');
    const fixture = path.join(work, 'amcp-stand-in.cjs');
    fs.writeFileSync(fixture, `
'use strict';
const fs=require('node:fs'),net=require('node:net');
const commands=[];
const server=net.createServer(socket=>{let data='';socket.on('error',()=>{});socket.on('data',chunk=>{
  data+=chunk.toString();if(data.length>64){socket.destroy();return;}
  if(data.endsWith('\\r\\n')){commands.push(data);fs.writeFileSync(process.argv[3],JSON.stringify(commands));
    if(data==='VERSION\\r\\n')socket.end('201 VERSION OK\\r\\n2.4.0 SMOKE-SIMULATOR\\r\\n');else socket.destroy();}
});});
server.listen(Number(process.argv[4]),'127.0.0.1',()=>fs.writeFileSync(process.argv[2],JSON.stringify({pid:process.pid})));
setTimeout(()=>process.exit(2),45000);
`);
    const windowEnd = Date.now() + 20000;
    fs.writeFileSync(path.join(app, 'config', 'piraiders-launcher.json'), JSON.stringify({
      productionWindow: { start: new Date(Date.now() - 1000).toISOString(), end: new Date(windowEnd).toISOString(), prewarmMinutes: 0 },
      services: [
        { name: 'spx', executable: '../runtime/node.exe', args: ['server.js'], cwd: '.', health: { protocol: 'spx-http', port: spxPort } },
        { name: 'casparcg', executable: '../runtime/node.exe', args: [fixture, stateFile, commandsFile, String(amcpPort)], cwd: '.', health: { protocol: 'casparcg-amcp', port: amcpPort } }
      ]
    }));
    const running = start('legacy'); outer = running.child;
    await waitUntil(() => {
      if (running.errors.length) throw running.errors[0];
      if (outer.exitCode !== null) throw Error('Extracted launcher exited: ' + running.output());
      return ['spx', 'casparcg'].every(name => running.events.some(e => e.event === 'service-health' && e.name === name && e.status === 'ready'));
    }, 'both real process endpoints ready');
    const simulatorPid = JSON.parse(fs.readFileSync(stateFile)).pid;
    assert.equal(alive(simulatorPid), true);
    const admin = await get(spxPort, '/admin'); assert.equal(admin.status, 200, 'bundled admin route'); assert.match(admin.body, /<title>[^<]*Admin/); assert.doesNotMatch(admin.body, /missing from english/);
    const controller = await get(spxPort, '/gc/SmokeProject/SmokeRundown'); assert.equal(controller.status, 200, 'bundled controller route'); assert.match(controller.body, /SPX/); assert.doesNotMatch(controller.body, /missing from english/);
    const renderer = await get(spxPort, '/renderer/index.html'); assert.equal(renderer.status, 200, 'bundled renderer route'); assert.match(renderer.body, /<html/i);
    const html = await get(spxPort, '/templates/softpix/html/Template_Pack_1.4.0/INFO_LEFT.html'); assert.equal(html.status, 200, 'bundled HTML template route'); assert.match(html.body, /SPXGCTemplateDefinition/);
    const ograf = await get(spxPort, '/templates/softpix/ograf/Template_Pack_1.4.0/INFO_LEFT.ograf.json'); assert.equal(ograf.status, 200, 'bundled OGraf manifest route'); assert.equal(typeof JSON.parse(ograf.body), 'object');
    const slideshow = await get(spxPort, '/templates/piraiders/slideshow/SLIDESHOW.html'); assert.equal(slideshow.status, 200, 'bundled native slideshow route'); assert.match(slideshow.body, /SPXGCTemplateDefinition/);
    for (const resource of ['slideshow-renderer.js', 'template-interface.js', 'slideshow.css']) {
      const response = await get(spxPort, '/templates/piraiders/slideshow/' + resource);
      assert.equal(response.status, 200, 'bundled slideshow resource delivery'); assert.ok(response.body.length > 100);
    }
    await waitUntil(() => running.events.some(e => e.event === 'service-health' && e.name === 'casparcg' && e.status === 'stopped' && Date.parse(e.at) >= windowEnd),
      'production end stops simulated sender', 30000);
    await waitUntil(() => !alive(simulatorPid), 'simulated sender process exit');
    assert.equal((await get(spxPort, '/api/v1/version')).status, 200, 'SPX must persist after sender window ends');
    const commands = JSON.parse(fs.readFileSync(commandsFile)); assert.ok(commands.length > 0); assert.ok(commands.every(c => c === 'VERSION\r\n'));
    assert.equal(running.events.filter(e => e.event === 'fault' || e.event === 'restarting').length, 0, 'smoke services must remain stable until the window end');
    await stopOuter(outer);
    for (const pid of hosts) await waitUntil(() => !alive(pid), 'contained service host exit');
    await assert.rejects(get(spxPort, '/api/v1/version'));
    console.log(JSON.stringify({ event: 'windows-bundle-smoke-passed', sourceCommit: manifest.commitSHA,
      node: manifest.node.version, actualBundledSPX: true, actualPersistentAppEntry: true, actualStartupHMAC: true, actualCLIParentDeathContainment: true, independentParentDeathWhileBenchAlive:true, processIdentityEvidence:'pid-creation-utc-ticks-and-image', appProcessEvidence, casparcg: 'AMCP simulator only',
      pathSpacesAndUnicode: true, noSystemNode: true, manifestVerified: true, senderWindowEnd: true, bundledMediaSnapshots: true, nativeSlideshowAssets: true }));
    return manifest;
  } finally {
    try { await stopOuter(outer); }
    finally { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  }
}
if (require.main === module) smokeWindowsBundle(path.resolve(process.argv[2] || 'build/windows/PiRaiders-Development-win-x64.zip'))
  .catch(error => { console.error('Windows bundle smoke failed:', error.message); process.exitCode = 1; });
module.exports = { smokeWindowsBundle, findOwnedAppParent };
