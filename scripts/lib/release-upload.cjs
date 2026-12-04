'use strict';
// Q-115 (part 3c of Q-105): the publishing job's writes to GitHub, in order.
//   publish: claim the tag (only one run can create it), make a draft on it,
//            upload the release's files to the draft by its id, take the last
//            look (master still at the commit, nothing newer live), make it
//            live and marked latest, read /releases/latest back (a few tries).
//   readBack: download the manifest, the parts and the pack through the
//            public download links with no login, check each against the
//            manifest and join the parts to the build's SHA-256.
//   prune:   delete this job's releases beyond the newest 5 (by id) and their tags.
//   cleanup: on a failed job, delete its own release by id and the tag it
//            created, unless the read-back passed, so a rerun can publish.
// The state file (written as each step lands) tells cleanup what this run made.
// `request` and `download` are injectable; nothing here prints a path.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const parts = require('./release-parts.cjs');
const publish = require('./release-publish.cjs');
const packs = require('./release-pack.cjs');

const REPO = /^[\w.-]+\/[\w.-]+$/;
const LATEST_TRIES = 5;
const DOWNLOAD_TRIES = 5;

function fail(code) { return Object.assign(Error(code), { code }); }
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/** GitHub's REST API with the job's token. → { status, json } */
async function githubRequest(method, url, { body, headers = {} } = {}) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw fail('PUBLISH_TOKEN_MISSING');
  const target = url.startsWith('https://') ? url : 'https://api.github.com/' + url;
  const json = body !== undefined && !Buffer.isBuffer(body);
  const response = await fetch(target, { method, body: json ? JSON.stringify(body) : body,
    headers: { authorization: 'Bearer ' + token, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
      ...(json ? { 'content-type': 'application/json' } : {}), ...headers } });
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch (error) { parsed = null; }
  return { status: response.status, json: parsed };
}
/** A public download, with no login. → { status, bytes }; a network error is status 0 (tried again). */
async function publicDownload(url) {
  try {
    const response = await fetch(url, { redirect: 'follow' });
    return { status: response.status, bytes: response.ok ? Buffer.from(await response.arrayBuffer()) : null };
  } catch (error) { return { status: 0, bytes: null }; }
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function readState(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { return null; }
}
function writeState(file, state) {
  const temporary = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(state) + '\n');
  fs.renameSync(temporary, file);
}
function checkRepo(repo) { if (typeof repo !== 'string' || !REPO.test(repo)) throw fail('PUBLISH_INPUT_INVALID'); }
// One page of at most 100 releases; a longer list is refused rather than read in part (as decide does).
async function listReleases(repo, request) {
  const answer = await request('GET', 'repos/' + repo + '/releases?per_page=100');
  if (answer.status !== 200 || !Array.isArray(answer.json) || answer.json.length >= 100) throw fail('PUBLISH_INPUT_INVALID');
  return answer.json;
}
// What the release carries, in upload order: the parts, the pack, the manifest last.
function releaseFiles(releaseDir, manifest) {
  const files = manifest.parts.map(p => ({ name: p.name, bytes: p.bytes, sha256: p.sha256 }));
  if (manifest.pack) files.push({ name: manifest.pack.name, bytes: manifest.pack.bytes, sha256: manifest.pack.sha256 });
  const manifestBytes = fs.readFileSync(path.join(releaseDir, parts.MANIFEST_NAME));
  files.push({ name: parts.MANIFEST_NAME, bytes: manifestBytes.length, sha256: sha256(manifestBytes) });
  return files;
}

/** A draft's file read back by its asset id with the job's token (the draft is not public yet). → { status, bytes } */
async function githubAsset(repo, assetId) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw fail('PUBLISH_TOKEN_MISSING');
  try {
    const response = await fetch('https://api.github.com/repos/' + repo + '/releases/assets/' + assetId, { redirect: 'follow',
      headers: { authorization: 'Bearer ' + token, accept: 'application/octet-stream', 'x-github-api-version': '2022-11-28' } });
    return { status: response.status, bytes: response.ok ? Buffer.from(await response.arrayBuffer()) : null };
  } catch (error) { return { status: 0, bytes: null }; }
}

// Phases after which cleanup deletes nothing: the read-back passed, cleanup already ran, or the tag was another run's.
const SETTLED = new Set(['verified', 'cleaned', 'refused']);
// Whether refs/tags/<tag> points at this commit (a claim whose answer was lost).
async function tagAt(repo, tag, sha, request) {
  const answer = await request('GET', 'repos/' + repo + '/git/matching-refs/tags/' + tag);
  if (answer.status !== 200 || !Array.isArray(answer.json)) throw fail('PUBLISH_CLEANUP_FAILED');
  const ref = answer.json.find(r => r && r.ref === 'refs/tags/' + tag);
  return Boolean(ref && ref.object && ref.object.sha === sha);
}

/**
 * Deletes this run's release by id and the tag it created; a 404 is already gone. Runs once: a second cleanup, or
 * one after the read-back passed or after the tag was found taken, deletes nothing. A claim whose answer was lost
 * deletes the tag only when it points at this commit and no release but this run's own is on it.
 */
async function cleanup({ repo, stateFile, request = githubRequest }) {
  checkRepo(repo);
  const state = readState(stateFile);
  if (!state || SETTLED.has(state.phase)) return { line: 'PUBLISH_CLEANUP_NONE', exit: 0 };
  let release = 0, tag = 0;
  if (Number.isSafeInteger(state.releaseId)) {
    const answer = await request('DELETE', 'repos/' + repo + '/releases/' + state.releaseId);
    if (answer.status !== 204 && answer.status !== 404) throw fail('PUBLISH_CLEANUP_FAILED');
    release = 1;
  }
  let ours = state.tagCreated === true;
  if (!ours && state.tagAttempted === true && publish.OWN_TAG.test(state.tag || '') && typeof state.sha === 'string') {
    const others = (await listReleases(repo, request)).some(r => r && r.tag_name === state.tag && r.id !== state.releaseId);
    ours = !others && await tagAt(repo, state.tag, state.sha, request);
  }
  if (ours && publish.OWN_TAG.test(state.tag || '')) {
    const answer = await request('DELETE', 'repos/' + repo + '/git/refs/tags/' + state.tag);
    if (answer.status !== 204 && answer.status !== 404 && answer.status !== 422) throw fail('PUBLISH_CLEANUP_FAILED');
    tag = 1;
  }
  writeState(stateFile, { ...state, phase: 'cleaned' });
  return { line: 'PUBLISH_CLEANED release=' + release + ' tag=' + tag, exit: 0 };
}

// The newest release of this job that is published, or null.
function newestLive(releases) {
  return releases.filter(r => r && !r.draft && publish.ownBuild(r) !== null).sort((a, b) => publish.ownBuild(b) - publish.ownBuild(a))[0] || null;
}

async function publishRelease({ repo, releaseDir, sha, tag, stateFile, request = githubRequest, fetchAsset = githubAsset, sleep = pause }) {
  checkRepo(repo);
  const manifest = parts.readManifest(path.join(releaseDir, parts.MANIFEST_NAME));
  const buildCount = publish.ownBuild({ tag_name: tag });
  if (typeof sha !== 'string' || manifest.commit !== sha || buildCount === null || publish.releaseTag(manifest.version) !== tag) {
    throw fail('PUBLISH_INPUT_INVALID');
  }
  const files = releaseFiles(releaseDir, manifest);
  if (fs.existsSync(stateFile)) throw fail('PUBLISH_STATE_EXISTS');
  const state = { tag, sha, tagAttempted: false, tagCreated: false, releaseId: null, phase: 'start' };
  writeState(stateFile, state);
  const save = change => { Object.assign(state, change); writeState(stateFile, state); };
  try {
    // The claim: creating the tag fails when it exists, so two runs never publish one build. Recorded before it is
    // sent, so a lost answer is still cleaned up.
    save({ tagAttempted: true, phase: 'claiming' });
    const claimed = await request('POST', 'repos/' + repo + '/git/refs', { body: { ref: 'refs/tags/' + tag, sha } });
    if (claimed.status === 422 && claimed.json && claimed.json.message === 'Reference already exists') {
      save({ phase: 'refused' });
      return { line: 'PUBLISH_TAG_EXISTS', exit: 2 };
    }
    if (claimed.status !== 201) throw fail('PUBLISH_TAG_FAILED');
    save({ tagCreated: true, phase: 'tag' });
    const draft = await request('POST', 'repos/' + repo + '/releases', { body: { tag_name: tag, target_commitish: sha, name: tag,
      body: 'PiRaiders Engine build ' + manifest.version + ' (commit ' + sha + '). Files: release-manifest.json and the parts it names.',
      draft: true, prerelease: false } });
    if (draft.status !== 201 || !draft.json || !Number.isSafeInteger(draft.json.id) || draft.json.draft !== true) throw fail('PUBLISH_DRAFT_FAILED');
    save({ releaseId: draft.json.id, phase: 'draft' });
    for (const file of files) {
      const bytes = fs.readFileSync(path.join(releaseDir, file.name));
      if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) throw fail('PUBLISH_FILE_CHANGED');
      const url = 'https://uploads.github.com/repos/' + repo + '/releases/' + state.releaseId + '/assets?name=' + encodeURIComponent(file.name);
      const uploaded = await request('POST', url, { body: bytes, headers: { 'content-type': 'application/octet-stream' } });
      const asset = uploaded.json;
      if (uploaded.status !== 201 || !asset || asset.name !== file.name || asset.size !== file.bytes || !Number.isSafeInteger(asset.id)) {
        throw fail('PUBLISH_UPLOAD_FAILED');
      }
      // The content, before anything is public: GitHub's digest when it gives one, else the draft's file read back by id.
      if (typeof asset.digest === 'string' && asset.digest) {
        if (asset.digest !== 'sha256:' + file.sha256) throw fail('PUBLISH_UPLOAD_MISMATCH');
      } else {
        let back = null;
        for (let attempt = 1; attempt <= DOWNLOAD_TRIES && !back; attempt++) {
          const answer = await fetchAsset(repo, asset.id);
          if (answer.status === 200 && answer.bytes) back = answer.bytes;
          else if (attempt < DOWNLOAD_TRIES) await sleep(attempt * 3000);
        }
        if (!back || back.length !== file.bytes || sha256(back) !== file.sha256) throw fail('PUBLISH_UPLOAD_MISMATCH');
      }
    }
    // The last look: master moved on, or a newer build went live meanwhile → withdraw, publish nothing.
    const head = await request('GET', 'repos/' + repo + '/commits/master');
    if (head.status !== 200 || !head.json) throw fail('PUBLISH_INPUT_INVALID');
    const look = publish.liveDecision({ sha, masterHead: head.json.sha, releases: await listReleases(repo, request), buildCount });
    if (!look.publish) {
      await cleanup({ repo, stateFile, request });
      return { line: look.code, exit: 2 };
    }
    const live = await request('PATCH', 'repos/' + repo + '/releases/' + state.releaseId, { body: { draft: false, make_latest: 'true' } });
    if (live.status !== 200 || !live.json || live.json.draft !== false) throw fail('PUBLISH_LIVE_FAILED');
    save({ phase: 'live' });
    // /releases/latest, a few tries: this release, or a newer build of this job that went live meanwhile (this one then
    // stays published but not latest; never withdrawn for it).
    let newer = false;
    for (let attempt = 1; ; attempt++) {
      const latest = await request('GET', 'repos/' + repo + '/releases/latest');
      if (latest.status === 200 && latest.json && latest.json.id === state.releaseId && latest.json.tag_name === tag) break;
      if (latest.status === 200 && latest.json && !latest.json.draft && (publish.ownBuild(latest.json) || 0) > buildCount) { newer = true; break; }
      if (attempt >= LATEST_TRIES) throw fail('PUBLISH_NOT_LATEST');
      await sleep(attempt * 3000);
    }
    // A newer build that went live between the last look and this one stays latest: it is marked latest again.
    const top = newestLive(await listReleases(repo, request));
    if (top && publish.ownBuild(top) > buildCount) {
      if (!newer) {
        const back = await request('PATCH', 'repos/' + repo + '/releases/' + top.id, { body: { make_latest: 'true' } });
        if (back.status !== 200) throw fail('PUBLISH_LIVE_FAILED');
      }
      newer = true;
    }
    return { line: (newer ? 'PUBLISH_LIVE_NOT_LATEST' : 'PUBLISH_LIVE') + ' tag=' + tag + ' files=' + files.length, exit: 0 };
  } catch (error) {
    try { await cleanup({ repo, stateFile, request }); } catch (ignored) { /* the job's cleanup step tries again */ }
    throw error;
  }
}

/** Downloads the live release with no login and joins it; the read-back that lets the release stand. */
async function readBack({ repo, releaseDir, outDir, tag, stateFile, download = publicDownload, sleep = pause }) {
  checkRepo(repo);
  const state = readState(stateFile);
  if (!state || state.phase !== 'live' || state.tag !== tag) throw fail('PUBLISH_INPUT_INVALID');
  const manifest = parts.readManifest(path.join(releaseDir, parts.MANIFEST_NAME));
  const files = releaseFiles(releaseDir, manifest);
  fs.mkdirSync(outDir);
  for (const file of files) {
    const url = 'https://github.com/' + repo + '/releases/download/' + encodeURIComponent(tag) + '/' + encodeURIComponent(file.name);
    let bytes = null;
    for (let attempt = 1; attempt <= DOWNLOAD_TRIES && !bytes; attempt++) {
      const answer = await download(url);
      if (answer.status === 200 && answer.bytes) bytes = answer.bytes;
      else if (attempt < DOWNLOAD_TRIES) await sleep(attempt * 3000);
    }
    if (!bytes) throw fail('PUBLISH_READBACK_MISSING');
    if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) throw fail('PUBLISH_READBACK_MISMATCH');
    fs.writeFileSync(path.join(outDir, file.name), bytes);
  }
  const joined = parts.joinParts(path.join(outDir, parts.MANIFEST_NAME), path.join(outDir, 'joined-build.zip'));
  if (joined.sha256 !== manifest.build.sha256) throw fail('PUBLISH_READBACK_MISMATCH');
  writeState(stateFile, { ...state, phase: 'verified' });
  return { line: 'PUBLISH_READBACK files=' + files.length + ' bytes=' + joined.bytes + ' sha256=' + joined.sha256, exit: 0 };
}

/**
 * The newest published release, fetched as the Scheduler fetches it (the public `latest/download` links, no
 * login, no API) and joined, for the update pack. Anything wrong with it means no pack, never a failure: the
 * full parts are always published. → { line, exit: 0 }
 */
async function fetchPrevious({ repo, outDir, buildFile, download = publicDownload, sleep = pause }) {
  checkRepo(repo);
  const none = reason => ({ line: 'PUBLISH_PREVIOUS_NONE reason=' + reason, exit: 0 });
  const get = async url => {
    for (let attempt = 1; attempt <= DOWNLOAD_TRIES; attempt++) {
      const answer = await download(url);
      if (answer.status === 200 && answer.bytes) return answer.bytes;
      if (answer.status === 404) return null;
      if (attempt < DOWNLOAD_TRIES) await sleep(attempt * 3000);
    }
    return null;
  };
  fs.mkdirSync(outDir);
  const manifestBytes = await get('https://github.com/' + repo + '/releases/latest/download/' + parts.MANIFEST_NAME);
  if (!manifestBytes) return none('PUBLISH_PREVIOUS_MISSING');
  const manifestFile = path.join(outDir, parts.MANIFEST_NAME);
  fs.writeFileSync(manifestFile, manifestBytes);
  let manifest;
  try { manifest = parts.readManifest(manifestFile); } catch (error) { return none('RELEASE_MANIFEST_INVALID'); }
  const tag = publish.releaseTag(manifest.version);
  if (publish.ownBuild({ tag_name: tag }) === null) return none('PUBLISH_PREVIOUS_NOT_OURS');
  for (const part of manifest.parts) {
    const bytes = await get('https://github.com/' + repo + '/releases/download/' + encodeURIComponent(tag) + '/' + encodeURIComponent(part.name));
    if (!bytes) return none('PUBLISH_PREVIOUS_MISSING');
    if (bytes.length !== part.bytes || sha256(bytes) !== part.sha256) return none('RELEASE_PART_MISMATCH');
    fs.writeFileSync(path.join(outDir, part.name), bytes);
  }
  try { parts.joinParts(manifestFile, buildFile); } catch (error) { return none(/^RELEASE_[A-Z_]+$/.test(error.code || '') ? error.code : 'RELEASE_JOIN_FAILED'); }
  return { line: 'PUBLISH_PREVIOUS version=' + manifest.version + ' parts=' + manifest.parts.length, exit: 0 };
}

/**
 * The update pack against the previous release, never fatal: any refusal (its BUILD-MANIFEST.json missing or
 * invalid, of another commit, the pack's own checks) means no pack and the full parts alone, and the release
 * folder is left as it was (makePack's own rule; checked here: no pack named, nothing besides the manifest and parts).
 */
function packAgainst({ previousManifest, previousBuildManifest, buildRoot, releaseDir }) {
  const before = fs.readdirSync(releaseDir).sort().join('\n');
  try {
    const result = packs.makePack(previousManifest, previousBuildManifest, buildRoot, releaseDir);
    if (!result.pack) return { line: 'RELEASE_PACK_NONE reason=' + result.reason, exit: 0 };
    return { line: 'RELEASE_PACK files=' + result.files + ' removed=' + result.removed + ' bytes=' + result.pack.bytes, exit: 0 };
  } catch (error) {
    const left = parts.readManifest(path.join(releaseDir, parts.MANIFEST_NAME));
    if (left.pack || fs.readdirSync(releaseDir).sort().join('\n') !== before) throw fail('RELEASE_PACK_LEFT_BEHIND');
    return { line: 'RELEASE_PACK_NONE reason=' + (/^RELEASE_[A-Z_]+$/.test(error.code || '') ? error.code : 'RELEASE_PACK_FAILED'), exit: 0 };
  }
}

/** Deletes this job's releases beyond the newest `keep` (by id), then their tags. */
async function pruneReleases({ repo, keep = publish.KEEP, request = githubRequest }) {
  checkRepo(repo);
  const releases = await listReleases(repo, request);
  const tags = publish.releasesToRemove(releases, keep);
  for (const tag of tags) {
    const release = releases.find(r => r.tag_name === tag);
    const gone = await request('DELETE', 'repos/' + repo + '/releases/' + release.id);
    if (gone.status !== 204 && gone.status !== 404) throw fail('PUBLISH_PRUNE_FAILED');
    const ref = await request('DELETE', 'repos/' + repo + '/git/refs/tags/' + tag);
    if (ref.status !== 204 && ref.status !== 404 && ref.status !== 422) throw fail('PUBLISH_PRUNE_FAILED');
  }
  return { line: 'PUBLISH_PRUNED n=' + tags.length + (tags.length ? ' ' + tags.join(',') : ''), exit: 0 };
}

module.exports = { LATEST_TRIES, DOWNLOAD_TRIES, githubRequest, githubAsset, publicDownload, readState, releaseFiles, cleanup, publishRelease, readBack, fetchPrevious, packAgainst, pruneReleases };
