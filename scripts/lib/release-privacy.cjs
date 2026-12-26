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
//   - with a reference (the write job), every third-party file is byte for
//     byte the one master's tools make again from the pins (referenceList),
//     and every one of those is in the build;
//   - every file that is not a tracked file is searched for the build
//     machine's own folders (the build job) or the hosted Windows runner's
//     folders (the write job), with the existing private-path match of the
//     proof jobs (scripts/proof-evidence-privacy.cjs); Q-120: except, with a
//     reference, a third-party file byte for byte as its pin: those bytes are
//     its makers' published download (CasparCG's own scanner names the hosted
//     runner's user folder it was built in), not this build's; the files this
//     repository's tools write in third-party places (OWN_THIRD_PARTY) are
//     searched always;
//   - the pack carries only files of this build, byte for byte, and this
//     build's own BUILD-MANIFEST.json.
// Q-128: a third-party mismatch says where and how, in fixed words and counts
// (error.detail, mismatchDetail): per place, how many files changed (and how
// many of those differ only in line ends), are missing from the build, or are
// not in the reference; never a path or a file name.
// Design: docs/design/RELEASE_PARTS.md › The workflow (Q-115).
// Fixed codes only; never a path or a matched text.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const parts = require('./release-parts.cjs');
const { fixedPlace, readPack, BUILD_MANIFEST, PACK_JSON, FILES_PREFIX } = require('./release-pack.cjs');
const { TEMPLATES, verifyManifest } = require('./windows-bundle.cjs');
const { privateVariants, bytesName } = require('../proof-evidence-privacy.cjs');

// Built on the build machine from tracked sources (native/windows/*.cs, compiled without debug paths).
const COMPILED = new Set(['app/build/windows/PiRaiders.JobHost.exe', 'app/build/windows/PiRaiders.GraphicsCheck.exe', 'app/build/windows/PiRaiders.Tray.exe', 'app/build/windows/PiRaiders.LivePictures.exe']);
// Third-party places' files that this repository's tools write themselves: searched even when pinned (Q-120).
const OWN_THIRD_PARTY = new Set(['THIRD-PARTY-NOTICES.md', 'app/node_modules/.package-lock.json']);
const TEMPLATE_SOURCE = new Map(TEMPLATES.map(([source, destination]) => [destination, source]));
const SHA = /^[0-9a-f]{40}$/;
// Q-128: the fixed words a third-party mismatch is reported by, in their order. The two files this repository's
// tools and npm write are places of their own, so a report tells them from the makers' files.
const MISMATCH_PLACES = ['node', 'runtime', 'notices', 'dependencies', 'dependencies-lock', 'licenses'];
const PLACE_WORDS = { RELEASE_PACK_NODE_CHANGED: 'node', RELEASE_PACK_RUNTIME_CHANGED: 'runtime',
  RELEASE_PACK_DEPENDENCIES_CHANGED: 'dependencies', RELEASE_PACK_LICENSES_CHANGED: 'licenses' };
function mismatchPlace(relative) {
  if (relative === 'THIRD-PARTY-NOTICES.md') return 'notices';
  if (relative === 'app/node_modules/.package-lock.json') return 'dependencies-lock';
  return PLACE_WORDS[fixedPlace(relative)];
}
// True when the bytes are the pinned ones once their line ends are turned the other way (CRLF to LF or LF to CRLF).
function lineEndsOnly(bytes, want) {
  const text = bytes.toString('latin1');
  const lf = Buffer.from(text.replace(/\r\n/g, '\n'), 'latin1');
  const crlf = Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'latin1');
  return [lf, crlf].some(other => !other.equals(bytes) && other.length === want.bytes && sha256(other) === want.sha256);
}
/** Q-128: counts by place → one line of fixed words, e.g. "dependencies-lock changed=1 line-ends-only=1 missing-from-the-build=0 not-in-the-reference=0". */
function mismatchDetail(byPlace) {
  return MISMATCH_PLACES.filter(place => byPlace[place]).map(place => {
    const c = byPlace[place];
    return place + ' changed=' + c.changed + ' line-ends-only=' + c.lineEnds + ' missing-from-the-build=' + c.missing + ' not-in-the-reference=' + c.extra;
  }).join(' ; ');
}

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
  if (relative === 'licenses/SPX-LICENSE.txt') return 'LICENSE.txt';
  return relative.startsWith('app/') ? relative.slice(4) : null;
}

/**
 * The scan → { files, tracked, thirdParty, compiled, searched }, or throws one fixed code.
 * releaseDir: the release folder (manifest, parts, pack); buildRoot: the build joined from those parts and
 * extracted; commit: the built commit; tracked: parseTree() of that commit; privatePaths: the build machine's own
 * folders (absolute), or none; reference: referenceList() of the third-party files made again from their pins by
 * master's tools (every third-party file must be in it, byte for byte, and every one of it in the build), or null.
 */
function scanRelease({ releaseDir, buildRoot, commit, tracked, privatePaths = [], reference = null } = {}) {
  if (typeof commit !== 'string' || !SHA.test(commit) || !(tracked instanceof Map) || tracked.size === 0 || !Array.isArray(privatePaths) ||
      (reference !== null && !validReference(reference))) {
    throw fail('RELEASE_PRIVACY_INPUT_INVALID');
  }
  const pinned = reference ? new Map(reference.map(item => [item.path, item])) : null;
  const seen = new Set();
  const mismatch = {};
  const count = (relative, key) => {
    const place = mismatchPlace(relative);
    mismatch[place] = mismatch[place] || { changed: 0, lineEnds: 0, missing: 0, extra: 0 };
    mismatch[place][key]++;
  };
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
    if (fixedPlace(item.path)) {
      if (pinned) {
        const want = pinned.get(item.path);
        if (want) seen.add(item.path);
        if (!want || want.bytes !== bytes.length || want.sha256 !== sha256(bytes)) {
          // Refused below, after every file is counted; a refused file is not searched.
          if (!want) count(item.path, 'extra');
          else { count(item.path, 'changed'); if (lineEndsOnly(bytes, want)) count(item.path, 'lineEnds'); }
          continue;
        }
      }
      counts.thirdParty++;
      if (pinned && !OWN_THIRD_PARTY.has(item.path)) continue;
    }
    else if (COMPILED.has(item.path)) counts.compiled++;
    else if (source !== null && tracked.has(source)) throw fail('RELEASE_PRIVACY_CHANGED_FILE');
    else throw fail('RELEASE_PRIVACY_UNEXPECTED_FILE');
    search(bytes, 'RELEASE_PRIVACY_PRIVATE_PATH');
    counts.searched++;
  }
  if (pinned) for (const relative of pinned.keys()) if (!seen.has(relative)) count(relative, 'missing');
  if (Object.keys(mismatch).length) throw Object.assign(fail('RELEASE_PRIVACY_THIRD_PARTY_MISMATCH'), { detail: mismatchDetail(mismatch) });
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

const validReference = list => Array.isArray(list) && list.length > 0 && list.every(item => item && typeof item.path === 'string' &&
  fixedPlace(item.path) && Number.isSafeInteger(item.bytes) && item.bytes >= 0 && /^[0-9a-f]{64}$/.test(item.sha256 || '')) &&
  new Set(list.map(item => item.path)).size === list.length;

// The GitHub-hosted Windows runner's own folders, as every build machine of this workflow has them: the user
// folder, the temporary folder and the checkout (D:\a\<repository>\<repository>).
function knownRunnerPaths(repository) {
  if (typeof repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repository)) throw fail('RELEASE_PRIVACY_INPUT_INVALID');
  const name = repository.split('/')[1];
  return ['C:\\Users\\runneradmin', 'D:\\a\\_temp', 'D:\\a\\' + name + '\\' + name];
}

function listUnder(root, prefix, out) {
  for (const entry of fs.readdirSync(path.join(root, ...prefix.split('/').filter(Boolean)), { withFileTypes: true })) {
    const relative = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) listUnder(root, relative, out);
    else if (entry.isFile()) out.push(relative);
    else throw fail('RELEASE_REFERENCE_INVALID');
  }
  return out;
}
const record = (relative, file) => { const bytes = fs.readFileSync(file); return { path: relative, bytes: bytes.length, sha256: sha256(bytes) }; };

/**
 * The third-party files a published build must carry, made again by master's tools from their pins → a sorted list
 * of { path, bytes, sha256 }: the staged runtime (runtime/, licenses/, THIRD-PARTY-NOTICES.md, from the pinned
 * downloads), Node (node.exe and its licence, as the build copies them), app/node_modules/ (npm ci of the commit's
 * lock file) and the two licences the build copies from it.
 */
function referenceList({ stage, appDir, nodeExe, nodeLicense }) {
  const out = [];
  for (const relative of listUnder(stage, '', [])) out.push(record(relative, path.join(stage, ...relative.split('/'))));
  for (const relative of listUnder(path.join(appDir, 'node_modules'), '', [])) {
    out.push(record('app/node_modules/' + relative, path.join(appDir, 'node_modules', ...relative.split('/'))));
  }
  out.push(record('runtime/node.exe', nodeExe), record('licenses/Node-LICENSE.txt', nodeLicense),
    record('licenses/PNGJS-LICENSE.txt', path.join(appDir, 'node_modules', 'pngjs', 'LICENSE')),
    record('licenses/JPEG-JS-LICENSE.txt', path.join(appDir, 'node_modules', 'jpeg-js', 'LICENSE')));
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (!validReference(out)) throw fail('RELEASE_REFERENCE_INVALID');
  return out;
}

module.exports = { COMPILED, OWN_THIRD_PARTY, MISMATCH_PLACES, mismatchDetail, blobId, sameAsTracked, parseTree, trackedSource, knownRunnerPaths, referenceList, validReference, scanRelease };
