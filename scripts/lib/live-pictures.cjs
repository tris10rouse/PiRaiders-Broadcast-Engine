'use strict';
// The live pictures on Game Day: what NDI is sending from each output, read back by a program of its own
// (native/windows/LivePictures.cs) that runs only while a page looks. Nothing here can reach an output, and an
// output never waits for it. Design: docs/adr/live-pictures.md
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { OUTPUT_NUMBERS } = require('./output-set.cjs');
const NDI_DLL = 'Processing.NDI.Lib.x64.dll', PROGRAM = 'PiRaiders.LivePictures.exe';
const MARK = Buffer.from('PRLP'), HEAD = 9, MAX_PICTURE = 1048576;
// A picture older than FRESH_MS is not live. The program ends IDLE_MS after the last look, and is started anew when
// it has brought nothing for STALL_MS. One that ends by itself is tried again later and later.
const FRESH_MS = 2000, IDLE_MS = 5000, STALL_MS = 30000, WAIT_MS = 1000, RETRY_MS = 2000, RETRY_MOST_MS = 60000, STEADY_MS = 60000, MAX_LOOKS = 32, CLOSE_MS = 2000;

function livePicturesProgram(appRoot) { return path.join(appRoot, 'build', 'windows', PROGRAM); }
// `now` never jumps, unlike the PC's clock: an old picture can't become new again.
function createLivePictures({ program, ndiDirectory, names, platform = process.platform, spawnProcess = spawn, now = () => performance.now(), idleMs = IDLE_MS, freshMs = FRESH_MS, stallMs = STALL_MS, retryMs = RETRY_MS, steadyMs = STEADY_MS } = {}) {
  const here = platform === 'win32' && typeof ndiDirectory === 'string' && Array.isArray(names) && names.length === OUTPUT_NUMBERS.length;
  const pictures = new Map(), looks = new Set();
  let run = null, starting = false, closed = false, serial = 0, lookedAt = 0, failures = 0, retryAt = 0, timer = null;

  function fresh() { const at = now(); return [...pictures].map(([number, picture]) => ({ number, ...picture, age: at - picture.at })).filter(row => row.age < freshMs); }
  // `seen` holds the number of the last picture the page has of each output.
  // `held` is how long the page was kept waiting here, which is no part of the way to it.
  function answer(seen, askedAt = now()) {
    const all = fresh();
    return { here: here && !closed, live: all.map(row => row.number), ages: all.map(row => Math.ceil(row.age)), held: Math.floor(now() - askedAt), pictures: all.filter(row => row.serial !== seen[row.number - 1]) };
  }
  function tell() { for (const look of [...looks]) look(); }

  function end(one) {
    if (one.ending) return; one.ending = true;
    one.child.stdin?.end();
    // Its input is closed, so it ends by itself; killed when it does not.
    one.kill = setTimeout(() => { try { one.child.kill('SIGKILL'); } catch {} }, 1000); one.kill.unref?.();
  }
  function ended(one) {
    if (one.over) return; one.over = true; clearTimeout(one.kill); one.done();
    if (run !== one) return;
    run = null; pictures.clear();
    const steady = one.pictureAt - one.startedAt > steadyMs;
    if (one.idle) { if (steady) failures = 0; return; }
    failures = steady ? 1 : failures + 1;
    retryAt = now() + Math.min(RETRY_MOST_MS, retryMs * 2 ** Math.min(10, failures - 1));
  }
  function read(one, chunk) {
    if (one.ending) return;
    one.parts.push(chunk); one.length += chunk.length;
    while (one.length >= one.need) {
      const all = one.parts.length === 1 ? one.parts[0] : Buffer.concat(one.parts, one.length);
      const number = all[4], size = all.readUInt32LE(5);
      if (!all.subarray(0, 4).equals(MARK) || !OUTPUT_NUMBERS.includes(number) || size < 1 || size > MAX_PICTURE) { end(one); return; }
      if (all.length < HEAD + size) { one.parts = [all]; one.need = HEAD + size; return; }
      serial = serial % 1e9 + 1; one.pictureAt = now();
      // Copied: a slice would keep the whole chunk it came in.
      pictures.set(number, { serial, at: one.pictureAt, bytes: Buffer.from(all.subarray(HEAD, HEAD + size)) });
      const rest = all.subarray(HEAD + size); one.parts = rest.length ? [rest] : []; one.length = rest.length; one.need = HEAD;
      tell();
    }
  }
  function launch() {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PIRAIDERS_/i.test(key)));
    const one = { parts: [], length: 0, need: HEAD, startedAt: now(), pictureAt: now(), ending: false, idle: false, over: false };
    one.closed = new Promise(resolve => { one.done = resolve; });
    try { one.child = spawnProcess(program, [path.join(ndiDirectory, NDI_DLL), ...names], { cwd: path.dirname(program), env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] }); }
    catch { run = one; ended(one); return; }
    run = one;
    one.child.stdin?.on('error', () => {}); one.child.stdout?.on('error', () => {});
    one.child.stdout?.on('data', chunk => read(one, chunk));
    one.child.once('error', () => ended(one)); one.child.once('exit', () => ended(one));
  }
  async function start() {
    if (run || starting || closed || !here || now() < retryAt) return;
    starting = true;
    try {
      const file = async name => { try { return (await fs.lstat(name)).isFile(); } catch { return false; } };
      if (!await file(program) || !await file(path.join(ndiDirectory, NDI_DLL))) { retryAt = now() + RETRY_MOST_MS; return; }
      if (!closed) launch();
    } finally { starting = false; }
  }
  function tick() {
    if (run && !run.ending && !looks.size && now() - lookedAt >= idleMs) { run.idle = true; end(run); pictures.clear(); }
    else if (run && !run.ending && now() - run.pictureAt >= stallMs) end(run);
    if (!run && now() - lookedAt >= idleMs) { clearInterval(timer); timer = null; }
  }
  /** The live pictures the page does not have yet, or none after a second. */
  function look(seen, waitMs = WAIT_MS) {
    lookedAt = now();
    if (closed || !here) return Promise.resolve(answer(seen));
    if (!timer) { timer = setInterval(tick, Math.min(1000, idleMs)); timer.unref?.(); }
    void start();
    const first = answer(seen);
    if (first.pictures.length || looks.size >= MAX_LOOKS) return Promise.resolve(first);
    const askedAt = now();
    return new Promise(resolve => {
      const done = () => { clearTimeout(late); looks.delete(again); lookedAt = now(); resolve(answer(seen, askedAt)); };
      const again = () => { if (closed || answer(seen).pictures.length) done(); };
      const late = setTimeout(done, waitMs); looks.add(again);
    });
  }
  /** Never fails, and never takes longer than CLOSE_MS. */
  async function close() {
    closed = true; clearInterval(timer); timer = null; tell(); pictures.clear();
    const one = run; if (!one) return;
    end(one); let late;
    await Promise.race([one.closed, new Promise(resolve => { late = setTimeout(resolve, CLOSE_MS); })]); clearTimeout(late);
  }
  return Object.freeze({ look, close, running: () => !!run });
}

// One answer for all three outputs, so that a page never holds more than one connection for its pictures: the length
// of a JSON head (4 bytes, little endian), the head, then the JPEG files in its order.
function packPictures({ here, live, ages, held, pictures }) {
  const head = Buffer.from(JSON.stringify({ here, live, ages, held, pictures: pictures.map(({ number, serial, bytes }) => ({ number, serial, size: bytes.length })) }));
  const length = Buffer.alloc(4); length.writeUInt32LE(head.length);
  return Buffer.concat([length, head, ...pictures.map(row => row.bytes)]);
}
module.exports = { createLivePictures, livePicturesProgram, packPictures };
