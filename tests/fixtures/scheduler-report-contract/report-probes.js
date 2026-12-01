// Draft 0.4.1 probes for piraiders-engine-report/1 (section 8): valid baselines, then cases the schema must refuse, then cases the schema
// accepts that the rules R1-R12 refuse (noted). Build-time only. Same use as probes.js: node report-probes.js [path-to-node_modules]
'use strict';
const path = require('path'), nm = process.argv[2] || '';
const Ajv = require(path.join(nm, 'ajv/dist/2020')), fmt = require(path.join(nm, 'ajv-formats'));
const a = new Ajv({ strict: false, allErrors: true }); fmt(a);
const B = 'https://schemas.piraiders.invalid/exchange/', D = __dirname + '/';
['selection', 'report'].forEach(f => a.addSchema(require(D + f + '.schema.json')));
const V = a.getSchema(B + 'report.schema.json');
const C = o => JSON.parse(JSON.stringify(o)), h = c => c.repeat(64);
const GEN = 'e1-g0000000017-' + 'c'.repeat(12), SEL = 'sel_' + 'b'.repeat(32);
const subject = { selectionId: SEL, generation: GEN, generationSequence: 17, manifestSha256: h('1'), playbackFingerprint: h('e') };
const base = { contractVersion: 'piraiders-engine-report/1', messageId: '9b2f6c1e-3d4a-4f5b-8c6d-7e8f9a0b1c2d', installationId: '0f1e2d3c-4b5a-4968-a7b6-c5d4e3f2a1b0',
  reportEpoch: 1, reportSequence: 42, observedAt: '2026-11-20T18:52:10.120-06:00', engineVersion: '0.9.0', feedId: '123e4567-e89b-42d3-a456-426614174000', epoch: 1 };
const prepared = Object.assign(C(base), { kind: 'prepared', subject: C(subject) });
const failed = Object.assign(C(base), { kind: 'preparation_failed', subject: C(subject), failure: { code: 'ASSET_MISSING', detail: h('a'), willRetry: false } });
const update = Object.assign(C(base), { kind: 'update_available', subject: C(subject),
  available: Object.assign(C(subject), { generation: 'e1-g0000000018-' + 'd'.repeat(12), generationSequence: 18, manifestSha256: h('2'), playbackFingerprint: h('9') }) });
const beat = Object.assign(C(base), { kind: 'heartbeat', engine: { catalogSequence: 5, rebindRequired: false, waitingCount: 0 } });
const cases = [];
const add = (name, doc, expectValid, note) => cases.push({ name, doc, expectValid, note });
add('baseline: prepared', prepared, true);
add('baseline: preparation_failed (an asset never arrived)', failed, true);
add('baseline: update_available', update, true);
add('baseline: heartbeat', beat, true);
add('baseline: heartbeat before the first catalog', Object.assign(C(beat), { engine: { catalogSequence: null, rebindRequired: true, waitingCount: 3 } }), true);
add('baseline: mode B, signed', Object.assign(C(prepared), { auth: { alg: 'HMAC-SHA256', keyId: 'k1', mac: h('7') } }), true);
let x;
x = C(prepared); x.contractVersion = 'piraiders-engine-report/2'; add('unknown version', x, false, 'R1: set aside as UNKNOWN_VERSION, never applied');
x = C(prepared); delete x.subject; add('prepared without a subject', x, false);
x = C(prepared); x.failure = { code: 'TIMEOUT', detail: null, willRetry: true }; add('prepared carrying a failure', x, false);
x = C(failed); delete x.failure; add('preparation_failed without a failure', x, false);
x = C(failed); x.failure = { code: 'ON_FIRE', detail: null, willRetry: false }; add('a code outside the closed list', x, false);
x = C(failed); x.failure = { code: 'VALIDATION_FAILED', detail: 'V21', willRetry: false }; add('VALIDATION_FAILED naming a rule that does not exist', x, false);
x = C(failed); x.failure = { code: 'VALIDATION_FAILED', detail: 'V12', willRetry: false }; add('VALIDATION_FAILED V12', x, true);
x = C(failed); x.failure = { code: 'ASSET_MISMATCH', detail: 'Senior Night slide 01.png', willRetry: false }; add('asset failure naming a file instead of a sha256', x, false, 'names never travel back; the app shows the picture from its own ledger');
x = C(failed); x.failure = { code: 'TIMEOUT', detail: 'took ages', willRetry: true }; add('free text in a detail that must be null', x, false);
x = C(failed); x.failure = { code: 'LIMIT_EXCEEDED', detail: 'pixels', willRetry: false }; add('LIMIT_EXCEEDED pixels', x, true);
x = C(update); delete x.available; add('update_available without the newer generation', x, false);
x = C(beat); x.subject = C(subject); add('heartbeat about a selection', x, false);
x = C(prepared); x.observedAt = '2026-11-20 18:52:10'; add('observedAt without an offset', x, false);
x = C(prepared); x.reportSequence = 0; add('reportSequence 0', x, false);
x = C(prepared); x.reportSequence = 10000000000; add('reportSequence over 9,999,999,999', x, false);
x = C(prepared); x.note = 'Coach Smith said hi'; add('an extra field (free text)', x, false, 'nothing but the listed fields, so no name or note can ride along');
x = C(prepared); x.subject.selectionId = '../../x'; add('a selectionId that is a path', x, false);
x = C(prepared); x.auth = { alg: 'HMAC-SHA1', keyId: 'k1', mac: h('7') }; add('another MAC algorithm', x, false);
x = C(prepared); x.subject.generationSequence = 99; add('a descriptor whose sequence disagrees with its generation', x, true, 'schema-valid; R5 refuses it (NOT_PUBLISHED): every field must equal a generation this feed published');
x = C(prepared); x.feedId = '223e4567-e89b-42d3-a456-426614174000'; add('another feed', x, true, 'schema-valid; R4 sets it aside as FEED_MISMATCH');
// 0.4.1: the Engine's amendments (its REPORT_CONTRACT_REVIEW_FOR_SCHEDULER.md, Nov 30)
x = C(failed); x.failure = { code: 'VALIDATION_FAILED', detail: null, willRetry: false }; add('VALIDATION_FAILED with no single V rule (E2)', x, true, 'the schema, integrity and problem-state gates do not always name one V rule; the Engine never guesses');
x = C(failed); x.failure = { code: 'VALIDATION_FAILED', detail: 'SELECTION_REFERENCES_INVALID', willRetry: false }; add('VALIDATION_FAILED naming the gate instead of a V rule (E2)', x, false, 'the Engine maps its own codes onto the closed list; its codes never travel');
x = C(beat); x.feedId = '223e4567-e89b-42d3-a456-426614174000'; x.engine.rebindRequired = true; add('a heartbeat on an old feed (E1)', x, true, 'schema-valid; R4 records and shows it ("rebind it on the PC"), never sets it aside');
x = C(prepared); x.installationId = x.installationId.toUpperCase(); add('an installationId in capitals (E7)', x, false, 'the Engine takes it from the leaf folder name and writes nothing unless that is a lowercase UUID v4');
let bad = 0;
cases.forEach(c => { const ok = V(c.doc), pass = ok === c.expectValid; if (!pass) bad++;
  console.log((pass ? 'PASS ' : 'FAIL ') + c.name + ' -> schema ' + (ok ? 'accepts' : 'rejects') + (c.note ? '  (' + c.note + ')' : '') + (!pass && !ok ? '  ' + JSON.stringify(V.errors).slice(0, 300) : '')); });
console.log(bad ? bad + ' unexpected' : 'all as expected'); process.exit(bad ? 1 : 0);
