'use strict';
// The school logos on this PC, by team code (docs/design/COURIER_MODULE.md › Logos). The courier module's `logos` job
// saves each one as <teamCode>.png in one fixed folder. A file is used only while an applied list names its code and
// the file is that entry's school's: its bytes are the list's, or an older version the module itself delivered for the
// same file key. So a code that moved to another school, or that two schools share, shows no logo.
const fsModule = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const LOGO_ADDRESS = '/piraiders-logos/';     // a graphic's `logoFolder` (the Scheduler's docs/engine/GRAPHICS_1.md, section 4)
const TEAM_CODE = /^[A-Z0-9]{1,12}$/;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_MISSING = 100;
const LOGO_STATES = Object.freeze(['ready', 'missing', 'not-read', 'off', 'not-used', 'unknown']);

const signature = st => [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');

// folder: the job's folder, or null. entries(): the applied lists' logo entries, [{ entry, refused, windows }].
// deliveredFile(savedName, md5): the module's own record of what it put there with those bytes, or null.
function createSchoolLogos({ folder, entries, deliveredFile, nowMs, fs = fsModule.promises }) {
  const seen = new Map();   // code -> the last answer about its file's bytes, while its signature stays the same
  async function look(code, withBytes) {
    try {
      const file = path.join(folder, code + '.png'), st = await fs.lstat(file, { bigint: true });
      if (!st.isFile() || st.size > BigInt(MAX_BYTES)) return null;
      const key = signature(st), hit = seen.get(code);
      if (!withBytes && hit && hit.key === key) return hit;
      const bytes = await fs.readFile(file);
      const got = { key, md5: crypto.createHash('md5').update(bytes).digest('hex'), png: bytes.subarray(0, PNG.length).equals(PNG) };
      seen.set(code, got);
      return { ...got, bytes };
    } catch { return null; }
  }
  async function find(code, all, withBytes = false) {
    if (typeof code !== 'string' || !TEAM_CODE.test(code) || folder === null) return null;
    const named = all.filter(x => x.entry.teamCode === code);
    if (!named.length || named.some(x => x.refused || x.entry.fileKey !== named[0].entry.fileKey)) return null;
    const got = await look(code, withBytes);
    if (!got || !got.png) return null;
    if (named.some(x => x.entry.md5 === got.md5)) return got;
    const record = await deliveredFile(code + '.png', got.md5);
    return record && named[0].entry.fileKey === record.fileKey ? got : null;
  }
  return Object.freeze({
    // Is there a logo for this code on this PC?
    has: async code => (await find(code, entries())) !== null,
    async read(code) {
      const got = await find(code, entries(), true);
      return got ? { bytes: got.bytes, md5: got.md5 } : null;
    },
    // The team codes of games not over yet that have no logo here, sorted.
    async missing() {
      const all = entries(), now = nowMs(), codes = new Set();
      for (const { entry, windows } of all)
        if (windows.some(w => entry.eventKeys.includes(w.eventKey) && Date.parse(w.end) > now)) codes.add(entry.teamCode);
      const out = [];
      for (const code of [...codes].sort()) if (!(await find(code, all))) out.push(code);
      return out;
    },
  });
}

// Express middleware for LOGO_ADDRESS. read(code): { bytes, md5 } or null. Everything under the address is answered
// here, so nothing else in the folder, and no listing, is ever served.
function createLogoHandler(read) {
  const base = LOGO_ADDRESS.slice(0, -1);
  return function schoolLogo(req, res, next) {
    const raw = String(req.originalUrl || req.url || '').split('?')[0];
    if (raw !== base && !raw.startsWith(LOGO_ADDRESS)) return next();
    res.set('X-Content-Type-Options', 'nosniff');
    const none = (status, code) => { if (!res.destroyed && !res.headersSent) res.status(status).set('Cache-Control', 'no-store').type('text/plain').send(code); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return none(405, 'METHOD_NOT_ALLOWED');
    const name = /^([A-Z0-9]{1,12})\.png$/.exec(raw.slice(LOGO_ADDRESS.length));
    if (!name) return none(404, 'LOGO_NOT_FOUND');
    void Promise.resolve().then(() => read(name[1])).then(logo => {
      if (!logo) return none(404, 'LOGO_NOT_FOUND');
      if (res.destroyed || res.headersSent) return;
      res.set({ 'Cache-Control': 'no-cache', ETag: '"' + logo.md5 + '"' }).type('image/png').send(logo.bytes);
    }).catch(() => none(404, 'LOGO_NOT_FOUND'));
  };
}

module.exports = { createSchoolLogos, createLogoHandler, LOGO_ADDRESS, TEAM_CODE, LOGO_STATES, MAX_MISSING };
