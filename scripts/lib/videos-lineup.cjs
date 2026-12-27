'use strict';
// The Scheduler's list of videos (videos/catalog.json, VIDEOS_1.md section 3): its shape, the rules between its members, and
// what one playback system plays. No reads of the exchange. ADR: docs/adr/videos.md
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { rewriteDefaultContains } = require('./exchange-schema-rewrite.cjs');
const { loadSchemas } = require('./exchange-schema-gate.cjs');

const FILE = 'videos-catalog.schema.json', DIR = path.join(__dirname, 'videos-schemas');
const TOTAL_BYTES = 53687091200;
function fault(code) { return Object.assign(Error(code), { code }); }

function createVideosGate({ dir = DIR } = {}) {
  const provenance = JSON.parse(fs.readFileSync(path.join(dir, 'provenance.json'), 'utf8')), bytes = fs.readFileSync(path.join(dir, FILE));
  if (provenance.schemas.find(item => item.file === FILE)?.sha256 !== crypto.createHash('sha256').update(bytes).digest('hex')) throw fault('VIDEOS_SCHEMA_MISMATCH');
  const Ajv2020 = require('ajv/dist/2020'), addFormats = require('ajv-formats');
  const ajv = new Ajv2020({ strictSchema: true, strictTypes: false, strictTuples: false, allErrors: false, ownProperties: true });
  ajv.addKeyword({ keyword: 'x-contract', schemaType: 'string', valid: true });
  addFormats(ajv, { mode: 'full', formats: ['date-time'] });
  ajv.addSchema(rewriteDefaultContains(loadSchemas().selection).schema);
  const valid = ajv.compile(rewriteDefaultContains(JSON.parse(bytes)).schema);
  return Object.freeze({ check(value) { if (!valid(value)) throw fault('VIDEOS_FILE_INVALID'); return checkVideos(value); } });
}
// The rules between members of a list that already has the right shape.
function checkVideos(doc) {
  const wrong = () => { throw fault('VIDEOS_FILE_INVALID'); };
  const once = values => { if (new Set(values).size !== values.length) wrong(); };
  const systems = new Set(doc.systems.map(system => system.systemKey)), files = new Set(doc.files.map(file => file.fileKey)), named = new Set();
  once(doc.systems.map(system => system.systemKey)); once(doc.files.map(file => file.fileKey)); once(doc.files.map(file => file.sha256)); once(doc.events.map(event => event.eventKey));
  once(doc.events.flatMap(event => event.videos.map(video => video.videoId)));
  if (doc.files.some(file => file.deliveryPath !== 'videos/files/' + file.sha256 + '.' + file.type) || doc.files.reduce((sum, file) => sum + file.byteLength, 0) > TOTAL_BYTES) wrong();
  for (const event of doc.events) for (const [index, video] of event.videos.entries()) {
    if (video.position !== index + 1 || !systems.has(video.systemKey) || (video.fileKey !== null && !files.has(video.fileKey))) wrong();
    if (video.fileKey !== null) named.add(video.fileKey);
  }
  if (named.size !== files.size) wrong();
  return doc;
}
/** The videos of the playback systems this PC serves, by event. Their files are written out, so one game stands on its own. */
function videosFor(doc, installationId) {
  const mine = new Set(doc.systems.filter(system => installationId && system.installationIds.includes(installationId)).map(system => system.systemKey));
  const files = new Map(doc.files.map(file => [file.fileKey, file])), games = {};
  for (const event of doc.events) {
    const videos = event.videos.filter(video => mine.has(video.systemKey)).map(({ videoId, displayLabel, output, atEnd, sound, fileKey, problem }) => {
      const file = files.get(fileKey);
      return { videoId, name: displayLabel, output, atEnd, sound, file: file ? { sha256: file.sha256, type: file.type, byteLength: file.byteLength } : null, problem: problem && problem.code + '/' + problem.detail };
    });
    if (videos.length) games[event.eventKey] = { year: doc.schoolYear, videos };
  }
  return games;
}
module.exports = { createVideosGate, checkVideos, videosFor };
