'use strict';
// Made-up graphic packages and lineups for tests. The committed files in graphics-1/ are the Scheduler's own, byte for byte.
const crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');
const { canonicalExchangeJSON } = require('../../scripts/lib/exchange-fingerprints.cjs');
const DIR = path.join(__dirname, 'graphics-1');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; }, u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
// entries: [{name, data, deflate, madeBy, flags, method, attr, local (another name in the local header), size (a false size)}]
function zip(entries) {
  const parts = [], list = []; let at = 0;
  for (const e of entries) {
    const data = Buffer.from(e.data || ''), body = e.deflate ? zlib.deflateRawSync(data) : data, name = Buffer.from(e.name), local = Buffer.from(e.local || e.name);
    const mid = [u16(e.flags ?? 0x800), u16(e.method ?? (e.deflate ? 8 : 0)), u16(0), u16(0x21), u32(zlib.crc32(data)), u32(body.length), u32(e.size ?? data.length)];
    const head = Buffer.concat([u32(0x04034b50), u16(20), ...mid, u16(local.length), u16(0), local]);
    list.push(Buffer.concat([u32(0x02014b50), u16(e.madeBy ?? 0x0314), u16(20), ...mid, u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(e.attr ?? 0x81a40000), u32(at), name]));
    parts.push(head, body); at += head.length + body.length;
  }
  const dir = Buffer.concat(list);
  return Buffer.concat([...parts, dir, u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(dir.length), u32(at), u16(0)]);
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==', 'base64');
const text = (title, more) => ({ type: 'string', title, ...more });
const properties = () => ({
  homeName: text('Home', { default: 'HOME' }), homeLogo: text('Home logo', { default: '' }), homeColor: text('Home colour', { default: '#112233', v_spx: { ftype: 'color' } }),
  awayName: text('Away', { default: 'AWAY' }), awayLogo: text('Away logo', { default: '' }), awayColor: text('Away colour', { default: '#445566', v_spx: { ftype: 'color' } }),
  logoFolder: text('Logo folder', { default: '' }), title: text('Title', { default: 'GAME NIGHT', v_spx: { ftype: 'textfield' } }),
  note: text('Note', { default: '', v_spx: { ftype: 'textarea' } }), seconds: { type: 'integer', default: 8 },
  look: text('Look', { default: 'dark', v_spx: { ftype: 'dropdown', items: [{ text: 'Dark', value: 'dark' }, { text: 'Light', value: 'light' }] } }) });
// Draws its fields as text and keeps a list of what it was told, so a test can read what reached it.
const SCRIPT = `export default class extends HTMLElement {
  told(name, value) { (globalThis.told ||= []).push([this.localName, name, structuredClone(value)]); }
  paint(data) { this.data = { ...this.data, ...data }; this.textContent = Object.entries(this.data).map(([k, v]) => k + '=' + v).join('; '); }
  async load(params) { this.told('load', { renderType: params.renderType, data: params.data }); this.style.cssText = 'position:absolute;inset:0;background:#0a0;color:#fff'; this.paint(params.data); }
  async playAction(params) { this.told('play', params); return { statusCode: 200, currentStep: 1 }; }
  async updateAction(params) { this.told('update', params); this.paint(params.data); }
  async stopAction(params) { this.told('stop', params); }
  async customAction() {}
  async dispose() { this.told('dispose', {}); }
}
`;
const manifest = (more = {}) => ({ $schema: 'https://ograf.ebu.io/v1/specification/json-schemas/graphics/schema.json', id: 'synthetic-matchup', version: '1.0.0', name: 'Matchup', main: 'graphic.mjs',
  supportsRealTime: true, supportsNonRealTime: false, stepCount: 1, customActions: [], v_piraiders: { package: 1, preview: 'preview.png', checksums: 'checksums.json', needs: ['schools', 'game'] },
  schema: { type: 'object', properties: properties() }, ...more });
// o: {manifest, files, sums (changes checksums.json), entries (changes the zip's entries), deflate}
function pack(o = {}) {
  const files = { 'matchup.ograf.json': JSON.stringify(o.manifest || manifest(), null, 2), 'graphic.mjs': SCRIPT, 'preview.png': PNG, 'art/mark.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>', ...o.files };
  let sums = { files: Object.keys(files).map(name => ({ path: name, bytes: Buffer.byteLength(files[name]), sha256: sha(Buffer.from(files[name])) })) };
  if (o.sums) sums = o.sums(sums) || sums;
  let entries = [...Object.entries(files), ['checksums.json', JSON.stringify(sums)]].map(([name, data]) => ({ name: 'matchup/' + name, data, deflate: !!o.deflate }));
  if (o.entries) entries = o.entries(entries) || entries;
  return zip(entries);
}
const withFields = more => manifest({ schema: { type: 'object', properties: { ...properties(), ...more } } });
const fixture = name => fs.readFileSync(path.join(DIR, name));
const fixtureLineup = name => JSON.parse(fixture(name + '.lineup.json'));
// The right fingerprints and generation for a lineup after a change, so only the change is wrong.
function seal(doc) {
  const shas = new Map(doc.packages.map(p => [p.packageKey, p.sha256]));
  doc.playbackFingerprint = sha(canonicalExchangeJSON({ state: doc.lineupState, items: doc.items.map(x => [x.itemKey, x.output, x.packageKey ? shas.get(x.packageKey) ?? null : null, x.problem ? x.problem.code : null, x.fields, x.typed]) }));
  const { generation, generationSequence, generatedAt, playbackFingerprint, metadataFingerprint, ...metadata } = doc;
  doc.metadataFingerprint = sha(canonicalExchangeJSON(metadata));
  doc.generation = 'e' + doc.epoch + '-g' + String(doc.generationSequence).padStart(10, '0') + '-' + doc.metadataFingerprint.slice(0, 12);
  return doc;
}
// The Scheduler's side: writes graphics/ under an exchange root the way GRAPHICS_1.md says. `lineups` are sealed docs.
function publish(root, { lineups, sequence = 1, systems, packages = [] }) {
  const write = (relative, data) => { const file = path.join(root, ...relative.split('/')); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return sha(Buffer.from(data)); };
  for (const bytes of packages) write('graphics/packages/' + sha(bytes) + '.ograf.zip', bytes);
  const events = new Map();
  for (const doc of lineups) {
    const { feedId, epoch, lineupId, lineupTuple, generation, generationSequence, lineupState, playbackFingerprint, metadataFingerprint } = doc, base = 'graphics/lineups/' + lineupId;
    const lineupPath = base + '/generations/' + generation + '/lineup.json', lineupSha256 = write(lineupPath, JSON.stringify(doc));
    const pinned = { generation, generationSequence, lineupState, lineupPath, lineupSha256, playbackFingerprint, metadataFingerprint };
    write(base + '/current.json', JSON.stringify({ contractVersion: 'piraiders-graphics-current/1', feedId, epoch, lineupId, lineupTuple, ...pinned }));
    if (!events.has(doc.event.eventKey)) events.set(doc.event.eventKey, { ...doc.event, lineups: [] });
    events.get(doc.event.eventKey).lineups.push({ lineupId, systemKey: lineupTuple[2], ...pinned, itemCount: doc.items.length });
  }
  const first = lineups[0] || fixtureLineup('valid');
  write('graphics/catalog.json', JSON.stringify({ contractVersion: 'piraiders-graphics-catalog/1', feedId: first.feedId, epoch: first.epoch, graphicsCatalogSequence: sequence, generatedAt: '2026-10-09T15:00:00Z', schoolYear: first.schoolYear, systems, events: [...events.values()] }));
}
// The made-up lineup with these packages: [{bytes, graphic: {id, version, name, needs}, fields, typed, output, key}].
function lineupOf(items, { sequence = 1, edit = doc => doc } = {}) {
  const doc = fixtureLineup('valid'), model = doc.items[0], file = doc.packages[0], keys = new Map();
  for (const item of items) if (!keys.has(sha(item.bytes))) keys.set(sha(item.bytes), 'p' + (keys.size + 1));
  doc.packages = [...keys].map(([digest, packageKey]) => ({ ...file, packageKey, sha256: digest, byteLength: items.find(item => sha(item.bytes) === digest).bytes.length, deliveryPath: 'graphics/packages/' + digest + '.ograf.zip' }));
  doc.items = items.map((item, index) => ({ ...model, position: index + 1, itemKey: item.key || 'G-' + (index + 1), output: item.output ?? 1, packageKey: keys.get(sha(item.bytes)), graphicId: item.id || 'synthetic-matchup', graphicVersion: item.version || '1.0.0', displayName: item.name || 'Matchup', needs: item.needs || model.needs, fields: item.fields || model.fields, typed: item.typed || {} }));
  doc.generationSequence = sequence;
  return seal(edit(doc) || doc);
}
const DIR2 = path.join(__dirname, 'graphics-2'), fixture2 = name => fs.readFileSync(path.join(DIR2, name)), fixtureLineup2 = name => JSON.parse(fixture2(name + '.lineup.json'));
module.exports = { DIR2, fixture2, fixtureLineup2, publish, lineupOf, DIR, PNG, sha, zip, pack, manifest, withFields, text, fixture, fixtureLineup, seal };
