#!/usr/bin/env node
'use strict';
// Q-115: the publishing workflow's (.github/workflows/publish-release.yml) own steps.
//   node scripts/release-upload.cjs scan <release folder> <build folder> --sha <sha> [--private-path <folder>]...
//   node scripts/release-upload.cjs publish <release folder> --sha <sha> --tag <tag> --state <file>
//   node scripts/release-upload.cjs readback <release folder> <new folder> --tag <tag> --state <file>
//   node scripts/release-upload.cjs previous <new folder> <new build file>
//   node scripts/release-upload.cjs prune [--keep 5]
//   node scripts/release-upload.cjs cleanup --state <file>
// The repository is GITHUB_REPOSITORY (or --repo); publish, prune and cleanup use GITHUB_TOKEN; previous
// and readback use no login. Prints one line of fixed codes, counts and tag names; never a path.
// Exit 0 done, 2 not published (another run holds the tag, master moved on, a newer build is live), 1 failed.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const privacy = require('./lib/release-privacy.cjs');
const upload = require('./lib/release-upload.cjs');

const ROOT = path.resolve(__dirname, '..');

function option(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}
function options(args, name) {
  const out = [];
  for (let at = args.indexOf(name); at >= 0; at = args.indexOf(name, at + 1)) out.push(args[at + 1]);
  return out;
}
function usage() { return Object.assign(Error('PUBLISH_USAGE'), { code: 'PUBLISH_USAGE' }); }
function gitTree(sha, root = ROOT) {
  if (!/^[0-9a-f]{40}$/.test(sha || '')) throw Object.assign(Error('RELEASE_PRIVACY_INPUT_INVALID'), { code: 'RELEASE_PRIVACY_INPUT_INVALID' });
  return execFileSync('git', ['ls-tree', '-r', '-z', '--full-tree', sha], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).toString();
}

async function main(args, trusted = {}) {
  const [command, first, second] = args;
  const repo = option(args, '--repo') || process.env.GITHUB_REPOSITORY;
  const tools = { request: trusted.request, download: trusted.download, sleep: trusted.sleep };
  for (const k of Object.keys(tools)) if (!tools[k]) delete tools[k];
  if (command === 'scan' && first && second && option(args, '--sha')) {
    const sha = option(args, '--sha');
    const tracked = privacy.parseTree((trusted.tree || gitTree)(sha));
    const c = privacy.scanRelease({ releaseDir: path.resolve(first), buildRoot: path.resolve(second), commit: sha, tracked,
      privatePaths: options(args, '--private-path').filter(Boolean) });
    return { line: 'RELEASE_PRIVACY_CLEAN files=' + c.files + ' tracked=' + c.tracked + ' thirdParty=' + c.thirdParty +
      ' compiled=' + c.compiled + ' searched=' + c.searched, exit: 0 };
  }
  if (command === 'publish' && first && option(args, '--sha') && option(args, '--tag') && option(args, '--state')) {
    return upload.publishRelease({ repo, releaseDir: path.resolve(first), sha: option(args, '--sha'), tag: option(args, '--tag'),
      stateFile: path.resolve(option(args, '--state')), ...tools });
  }
  if (command === 'readback' && first && second && option(args, '--tag') && option(args, '--state')) {
    return upload.readBack({ repo, releaseDir: path.resolve(first), outDir: path.resolve(second), tag: option(args, '--tag'),
      stateFile: path.resolve(option(args, '--state')), ...tools });
  }
  if (command === 'previous' && first && second) {
    return upload.fetchPrevious({ repo, outDir: path.resolve(first), buildFile: path.resolve(second), ...tools });
  }
  if (command === 'prune') {
    const keep = option(args, '--keep') === undefined ? undefined : Number(option(args, '--keep'));
    return upload.pruneReleases({ repo, ...(keep === undefined ? {} : { keep }), ...tools });
  }
  if (command === 'cleanup' && option(args, '--state')) {
    return upload.cleanup({ repo, stateFile: path.resolve(option(args, '--state')), ...tools });
  }
  throw usage();
}

if (require.main === module) {
  main(process.argv.slice(2)).then(({ line, exit }) => {
    process.stdout.write(line + '\n');
    process.exitCode = exit;
  }, error => {
    process.stdout.write((/^(PUBLISH|RELEASE)_[A-Z0-9_]+$/.test(error.code || '') ? error.code : 'PUBLISH_FAILED') + '\n');
    process.exitCode = 1;
  });
}

module.exports = { main, gitTree };
