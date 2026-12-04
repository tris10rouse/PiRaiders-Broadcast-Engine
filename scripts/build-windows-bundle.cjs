#!/usr/bin/env node
'use strict';
// Q-018: the pinned CasparCG, Mesa and NDI runtime are downloaded, checked and
// staged first (scripts/bundle-runtime.cjs); the ZIP build refuses to run
// without that stage.
//
// Q-114: one build option, used only by the publishing job:
//   npm run package:windows -- --without-vc-redist
// leaves Microsoft's VC++ runtime installer (runtime/vcredist/) out of the
// build, its manifest and its notices (owner's mark on Q-105, Dec 4, 2026: a
// public release does not pass it on). With no option the build is the
// development build CI makes, installer included. Anything else is refused.
const { buildWindowsBundle } = require('./lib/windows-bundle.cjs');
const WITHOUT_VC_REDIST = '--without-vc-redist';
function buildOptions(argv) {
  if (!Array.isArray(argv) || argv.length > 1 || (argv.length === 1 && argv[0] !== WITHOUT_VC_REDIST)) throw Error('BUILD_USAGE');
  return Object.freeze({ withVcRedist: argv.length === 0 });
}
if (require.main === module) {
  (async () => {
    const { withVcRedist } = buildOptions(process.argv.slice(2));
    const { main: stageRuntime } = require('./bundle-runtime.cjs');
    const runtimeStage = await stageRuntime({ withVcRedist });
    buildWindowsBundle({ runtimeStage, withVcRedist });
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
module.exports = { WITHOUT_VC_REDIST, buildOptions, buildWindowsBundle, bundleFailureLine };
