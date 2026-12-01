'use strict';
// Q-053: a reader of the report leaf, standing in for the Scheduler reading what Drive for
// desktop uploads while the Engine's copy is still running. Test-only, made-up keys only.
//
// classifySnapshot() is the reader's view of one read of one file (contract 8, R1, R2, R6):
// - `wait`: empty, not JSON, or not schema-valid. Inside R2's 10 minutes the Scheduler
//   waits on such a file and reads it again.
// - `not-authorized`: JSON and schema-valid but its mac fails. R6 refuses it at once, so a
//   partial copy must never look like this.
// - `whole`: JSON, schema-valid and signed with the paired key. The Scheduler applies it, so
//   it must be the file as the Engine finished writing it, byte for byte.
//
// Run as a program (`node report-leaf-reader.cjs <repo root> <reports folder> <secret hex>`)
// it polls the folder until its stdin ends, prints `ready` after its first pass and then one
// JSON line: per file the time first seen, the time first whole, the count of each answer,
// the SHA-256 of every whole read, and whether a `wait` came after a `whole`. No paths.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function loaders(root) {
  const report = require(path.join(root, 'scripts', 'lib', 'exchange-report.cjs'));
  const {parseExchangeJSON} = require(path.join(root, 'scripts', 'lib', 'exchange-json.cjs'));
  const {canonicalExchangeJSON} = require(path.join(root, 'scripts', 'lib', 'exchange-fingerprints.cjs'));
  return {report, parseExchangeJSON, canonicalExchangeJSON};
}

function createClassifier(root, secret) {
  const {report, parseExchangeJSON, canonicalExchangeJSON} = loaders(root);
  return function classifySnapshot(bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) return 'wait';
    let message;
    try { message = parseExchangeJSON(bytes); } catch { return 'wait'; }
    if (!report.validateReport(message)) return 'wait';
    const {auth, ...unsigned} = message;
    const mac = crypto.createHmac('sha256', secret).update(canonicalExchangeJSON(unsigned), 'utf8').digest('hex');
    return mac === auth.mac ? 'whole' : 'not-authorized';
  };
}

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function poll(root, reportsDir, secret) {
  const {report} = loaders(root);
  const classify = createClassifier(root, secret);
  const started = process.hrtime.bigint();
  const ms = () => Number((process.hrtime.bigint() - started) / 1000000n);
  const files = new Map();
  let passes = 0, foreign = 0, listFailures = 0, stopping = false;
  const seenForeign = new Set();
  function entry(name) {
    let value = files.get(name);
    if (!value) files.set(name, value = {firstSeenMs: ms(), firstWholeMs: null, wait: 0, whole: 0, notAuthorized: 0, busy: 0, vanished: 0, waitAfterWhole: false, wholeSha: []});
    return value;
  }
  function readOne(name, item) {
    let bytes;
    try { bytes = fs.readFileSync(path.join(reportsDir, name)); }
    catch (error) { if (error && error.code === 'ENOENT') item.vanished++; else item.busy++; return; }
    const state = classify(bytes);
    if (state === 'whole') {
      item.whole++;
      if (item.firstWholeMs === null) item.firstWholeMs = ms();
      const digest = sha(bytes);
      if (!item.wholeSha.includes(digest)) item.wholeSha.push(digest);
    } else if (state === 'wait') {
      item.wait++;
      if (item.firstWholeMs !== null) item.waitAfterWhole = true;
    } else item.notAuthorized++;
  }
  // One pass: every name in the folder; a file already read whole is read again only on the
  // last pass, so the loop stays tight around files still being copied.
  function pass(all) {
    passes++;
    let names;
    try { names = fs.readdirSync(reportsDir); } catch { listFailures++; return; }
    for (const name of names) {
      if (report.parseReportFileName(name) === null) { if (!seenForeign.has(name)) { seenForeign.add(name); foreign++; } continue; }
      const item = entry(name);
      if (all || item.firstWholeMs === null) readOne(name, item);
    }
  }
  pass(false);
  process.stdout.write('ready\n');
  process.stdin.on('end', () => { stopping = true; });
  process.stdin.resume();
  (function loop() {
    if (stopping) {
      pass(true);
      process.stdout.write(JSON.stringify({passes, foreign, listFailures, files: Object.fromEntries(files)}) + '\n');
      return;
    }
    pass(false);
    setImmediate(loop);
  })();
}

module.exports = {createClassifier};
if (require.main === module) {
  const [root, reportsDir, secretHex] = process.argv.slice(2);
  poll(root, reportsDir, Buffer.from(secretHex, 'hex'));
}
