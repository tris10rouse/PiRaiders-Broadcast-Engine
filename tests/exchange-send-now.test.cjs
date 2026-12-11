'use strict';
// Q-131 (Q-111 part 1): the Send now marks file (docs/design/SEND_NOW.md). The schema is
// pinned beside the catalog's; the pure reader keeps only marks for a listed selection's
// own generation in the catalog of the same sequence, and a mark counts only inside its
// own game's window, pressed inside that window, before its `until`.
// Fixtures in tests/fixtures/send-now/ and tests/fixtures/event-catalog-2/ are made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createExchangeSchemaGate} = require('../scripts/lib/exchange-schema-gate.cjs');
const {readSendNow, markCounts, SEND_NOW_CODES: CODES, SEND_NOW_MAX_BYTES} = require('../scripts/lib/exchange-send-now.cjs');
const {catalogWindow} = require('../scripts/lib/game-day-acceptance.cjs');

const DIR = path.join(__dirname, 'fixtures', 'send-now');
const CATALOG_DIR = path.join(__dirname, 'fixtures', 'event-catalog-2');
const load = name => JSON.parse(fs.readFileSync(path.join(DIR, name), 'utf8'));
const bytesOf = name => fs.readFileSync(path.join(DIR, name));
const FEED = JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, 'feed.json'), 'utf8'));
const CATALOG = JSON.parse(fs.readFileSync(path.join(CATALOG_DIR, 'two-systems.json'), 'utf8'));
const read = (bytes, catalog = CATALOG) => readSendNow({bytes, feed: FEED, catalog});
const json = doc => Buffer.from(JSON.stringify(doc));
// The game's window as acceptance saves it: 18:00 to 22:30 (-05:00), warm-up from 17:45.
const WINDOWS = [catalogWindow(CATALOG.events[0].timing)];
const at = text => Date.parse(text);
const A = 'sel_a3a3803267cc83b42a9f1517ed6c053f', B = 'sel_e2d9def8acba132e58257bc90d5b2fa2', C = 'sel_3ea139332b3109b514428426f424d870';

test('the send-now schema is pinned beside the others and admits only its own shape', () => {
  const schemas = createExchangeSchemaGate();
  for (const name of ['press.json', 'undo.json', 'newer-generation.json', 'other-game.json', 'two-machines.json'])
    assert.equal(schemas.validate('send-now', load(name)).ok, true, name);
  assert.equal(schemas.validate('send-now', CATALOG).ok, false);
  assert.equal(schemas.snapshot().rewrittenContains, 3);
  const bad = [];
  let doc = load('press.json'); doc.contractVersion = 'piraiders-send-now/2'; bad.push(doc);
  doc = load('press.json'); doc.marks[0].note = 'free text'; bad.push(doc);
  doc = load('press.json'); doc.note = 'free text'; bad.push(doc);
  doc = load('press.json'); doc.marks[0].selectionId = 'sel_X'; bad.push(doc);
  doc = load('press.json'); doc.marks[0].sendNow = 'tonight'; bad.push(doc);
  doc = load('press.json'); doc.marks[0].eventKey = ''; bad.push(doc);
  doc = load('press.json'); delete doc.marks[0].until; bad.push(doc);
  doc = load('press.json'); doc.marks = Array.from({length: 501}, () => doc.marks[0]); bad.push(doc);
  for (const [n, value] of bad.entries()) {
    assert.equal(schemas.validate('send-now', value).ok, false, 'case ' + n);
    assert.equal(read(json(value)).code, CODES.schema, 'case ' + n);
  }
});

test('a press during the game is kept and counts in its game, from the warm-up to the end', () => {
  const result = read(bytesOf('press.json'));
  assert.equal(result.ok, true);
  assert.equal(result.code, CODES.read);
  assert.deepEqual(result.ignored, []);
  assert.equal(result.marks.length, 1);
  const mark = result.marks[0];
  assert.deepEqual({...mark}, {eventKey: 'EV-9001', selectionId: A, generationSequence: 1,
    sendNowMs: at('2026-10-09T18:40:00-05:00'), untilMs: at('2026-10-09T22:30:00-05:00')});
  assert.equal(markCounts({mark, windows: WINDOWS, nowMs: at('2026-10-09T18:50:00-05:00')}), null);
  assert.equal(markCounts({mark, windows: WINDOWS, nowMs: at('2026-10-09T22:29:59-05:00')}), null);
  // A press in the warm-up counts from that press on.
  const warmUp = {...mark, sendNowMs: at('2026-10-09T17:50:00-05:00')};
  assert.equal(markCounts({mark: warmUp, windows: WINDOWS, nowMs: at('2026-10-09T17:55:00-05:00')}), null);
});

test('a press before the warm-up, or from an earlier game, never counts; outside the game nothing is held', () => {
  const mark = read(bytesOf('press.json')).marks[0];
  const before = {...mark, sendNowMs: at('2026-10-09T17:30:00-05:00')};
  assert.equal(markCounts({mark: before, windows: WINDOWS, nowMs: at('2026-10-09T18:50:00-05:00')}), CODES.otherGame);
  assert.equal(CODES.otherGame, 'SEND_NOW_PRESSED_OUTSIDE_GAME');
  assert.equal(markCounts({mark, windows: WINDOWS, nowMs: at('2026-10-09T17:40:00-05:00')}), CODES.notInGame);
  // At the game's end (or its until) the mark means nothing.
  assert.equal(markCounts({mark, windows: WINDOWS, nowMs: at('2026-10-09T22:30:00-05:00')}), CODES.expired);
  const shortUntil = {...mark, untilMs: at('2026-10-09T20:00:00-05:00')};
  assert.equal(markCounts({mark: shortUntil, windows: WINDOWS, nowMs: at('2026-10-09T20:00:00-05:00')}), CODES.expired);
  // A press stamped after this game's end (a later game's, or a wrong clock) never counts in this game, even before its until.
  const after = {...mark, sendNowMs: at('2026-10-09T22:45:00-05:00'), untilMs: at('2026-10-09T23:30:00-05:00')};
  assert.equal(markCounts({mark: after, windows: WINDOWS, nowMs: at('2026-10-09T19:00:00-05:00')}), CODES.otherGame);
  // other-game.json: a mark naming another game is not listed there; a mark carried from an earlier game is kept but never counts.
  const other = read(bytesOf('other-game.json'));
  assert.deepEqual(other.ignored.map(item => ({...item})), [{eventKey: 'EV-9002', selectionId: A, code: CODES.notListed}]);
  assert.equal(other.marks.length, 1);
  assert.equal(other.marks[0].selectionId, C);
  assert.equal(markCounts({mark: other.marks[0], windows: WINDOWS, nowMs: at('2026-10-09T18:50:00-05:00')}), CODES.otherGame);
});

test('a newer generation after a press is not covered; an undo leaves no mark', () => {
  const newer = read(bytesOf('newer-generation.json'));
  assert.equal(newer.ok, true);
  assert.deepEqual(newer.marks, []);
  assert.deepEqual(newer.ignored.map(item => ({...item})), [{eventKey: 'EV-9001', selectionId: B, code: CODES.generation}]);
  const undo = read(bytesOf('undo.json'));
  assert.equal(undo.ok, true);
  assert.deepEqual(undo.marks, []);
  assert.deepEqual(undo.ignored, []);
});

test('one file serves every machine: marks on two playback systems of one game are both read', () => {
  const result = read(bytesOf('two-machines.json'));
  assert.deepEqual(result.marks.map(mark => [mark.selectionId, CATALOG.events[0].selections.find(entry => entry.selectionId === mark.selectionId).targetBoardKey]),
    [[A, 'BD-9001'], [C, 'BD-9002']]);
  for (const mark of result.marks) assert.equal(markCounts({mark, windows: WINDOWS, nowMs: at('2026-10-09T19:00:00-05:00')}), null);
});

test('the whole file is ignored, never half read, when it is not for this catalog or is malformed', () => {
  const absent = read(null);
  assert.equal(absent.ok, true);
  assert.equal(absent.code, CODES.absent);
  assert.deepEqual(absent.marks, []);
  const cases = [];
  cases.push([Buffer.alloc(SEND_NOW_MAX_BYTES + 1, 0x20), CODES.tooLarge]);
  cases.push([Buffer.from('{"contractVersion":'), CODES.malformed]);
  cases.push([Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytesOf('press.json')]), CODES.malformed]);
  let doc = load('press.json'); doc.feedId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'; cases.push([json(doc), CODES.binding]);
  doc = load('press.json'); doc.epoch = 2; cases.push([json(doc), CODES.binding]);
  doc = load('press.json'); doc.catalogSequence = 8; cases.push([json(doc), CODES.sequence]);
  doc = load('two-machines.json'); doc.marks[1] = {...doc.marks[0], sendNow: '2026-10-09T19:00:00-05:00'}; cases.push([json(doc), CODES.duplicate]);
  cases.push(['{}', CODES.input]);
  for (const [n, [bytes, code]] of cases.entries()) {
    const result = read(bytes);
    assert.equal(result.ok, false, 'case ' + n);
    assert.equal(result.code, code, 'case ' + n);
    assert.deepEqual(result.marks, [], 'case ' + n);
  }
  assert.equal(readSendNow({bytes: bytesOf('press.json'), feed: FEED}).code, CODES.input);
  // A mark at the size limit's edge is still read.
  const padded = Buffer.concat([bytesOf('press.json'), Buffer.alloc(SEND_NOW_MAX_BYTES - bytesOf('press.json').length, 0x20)]);
  assert.equal(read(padded).marks.length, 1);
});

test('an event the receipt set aside lists nothing, so its marks are not listed', () => {
  const kept = {...CATALOG, events: CATALOG.events.filter(event => event.eventKey !== 'EV-9001')};
  const result = read(bytesOf('press.json'), kept);
  assert.deepEqual(result.marks, []);
  assert.deepEqual(result.ignored.map(item => item.code), [CODES.notListed]);
});

test('the reader is pure: no file system, no clock of its own', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'lib', 'exchange-send-now.cjs'), 'utf8');
  assert.doesNotMatch(source, /require\(['"](node:)?(fs|fs\/promises|path|child_process|net|http)['"]\)/);
  assert.doesNotMatch(source, /Date\.now|new Date\(\)/);
});
