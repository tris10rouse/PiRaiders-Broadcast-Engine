'use strict';
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');
const { normalizeRendererProfile } = require('./caspar-renderer.cjs');
const { normalizePreparedEventProfile } = require('./prepared-event-profile.cjs');
const { normalizeRendererSetting, runGraphicsCheck, chooseRenderer } = require('./graphics-check.cjs');
const { bundledCaspar, bundledLocations } = require('./bundled-caspar.cjs');
const { normalizeRemoteGameDay } = require('./remote-game-day.cjs');
const MAX_BYTES = 64 * 1024, MAX_ENTRIES = 128;
const machines = new WeakSet();
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COURIER_BOARDS = 8; // report-2.md's courier_heartbeat carries at most 8 boards (D6: exactly those served)
function fail(code) { throw Object.assign(Error(code), { code }); }
function object(value, allowed, required = []) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      Reflect.ownKeys(value).some(key => typeof key !== 'string' || !allowed.includes(key)) ||
      required.some(key => !Object.hasOwn(value, key))) throw Error('invalid');
  for (const entry of Object.values(Object.getOwnPropertyDescriptors(value))) if (!Object.hasOwn(entry, 'value') || !entry.enumerable) throw Error('invalid');
  return value;
}
function freeze(value) { if (value && typeof value === 'object') { for (const item of Object.values(value)) freeze(item); Object.freeze(value); } return value; }
function text(value, maximum = 4096) { if (typeof value !== 'string' || !value || value.length > maximum || value.trim() !== value || /[\x00-\x1f\x7f]/.test(value)) throw Error('invalid'); return value; }
function eventId(value) { return typeof value === 'string' && value.length <= 64 && ID.test(value); }
function relative(value) {
  text(value);
  if (path.isAbsolute(value) || /[\\:<>"|?*]/.test(value) || value.split('/').some(part => {
    // Compile portable Win32 paths even when validating on Linux. Win32 strips
    // trailing dots/spaces and recognizes device names with extensions.
    const basename = part.split('.')[0].trim();
    return !part || part === '.' || part === '..' || /[. ]$/.test(part) ||
      /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/i.test(basename);
  })) throw Error('invalid');
  return value;
}
function absolute(value) { text(value); if (!path.isAbsolute(value)) throw Error('invalid'); return path.resolve(value); }
function machinePath(root, value) { text(value); return path.isAbsolute(value) ? path.resolve(value) : path.resolve(root, relative(value)); }
function within(root, file) { const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
  const rel = path.relative(normalize(root), normalize(file)); return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep); }
function signature(stat) { return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':'); }
async function noLinks(file) {
  let cursor = path.parse(file).root;
  for (const segment of path.relative(cursor, file).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment); const stat = await fs.lstat(cursor, { bigint: true });
    if (stat.isSymbolicLink()) throw Error('invalid');
    if (cursor !== file && !stat.isDirectory()) throw Error('invalid');
  }
}
// Bound bytes before parsing and compare both the open file and pathname after
// reading. This detects observed replacement/mutation; it is not an OS-atomic
// filesystem snapshot or protection against a malicious local administrator.
async function readJSON(file, root) {
  await noLinks(file);
  if (root && !within(await fs.realpath(root), await fs.realpath(file))) throw Error('invalid');
  const before = await fs.lstat(file, { bigint: true });
  if (!before.isFile() || before.size > BigInt(MAX_BYTES)) throw Error('invalid');
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    if (signature(await handle.stat({ bigint: true })) !== signature(before)) throw Error('invalid');
    const bytes = Buffer.alloc(MAX_BYTES + 1); let size = 0;
    for (;;) { const part = await handle.read(bytes, size, bytes.length - size, size); size += part.bytesRead;
      if (size > MAX_BYTES) throw Error('invalid'); if (!part.bytesRead) break; }
    await noLinks(file);
    if (root && !within(await fs.realpath(root), await fs.realpath(file))) throw Error('invalid');
    const opened = await handle.stat({ bigint: true }), after = await fs.lstat(file, { bigint: true });
    if (!after.isFile() || signature(before) !== signature(opened) || signature(before) !== signature(after) || BigInt(size) !== before.size) throw Error('invalid');
    const raw = bytes.subarray(0, size), decoded = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
    return { value: JSON.parse(decoded), revision: crypto.createHash('sha256').update(raw).digest('hex') };
  } finally { await handle?.close(); }
}
function compile(machine, raw, selected) {
  object(raw, ['schemaVersion', 'provider', 'eventId', 'displayName', 'productionWindow', 'relativeSourcePath', 'playback', 'startup'],
    ['schemaVersion', 'provider', 'eventId', 'displayName', 'productionWindow', 'relativeSourcePath', 'startup']);
  if (raw.schemaVersion !== 1 || raw.provider !== 'local-manual' || !eventId(raw.eventId) || raw.eventId !== selected) throw Error('invalid');
  const descriptor = { eventId: raw.eventId, displayName: text(raw.displayName, 128) };
  const sourceDir = path.join(machine.mediaRoot, ...relative(raw.relativeSourcePath).split('/'));
  const cacheDir = path.join(machine.cacheRoot, selected), runtimeDir = path.join(machine.runtimeRoot, selected);
  object(raw.startup, ['mode', 'snapshotId'], ['mode']);
  let startup;
  if (raw.startup.mode === 'source') { if (Object.hasOwn(raw.startup, 'snapshotId')) throw Error('invalid'); startup = { mode: 'source' }; }
  else if (raw.startup.mode === 'cached') { if (typeof raw.startup.snapshotId !== 'string' || !UUID.test(raw.startup.snapshotId)) throw Error('invalid'); startup = { mode: 'cached', snapshotDir: path.join(cacheDir, raw.startup.snapshotId) }; }
  else throw Error('invalid');
  const profile = normalizePreparedEventProfile({ schemaVersion: 1, provider: 'local-manual', eventId: selected,
    productionWindow: raw.productionWindow, spx: machine.spx, caspar: { ...machine.caspar, runtimeDir },
    media: { provider: 'local-lexical-v1', sourceDir, cacheDir, startup },
    ...(Object.hasOwn(raw, 'playback') ? { playback: raw.playback } : {}), presentation: machine.presentation,
    rossTalk: machine.rossTalk, output: machine.output });
  return { profile, descriptor };
}
// Q-020: without a `caspar` block the machine runs the Caspar the ZIP carries
// (runtime/caspar beside app/) with the renderer the OpenGL check chooses; an
// NDI output without `runtimeDirectory` uses the ZIP's runtime/ndi. A machine
// file that names its own Caspar keeps it exactly as before (no check run).
// `graphicsCheck` holds trusted test boundaries for the check, never file data.
async function loadGameDayMachineConfig(file, { appRoot, nodeExecutable, graphicsCheck = {} } = {}) {
  let raw, renderer, remoteGameDay;
  try {
    appRoot = absolute(appRoot); nodeExecutable = absolute(nodeExecutable); file = absolute(file);
    ({ value: raw } = await readJSON(file));
    object(raw, ['schemaVersion', 'spxConfigFile', 'catalogDirectory', 'mediaRoot', 'cacheRoot', 'runtimeRoot', 'caspar', 'output', 'presentation', 'rossTalk', 'source', 'renderer', 'remoteGameDay', 'courier'],
      ['schemaVersion', 'spxConfigFile', 'catalogDirectory', 'mediaRoot', 'cacheRoot', 'runtimeRoot', 'output', 'rossTalk']);
    if (raw.schemaVersion !== 1) throw Error('invalid');
    // Q-019: auto (default), gpu or software; anything else refuses the file.
    renderer = normalizeRendererSetting(raw.renderer);
    // Q-042: numeric addresses of other computers allowed to open Game Day; none by default.
    remoteGameDay = normalizeRemoteGameDay(raw.remoteGameDay);
  } catch { fail('MACHINE_CONFIG_INVALID'); }
  // The check runs only for the bundled Caspar, once, before the file is
  // judged further; its answer is fixed words (graphics-check.cjs).
  let graphics = null;
  if (!Object.hasOwn(raw, 'caspar')) {
    const { check, probe } = await runGraphicsCheck({ ...graphicsCheck, appRoot });
    graphics = Object.freeze({ check, probe, setting: renderer, renderer: chooseRenderer(check, renderer) });
  }
  try {
    let caspar;
    if (graphics) caspar = bundledCaspar(appRoot, graphics.renderer);
    else {
      object(raw.caspar, ['executable', 'cwd', 'rendererProfile'], ['executable', 'cwd']);
      const rendererProfile=normalizeRendererProfile(raw.caspar.rendererProfile);
      caspar = { executable: machinePath(appRoot, raw.caspar.executable), cwd: machinePath(appRoot, raw.caspar.cwd), ...(rendererProfile===undefined?{}:{rendererProfile}) };
    }
    let output = raw.output;
    if (output && typeof output === 'object' && !Array.isArray(output) && output.type === 'ndi' && !Object.hasOwn(output, 'runtimeDirectory'))
      output = { ...output, runtimeDirectory: bundledLocations(appRoot).ndi };
    const machine = { schemaVersion: 1, appRoot, nodeExecutable, spxConfigFile: relative(raw.spxConfigFile),
      catalogDirectory: machinePath(appRoot, raw.catalogDirectory), mediaRoot: machinePath(appRoot, raw.mediaRoot),
      cacheRoot: machinePath(appRoot, raw.cacheRoot), runtimeRoot: machinePath(appRoot, raw.runtimeRoot),
      caspar, casparFrom: graphics ? 'bundle' : 'machine-file', ...(graphics ? { graphics } : {}),
      output, presentation: raw.presentation === undefined ? {} : raw.presentation, rossTalk: raw.rossTalk, renderer, remoteGameDay };
    const roots = [machine.mediaRoot, machine.cacheRoot, machine.runtimeRoot, machine.catalogDirectory];
    if (Object.hasOwn(raw, 'source')) {
      const source = raw.source;
      object(source, ['providerId', 'journalDirectory', 'journalStoreId', 'approvalDirectory', 'approvalStoreId', 'expectedCanonicalRoot', 'binding', 'reports'],
        ['providerId', 'journalDirectory', 'journalStoreId', 'approvalDirectory', 'approvalStoreId', 'expectedCanonicalRoot', 'binding']);
      object(source.binding, ['feedId', 'epoch'], ['feedId', 'epoch']);
      if (typeof source.providerId !== 'string' || source.providerId.length > 64 || !ID.test(source.providerId) ||
          typeof source.journalStoreId !== 'string' || !UUID.test(source.journalStoreId) ||
          typeof source.approvalStoreId !== 'string' || !UUID.test(source.approvalStoreId) || source.journalStoreId === source.approvalStoreId ||
          typeof source.binding.feedId !== 'string' || !UUID.test(source.binding.feedId) ||
          !Number.isSafeInteger(source.binding.epoch) || source.binding.epoch < 1 || source.binding.epoch > 999999) throw Error('invalid');
      const expectedCanonicalRoot = absolute(source.expectedCanonicalRoot);
      if (expectedCanonicalRoot !== source.expectedCanonicalRoot) throw Error('invalid');
      machine.source = {providerId: source.providerId,
        journalDirectory: machinePath(appRoot, source.journalDirectory), journalStoreId: source.journalStoreId,
        approvalDirectory: machinePath(appRoot, source.approvalDirectory), approvalStoreId: source.approvalStoreId,
        expectedCanonicalRoot, binding: {...source.binding}};
      roots.push(machine.source.journalDirectory, machine.source.approvalDirectory);
      // Q-054: reports for the Scheduler (contract 8.1), optional. `folder` is the
      // configured `From Engine/<installationId>` leaf (a synced Drive folder, so an
      // absolute path that is never read at load); `stateDirectory` keeps the paired
      // key and the report counter, private like the journal. Not part of the
      // approval policy fingerprint, so adding it keeps existing approvals.
      if (Object.hasOwn(source, 'reports')) {
        object(source.reports, ['folder', 'stateDirectory'], ['folder', 'stateDirectory']);
        const folder = absolute(source.reports.folder);
        if (folder !== source.reports.folder) throw Error('invalid');
        machine.source.reports = {folder, stateDirectory: machinePath(appRoot, source.reports.stateDirectory)};
        roots.push(machine.source.reports.stateDirectory);
        for (const root of [expectedCanonicalRoot, ...roots]) if (within(root, folder) || within(folder, root)) throw Error('invalid');
        for (const config of [file, path.join(appRoot, machine.spxConfigFile)]) if (within(folder, config)) throw Error('invalid');
      }
      // The retained canonical source spelling is machine policy, not a reason
      // to contact an absent Drive mount during configuration loading.
      for (const privateRoot of roots.slice(1)) if (within(expectedCanonicalRoot, privateRoot) || within(privateRoot, expectedCanonicalRoot)) throw Error('invalid');
      for (const config of [file, path.join(appRoot, machine.spxConfigFile)]) {
        for (const root of [...roots, expectedCanonicalRoot]) if (within(root, config)) throw Error('invalid');
      }
    }
    // Q-074: the courier module (absent: off, nothing changes). A bad section is COURIER_CONFIG_INVALID.
    if (Object.hasOwn(raw, 'courier')) {
      machine.courier = courierSection(raw.courier, { appRoot, machine, roots, configs: [file, path.join(appRoot, machine.spxConfigFile)] });
      roots.push(machine.courier.stateDirectory);
    }
    for (let i = 0; i < roots.length; i++) for (let j = i + 1; j < roots.length; j++) if (within(roots[i], roots[j]) || within(roots[j], roots[i])) throw Error(machine.courier && j === roots.length - 1 ? 'COURIER_CONFIG_INVALID' : 'invalid');
    machine.spx = { executable: nodeExecutable, args: [path.join(appRoot, 'server.js'), machine.spxConfigFile], cwd: appRoot };
    // Reuse established playback/window/transport/output validators without
    // reading source paths or requiring an attached Drive mount at startup.
    const checked = compile(machine, { schemaVersion: 1, provider: 'local-manual', eventId: 'validation', displayName: 'Validation',
      productionWindow: { start: '2026-01-01T00:00:00Z', end: '2026-01-01T01:00:00Z' }, relativeSourcePath: 'validation', startup: { mode: 'source' } }, 'validation').profile;
    machine.output = checked.output; machine.presentation = checked.presentation; machine.rossTalk = checked.rossTalk;
    freeze(machine); machines.add(machine); return machine;
  } catch (error) { fail(error && error.message === 'COURIER_CONFIG_INVALID' ? 'COURIER_CONFIG_INVALID' : 'MACHINE_CONFIG_INVALID'); }
}
// Q-074: the machine file's `courier` section, the courier module's settings (the courier's own settings file has no
// place on the Engine, which has no screen for them):
//   driveFolder     the PiRaiders folder in Drive for desktop (absolute, as written); board lists are read under it at
//                   `PiRaiders Broadcast Exchange/To Boards/<boardKey>/list.json` and each entry's file at its drivePath
//   stateDirectory  the module's own private folder (the last list applied per board); apart from every other root
//   boards          the board keys this PC serves (at most 8, each once; none is allowed: a PC not set up yet)
//   jobs            the courier's job ids, each { on, folder } (folder: an absolute folder on this PC, or null); a job
//                   left out is off. Checked by the courier's own rules (vendor/courier/core/jobs.js).
// It needs `source.reports`: its reports go through the Engine's one writer. Anything else refuses the whole file.
function courierSection(value, { appRoot, machine, roots, configs }) {
  try {
    // Required only here: a machine file without `courier` never needs the courier's copy.
    const courierJobs = require('../../vendor/courier/core/jobs.js'), { BOARD_KEY_RE } = require('../../vendor/courier/core/boardlist.js');
    object(value, ['driveFolder', 'stateDirectory', 'boards', 'jobs'], ['driveFolder', 'stateDirectory', 'boards', 'jobs']);
    if (!machine.source || !machine.source.reports) throw Error('invalid');
    const driveFolder = absolute(value.driveFolder);
    if (driveFolder !== value.driveFolder) throw Error('invalid');
    const stateDirectory = machinePath(appRoot, value.stateDirectory);
    if (!Array.isArray(value.boards) || Object.getPrototypeOf(value.boards) !== Array.prototype || value.boards.length > COURIER_BOARDS ||
        Reflect.ownKeys(value.boards).length !== value.boards.length + 1 ||
        value.boards.some(board => typeof board !== 'string' || !BOARD_KEY_RE.test(board)) || new Set(value.boards).size !== value.boards.length) throw Error('invalid');
    object(value.jobs, courierJobs.JOB_IDS);
    for (const job of Object.values(value.jobs)) object(job, ['on', 'folder'], ['on', 'folder']);
    const parsed = courierJobs.parseSettings(JSON.stringify({ settingsVersion: courierJobs.SETTINGS_VERSION, machineType: null, jobs: value.jobs }));
    if (!parsed.ok) throw Error('invalid');
    // Private roots (not the media root, which may sit in Drive) and the config files stay out of the Drive folder.
    // roots.slice(1) already holds source.reports.stateDirectory.
    const privateRoots = [...roots.slice(1), stateDirectory];
    for (const root of privateRoots) if (within(root, driveFolder) || within(driveFolder, root)) throw Error('invalid');
    for (const config of configs) if (within(driveFolder, config) || within(stateDirectory, config)) throw Error('invalid');
    if (within(stateDirectory, machine.source.reports.folder) || within(machine.source.reports.folder, stateDirectory) ||
        within(stateDirectory, machine.source.expectedCanonicalRoot) || within(machine.source.expectedCanonicalRoot, stateDirectory)) throw Error('invalid');
    // A job's folder is a folder on this PC (never a network path, the courier's localFolder), outside Drive, every
    // private root, the media root, the exchange source and the report leaf, and never holding the config files.
    const jobOff = [driveFolder, ...privateRoots, roots[0], machine.source.expectedCanonicalRoot, machine.source.reports.folder];
    const jobs = {};
    for (const id of courierJobs.JOB_IDS) {
      const job = parsed.settings.jobs[id];
      if (job.folder !== null) {
        if (!courierJobs.localFolder(job.folder, process.platform) || absolute(job.folder) !== job.folder) throw Error('invalid');
        for (const root of jobOff) if (within(root, job.folder) || within(job.folder, root)) throw Error('invalid');
        for (const config of configs) if (within(job.folder, config)) throw Error('invalid');
      }
      jobs[id] = { on: job.on, folder: job.folder };
    }
    return { driveFolder, stateDirectory, boards: [...value.boards], jobs };
  } catch { throw Error('COURIER_CONFIG_INVALID'); }
}
function createLocalEventCatalog(machine) {
  // The loader is the trusted constructor. Copy only normalized machine policy,
  // never derive executable/output policy from a catalog entry.
  if (!machine || !machines.has(machine) || Object.hasOwn(machine,'source')) fail('MACHINE_CONFIG_INVALID');
  async function inventory() {
    await noLinks(machine.catalogDirectory); if (!(await fs.lstat(machine.catalogDirectory)).isDirectory()) throw Error('invalid');
    const directory = await fs.opendir(machine.catalogDirectory), names = [];
    try { for await (const entry of directory) { names.push(entry.name); if (names.length > MAX_ENTRIES) throw Error('invalid'); } }
    finally { await directory.close().catch(error => { if (error.code !== 'ERR_DIR_CLOSED') throw error; }); }
    const folded = new Set();
    for (const name of names) { const key = name.toLowerCase(); if (folded.has(key)) throw Error('invalid'); folded.add(key); }
    return names;
  }
  async function selectedRecord(selected, names) {
    const filename = selected + '.json';
    // Windows path lookup is case-insensitive; only an exact catalog entry is
    // selectable. An uppercase-only name must not bypass the listing policy.
    if (!names.includes(filename)) throw Error('invalid');
    const file = path.join(machine.catalogDirectory, filename);
    const { value, revision } = await readJSON(file, machine.catalogDirectory);
    if (path.basename(await fs.realpath(file)) !== filename) throw Error('invalid');
    return freeze({ ...compile(machine, value, selected), revision });
  }
  async function read(selected) {
    if (!eventId(selected)) fail('INVALID_EVENT_ID');
    try { return await selectedRecord(selected, await inventory()); }
    catch { fail('CATALOG_INVALID'); }
  }
  async function list() {
    try {
      const names = await inventory();
      const result = [];
      for (const name of names.sort()) {
        const selected = name.endsWith('.json') ? name.slice(0, -5) : null;
        const id = eventId(selected) ? selected : null;
        try { if (!id) throw Error('invalid'); const value = await selectedRecord(id, names); result.push({ ...value.descriptor, status: 'available' }); }
        catch { result.push({ eventId: id, displayName: 'Unavailable event', status: 'invalid', code: 'CATALOG_INVALID' }); }
      }
      return freeze(result);
    } catch { fail('CATALOG_INVALID'); }
  }
  return Object.freeze({ list, read });
}
function isGameDayMachineConfig(machine) { return machines.has(machine); }
// ADR: docs/adr/exchange-place.md
function machineAtPlace(machine, { mediaRoot, expectedCanonicalRoot, reportsFolder }) {
  if (!machine || !machines.has(machine) || !machine.source) fail('MACHINE_CONFIG_INVALID');
  try {
    const s = machine.source, media = absolute(mediaRoot), canonical = absolute(expectedCanonicalRoot), folder = s.reports ? absolute(reportsFolder) : null;
    const own = [machine.cacheRoot, machine.runtimeRoot, machine.catalogDirectory, s.journalDirectory, s.approvalDirectory,
      ...(s.reports ? [s.reports.stateDirectory] : []), ...(machine.courier ? [machine.courier.stateDirectory] : []), path.join(machine.appRoot, machine.spxConfigFile)];
    for (const moved of [media, canonical, ...(folder ? [folder] : [])]) for (const root of own) if (within(moved, root) || within(root, moved)) throw Error('invalid');
    if (folder && (within(canonical, folder) || within(folder, canonical) || within(media, folder) || within(folder, media))) throw Error('invalid');
    const copy = { ...machine, mediaRoot: media, source: { ...s, expectedCanonicalRoot: canonical, ...(s.reports ? { reports: { ...s.reports, folder } } : {}) } };
    freeze(copy); machines.add(copy); return copy;
  } catch { fail('MACHINE_CONFIG_INVALID'); }
}
module.exports = { loadGameDayMachineConfig, createLocalEventCatalog, isGameDayMachineConfig, machineAtPlace };
