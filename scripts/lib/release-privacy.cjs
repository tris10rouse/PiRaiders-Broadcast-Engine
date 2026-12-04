'use strict';
// Q-115 (part 3c of Q-105): the privacy scan on everything a release carries,
// run before anything is published (a hit publishes nothing). This repository
// is public, so a release may hold only what is already public:
//   - the release folder holds exactly release-manifest.json, the parts it
//     names and its pack, nothing else;
//   - every file of the build (read from the joined, extracted build) is either
//     a file tracked in this repository at the built commit, the same bytes
//     (line ends aside: a Windows checkout writes CRLF), or in a third-party
//     place (runtime/, app/node_modules/, licenses/, THIRD-PARTY-NOTICES.md),
//     or one of the two helpers compiled from tracked sources; any other file
//     is refused;
//   - every file that is not a tracked file is searched for the build
//     machine's own folders (the existing private-path scan of the proof jobs,
//     scripts/proof-evidence-privacy.cjs), when they are given;
//   - the pack carries only files of this build, byte for byte, and this
//     build's own BUILD-MANIFEST.json.
// Fixed codes only; never a path or a matched text.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const parts = require('./release-parts.cjs');
const { fixedPlace, readPack, BUILD_MANIFEST, PACK_JSON, FILES_PREFIX } = require('./release-pack.cjs');
const { TEMPLATES, verifyManifest } = require('./windows-bundle.cjs');
const { privateVariants, bytesName } = require('../proof-evidence-privacy.cjs');

// Built on the build machine from tracked sources (native/windows/*.cs, compiled without debug paths).
const COMPILED = new Set(['app/build/windows/PiRaiders.JobHost.exe', 'app/build/windows/PiRaiders.GraphicsCheck.exe']);
const TEMPLATE_SOURCE = new Map(TEMPLATES.map(([source, destination]) => [destination, source]));
const SHA = /^[0-9a-f]{40}$/;

function fail(code) { return Object.assign(Error(code), { code }); }
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
// Git's id of a blob with these bytes.
const blobId = bytes => crypto.createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
function sameAsTracked(bytes, id) {
  if (blobId(bytes) === id) return true;
  const lf = Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
  return lf.length !== bytes.length && blobId(lf) === id;
}

/** `git ls-tree -r -z <commit>` output → Map(path → blob id) of the regular files tracked at that commit. */
function parseTree(text) {
  const tracked = new Map();
  for (const record of String(text).split('\0').filter(Boolean)) {
    const m = /^(100644|100755) blob ([0-9a-f]{40})\t(.+)$/s.exec(record);
    if (m) tracked.set(m[3], m[2]);
  }
  return tracked;
}

/** The repository path a build file is copied from, or null. */
function trackedSource(relative) {
  if (TEMPLATE_SOURCE.has(relative)) return TEMPLATE_SOURCE.get(relative);
  return relative.startsWith('app/') ? relative.slice(4) : null;
}

/**
 * The scan → { files, tracked, thirdParty, compiled, searched }, or throws one fixed code.
 * releaseDir: the release folder (manifest, parts, pack); buildRoot: the build joined from those parts and
 * extracted; commit: the built commit; tracked: parseTree() of that commit; privatePaths: the build machine's own
 * folders (absolute), or none.
 */
function scanRelease({ releaseDir, buildRoot, commit, tracked, privatePaths = [] } = {}) {
  if (typeof commit !== 'string' || !SHA.test(commit) || !(tracked instanceof Map) || tracked.size === 0 || !Array.isArray(privatePaths)) {
    throw fail('RELEASE_PRIVACY_INPUT_INVALID');
  }
  const manifest = parts.readManifest(path.join(releaseDir, parts.MANIFEST_NAME));
  if (manifest.commit !== commit) throw fail('RELEASE_PRIVACY_COMMIT_MISMATCH');
  const expected = new Set([parts.MANIFEST_NAME, ...manifest.parts.map(p => p.name), ...(manifest.pack ? [manifest.pack.name] : [])]);
  const present = fs.readdirSync(releaseDir, { withFileTypes: true });
  if (present.length !== expected.size || present.some(entry => !entry.isFile() || !expected.has(entry.name))) throw fail('RELEASE_PRIVACY_EXTRA_FILE');

  let build;
  try { build = verifyManifest(buildRoot); } catch (error) { throw fail('RELEASE_PRIVACY_BUILD_INVALID'); }
  if (build.commitSHA !== commit) throw fail('RELEASE_PRIVACY_COMMIT_MISMATCH');
  const buildManifestBytes = fs.readFileSync(path.join(buildRoot, BUILD_MANIFEST));

  const variants = privatePaths.length ? privateVariants(privatePaths) : null;
  const search = (bytes, code) => { if (variants && bytesName(bytes, variants)) throw fail(code); };
  const counts = { files: build.files.length, tracked: 0, thirdParty: 0, compiled: 0, searched: 0 };
  for (const item of build.files) {
    const source = trackedSource(item.path);
    const bytes = fs.readFileSync(path.join(buildRoot, ...item.path.split('/')));
    if (source !== null && tracked.has(source) && sameAsTracked(bytes, tracked.get(source))) { counts.tracked++; continue; }
    if (fixedPlace(item.path)) counts.thirdParty++;
    else if (COMPILED.has(item.path)) counts.compiled++;
    else if (source !== null && tracked.has(source)) throw fail('RELEASE_PRIVACY_CHANGED_FILE');
    else throw fail('RELEASE_PRIVACY_UNEXPECTED_FILE');
    search(bytes, 'RELEASE_PRIVACY_PRIVATE_PATH');
    counts.searched++;
  }
  search(buildManifestBytes, 'RELEASE_PRIVACY_PRIVATE_PATH');
  search(fs.readFileSync(path.join(releaseDir, parts.MANIFEST_NAME)), 'RELEASE_PRIVACY_PRIVATE_PATH');

  if (manifest.pack) {
    let read;
    try { read = readPack(path.join(releaseDir, manifest.pack.name)); } catch (error) { throw fail('RELEASE_PRIVACY_PACK_MISMATCH'); }
    const { pack, manifestBytes, entries } = read;
    if (pack.version !== manifest.version || pack.commit !== commit || !manifestBytes.equals(buildManifestBytes)) throw fail('RELEASE_PRIVACY_PACK_MISMATCH');
    for (const item of pack.files) if (sha256(entries.get(FILES_PREFIX + item.path)()) !== item.sha256) throw fail('RELEASE_PRIVACY_PACK_MISMATCH');
    search(entries.get(PACK_JSON)(), 'RELEASE_PRIVACY_PRIVATE_PATH');
  }
  return counts;
}

module.exports = { COMPILED, blobId, sameAsTracked, parseTree, trackedSource, scanRelease };
