#!/usr/bin/env node
'use strict';
// Q-103: cut the Windows build into parts with a manifest, or join them back.
//   node scripts/release-parts.cjs split <build.zip> <new out folder> --version <v> --commit <sha>
//   node scripts/release-parts.cjs join <release-manifest.json> <new out file>
// Q-104: the small update pack, made beside a split release or applied to the old build's folder.
//   node scripts/release-parts.cjs pack <previous release-manifest.json> <previous BUILD-MANIFEST.json> <this build's folder> <this release's folder>
//   node scripts/release-parts.cjs apply <pack.zip> <old build folder> <new out folder>
// Prints one line of fixed codes and counts; never a path.
const { splitBuild, joinParts } = require('./lib/release-parts.cjs');
const { makePack, applyPack } = require('./lib/release-pack.cjs');

function option(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}
function main(args) {
  const [command, first, second, third, fourth] = args;
  if (command === 'split' && first && second) {
    const m = splitBuild(first, second, { version: option(args, '--version'), commit: option(args, '--commit') });
    return 'RELEASE_SPLIT parts=' + m.parts.length + ' bytes=' + m.build.bytes + ' sha256=' + m.build.sha256;
  }
  if (command === 'join' && first && second) {
    const result = joinParts(first, second);
    return 'RELEASE_JOINED bytes=' + result.bytes + ' sha256=' + result.sha256;
  }
  if (command === 'pack' && args.length === 5) {
    const result = makePack(first, second, third, fourth);
    if (!result.pack) return 'RELEASE_PACK_NONE reason=' + result.reason;
    return 'RELEASE_PACK files=' + result.files + ' removed=' + result.removed + ' bytes=' + result.pack.bytes + ' sha256=' + result.pack.sha256;
  }
  if (command === 'apply' && args.length === 4) {
    const result = applyPack(first, second, third);
    return 'RELEASE_PACK_APPLIED files=' + result.files + ' changed=' + result.changed + ' removed=' + result.removed +
      ' manifestSha256=' + result.manifestSha256;
  }
  throw Object.assign(Error('RELEASE_USAGE'), { code: 'RELEASE_USAGE' });
}
try {
  process.stdout.write(main(process.argv.slice(2)) + '\n');
} catch (error) {
  process.stdout.write((/^RELEASE_[A-Z_]+$/.test(error.code || '') ? error.code : 'RELEASE_FAILED') + '\n');
  process.exitCode = 1;
}
