#!/usr/bin/env node
'use strict';
// Q-103: cut the Windows build into parts with a manifest, or join them back.
//   node scripts/release-parts.cjs split <build.zip> <new out folder> --version <v> --commit <sha>
//   node scripts/release-parts.cjs join <release-manifest.json> <new out file>
// Prints one line of fixed codes and counts; never a path.
const { splitBuild, joinParts } = require('./lib/release-parts.cjs');

function option(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}
function main(args) {
  const [command, first, second] = args;
  if (command === 'split' && first && second) {
    const m = splitBuild(first, second, { version: option(args, '--version'), commit: option(args, '--commit') });
    return 'RELEASE_SPLIT parts=' + m.parts.length + ' bytes=' + m.build.bytes + ' sha256=' + m.build.sha256;
  }
  if (command === 'join' && first && second) {
    const result = joinParts(first, second);
    return 'RELEASE_JOINED bytes=' + result.bytes + ' sha256=' + result.sha256;
  }
  throw Object.assign(Error('RELEASE_USAGE'), { code: 'RELEASE_USAGE' });
}
try {
  process.stdout.write(main(process.argv.slice(2)) + '\n');
} catch (error) {
  process.stdout.write((/^RELEASE_[A-Z_]+$/.test(error.code || '') ? error.code : 'RELEASE_FAILED') + '\n');
  process.exitCode = 1;
}
