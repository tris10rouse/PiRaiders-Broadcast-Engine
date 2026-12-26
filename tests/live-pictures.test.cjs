'use strict';
// The live pictures on Game Day: the program is started only while a page looks, a broken one is ended and tried again
// later, and nothing here fails or waits for it. A stand-in program; the real one is proven on Windows by
// scripts/smoke-full-app-windows.cjs. Every name is synthetic.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLivePictures, livePicturesProgram, packPictures } = require('../scripts/lib/live-pictures.cjs');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label) { for (const end = Date.now() + 5000; Date.now() < end; await wait(10)) if (await check()) return; assert.fail(label); }
const PACKET = "const packet=(number,text)=>{const body=Buffer.from(text),head=Buffer.from('PRLP\\0\\0\\0\\0\\0');head[4]=number;head.writeUInt32LE(body.length,5);return Buffer.concat([head,body]);};";
const ENDS = "process.stdin.resume();process.stdin.on('end',()=>process.exit(0));";
// `script` runs as the program; every start is kept.
function fixture(t, script, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'PiRaiders live ')), program = path.join(dir, 'program'), starts = [];
  fs.writeFileSync(program, 'x'); fs.writeFileSync(path.join(dir, 'Processing.NDI.Lib.x64.dll'), 'x');
  const live = createLivePictures({ program, ndiDirectory: dir, names: ['One', 'One Output 2', 'One Output 3'], platform: 'win32',
    spawnProcess: (file, args, spawnOptions) => { const child = spawn(process.execPath, ['-e', PACKET + script], spawnOptions); starts.push({ file, args, options: spawnOptions, child, at: Date.now() }); return child; }, ...options });
  t.after(async () => { await live.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { live, starts, dir, program };
}
const NONE = [0, 0, 0];
const texts = answer => Object.fromEntries(answer.pictures.map(row => [row.number, row.bytes.toString()]));

test('each output has its own newest picture, a packet in pieces is whole again, and what the page has is not sent twice', async t => {
  const f = fixture(t, ENDS + "const all=Buffer.concat([packet(1,'old'),packet(1,'one'),packet(3,'three')]);let at=0;const next=()=>{if(at<all.length){process.stdout.write(all.subarray(at,at+=5));setTimeout(next,2);}};next();");
  let answer; await until(async () => { answer = await f.live.look(NONE); return answer.live.length === 2; }, 'two outputs');
  assert.equal(answer.here, true); assert.deepEqual(texts(answer), { 1: 'one', 3: 'three' });
  const seen = [answer.pictures[0].serial, 0, answer.pictures[1].serial], again = await f.live.look(seen, 50);
  assert.deepEqual([again.live, again.pictures], [[1, 3], []]);
  assert.ok(again.held >= 40 && again.held <= again.ages[0], 'waited here ' + again.held + ' ms, and the picture is older than that');
  assert.deepEqual(f.starts.map(row => [row.file, row.args]), [[f.program, [path.join(f.dir, 'Processing.NDI.Lib.x64.dll'), 'One', 'One Output 2', 'One Output 3']]]);
});

test('it runs only while a page looks, and knows none of the application’s own secrets', async t => {
  process.env.PIRAIDERS_SYNTHETIC_SECRET = 'x'; t.after(() => { delete process.env.PIRAIDERS_SYNTHETIC_SECRET; });
  const f = fixture(t, ENDS + "setInterval(()=>process.stdout.write(packet(1,'one')),20);", { idleMs: 200 });
  await wait(100); assert.equal(f.starts.length, 0, 'nothing starts by itself');
  for (let i = 0; i < 10; i++) { await f.live.look(NONE); await wait(50); }
  assert.equal(f.starts.length, 1); assert.equal(Object.keys(f.starts[0].options.env).some(key => key.startsWith('PIRAIDERS_')), false);
  await until(() => !f.live.running(), 'ended when nobody looks'); assert.equal(f.starts[0].child.exitCode, 0, 'by itself, when its input closed');
  await until(async () => (await f.live.look(NONE)).live.length === 1, 'and back at the next look'); assert.equal(f.starts.length, 2);
});

test('a picture that is no longer renewed is not live', async t => {
  const f = fixture(t, ENDS + "process.stdout.write(packet(2,'two'));", { freshMs: 300 });
  await until(async () => (await f.live.look(NONE, 50)).live.length === 1, 'live'); await wait(350);
  const { held, ...rest } = await f.live.look(NONE, 20); assert.ok(held >= 15); assert.deepEqual(rest, { here: true, live: [], ages: [], pictures: [] });
});

test('the PC’s clock set back an hour makes no old picture new', async t => {
  const clock = Date.now; let back = 0; Date.now = () => clock() - back; t.after(() => { Date.now = clock; });
  const f = fixture(t, ENDS + "process.stdout.write(packet(2,'two'));", { freshMs: 300 });
  await until(async () => (await f.live.look(NONE, 50)).live.length === 1, 'live'); back = 3600000;
  await wait(350); assert.deepEqual((await f.live.look(NONE, 20)).live, []);
});

test('a long good run that ended because nobody looked wipes out earlier failures', async t => {
  let script = 'process.exit(3);'; const starts = [], exits = [];
  const f = fixture(t, '', { retryMs: 60, idleMs: 150, steadyMs: 100, spawnProcess: (file, args, options) => { const child = spawn(process.execPath, ['-e', PACKET + script], options); starts.push(performance.now()); child.once('exit', () => exits.push(performance.now())); return child; } });
  await until(async () => { await f.live.look(NONE, 10); return exits.length === 4; }, 'four failures');
  script = ENDS + "setInterval(()=>process.stdout.write(packet(1,'one')),20);";
  await until(async () => (await f.live.look(NONE, 10)).live.length === 1, 'a good run'); for (let i = 0; i < 8; i++) { await wait(50); await f.live.look(NONE, 10); }
  await until(() => exits.length === 5, 'ended when nobody looks');
  script = 'process.exit(3);'; await until(async () => { await f.live.look(NONE, 10); return starts.length === 7; }, 'one failure, then the next try');
  assert.ok(starts[6] - exits[5] < 500, 'the shortest wait again, not ' + (starts[6] - exits[5]) + ' ms');
});

test('a program that ends, or sends something else, is tried again later and later', async t => {
  for (const script of ['process.exit(3);', ENDS + "process.stdout.write('not a picture at all');", ENDS + "const bad=packet(1,'x');bad.writeUInt32LE(0xffffffff,5);process.stdout.write(bad);", ENDS + "process.stdout.write(packet(4,'x'));"]) {
    const f = fixture(t, script, { retryMs: 200 });
    for (const end = Date.now() + 1500; Date.now() < end;) assert.deepEqual((await f.live.look(NONE, 20)).pictures, []);
    assert.ok(f.starts.length >= 2 && f.starts.length <= 4, script + ' started ' + f.starts.length + ' times'); await f.live.close();
  }
});

test('one that hangs is ended and started anew', async t => {
  const f = fixture(t, 'setInterval(()=>{},1000);', { stallMs: 100, idleMs: 400, retryMs: 10 });
  await until(async () => { await f.live.look(NONE, 20); return f.starts.length > 1; }, 'started anew'); assert.equal(f.starts[0].child.signalCode, 'SIGKILL');
});

test('no program, no NDI library, or no NDI output: it says so and starts nothing', async t => {
  const f = fixture(t, ENDS); fs.rmSync(f.program); await f.live.look(NONE, 20); await wait(50); assert.equal(f.starts.length, 0);
  for (const options of [{ platform: 'linux' }, { names: null }]) assert.deepEqual(await fixture(t, ENDS, options).live.look(NONE), { here: false, live: [], ages: [], held: 0, pictures: [] });
  const failed = fixture(t, ENDS, { spawnProcess: () => { throw Error('synthetic'); } }); assert.deepEqual((await failed.live.look(NONE, 20)).pictures, []);
});

test('closing answers whoever waits, ends the program and starts it no more', async t => {
  const f = fixture(t, ENDS), waiting = f.live.look(NONE, 60000); await until(() => f.starts.length === 1, 'started');
  await f.live.close(); const { held: _, ...rest } = await waiting; assert.deepEqual(rest, { here: false, live: [], ages: [], pictures: [] }); assert.notEqual(f.starts[0].child.exitCode ?? f.starts[0].child.signalCode, null);
  await f.live.look(NONE); assert.equal(f.starts.length, 1);
});

test('one answer holds a head and then the pictures in its order', () => {
  const packed = packPictures({ here: true, live: [1, 2], ages: [40, 5], held: 7, pictures: [{ number: 2, serial: 9, at: 5, bytes: Buffer.from('two') }] }), size = packed.readUInt32LE(0);
  assert.deepEqual(JSON.parse(packed.subarray(4, 4 + size)), { here: true, live: [1, 2], ages: [40, 5], held: 7, pictures: [{ number: 2, serial: 9, size: 3 }] }); assert.equal(packed.subarray(4 + size).toString(), 'two');
});

test('the Windows program: the preview stream only, below the outputs for the processor, ends with its input, and ships with the app', () => {
  const source = read('native/windows/LivePictures.cs'), bundle = read('scripts/lib/windows-bundle.cjs');
  assert.match(source, /Bandwidth = 0, AllowFields = false/); assert.match(source, /PriorityClass = ProcessPriorityClass\.BelowNormal/);
  assert.match(source, /input\.Read\(unused, 0, 64\) > 0/); assert.doesNotMatch(source, /Console\.(?:Out|Error|Write)|File\.|Directory\./, 'says and keeps nothing');
  assert.match(source, /AssemblyMetadata\([^)]*,\s*"Copyright \(C\) 2023-2024 Vizrt NDI AB\./, 'the notice travels with the program');
  assert.match(bundle, /'native\/windows\/LivePictures\.cs', 'scripts\/build-live-pictures\.cjs'/);
  assert.match(bundle, /copyFile\(root, 'build\/windows\/PiRaiders\.LivePictures\.exe', bundle, 'app\/build\/windows\/PiRaiders\.LivePictures\.exe'\);/);
  assert.equal(livePicturesProgram(path.resolve('/app')), path.join(path.resolve('/app'), 'build', 'windows', 'PiRaiders.LivePictures.exe'));
  assert.ok(require('../scripts/lib/release-privacy.cjs').COMPILED.has('app/build/windows/PiRaiders.LivePictures.exe'));
  assert.match(read('server.js'), /skip: \(req, res\) => res\.statusCode === 200 && \/\^\\\/game-day\\\/live\\\/\/\.test\(req\.originalUrl\)/, 'not in the access log unless refused');
});
