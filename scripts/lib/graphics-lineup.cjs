'use strict';
// The three JSON files under graphics/ (GRAPHICS_1.md sections 4 to 6, GRAPHICS_2.md): their shapes, the rules between their
// members, and what one item puts in its graphic's fields. No reads of the exchange. ADR: docs/adr/graphics.md
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { canonicalExchangeJSON } = require('./exchange-fingerprints.cjs');
const { rewriteDefaultContains } = require('./exchange-schema-rewrite.cjs');
const { loadSchemas } = require('./exchange-schema-gate.cjs');
const { STANDINGS } = require('./graphics-package.cjs');
const { LOGO_ADDRESS } = require('./school-logos.cjs');

const BASE = 'https://schemas.piraiders.invalid/exchange/graphics-', DIR = path.join(__dirname, 'graphics-schemas');
const KINDS = Object.freeze(['lineup', 'current', 'catalog', 'lineup-2']);
const LINEUP_2 = 'piraiders-graphics-lineup/2';
const TOTAL_BYTES = 536870912;
const TEXT_LIMIT = 500;
const COLOUR = /^(home|away)Color2?$/, LOGO = /^(home|away)Logo$/, LOGO_CODE = /^[A-Z0-9]{1,12}$/, DEVICE = /^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/;

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const same = (a, b) => canonicalExchangeJSON(a) === canonicalExchangeJSON(b);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
function fault(code) { return Object.assign(Error(code), { code }); }

function createGraphicsGate({ dir = DIR } = {}) {
  const provenance = JSON.parse(fs.readFileSync(path.join(dir, 'provenance.json'), 'utf8'));
  const Ajv2020 = require('ajv/dist/2020'), addFormats = require('ajv-formats');
  const ajv = new Ajv2020({ strictSchema: true, strictTypes: false, strictTuples: false, allErrors: false, ownProperties: true });
  ajv.addKeyword({ keyword: 'x-contract', schemaType: 'string', valid: true });
  addFormats(ajv, { mode: 'full', formats: ['date-time'] });
  ajv.addSchema(rewriteDefaultContains(loadSchemas().selection).schema);
  for (const kind of KINDS) {
    const file = 'graphics-' + kind + '.schema.json', bytes = fs.readFileSync(path.join(dir, file));
    if (provenance.schemas.find(item => item.file === file)?.sha256 !== sha256(bytes)) throw fault('GRAPHICS_SCHEMA_MISMATCH');
    ajv.addSchema(rewriteDefaultContains(JSON.parse(bytes)).schema);
  }
  const validators = Object.fromEntries(KINDS.map(kind => [kind, ajv.getSchema(BASE + kind + '.schema.json')]));
  return Object.freeze({ check(kind, value) { if (!validators[kind === 'lineup' && value?.contractVersion === LINEUP_2 ? 'lineup-2' : kind](value)) throw fault('GRAPHICS_FILE_INVALID'); return value; } });
}

function lineupId(tuple) { return 'gfx_' + sha256(JSON.stringify([...tuple])).slice(0, 32); }
function lineupPath(id, generation) { return 'graphics/lineups/' + id + '/generations/' + generation + '/lineup.json'; }

function fingerprints(doc) {
  const packages = new Map(doc.packages.map(item => [item.packageKey, item.sha256]));
  const items = doc.items.map(item => [item.itemKey, item.output, item.packageKey === null ? null : packages.get(item.packageKey), item.problem === null ? null : item.problem.code, item.fields, item.typed]);
  const { generation, generationSequence, generatedAt, playbackFingerprint, metadataFingerprint, ...metadata } = doc;
  return { playbackFingerprint: sha256(canonicalExchangeJSON({ state: doc.lineupState, items })), metadataFingerprint: sha256(canonicalExchangeJSON(metadata)) };
}

// The rules between members of one lineup.json that already has the right shape.
function checkLineup(doc) {
  const wrong = () => { throw fault('GRAPHICS_LINEUP_INVALID'); };
  const { lineupTuple: tuple, items, packages } = doc;
  if (tuple[0] !== doc.schoolYear || tuple[1] !== doc.event.eventKey || tuple[2] !== doc.system.systemKey || doc.lineupId !== lineupId(tuple)) wrong();
  if (items.some((item, index) => item.position !== index + 1) || new Set(items.map(item => item.itemKey)).size !== items.length) wrong();
  const good = items.filter(item => item.problem === null), byKey = new Map(packages.map(item => [item.packageKey, item]));
  if (new Set(good.map(item => item.graphicId)).size !== good.length) wrong();
  if (byKey.size !== packages.length || packages.some(item => item.deliveryPath !== 'graphics/packages/' + item.sha256 + '.ograf.zip')) wrong();
  if (good.some(item => !byKey.has(item.packageKey)) || new Set(good.map(item => item.packageKey)).size !== packages.length) wrong();
  if ([...new Map(packages.map(item => [item.sha256, item.byteLength])).values()].reduce((sum, bytes) => sum + bytes, 0) > TOTAL_BYTES) wrong();
  const now = fingerprints(doc);
  if (now.playbackFingerprint !== doc.playbackFingerprint || now.metadataFingerprint !== doc.metadataFingerprint) wrong();
  if (doc.generation !== 'e' + doc.epoch + '-g' + String(doc.generationSequence).padStart(10, '0') + '-' + doc.metadataFingerprint.slice(0, 12)) wrong();
  return doc;
}

const PINNED = ['generation', 'generationSequence', 'lineupPath', 'lineupSha256', 'lineupState', 'playbackFingerprint', 'metadataFingerprint'];
// current.json for one catalog entry: the same generation, or a newer one than the catalog knew (R-176 V9).
function checkCurrent(current, entry, binding) {
  if (current.feedId !== binding.feedId || current.epoch !== binding.epoch || current.lineupId !== entry.lineupId || current.lineupId !== lineupId(current.lineupTuple) || current.lineupTuple[2] !== entry.systemKey ||
    current.lineupPath !== lineupPath(current.lineupId, current.generation) || current.generationSequence < entry.generationSequence ||
    (current.generationSequence === entry.generationSequence && PINNED.some(key => current[key] !== entry[key]))) throw fault('GRAPHICS_POINTER_INVALID');
  return current;
}
// The lineup a pointer names. `digest` is the SHA-256 of the bytes as they arrived.
function checkPinned(doc, digest, current) {
  if (digest !== current.lineupSha256 || !['feedId', 'epoch', 'lineupId', 'generation', 'generationSequence', 'lineupState', 'playbackFingerprint', 'metadataFingerprint'].every(key => doc[key] === current[key]) ||
    !same(doc.lineupTuple, current.lineupTuple)) throw fault('GRAPHICS_POINTER_INVALID');
  return checkLineup(doc);
}

// What only the package can show about one item: null, or the contract's word for why it is not Ready.
function itemProblem(item, graphic) {
  if (item.graphicId !== graphic.id || item.graphicVersion !== graphic.version || !same([...item.needs].sort(), [...graphic.needs].sort())) return 'not_a_package';
  const fields = new Map(graphic.fields.map(field => [field.name, field]));
  // The three standings names may be sent to a package that has only some of them (GRAPHICS_2.md section 2).
  if (Object.keys(item.fields).some(name => fields.get(name)?.role !== 'fact' && !STANDINGS.includes(name))) return 'unsupported_field';
  for (const [name, value] of Object.entries(item.typed)) {
    const field = fields.get(name);
    if (field?.role !== 'typed' || (field.kind === 'dropdown' && !field.choices.some(choice => choice.value === value)) || (field.kind !== 'textarea' && /[\r\n]/.test(value))) return 'unsupported_field';
  }
  return null;
}

// The value a field has before anyone types at this PC. A sample is never shown as a fact, a person or a standing.
function sentValue(field, item) {
  if (field.role === 'person') return '';
  if (field.role === 'standings') return field.type === 'string' && own(item.fields, field.name) ? item.fields[field.name] : '';
  if (field.role === 'logos') return LOGO_ADDRESS;
  if (own(item.fields, field.name)) return item.fields[field.name];
  if (own(item.typed, field.name)) return item.typed[field.name];
  if (field.role === 'fact' && !COLOUR.test(field.name)) return '';
  return field.default;
}
const editable = field => !['fixed', 'logos'].includes(field.role);

// Everything the graphic is told: its fields as the Scheduler sent them, with what was typed here on top.
function graphicData(graphic, item, typedHere = {}) {
  const data = {};
  for (const field of graphic.fields) {
    const value = editable(field) && own(typedHere, field.name) ? typedHere[field.name] : sentValue(field, item);
    if (value !== undefined) data[field.name] = value;
  }
  return data;
}

// On a version 2 lineup a graphic that asks for the standings needs a table, sent or typed here: an empty one never airs (GRAPHICS_2.md section 3).
function needsTable(doc, item, graphic) { return doc.contractVersion === LINEUP_2 && item.needs.includes('standings') && graphic.fields.some(field => field.name === 'standings' && field.role === 'standings'); }
// The schools a graphic draws: the game's two, and those in its table.
function logosOf(data) {
  const table = String(data.standings ?? '').split('\n').map(line => line.split('|')[1]).filter(code => LOGO_CODE.test(code) && !DEVICE.test(code));
  return [data.homeLogo, data.awayLogo, ...table].filter(Boolean);
}

// What a test play shows: the package's own sample, else each field's name where its words go.
function sampleData(graphic) {
  return Object.fromEntries(graphic.fields.map(field => [field.name, field.default !== undefined && field.default !== '' || field.type !== 'string' || !editable(field) || COLOUR.test(field.name) || LOGO.test(field.name) ? field.default ?? '' : field.kind === 'dropdown' ? field.choices[0]?.value ?? '' : field.label]));
}

// The fields the page opens for one item, in the package's own order.
function openFields(graphic, item, typedHere = {}) {
  return graphic.fields.filter(editable).map(field => {
    const sent = String(sentValue(field, item) ?? '');
    return Object.freeze({ name: field.name, label: field.label, kind: COLOUR.test(field.name) ? 'color' : field.kind === 'textarea' || field.kind === 'dropdown' ? field.kind : 'textfield', sent,
      value: own(typedHere, field.name) ? typedHere[field.name] : sent, private: field.role === 'person', ...(field.choices ? { choices: field.choices } : {}) });
  });
}

// Is this what someone may type here? The contract's text rules (4.1 and 4.2), and blank is always allowed.
function typedHereOk(field, value) {
  if (!field || !editable(field) || typeof value !== 'string') return false;
  if (value === '') return true;
  if (COLOUR.test(field.name)) return /^#[0-9A-F]{6}$/i.test(value);
  if (LOGO.test(field.name)) return LOGO_CODE.test(value) && !DEVICE.test(value);
  if (field.kind === 'dropdown') return field.choices.some(choice => choice.value === value);
  if ([...value].length > TEXT_LIMIT || (field.kind !== 'textarea' && value.includes('\n')) || !value.isWellFormed()) return false;
  return !/[<>\\\u0000-\u0009\u000b-\u001f\u007f-\u009f]|\/\/|data:/i.test(value) && !/^\s*[/.]/.test(value) && !/\.(png|jpe?g|gif|webp|svg|avif|bmp)\s*$/i.test(value);
}

module.exports = { createGraphicsGate, checkLineup, checkCurrent, checkPinned, itemProblem, needsTable, logosOf, graphicData, sampleData, openFields, typedHereOk, lineupId, lineupPath, GRAPHICS_TEXT_LIMIT: TEXT_LIMIT };
