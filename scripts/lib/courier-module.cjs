'use strict';
// Q-074: the courier module, part 3: its boards and jobs, reading its lists. The machine file's `courier` section
// (game-day-catalog.cjs) names the boards this PC serves and its jobs; this module reads each served board's list
// (`PiRaiders Broadcast Exchange/To Boards/<boardKey>/list.json` under the PiRaiders folder) with the Engine's safe read
// (exchange-safe-read.cjs) and the courier's core as the Engine pins it (vendor/courier/core/: L1-L8 and L10 on the
// bytes, L9 and L11 on each entry's file in Drive for desktop), the same way the courier's own machine side does
// (piraiders-courier src/machine/boardlist.js and pass.js). The last list applied per board is kept in the module's
// state folder (`lists/<boardKey>.json`), so a restart keeps it (L6).
//
// Reports go through the Engine's one writer (exchange-report-writer.cjs): `boardListReceived` once a list is applied
// (E-f), and `courier_heartbeat` (D6: the served boards with the sequence applied or null, each job with its state,
// waiting count and folder's free space) after every pass; the writer writes it at start, on a change of anything but
// folderFreeBytes, and every 15 minutes.
//
// Q-075: each entry a job takes is delivered as the courier's own pass does (piraiders-courier src/machine/pass.js),
// by the courier's safe copy as the Engine pins it (vendor/courier/machine/copy.js): free space first (NO_SPACE, nothing
// copied, one no_space per job, D4), a temp file in the same folder checked against the list's size and checksums
// (CHECKSUM_MISMATCH leaves the old file), then the swap; the old version goes to the module's own Previous folder
// (<stateDirectory>/Previous) until the next event using the file has ended (tidied after each applied list). A file a
// game uses is held from that game's start until it ends unless Send now was pressed in that game (hold.js), on any
// board serving the same saved name, and asked again by the clock just before the swap; a file that is open is never
// replaced, even then (FILE_IN_USE). delivered and delivery_failed go through the one writer, once per outcome (D3).
// Answers and logs carry fixed codes and counts only, never a path, a board name or a file name (the log gets a code
// and numbers: board and job positions, counts).
//
// Q-076: after the deliveries, each served board's button check (the courier's contract 1.1, report-3.md, B1-B3) goes to
// the one writer, as the courier's pass sends it (piraiders-courier src/machine/pass.js buttonsStep): the pinned core's
// pointer checks (vendor/courier/core/buttons.js boardView and buttonCheck) over each button job's real files
// (vendor/courier/machine/buttons.js realFiles; a job not ok is unchecked). Asked at every pass (every 10 minutes), so
// at least hourly: the writer writes each board's first check after it starts, then on a change, then when the last
// is 23 hours old, which keeps every board's gap under 24 hours (B3). The module has no screen, so no button edits and
// no buttons.json: the buttons are the list's own. Keys and counts only.
const fsModule = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const core = require('../../vendor/courier/core/boardlist.js');
const decide = require('../../vendor/courier/core/pass.js');
const courierJobs = require('../../vendor/courier/core/jobs.js');
const { holdState } = require('../../vendor/courier/core/hold.js');
const copyMachine = require('../../vendor/courier/machine/copy.js');
const ondisk = require('../../vendor/courier/machine/ondisk.js');
const buttonRule = require('../../vendor/courier/core/buttons.js');
const buttonStore = require('../../vendor/courier/machine/buttons.js');
const { safeReadFile } = require('./exchange-safe-read.cjs');
const { createSchoolLogos, MAX_MISSING } = require('./school-logos.cjs');

const PASS_MS = 10 * 60 * 1000;       // the courier's pass (src/machine/pass.js PASS_MS)
const READ_TIMEOUT_MS = 5000;
const LISTS = 'lists';
const TO_BOARDS = 'To Boards';
const CHUNK = 1 << 20;
const SCHEMA_DIR = path.join(__dirname, 'report-schemas');
const BOARD_LIST_ID = 'https://schemas.piraiders.invalid/exchange/board-list.schema.json';

// The safe read's codes, as the courier's list-level results (src/machine/boardlist.js READ_CODES).
const READ_CODES = Object.freeze({
  INPUT_UNAVAILABLE: 'NO_LIST', LIMIT_EXCEEDED: 'UNREADABLE', INPUT_CHANGED: 'LIST_CHANGING', CAPTURE_TIMEOUT: 'LIST_CHANGING',
  UNSAFE_INPUT: 'LIST_UNSAFE', METADATA_INVALID: 'DRIVE_FOLDER_INVALID',
});

function fault(code) { return Object.assign(Error(code), { code }); }

// board-list.schema.json, the courier's frozen 1.0 bytes the Engine pins in provenance-2.json, through Ajv 2020 set up
// as the report validator sets it. Any other byte is COURIER_SCHEMA_MISMATCH.
let validator = null;
// dir: the schema folder (tests give a copy; only the real one is remembered).
function boardListValidator(dir = SCHEMA_DIR) {
  if (validator && dir === SCHEMA_DIR) return validator;
  const provenance = JSON.parse(fsModule.readFileSync(path.join(dir, 'provenance-2.json'), 'utf8'));
  const record = Array.isArray(provenance.schemas) ? provenance.schemas.find(item => item && item.file === 'board-list.schema.json') : null;
  const bytes = fsModule.readFileSync(path.join(dir, 'board-list.schema.json'));
  if (!record || record.id !== BOARD_LIST_ID || record.contract !== core.CONTRACT || bytes.length !== record.bytes ||
      crypto.createHash('sha256').update(bytes).digest('hex') !== record.sourceSha256) throw fault('COURIER_SCHEMA_MISMATCH');
  const schema = JSON.parse(bytes);
  if (schema.$id !== BOARD_LIST_ID || schema['x-contract'] !== core.CONTRACT) throw fault('COURIER_SCHEMA_MISMATCH');
  const Ajv2020 = require('ajv/dist/2020'), addFormats = require('ajv-formats');
  const ajv = new Ajv2020({ strictSchema: true, strictTypes: false, strictTuples: false, allErrors: false, ownProperties: true,
    coerceTypes: false, useDefaults: false, removeAdditional: false, validateFormats: true });
  ajv.addKeyword({ keyword: 'x-contract', schemaType: 'string', valid: true });
  addFormats(ajv, { mode: 'full', formats: ['date-time'] });
  const validate = ajv.compile(schema);
  const made = doc => { try { return validate(doc) === true; } catch { return false; } };
  if (dir === SCHEMA_DIR) validator = made;
  return made;
}

// One board's list (the courier's readBoardList). prior: the last list applied for it, or null.
async function readBoardList({ root, boardKey, prior, valid, read = safeReadFile, timeoutMs = READ_TIMEOUT_MS, place }) {
  let got;
  try { got = await read({ root, relative: core.listRelative(boardKey, place), limit: core.MAX_LIST_BYTES, timeoutMs }); }
  catch (error) { return { result: READ_CODES[error && error.message] || 'NO_LIST', sha256: null }; }
  const r = core.readList(got.bytes, boardKey, prior, valid);
  return r.result === 'applied' ? { ...r, bytes: got.bytes, sha256: got.sha256 } : { result: r.result, sha256: got.sha256 };
}

// ADR: docs/adr/exchange-place.md
async function exchangeOf(root, fs = fsModule.promises) {
  const there = new Set();
  if (typeof root === 'string' && path.isAbsolute(root))
    for (const place of core.EXCHANGE_PLACES) for (const p of [place + '/' + TO_BOARDS, place])
      try { if ((await fs.stat(path.join(root, ...p.split('/')))).isDirectory()) there.add(p); } catch {}
  return core.exchangePlace(p => there.has(p));
}

const winAlias = segs => segs.some(s => /^ |[. ]$|[<>"|?*]/.test(s)) || segs.slice(0, -1).some(s => /~[0-9]/.test(s));

// ---- one entry's file in Drive for desktop (the courier's observeFile: the observation core.syncStep takes) ----
const signature = st => [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
const canonical = v => process.platform === 'win32' ? v.toLowerCase() : v;
function within(root, file) {
  const rel = path.relative(canonical(root), canonical(file));
  return rel !== '' && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
async function lstatOrNull(fs, p) {
  try { return await fs.lstat(p, { bigint: true }); } catch (e) { if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return null; throw e; }
}
// A Drive for desktop placeholder: a non-empty file holding no blocks (where the file system says). On Windows the
// full read's checksums are the only proof (a placeholder's bytes never match).
const isPlaceholder = st => process.platform !== 'win32' && st.size > 0n && st.blocks === 0n;

function createObserver({ fs = fsModule.promises, placeholder = isPlaceholder, chunk = CHUNK } = {}) {
  // Hashes of a file already read, while its signature stays the same (a big video is read once, not every pass).
  const hashCache = new Map(), CACHE_MAX = 500;
  async function readSteady(file, before) {
    const fh = await fs.open(file, fsModule.constants.O_RDONLY | (fsModule.constants.O_NOFOLLOW || 0));
    try {
      if (signature(await fh.stat({ bigint: true })) !== signature(before)) return { kind: 'changed' };
      const md5 = crypto.createHash('md5'), sha = crypto.createHash('sha256'), buf = Buffer.allocUnsafe(chunk);
      let n = 0;
      for (;;) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, null);
        if (bytesRead === 0) break;
        n += bytesRead; md5.update(buf.subarray(0, bytesRead)); sha.update(buf.subarray(0, bytesRead));
      }
      const after = await lstatOrNull(fs, file);
      if (!after || signature(after) !== signature(before) || signature(await fh.stat({ bigint: true })) !== signature(before) ||
          BigInt(n) !== before.size) return { kind: 'changed' };
      return { kind: 'read', size: n, md5: md5.digest('hex'), sha256: sha.digest('hex') };
    } finally { await fh.close(); }
  }
  // Finds drivePath under root and says what is there. size: the list's size (a file of another size is not read).
  return async function observeFile(root, drivePath, size) {
    try {
      if (typeof root !== 'string' || !path.isAbsolute(root) || typeof drivePath !== 'string') return { kind: 'unsafe' };
      const segs = drivePath.split('/');
      if (segs.some(s => !s || s === '.' || s === '..' || /[\\:\u0000-\u001f]/.test(s))) return { kind: 'unsafe' };
      if (winAlias(segs)) return { kind: 'unsafe' };
      if (!core.ownPlace(drivePath)) return { kind: 'unsafe' };
      const top = path.resolve(root);
      const rootStat = await lstatOrNull(fs, top);
      if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return { kind: 'unsafe' };
      let cursor = top;
      for (const s of segs.slice(0, -1)) {
        cursor = path.join(cursor, s);
        const st = await lstatOrNull(fs, cursor);
        if (!st || st.isSymbolicLink() || !st.isDirectory()) return { kind: 'unsafe' };
      }
      const file = path.join(cursor, segs[segs.length - 1]);
      if (!within(top, file)) return { kind: 'unsafe' };
      const before = await lstatOrNull(fs, file);
      if (!before) return { kind: 'missing' };
      if (before.isSymbolicLink() || !before.isFile()) return { kind: 'unsafe' };
      if (!within(await fs.realpath(top), await fs.realpath(file))) return { kind: 'unsafe' };
      if (placeholder(before)) return { kind: 'placeholder' };
      if (before.size !== BigInt(size)) return { kind: 'stat', size: Number(before.size) };
      const key = file + '|' + signature(before), hit = hashCache.get(key);
      if (hit) return { kind: 'read', ...hit };
      const got = await readSteady(file, before);
      if (got.kind === 'read') {
        if (hashCache.size >= CACHE_MAX) hashCache.delete(hashCache.keys().next().value);
        hashCache.set(key, { size: got.size, md5: got.md5, sha256: got.sha256 });
      }
      return got;
    } catch (e) {
      if (e && e.code === 'ELOOP') return { kind: 'unsafe' };
      return { kind: 'changed' };
    }
  };
}

// Can the module write in this job's folder? A small file of its own, made with 'wx' under a unique name and removed
// at once (the courier's probeFolder: trying is the only honest answer on Windows). A network folder never counts.
async function probeFolder(folder, fs = fsModule.promises) {
  if (!courierJobs.localFolder(folder, process.platform)) return { exists: false, writable: false };
  try { if (!(await fs.stat(folder)).isDirectory()) return { exists: false, writable: false }; } catch { return { exists: false, writable: false }; }
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = path.join(folder, '.courier-write-check-' + process.pid + '-' + crypto.randomBytes(6).toString('hex') + '.tmp');
    try { await fs.writeFile(p, '', { flag: 'wx' }); } catch (e) { if (e && e.code === 'EEXIST') continue; return { exists: true, writable: false }; }
    try { await fs.unlink(p); } catch { /* left under its own unique name */ }
    return { exists: true, writable: true };
  }
  return { exists: true, writable: false };
}
function freeBytes(folder) { const s = fsModule.statfsSync(folder); return Number(s.bavail) * Number(s.bsize); }

const TRUSTED = ['nowMs', 'setTimeout', 'clearTimeout', 'log', 'read', 'observe', 'probe', 'freeBytes', 'valid', 'fs', 'copyHooks', 'listFiles'];
// School colours and logos; every other job's entries keep waiting (nothing copied, nothing reported about them).
const DELIVERING = Object.freeze(['school_colours', 'logos']);
const MAX_COLOURS = 1048576;
// A saved name ending .courier-new or .courier-old (the safe copy's own temp and old names) is refused by the pinned
// core itself (the courier's C-028, vendor/courier/core/copy.js safeName): the copy answers BAD_NAME, touching nothing,
// and the report says INTERNAL_ERROR, as the courier's own pass does (review of #202).
const WRITER = ['boardListReceived', 'courierHeartbeat', 'delivered', 'deliveryFailed', 'noSpace', 'spaceRecovered', 'buttonCheck'];
// options: { courier: the loaded machine file's courier section, writer: the Engine's one report writer }.
function createCourierModule(options, trusted = {}) {
  if (!options || typeof options !== 'object' || !trusted || typeof trusted !== 'object' ||
      Reflect.ownKeys(trusted).some(key => !TRUSTED.includes(key))) throw fault('COURIER_OPTIONS_INVALID');
  const { courier, writer } = options;
  if (!courier || typeof courier !== 'object' || typeof courier.driveFolder !== 'string' || !path.isAbsolute(courier.driveFolder) ||
      typeof courier.stateDirectory !== 'string' || !path.isAbsolute(courier.stateDirectory) || !Array.isArray(courier.boards) ||
      courier.boards.some(b => typeof b !== 'string' || !core.BOARD_KEY_RE.test(b)) || !courier.jobs || typeof courier.jobs !== 'object' ||
      !writer || WRITER.some(m => typeof writer[m] !== 'function')) throw fault('COURIER_OPTIONS_INVALID');
  const fs = trusted.fs ?? fsModule.promises;
  const nowMs = trusted.nowMs ?? (() => Date.now());
  const setTimer = trusted.setTimeout ?? setTimeout, clearTimer = trusted.clearTimeout ?? clearTimeout;
  const log = trusted.log ?? (() => {});
  const read = trusted.read ?? safeReadFile;
  const observe = trusted.observe ?? createObserver({ fs });
  const probe = trusted.probe ?? (folder => probeFolder(folder, fs));
  const freeOf = trusted.freeBytes ?? freeBytes;
  const listFiles = trusted.listFiles ?? buttonStore.realFiles;   // a button job's real files (Q-076)
  // The safe copy's own checks (vendor/courier/machine/copy.js): free space through the same freeBytes; tests give the
  // rest (fileInUse, sameDrive, beforeSwap, betweenRenames). On Windows fileInUse opens with no sharing at all.
  const copyHooks = Object.freeze({ freeBytes: freeOf, ...(trusted.copyHooks || {}) });
  const jobIndex = job => courierJobs.JOB_IDS.indexOf(job);
  const noSpaceJobs = new Set();   // jobs whose last no_space still stands (D4)
  const boards = Object.freeze([...courier.boards]);
  const settings = { jobs: courier.jobs };
  const jobOf = entry => courierJobs.jobFor(entry, settings);
  const listsDir = path.join(courier.stateDirectory, LISTS);

  let valid = trusted.valid ?? null;
  let applied = {};   // boardKey -> { boardKey, doc, entries, bytes }: the last list applied for each board
  let trackers = {};  // boardKey -> syncStep's tracker (a restart starts the 15 minutes again, as the courier)
  let seen = {};      // L4: broken list bytes first seen, per board
  let loaded = false, closed = false, running = null, again = false, timer = null, last = null;
  let lastMissing = 0;  // the pointers missing at the last pass, logged when it changes (a count)
  const say = code => { try { log(code); } catch {} };
  const sayN = (code, ...numbers) => { try { log(code, ...numbers); } catch {} };

  // ---- the last list applied per board, in the module's own folder ----
  const appliedFile = boardKey => { core.listRelative(boardKey); return path.join(listsDir, boardKey + '.json'); };
  async function loadSaved() {
    for (const b of boards) {
      if (applied[b]) continue;
      let bytes;
      try {
        const st = await fs.lstat(appliedFile(b));
        if (!st.isFile() || st.size > core.MAX_LIST_BYTES) continue;
        bytes = await fs.readFile(appliedFile(b));
      } catch { continue; }
      // Read as a first list: a kept list that no longer reads is dropped, and the next list is taken as the first.
      const r = core.readList(bytes, b, null, valid);
      if (r.result === 'applied') applied[b] = { boardKey: b, doc: r.doc, entries: r.entries, bytes };
    }
  }
  // The schema and the kept lists, once, for the first pass or the first logo asked for before it. A code, or null.
  let loadingSaved = null;
  function ready() {
    if (loaded) return Promise.resolve(null);
    if (!loadingSaved) loadingSaved = (async () => {
      if (!valid) {
        try { valid = boardListValidator(); }
        catch (error) { return error && error.code === 'COURIER_SCHEMA_MISMATCH' ? error.code : 'COURIER_SCHEMA_UNAVAILABLE'; }
      }
      await loadSaved(); loaded = true;
      return null;
    })().finally(() => { loadingSaved = null; });
    return loadingSaved;
  }
  async function saveApplied(boardKey, bytes) {
    await fs.mkdir(listsDir, { recursive: true, mode: 0o700 });
    const temporary = path.join(listsDir, '.tmp-' + crypto.randomUUID());
    try {
      const handle = await fs.open(temporary, 'wx', 0o600);
      try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
      await fs.rename(temporary, appliedFile(boardKey));
    } catch (error) { await fs.rm(temporary, { force: true }).catch(() => {}); throw error; }
  }

  async function readLists(now) {
    const place = await exchangeOf(courier.driveFolder, fs);
    for (const [i, b] of boards.entries()) {
      if (closed) return;
      const cur = applied[b];
      const prior = cur ? { bytes: cur.bytes, listSequence: cur.doc.listSequence, schoolYear: cur.doc.schoolYear } : null;
      const r = await readBoardList({ root: courier.driveFolder, boardKey: b, prior, valid, read, place });
      if (r.result === 'applied') {
        // Kept before it counts: a list that cannot be kept is read again at the next pass (L6 across a restart).
        try { await saveApplied(b, r.bytes); } catch { sayN('COURIER_LIST_SAVE_FAILED', i); continue; }
        applied[b] = { boardKey: b, doc: r.doc, entries: r.entries, bytes: r.bytes };
        seen = core.listProblemClear(seen, b);
        sayN('LIST_APPLIED', i);
      } else if (r.result === 'ignored') {
        seen = core.listProblemClear(seen, b);
      } else {
        const x = core.listProblemLog(seen, b, r.sha256 || r.result, now);
        seen = x.seen;
        if (x.log) sayN(decide.listLogCode(r.result), i);
      }
    }
  }

  async function jobStates() {
    const out = [];
    for (const id of courierJobs.JOB_IDS) {
      const job = courier.jobs[id];
      let state;
      try {
        const needsProbe = job && job.on === true && job.folder !== null && job.folder !== undefined;
        state = courierJobs.jobState(job, needsProbe ? await probe(job.folder) : null);
      } catch { state = job && job.on === true ? 'FOLDER_MISSING' : 'off'; }
      out.push({ job: id, state });
    }
    return out;
  }

  // Q-076: each button job's real files when the job is ok (null: unchecked), as the courier's filesByJob.
  async function filesByJob(states) {
    const out = {};
    for (const job of buttonRule.BUTTON_JOBS) {
      const st = states.find(x => x.job === job);
      out[job] = st && st.state === 'ok' ? await listFiles(courier.jobs[job].folder) : null;
    }
    return out;
  }
  // Each served board's button check to the writer, asked at every pass (B3's cadence is the writer's).
  async function buttonChecks(served, states, tell) {
    const files = await filesByJob(states);
    const none = buttonRule.empty();
    const views = served.map(b => buttonRule.boardView(b.boardKey, b.doc, none, jobOf, files));
    const missing = views.reduce((n, v) => n + buttonRule.missingCount(v), 0);
    if (missing !== lastMissing) sayN('BUTTON_POINTERS_MISSING', missing);
    lastMissing = missing;
    let sent = 0;
    for (const v of views) {
      if (closed) return;
      const a = await tell(() => writer.buttonCheck(buttonRule.buttonCheck(v)));
      if (a && a.ok && !a.unchanged) sent++;
    }
    if (sent) sayN('BUTTON_CHECK_SENT', sent);
  }

  async function runOnce() {
    const now = nowMs();
    const problem = await ready();
    if (problem) say(problem);
    else await readLists(now);
    if (closed) return { ran: false };
    const served = boards.filter(b => applied[b]).map(b => applied[b]);
    const answers = [];
    const tell = async ask => { let a = null; try { a = await ask(); } catch { a = null; } answers.push(a); return a; };
    // A throw here never stops the heartbeat (E-f exempts it).
    if (served.length) await tell(() => writer.boardListReceived());
    // Previous: each kept version is dated by the next event using its file, and goes once that event has ended (or
    // at a later school year, decision H). The index is written before any delete; a damaged one clears nothing.
    for (const b of served) {
      if (closed) return { ran: false };
      try { await copyMachine.tidyPrevious(courier.stateDirectory, b.doc, now); } catch { say('COURIER_PREVIOUS_TIDY_FAILED'); }
    }
    const states = await jobStates();
    const stateOf = job => (states.find(s => s.job === job) || {}).state;
    // Each entry as the courier's pass decides it (piraiders-courier src/machine/pass.js): L10 refusals (across
    // boards too), the job that takes it and the job's state, then its file in Drive for desktop (L9, L11) for those
    // it would read, then the game holds (hold.js). There is no Restore here (no screen), so no restored record.
    const cross = core.crossBoardSeveral(served, jobOf);
    const plans = [];
    for (const b of served) {
      let tracker = trackers[b.boardKey] || {};
      for (const e of b.doc.files) {
        const got = b.entries[e.fileKey];
        const refused = !got || !!got.refused || cross.has(b.boardKey + '/' + e.fileKey);
        const job = refused ? null : jobOf(e);
        const p = { b, e, job, savedAs: got && got.savedAs, ready: false,
          step: decide.beforeRead({ refused, job, jobState: job ? stateOf(job) : null, restored: null }, e) };
        plans.push(p);
        if (p.step.action !== 'read') continue;
        const r = core.syncStep(tracker, e, await observe(courier.driveFolder, e.drivePath, e.size), now);
        tracker = r.tracker;
        p.ready = r.status === 'ready';
        p.step = decide.afterRead(r, b.doc, e, now);
      }
      trackers[b.boardKey] = core.pruneTracker(tracker, [b.doc]);
    }
    // Hard rule 1 across boards: one saved file in one job's folder that a game holds on any board is held for all.
    const nameKey = p => p.job + '/' + String(p.savedAs).toLowerCase();
    const heldNames = new Set(plans.filter(p => p.step.action === 'wait' && p.step.held).map(nameKey));
    for (const p of plans) if (p.step.action === 'deliver' && heldNames.has(nameKey(p))) p.step = { action: 'wait', held: true };
    const groups = new Map();
    for (const p of plans) if (p.job) { const g = groups.get(nameKey(p)) || []; g.push(p); groups.set(nameKey(p), g); p.group = g; }
    // Held by the clock now, not the pass's start: asked again just before the copy and just before the swap.
    const heldNow = p => { const t = nowMs(); return p.group.some(q => holdState(q.b.doc, q.e, t).held); };
    const folderOf = job => courier.jobs[job].folder;
    // The list's version is already in the job's folder (size and checksums): nothing to copy, so a game holding the
    // file does not stop its delivered report (the courier's C-023 (c)).
    async function alreadyThere(p) {
      try {
        const real = copyMachine.inFolder(folderOf(p.job), p.savedAs);
        if (!real || (await fs.stat(real)).size !== p.e.size) return false;
        const h = await copyMachine.hashes(real);
        return h.md5 === p.e.md5 && (!p.e.sha256 || h.sha256 === p.e.sha256);
      } catch { return false; }
    }
    const done = new Map();
    async function deliverOne(p) {
      const k = [p.job, p.savedAs.toLowerCase(), p.e.size, p.e.md5].join('/');
      if (done.has(k)) return { ...done.get(k), repeat: true };   // the same file for another board: counted once
      const folder = folderOf(p.job);
      if (heldNow(p)) return (await alreadyThere(p)) ? { ok: true, code: 'ALREADY_THERE' } : { code: 'HELD' };
      const r = await copyMachine.deliver({
        job: p.job, folder, savedName: p.savedAs, source: path.join(courier.driveFolder, ...p.e.drivePath.split('/')),
        expect: { size: p.e.size, md5: p.e.md5, sha256: p.e.sha256 }, courierDir: courier.stateDirectory, nowMs: nowMs(),
        fileKey: p.e.fileKey, version: p.e.version,
        replacedVersion: await copyMachine.replacedVersionOf(courier.stateDirectory, p.job, folder, p.savedAs),
        hooks: copyHooks, stillGo: () => !heldNow(p),
      });
      if (r.ok) {
        try { await ondisk.recordOnDisk(courier.stateDirectory, { job: p.job, savedName: p.savedAs, fileKey: p.e.fileKey, version: p.e.version, md5: p.e.md5, source: 'delivery' }); }
        catch { sayN('COURIER_ONDISK_FAILED', jobIndex(p.job)); }
        if (r.previousProblem) sayN('COURIER_PREVIOUS_PROBLEM', jobIndex(p.job));
      }
      done.set(k, r);
      return r;
    }

    const waiting = {}, entries = { ready: 0, delivered: 0, waiting: 0, failed: 0 }, short = [], deliveredJobs = new Set();
    const wait = job => { entries.waiting++; if (job) waiting[job] = (waiting[job] || 0) + 1; };
    for (const p of plans) {
      if (closed) return { ran: false };
      if (p.ready) entries.ready++;
      const delivery = { boardKey: p.b.boardKey, listSequence: p.b.doc.listSequence, fileKey: p.e.fileKey, version: p.e.version, job: p.job };
      const delivered = () => tell(() => writer.delivered({ ...delivery, size: p.e.size, md5: p.e.md5 }));
      const fail = async (code, send = true) => {
        entries.failed++;
        if (send) await tell(() => writer.deliveryFailed(delivery, code));
        if (p.job) wait(p.job);   // a failure with a job is tried again at the next pass
      };
      // A job this part does not deliver: it waits, as before Q-075.
      if (p.job && !DELIVERING.includes(p.job)) { wait(p.job); continue; }
      const step = p.step;
      if (step.action === 'fail') { await fail(step.code, step.send !== false); continue; }
      if (step.action === 'wait') {
        if (step.held && p.job && await alreadyThere(p)) { await delivered(); continue; }
        wait(p.job);
        continue;
      }
      let r;
      try { r = await deliverOne(p); } catch { r = { ok: false, code: 'INTERNAL_ERROR' }; }
      if (r.code === 'HELD') { wait(p.job); continue; }
      if (r.ok) {
        if (r.code === 'DELIVERED' && !r.repeat) { entries.delivered++; deliveredJobs.add(p.job); }
        await delivered();
        continue;
      }
      if (r.code === 'NO_SPACE') short.push({ job: p.job, neededBytes: r.neededBytes, freeBytes: r.freeBytes });
      await fail(r.code);
    }
    // D4: one no_space per job for everything waiting for room; a job that delivered again has room.
    const totals = decide.noSpaceTotals(short);
    for (const job of courierJobs.JOB_IDS) {
      if (totals[job]) { noSpaceJobs.add(job); await tell(() => writer.noSpace({ job, ...totals[job] })); }
      else if (noSpaceJobs.has(job) || deliveredJobs.has(job)) { noSpaceJobs.delete(job); await tell(() => writer.spaceRecovered(job)); }
    }
    try { await buttonChecks(served, states, tell); } catch { say('BUTTONS_FAILED'); }
    if (closed) return { ran: false };
    const free = {};
    for (const s of states) {
      if (s.state !== 'ok') continue;
      try { const f = freeOf(courier.jobs[s.job].folder); if (Number.isSafeInteger(f) && f >= 0) free[s.job] = f; } catch { /* not known */ }
    }
    const heartbeat = decide.heartbeat({ boards, applied, states, waiting, free, paused: false });
    await tell(() => writer.courierHeartbeat(heartbeat));
    const reportsFailed = answers.filter(a => !a || a.ok === false).length;
    if (reportsFailed) sayN('COURIER_REPORT_FAILED', reportsFailed);
    sayN('COURIER_PASS_DONE', served.length, entries.ready, entries.waiting, entries.failed, entries.delivered);
    return { ran: true, boardsApplied: served.length, ...entries, reportsFailed };
  }

  // ---- the logos on this PC, by team code ----
  const logosJob = courier.jobs.logos, logosOn = !!logosJob && logosJob.on === true;
  const logos = createSchoolLogos({
    folder: logosOn && logosJob.folder ? logosJob.folder : null, nowMs, fs,
    entries() {
      const out = [];
      for (const b of boards.filter(key => applied[key]).map(key => applied[key])) for (const entry of b.doc.files) {
        if (entry.kind !== 'logo') continue;
        const got = b.entries[entry.fileKey];
        out.push({ entry, windows: b.doc.windows, refused: !got || !!got.refused });
      }
      return out;
    },
    deliveredFile: async (savedName, md5) => ondisk.onDiskFor(await ondisk.loadOnDisk(courier.stateDirectory), 'logos', savedName, md5),
  });
  // Codes only: a state, a fixed code and the team codes of coming games with no logo here.
  async function logoState() {
    const answer = (state, code, missing = []) => Object.freeze({ state, code, missingCount: missing.length, missing: Object.freeze(missing.slice(0, MAX_MISSING)) });
    if (!logosOn) return answer('off', 'LOGOS_OFF');
    await ready();
    if (!boards.some(b => applied[b])) return answer('not-read', 'NO_LIST');
    const missing = await logos.missing();
    if (!missing.length) return answer('ready', null);
    const { state } = (await jobStates()).find(s => s.job === 'logos');
    return answer('missing', state === 'ok' ? 'LOGO_MISSING' : state, missing);
  }

  // Every school the applied lists name: its code, its colours, whether its logo is here, and its name and mascot as the
  // Scheduler's school names file has them (null without). A code or a logo's file name is never a school's name.
  async function schools() {
    await ready();
    const found = new Map(), job = courier.jobs.school_colours, none = { name: null, mascot: null, primary: null, secondary: null, logo: false };
    for (const b of boards.filter(key => applied[key]).map(key => applied[key])) for (const entry of b.doc.files) {
      const got = b.entries[entry.fileKey]; if (!got || got.refused) continue;
      if (entry.kind === 'logo' && !found.has(entry.teamCode)) found.set(entry.teamCode, { ...none, logo: await logos.has(entry.teamCode) });
    }
    const hex = value => (typeof value === 'string' && /^#[0-9A-F]{6}$/.test(value) ? value : null);
    const words = value => (typeof value === 'string' && value && [...value].length <= 100 && value === value.trim() && !/[\u0000-\u001f\u007f-\u009f<>]/.test(value) ? value : null);
    const read = {
      'piraiders-board-colours/1': own => ({ primary: hex(own.primary), secondary: hex(own.secondary) }),
      'piraiders-board-schools/1': own => ({ name: words(own.name), mascot: words(own.mascot) })
    };
    for (const b of boards.filter(key => applied[key]).map(key => applied[key])) for (const entry of b.doc.files) {
      const got = b.entries[entry.fileKey]; if (!got?.savedAs || entry.kind !== 'data' || !entry.tags.includes('colours') || job?.on !== true || !job.folder) continue;
      let doc = null; try { const file = path.join(job.folder, got.savedAs); if ((await fs.stat(file)).size <= MAX_COLOURS) doc = JSON.parse(await fs.readFile(file, 'utf8')); } catch { /* Not copied yet: the graphic's own colours. */ }
      const said = typeof doc?.contractVersion === 'string' && Object.hasOwn(read, doc.contractVersion) ? read[doc.contractVersion] : null;
      if (!said || !doc.schools || typeof doc.schools !== 'object') continue;
      for (const [code, own] of Object.entries(doc.schools)) {
        if (!/^[A-Z0-9]{1,12}$/.test(code) || !own) continue;
        const school = { ...(found.get(code) ?? none) };
        // The first list that says it counts. A name and its mascot come from one list.
        if (said === read['piraiders-board-schools/1']) { if (!school.name) Object.assign(school, said(own)); }
        else for (const [key, value] of Object.entries(said(own))) school[key] ??= value;
        found.set(code, school);
      }
    }
    return [...found].map(([code, school]) => ({ code, ...school }));
  }

  function schedule() {
    if (timer !== null) clearTimer(timer);
    timer = closed ? null : setTimer(() => { timer = null; void trigger(); }, PASS_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  // One pass at a time: asked again while one runs, one more pass follows it. A pass that throws is a logged code.
  function trigger() {
    if (closed) return Promise.resolve(Object.freeze({ ran: false, code: 'COURIER_CLOSED' }));
    if (running) { again = true; return running; }
    running = (async () => {
      let result;
      do {
        again = false;
        try { result = await runOnce(); } catch { say('COURIER_PASS_FAILED'); result = { ran: false, code: 'COURIER_PASS_FAILED' }; }
      } while (again && !closed);
      running = null; last = Object.freeze(result); schedule();
      return last;
    })();
    return running;
  }
  return Object.freeze({
    start: () => trigger(),
    pass: () => trigger(),
    // Codes and counts only: the boards served (count) and, per board in the machine file's order, the sequence applied.
    status: () => Object.freeze({ boards: boards.length, applied: boards.map(b => (applied[b] ? applied[b].doc.listSequence : null)), last }),
    // Whether this PC has a logo for a team code, its bytes, and which codes of coming games have none.
    hasLogo: async code => { await ready(); return logos.has(code); },
    readLogo: async code => { await ready(); return logos.read(code); },
    logoState, schools,
    // The applied lists, one per served board with a list applied.
    lists: () => boards.filter(b => applied[b]).map(b => applied[b].doc),
    idle: async () => { while (running) await running; },
    passing: () => running !== null,
    close() { closed = true; if (timer !== null) { clearTimer(timer); timer = null; } return running ? running.then(() => {}, () => {}) : Promise.resolve(); },
  });
}

module.exports = { createCourierModule, readBoardList, exchangeOf, winAlias, createObserver, probeFolder, boardListValidator, PASS_MS };
