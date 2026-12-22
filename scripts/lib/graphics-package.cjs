'use strict';
// One .ograf.zip: the zip's own list, its files and its manifest, checked by GRAPHICS_1.md section 3.1
// (contract: the Scheduler's docs/engine/GRAPHICS_1.md). A package is code, so nothing here runs any of it,
// and every file is counted and hashed while it is unpacked. ADR: docs/adr/graphics.md
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');

const inflateRaw = promisify(zlib.inflateRaw);
const LIMITS = Object.freeze({ zip: 41943040, unpacked: 268435456, entries: 4096, path: 255 });
const FACTS = Object.freeze(['homeName', 'awayName', 'homeMascot', 'awayMascot', 'homeLogo', 'awayLogo', 'homeColor', 'awayColor', 'homeColor2', 'awayColor2',
  'sport', 'date', 'time', 'venue', 'eventName', 'sponsorName']);
const STANDINGS = Object.freeze(['standings', 'standingsTitle', 'standingsDate']);
const NEEDS = Object.freeze(['schools', 'game', 'standings', 'person']);
const TYPED_KINDS = Object.freeze(['textfield', 'textarea', 'dropdown']);
const PEOPLE = /player|student|athlete|person|jersey|roster|photo/i;
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])\s*(\.|$)/i;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const DETAILS = new Set(['not_a_package', 'unknown_package_version', 'checksums_mismatch', 'unsafe_path', 'unknown_needs', 'unsupported_steps',
  'unsupported_field', 'version_conflict', 'too_large']);

// error.detail is one of the contract's own words; the message is never shown.
function bad(detail) { return Object.assign(Error('GRAPHIC_INVALID'), { code: 'GRAPHIC_INVALID', detail }); }
function refusal(error) { return error?.code === 'GRAPHIC_INVALID' && DETAILS.has(error.detail) ? error.detail : null; }
const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function safePath(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= LIMITS.path && !/[\\:<>"|?*\u0000-\u001f\u007f-\u009f]/.test(value) &&
    value.split('/').every(part => part !== '' && part !== '.' && part !== '..' && !/[. ]$/.test(part) && !DEVICE.test(part));
}

function utf8(bytes) { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }

// The zip's central list against each local header, before anything is unpacked.
function zipEntries(zip) {
  if (zip.length > LIMITS.zip) throw bad('too_large');
  let end = -1;
  for (let i = zip.length - 22; i >= 0 && i >= zip.length - 65557; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50 && i + 22 + zip.readUInt16LE(i + 20) === zip.length) { end = i; break; }
  }
  if (end < 0) throw bad('not_a_package');
  const count = zip.readUInt16LE(end + 10), size = zip.readUInt32LE(end + 12), start = zip.readUInt32LE(end + 16);
  if (count > LIMITS.entries) throw bad('too_large');
  if (!count || zip.readUInt16LE(end + 4) || zip.readUInt16LE(end + 6) || zip.readUInt16LE(end + 8) !== count || start + size !== end) throw bad('not_a_package');
  const files = [], seen = new Map(), folders = new Set();
  let top = null, unpacked = 0, at = start;
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || zip.readUInt32LE(at) !== 0x02014b50) throw bad('not_a_package');
    const flags = zip.readUInt16LE(at + 8), method = zip.readUInt16LE(at + 10), packed = zip.readUInt32LE(at + 20), bytes = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28), local = zip.readUInt32LE(at + 42);
    const kind = [3, 19].includes(zip[at + 5]) ? zip.readUInt16LE(at + 40) & 0xf000 : 0;
    // Encrypted, another method, a link, or on another disk.
    if (flags & 0x2041 || (method !== 0 && method !== 8) || (kind && kind !== 0x8000 && kind !== 0x4000) || zip.readUInt16LE(at + 34)) throw bad('not_a_package');
    if (at + 46 + nameLength > end || local + 30 > start || zip.readUInt32LE(local) !== 0x04034b50) throw bad('not_a_package');
    if (zip.readUInt16LE(local + 6) & 0x2041 || zip.readUInt16LE(local + 8) !== method || zip.readUInt16LE(local + 26) !== nameLength) throw bad('not_a_package');
    if (!(flags & 8) && (zip.readUInt32LE(local + 18) !== packed || zip.readUInt32LE(local + 22) !== bytes)) throw bad('not_a_package');
    const from = local + 30 + nameLength + zip.readUInt16LE(local + 28);
    if (from + packed > start || (method === 0 && packed !== bytes)) throw bad('not_a_package');
    const raw = zip.subarray(at + 46, at + 46 + nameLength);
    if (!raw.equals(zip.subarray(local + 30, local + 30 + nameLength))) throw bad('not_a_package');
    let name; try { name = utf8(raw); } catch { throw bad('unsafe_path'); }
    if (!(flags & 0x800) && raw.some(byte => byte > 126)) throw bad('unsafe_path');
    const folder = name.endsWith('/'), bare = folder ? name.slice(0, -1) : name, lower = bare.toLowerCase();
    if (!safePath(bare) || seen.has(lower)) throw bad('unsafe_path');
    seen.set(lower, folder);
    const cut = bare.indexOf('/'), first = cut < 0 ? bare : bare.slice(0, cut);
    top ??= first;
    if (first !== top || (cut < 0 && !folder) || (folder && bytes)) throw bad('not_a_package');
    for (let slash = lower.lastIndexOf('/'); slash > 0; slash = lower.lastIndexOf('/', slash - 1)) folders.add(lower.slice(0, slash));
    unpacked += bytes;
    if (unpacked > LIMITS.unpacked) throw bad('too_large');
    if (!folder) files.push({ path: bare.slice(cut + 1), bytes, method, from, packed });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  if (at !== end) throw bad('not_a_package');
  // A file and a folder of one name.
  if ([...folders].some(name => seen.get(name) === false)) throw bad('unsafe_path');
  return { top, files };
}

// Never more than the size the zip's list gives: that is what the total was counted from.
async function unpackEntry(zip, file) {
  const packed = zip.subarray(file.from, file.from + file.packed);
  if (file.method === 0) return packed;
  let data; try { data = await inflateRaw(packed, { maxOutputLength: Math.max(1, file.bytes) }); } catch { throw bad('not_a_package'); }
  if (data.length !== file.bytes) throw bad('not_a_package');
  return data;
}

// No real package has been seen yet, so the spellings the Scheduler takes are taken here too
// (its graphicChecksums). Every file must still match, whichever spelling it is.
function readChecksums(doc, top) {
  const list = plain(doc) && doc.files !== undefined ? doc.files : doc;
  if (!list || typeof list !== 'object') return null;
  const one = (row, names) => { const found = names.filter(name => own(row, name)); return found.length === 1 ? row[found[0]] : undefined; };
  const rows = Array.isArray(list) ? list : Object.keys(list).map(path => (plain(list[path]) ? { ...list[path], path } : null));
  const sums = new Map();
  for (const row of rows) {
    if (!plain(row)) return null;
    let name = one(row, ['path', 'name', 'file']);
    const bytes = one(row, ['bytes', 'byteLength', 'length', 'size']), hash = one(row, ['sha256', 'sha-256', 'SHA256', 'SHA-256']);
    if (typeof name !== 'string' || typeof bytes !== 'number' || typeof hash !== 'string' || !/^[0-9a-f]{64}$/i.test(hash)) return null;
    name = name.replace(/^\.\//, '');
    if (name.startsWith(top + '/')) name = name.slice(top.length + 1);
    if (sums.has(name)) return null;
    sums.set(name, { bytes, sha256: hash.toLowerCase() });
  }
  return sums;
}

function shortText(value, limit) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit).replace(/[\ud800-\udbff]$/, '').trim();
}

// `role` says who fills a field: fact (the Scheduler), typed (his words), person or standings (empty until
// typed at this PC), logos (this PC's logo folder) or fixed (keeps its designed value).
function fieldRole(name, type, kind) {
  if (PEOPLE.test(name)) return 'person';
  if (type !== 'string') return STANDINGS.includes(name) ? 'standings' : 'fixed';
  if (FACTS.includes(name)) return 'fact';
  if (STANDINGS.includes(name)) return 'standings';
  if (name === 'logoFolder') return 'logos';
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) && TYPED_KINDS.includes(kind) ? 'typed' : 'fixed';
}

function readFields(schema) {
  if (schema === undefined) return [];
  if (!plain(schema)) throw bad('unsupported_field');
  const properties = schema.properties === undefined ? {} : schema.properties;
  if (!plain(properties)) throw bad('unsupported_field');
  return Object.keys(properties).map(name => {
    const property = properties[name];
    if (!plain(property) || !['string', 'number', 'integer', 'boolean'].includes(property.type)) throw bad('unsupported_field');
    let kind = 'textfield';
    if (property.v_spx !== undefined) {
      if (!plain(property.v_spx) || typeof property.v_spx.ftype !== 'string' || !property.v_spx.ftype || /^(button|plugin)$/i.test(property.v_spx.ftype)) throw bad('unsupported_field');
      kind = property.v_spx.ftype.toLowerCase();
    }
    if (PEOPLE.test(name) && (property.type !== 'string' || (property.default !== undefined && property.default !== ''))) throw bad('unsupported_field');
    const choices = kind === 'dropdown' && Array.isArray(property.v_spx.items) ? property.v_spx.items.filter(item => plain(item) && typeof item.value === 'string') : [];
    return Object.freeze({ name, type: property.type, kind, role: fieldRole(name, property.type, kind), label: shortText(property.title || name, 80),
      ...(property.default === undefined ? {} : { default: property.default }),
      ...(kind === 'dropdown' ? { choices: Object.freeze(choices.map(item => Object.freeze({ value: item.value, label: shortText(item.text || item.value, 80) }))) } : {}) });
  });
}

function readManifest({ manifest, files, checksums, top, preview }) {
  const v = manifest.v_piraiders;
  const inside = name => typeof name === 'string' && files.has(name);
  const rest = [...files.keys()].filter(name => name !== v.checksums);
  if (!checksums || checksums.size !== rest.length || !rest.every(name => checksums.get(name)?.bytes === files.get(name).bytes && checksums.get(name).sha256 === files.get(name).sha256)) throw bad('checksums_mismatch');
  if (typeof manifest.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(manifest.id) || typeof manifest.version !== 'string' || !/^[0-9a-z][0-9a-z._-]{0,63}$/.test(manifest.version) ||
    typeof manifest.name !== 'string' || !manifest.name.trim() || [...manifest.name].length > 200) throw bad('not_a_package');
  if (!inside(manifest.main) || !/\.m?js$/.test(manifest.main) || manifest.supportsRealTime !== true) throw bad('not_a_package');
  if (!inside(v.preview) || !preview.subarray(0, PNG.length).equals(PNG)) throw bad('not_a_package');
  if (manifest.stepCount !== undefined && manifest.stepCount !== 1) throw bad('unsupported_steps');
  if (!Array.isArray(v.needs) || new Set(v.needs).size !== v.needs.length || v.needs.some(word => !NEEDS.includes(word))) throw bad('unknown_needs');
  if (manifest.customActions !== undefined && !(Array.isArray(manifest.customActions) && !manifest.customActions.length)) throw bad('unsupported_field');
  return Object.freeze({ id: manifest.id, version: manifest.version, name: manifest.name, main: manifest.main, preview: v.preview, top,
    needs: Object.freeze([...v.needs]), fields: Object.freeze(readFields(manifest.schema)) });
}

// `save(path, bytes)` keeps each unpacked file; the caller throws them all away unless this answers.
// Answers {id, version, name, main, preview, needs, fields, manifest, files: [{path, bytes, sha256}]}.
async function readGraphicPackage(zip, { save = async () => {}, active = () => {} } = {}) {
  if (!Buffer.isBuffer(zip)) throw bad('not_a_package');
  const { top, files: entries } = zipEntries(zip), files = new Map();
  for (const entry of entries) {
    active();
    const data = await unpackEntry(zip, entry);
    files.set(entry.path, { bytes: data.length, sha256: sha256(data) });
    await save(entry.path, data);
  }
  active();
  const read = async name => unpackEntry(zip, entries.find(entry => entry.path === name));
  const json = async name => { try { return JSON.parse(utf8(await read(name))); } catch { return undefined; } };
  const manifests = [...files.keys()].filter(name => /^[^/]*\.ograf\.json$/.test(name));
  const manifest = manifests.length === 1 ? await json(manifests[0]) : null;
  if (!plain(manifest) || !plain(manifest.v_piraiders)) throw bad('not_a_package');
  const v = manifest.v_piraiders;
  if (v.package !== 1) throw bad('unknown_package_version');
  if (!files.has(v.checksums)) throw bad('checksums_mismatch');
  const graphic = readManifest({ manifest, files, top, checksums: readChecksums(await json(v.checksums), top), preview: files.has(v.preview) ? await read(v.preview) : Buffer.alloc(0) });
  return Object.freeze({ ...graphic, manifest: manifests[0], files: Object.freeze([...files].map(([name, value]) => Object.freeze({ path: name, ...value }))) });
}

module.exports = { readGraphicPackage, refusal, bad, safePath, FACTS, STANDINGS, NEEDS, PEOPLE, PACKAGE_LIMITS: LIMITS };
