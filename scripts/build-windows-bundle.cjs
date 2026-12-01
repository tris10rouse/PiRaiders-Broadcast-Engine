#!/usr/bin/env node
'use strict';
// Q-018: the pinned CasparCG, Mesa and NDI runtime are downloaded, checked and
// staged first (scripts/bundle-runtime.cjs); the ZIP build refuses to run
// without that stage.
const { buildWindowsBundle } = require('./lib/windows-bundle.cjs');
if (require.main === module) {
  (async () => {
    const { main: stageRuntime } = require('./bundle-runtime.cjs');
    const runtimeStage = await stageRuntime();
    buildWindowsBundle({ runtimeStage });
  })().catch(error => {
    console.error('Windows development bundle failed: ' + bundleFailureLine(error)); process.exitCode = 1;
  });
}
// The error's message as before, plus (Q-047) the runtime stage's named
// detail when it has one (which download failed and how; fixed words only).
function bundleFailureLine(error) {
  const { failureDetail } = require('./bundle-runtime.cjs');
  return String(error?.message) + failureDetail(error);
}
module.exports = { buildWindowsBundle, bundleFailureLine };
