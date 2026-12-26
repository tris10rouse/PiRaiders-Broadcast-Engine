# Published parts: the Engine build in parts the Scheduler can fetch

Q-089 (the owner's Dec 3 words: "propose a solution so updating the ndi engine is less painful ... since GitHub is blocked on that machine"), split on 2026-12-04 (fence 190) into Q-103 (this format and the tool), Q-104 (the small update pack, fence 191) and Q-105 (CI publishes a release for every green master commit, newest 5 kept). The Scheduler's side is its row Q-079: it fetches a release and puts it in the exchange folder the playback PC already syncs; the Engine's side that installs it is Q-090.

**Status: format 1 is agreed** by both sides: the Scheduler in writing on 2026-12-04 (its contract document for its row Q-079, its release 2.235.0, as written at Engine commit 0bab5d1), the Engine here on 2026-12-04 (Q-113: the manifest section below is unchanged since 0bab5d1). Format 1 is frozen: a change is a new `formatVersion`, never an edit of format 1. What the Scheduler reads: the newest release that is not a draft or prerelease, marked latest, through GitHub's public download links (no login, no API): `release-manifest.json` and each file under exactly its manifest `name`; a part over 40,000,000 bytes is refused. The pack's own format (below) is the Engine's alone: the Scheduler carries the pack file without reading it.

## Q-103's success criteria (written before the work)

- A tool cuts the Windows build ZIP into parts of at most 40 MB (40,000,000 bytes) each and writes a small manifest: format and version, the build's version and commit, the whole build's name, size and SHA-256, and each part's name, size and SHA-256.
- The same tool joins the parts back from a manifest: every part's size and SHA-256 is checked before anything is written, the joined file's SHA-256 must match the build's, and the result appears only when it matches (written to a temporary name, then swapped). A missing, short, changed or extra-long part, or a malformed manifest, is refused with one fixed code and leaves nothing behind.
- The manifest's format is written down for the Scheduler as format 1, including the update pack field part 2 fills, and marked as proposed until the Scheduler agrees (its row Q-079).
- Linux tests: split then join round-trips to the same SHA-256; no part is over the limit; each refusal has its code; each test fails on the old code (the tool absent). The review round of #218 added a test for every guard.

## The tool (Q-103)

`scripts/release-parts.cjs` (library `scripts/lib/release-parts.cjs`), Node only, no dependency:

- `split <build.zip> <new folder> --version <v> --commit <sha>`: cuts the build into parts of at most 40,000,000 bytes, named `PiRaiders-<version>-win-x64.zip.001`, `.002`, …, and writes `release-manifest.json` beside them. Prints `RELEASE_SPLIT parts=<n> bytes=<n> sha256=<hex>`.
- `join <release-manifest.json> <new file>`: checks every part's size and SHA-256 first, then joins them to a temporary name, checks the whole build's SHA-256 and only then swaps it into place. Prints `RELEASE_JOINED bytes=<n> sha256=<hex>`.

Both print one line of fixed codes and counts, never a path. A refusal leaves nothing behind (split removes its whole new folder; join removes only the temporary file it created itself, never one already there). A join killed midway can leave its hidden temporary file (`.<name>.<pid>.<random>.joining`) beside the output; it is never taken for the build and can be deleted.

| Code | Meaning |
|---|---|
| `RELEASE_MANIFEST_INVALID` | the manifest is missing, over 64 KiB, not JSON, or breaks a rule below |
| `RELEASE_PART_MISSING` | a part the manifest names is not beside it (or is not a regular file) |
| `RELEASE_PART_MISMATCH` | a part's size or SHA-256 differs from the manifest |
| `RELEASE_BUILD_MISMATCH` | every part matches, but the joined build's SHA-256 does not |
| `RELEASE_OUTPUT_EXISTS` | the output folder or file already exists (nothing is overwritten) |
| `RELEASE_VERSION_INVALID`, `RELEASE_COMMIT_INVALID`, `RELEASE_BUILD_INVALID`, `RELEASE_PART_SIZE_INVALID`, `RELEASE_BUILD_TOO_LARGE` | split's inputs |

## Manifest format 1 (`release-manifest.json`)

```json
{
  "format": "piraiders-engine-release",
  "formatVersion": 1,
  "version": "1.4.1",
  "commit": "<40 lowercase hex: the master commit built>",
  "build": { "name": "PiRaiders-Development-win-x64.zip", "bytes": 461234567, "sha256": "<64 hex>" },
  "partBytesMax": 40000000,
  "parts": [
    { "name": "PiRaiders-1.4.1-win-x64.zip.001", "bytes": 40000000, "sha256": "<64 hex>" },
    { "name": "PiRaiders-1.4.1-win-x64.zip.012", "bytes": 21234567, "sha256": "<64 hex>" }
  ],
  "pack": { "name": "<file name>", "bytes": 123456, "sha256": "<64 hex>",
            "appliesTo": "1.4.0", "appliesToBuildSha256": "<64 hex: build.sha256 of that version>" }
}
```

Rules a reader checks (the tool's `validManifest` is the reference):

- Exactly these keys; `pack` is the only optional one. No free text anywhere.
- `version` and `pack.appliesTo`: `major.minor.patch`, optionally `-` and dot-separated letters and digits (no spaces, no slashes). CI names each release `<package.json version>-build.<count of master commits>`, for example `1.4.1-build.912` (the owner's mark, Dec 4; Publishing, below), so every release has its own version and a newer build always has the larger count.
- Every `name`: 1 to 128 characters of letters, digits, `.`, `_`, `-`, starting with a letter or digit (no folder, no drive), not ending in a dot, not a Windows device name with or without an extension (`CON`, `PRN`, `AUX`, `NUL`, `COM0` to `COM9`, `LPT0` to `LPT9`), and not `release-manifest.json`. Part names, and the pack's name, are unique ignoring case.
- `partBytesMax` at most 40,000,000; every part 1 byte to `partBytesMax`; 1 to 99 parts; their bytes add up to `build.bytes`.
- The build is the parts joined in the listed order; its SHA-256 is `build.sha256`.
- `pack` (Q-104, only when just the PiRaiders code changed since `appliesTo`): one file of at most 40,000,000 bytes that turns the build of version `appliesTo` (whose `build.sha256` is `appliesToBuildSha256`) into this one. The full parts are always there too. Its own format is below (The update pack).

## The update pack (Q-104)

### Q-104's success criteria (written before the work)

- Given the previous published build's file list (its BUILD-MANIFEST.json) and this build's, the tool decides whether only PiRaiders code changed: the bundled SPX dependencies, CasparCG, Mesa, NDI, the Visual C++ runtime, Node and the licences are byte for byte the same. Only then it writes an update pack (one ZIP of at most 40 MB with the changed and new files, plus the list of removed files) and adds it to the manifest with the version it applies to and that version's build SHA-256. Otherwise there is no pack, and the full parts are always there.
- Applying the pack to the old build gives exactly the new build's file list (a test compares every file's SHA-256).
- Linux tests: a code-only change yields a pack; a changed runtime file or Node yields none; a pack over the limit yields none; each fails on the old code. Every guard on what a pack or manifest says (untrusted input) has its own test.

### The commands (library `scripts/lib/release-pack.cjs`)

- `pack <previous release-manifest.json> <previous BUILD-MANIFEST.json> <this build's folder> <this release's folder>`: run after `split`. The previous BUILD-MANIFEST.json must be of the previous release's commit, this build's folder must match its own BUILD-MANIFEST.json exactly (the existing bundle check) and be of this release's commit. When a fixed place differs, or the pack would be over 40,000,000 bytes, it prints `RELEASE_PACK_NONE reason=<code>`, writes nothing and exits 0. Otherwise it writes `PiRaiders-<version>-update-from-<appliesTo>.zip` beside the parts and the `pack` field into `release-manifest.json` (each written to a temporary name and swapped; a failure leaves the release as it was) and prints `RELEASE_PACK files=<n> removed=<n> bytes=<n> sha256=<hex>`. The same builds make the same pack, byte for byte.
- `apply <pack.zip> <old build folder> <new folder>`: makes the new build in a new folder: the old build's unchanged files copied, the pack's files written, the new BUILD-MANIFEST.json; then every file is read back (exactly the new list, each size and SHA-256) and only then the folder is swapped into place (it is made under a temporary name, `.<name>.<pid>.<random>.applying`, beside it, like join's; the leading dot hides it on Linux only, Windows shows it). The old folder is only read: a new folder that is the old folder, inside it, or holds it is refused (`RELEASE_PACK_OUTPUT_OVERLAPS`), compared by real paths (the nearest existing folder resolved, links included; any letter case on Windows), whether or not the new folder exists yet. Prints `RELEASE_PACK_APPLIED files=<n> changed=<n> removed=<n> manifestSha256=<hex>`.

**Fixed places** (any letter case): `runtime/node.exe` and the manifest's `node` version, platform and arch (`RELEASE_PACK_NODE_CHANGED`); everything else under `runtime/` (Caspar, Mesa, NDI, the VC++ installer) and `THIRD-PARTY-NOTICES.md` (`RELEASE_PACK_RUNTIME_CHANGED`); `app/node_modules/`, the bundled SPX dependencies (`RELEASE_PACK_DEPENDENCIES_CHANGED`); `licenses/` (`RELEASE_PACK_LICENSES_CHANGED`). Each must have the same files with the same sizes and SHA-256s in both builds. Everything else (the app's code, the operator's command files, the compiled helper `.exe` files under `app/build/`) is PiRaiders code and may be in a pack. `RELEASE_PACK_TOO_LARGE`: the changed files and the manifest are over the limit, or the written ZIP is.

**What a pack does not carry, and how it is measured.** A build manifest lists files only, so an empty folder is never carried: the new folder holds exactly the listed files and the folders they need. Each ZIP entry is written as a plain regular file; any Unix mode or other attribute in the ZIP is ignored. The 40,000,000-byte limit is checked twice when packing: on the changed files' uncompressed bytes plus the new manifest (before anything is compressed), then on the written ZIP.

**Memory, for Q-090.** `apply` reads the whole pack (at most 40,000,000 bytes) into memory and holds every carried file inflated (at most 400,000,000 bytes in all, the reader's cap) until it writes them; a code-only pack is normally a few megabytes. Streaming to disk is not built. Q-090 must therefore run `apply` only outside an event window (never while playout runs) and may lower that cap for the show PC; it must not raise it.

**When a pack is applied on a show PC is not decided here.** Nothing runs `apply` yet. It never changes the running build; Q-090 decides when a new build is installed (never during a game, the event window and the signed note) and carries the operator's own files (`app/config/`) that a build manifest does not list. This row adds no way around that.

| Code | Meaning |
|---|---|
| `RELEASE_PACK_INVALID` | the pack is missing, a link, over 40,000,000 bytes, not a ZIP this tool reads (below), its `pack.json` or BUILD-MANIFEST.json breaks a rule below, or it does not turn exactly the old file list into the new one |
| `RELEASE_PACK_WRONG_BUILD` | the old folder's BUILD-MANIFEST.json (a regular file, no link on the way) is not byte for byte the one the pack was made from |
| `RELEASE_PACK_OLD_BUILD_CHANGED` | an old file the new build keeps is missing, a link (or under one), or differs in size or SHA-256; checked before anything is written |
| `RELEASE_PACK_RESULT_MISMATCH` | the new folder, read back, is not exactly the new build |
| `RELEASE_PACK_OUTPUT_OVERLAPS` | the new folder is the old build's folder, inside it, or holds it |
| `RELEASE_PACK_APPLY_FAILED` | a file could not be written (for example the new folder's parent is missing) |
| `RELEASE_OUTPUT_EXISTS` | the new folder (or the pack file) already exists; checked again just before the swap |
| `RELEASE_PACK_EXISTS`, `RELEASE_PACK_SAME_VERSION`, `RELEASE_PACK_OLD_MANIFEST_INVALID`, `RELEASE_PACK_OLD_MANIFEST_MISMATCH`, `RELEASE_PACK_NEW_BUILD_INVALID`, `RELEASE_PACK_NEW_BUILD_MISMATCH` | pack's inputs |

Every refusal leaves nothing behind: no new folder, no temporary folder, no pack file, the release manifest unchanged.

### Pack format 1 (the Engine's own; the Scheduler does not read it)

The pack is one ZIP holding exactly: `pack.json`, `BUILD-MANIFEST.json` (the new build's, byte for byte) and `files/<path>` for each file `pack.json` lists, nothing else.

```json
{
  "format": "piraiders-engine-pack",
  "formatVersion": 1,
  "version": "1.4.1",
  "commit": "<40 hex: the new build's commit>",
  "appliesTo": "1.4.0",
  "appliesToBuildSha256": "<64 hex: build.sha256 of the release appliesTo>",
  "fromManifestSha256": "<64 hex: SHA-256 of the old BUILD-MANIFEST.json file>",
  "toManifestSha256": "<64 hex: SHA-256 of the new BUILD-MANIFEST.json file>",
  "files": [ { "path": "app/server.js", "bytes": 1234, "sha256": "<64 hex>" } ],
  "removed": [ "app/scripts/lib/gone.cjs" ]
}
```

Rules a reader checks (`validPack`, `validBuildManifest`, `readZip` are the reference):

- Exactly these keys, no free text. `version` and `appliesTo` as in the manifest, and different. `files` (changed and new) and `removed` sorted, no duplicate, at most 20,000 each, none in a fixed place.
- Every path: `/`-separated, at most 400 characters, each part 1 to 255 characters, not `.` or `..`, none of `< > : " \ | ? *` or control characters, not ending in a dot or space, not a Windows device name with or without an extension (`CON`, `PRN`, `AUX`, `NUL`, `COM0` to `COM9`, `LPT0` to `LPT9`, the superscript `COM¹²³`/`LPT¹²³`, `CONIN$`, `CONOUT$`).
- The BUILD-MANIFEST.json inside (at most 16 MiB) has exactly the keys the build writes, Node `win32`/`x64`, 1 to 20,000 files in sorted order, paths as above, no two paths Windows takes for the same file, no file where another path needs a folder, none named `BUILD-MANIFEST.json`; its SHA-256 is `toManifestSha256`, its commit is `commit`, and every file the pack carries is listed in it with the same size and SHA-256.
- Applying: the old BUILD-MANIFEST.json's SHA-256 is `fromManifestSha256` (this is the exact build it applies to); its fixed places equal the new manifest's; `removed` is exactly the old paths the new manifest no longer lists; every new file the pack does not carry is in the old manifest with the same size and SHA-256.
- The ZIP: the end record exactly at the end (no comment, one disk), at least 2 entries, entries back to back from byte 0 in directory order, local and central headers that agree, stored or deflated only, no encryption, no data descriptor, no extra fields or entry comments, UTF-8 names, unique, at most 400,000,000 bytes unpacked in all; each entry inflates to exactly its size and CRC-32.

## Trust

The manifest is not signed. It is safe to rely on only while its source is trusted (this repository's own release, fetched by the Scheduler). The SHA-256s prove the parts make the build the manifest names, not who wrote the manifest. Signing, or checking a signature, belongs to the row that installs a downloaded build (Q-090: a version is acted on only with a note signed by this machine's pairing key).

## What a release holds (Q-105)

`release-manifest.json`, the parts, and the pack when there is one; program files only, read without a login; nothing for a commit with a red or missing check. The repository is public: no student data, district names, Drive ids, hostnames or keys; the privacy scan runs on everything a release carries. No release is published in format 1 until the Scheduler's side (its row Q-079) has agreed the format in writing in both repositories, so the first published release never becomes the contract by accident.

## Publishing (Q-105: Q-113 the decision, Q-114 the build without the installer, Q-115 the workflow)

The owner's marks (Dec 4, 2026): published builds leave Microsoft's `VC_redist.x64.exe` out (Setup on a PC lacking the runtime names Microsoft's own download page, Q-114); no second, builds-only repository: until this repository goes private the Scheduler reads its public releases, and on that day the Scheduler signs in with a key (a new agreement first; nothing built for it now); the version as above.

### Which kind a build is (Q-114)

No manifest field says it (format 1 is agreed and unchanged). The rule: a build whose `BUILD-MANIFEST.json` file list has no `runtime/vcredist/` entry (any letter case) is a build without Microsoft's installer; one with such an entry carries it (`carriesVcRedist` in `scripts/lib/bundled-components.cjs`). Every published release is a build without the installer (`npm run package:windows -- --without-vc-redist`); the development build CI makes carries it. An update pack between the two kinds is never made: the installer's absence is a change under `runtime/`, so `pack` answers `RELEASE_PACK_RUNTIME_CHANGED` and the full parts are used (tested). Q-090 and the Scheduler may rely on this rule.

`scripts/release-publish.cjs decide` (library `scripts/lib/release-publish.cjs`) reads GitHub with `gh api` (read only) and answers one fixed code; it writes nothing. Exit 0 publish, 2 do not, 1 failed.

| Code | Meaning |
|---|---|
| `PUBLISH_GO` | publish, with `version=<v> tag=engine-<v>` |
| `PUBLISH_NOT_MASTER_PUSH` | the finished workflow was not a push to master on this repository (a fork's branch named master also finishes workflows here) |
| `PUBLISH_NOT_HEAD` | the commit is not master's current head: an older build finishing late never becomes latest |
| `PUBLISH_FORMAT_NOT_AGREED` | this document's status line does not say format 1 is agreed |
| `PUBLISH_CHECK_FAILED` | a check run (newest run per name) or a push workflow run (newest per workflow) finished other than `success`: red, cancelled, timed out, or skipped outside a whole reuse |
| `PUBLISH_CHECK_RUNNING` | one is still queued or running (the next finishing workflow asks again) |
| `PUBLISH_CHECK_MISSING` | the expected workflow (`EXPECTED_WORKFLOWS`: `master-checks.yml`), one of its two gates or a full check (`EXPECTED_CHECKS`) has no run on the commit |
| `PUBLISH_REUSE_UNPROVEN` | master skipped the full checks for its pull request's, and `decide` could not prove the match itself (exit 1, red). See `docs/adr/reuse-pr-checks.md` |
| `PUBLISH_ALREADY` | a release of this job already carries this build's count |
| `PUBLISH_NEWER_EXISTS` | a release of this job carries a larger count |
| `PUBLISH_INPUT_INVALID` | what GitHub answered could not be read whole (a list of 100 or more, a count that disagrees): 100 or more releases of any kind on this repository make both `decide` and `prune` refuse |
| `PUBLISH_SHALLOW` | the checkout is shallow, so the count of master commits (the version) would be wrong; the workflow checks out the whole history |

Only runs of the master push count: a branch pushed at the same commit, or a pull request on it, is not that push, and its check runs are left out; so are the publishing workflow's own. A check run not started yet (a queued rerun) counts as the newest of its name. `package.json` and this document are read at the commit (`git show`), never from the working tree. A test fails when a workflow that runs on master pushes (or one with a path filter on push) is added or removed without updating the expected lists.

`scripts/release-publish.cjs prune` names this job's releases to remove (`PUBLISH_PRUNE n=<n> <tags>`): the newest 5 published ones are kept, and a draft newer than all of them (a publish under way); every other release tagged `engine-<major.minor.patch>-build.<count>` is named. A release this job did not make is never named.

### The workflow (Q-115)

Q-115's success criteria (written before the work, from the row): a workflow runs when each check workflow of a master push finishes, asks the decision and, only on its go, builds the Windows ZIP without the installer, cuts it into parts with the manifest, makes the update pack against the newest published release when there is one, runs the privacy scan on everything the release carries (a hit publishes nothing), publishes the release marked latest and removes this job's older releases so the newest 5 are kept; two finishing workflows never publish one commit twice (creating the tag refuses when it exists); a release for an older commit never becomes latest after a newer one; the first real publish is read back without a login (manifest and parts downloaded and joined to the build's SHA-256).

`.github/workflows/publish-release.yml` runs on `workflow_run` (completed, branch master) of the workflow in `EXPECTED_WORKFLOWS` (Master checks, which calls the six check workflows), listed by its name (a test keeps the two lists equal). Workflow level `contents: read`; one run at a time (`concurrency: publish-release`, nothing cancelled while it runs), so a run waiting behind a publish answers `PUBLISH_ALREADY` instead of building again. Four jobs:

| Job | Runs | Permissions | What it does |
|---|---|---|---|
| `decide` | master's checkout, whole history | `contents`, `actions`, `checks`, `pull-requests`: read | `release-publish.cjs decide` with the finished workflow's `event`, `head_branch`, `head_repository.full_name`, `head_sha`, passed through the environment only (a branch name is the pusher's text, never put in a shell line). Exit 2 is "not this one": the job passes and the others are skipped. `PUBLISH_TAG_ORPHANED tag=<tag>` (exit 1, red): the tag is there with no release of it (a run killed between claiming the tag and its cleanup); delete that tag by hand, then rerun |
| `build` | the built commit, `persist-credentials: false`, Windows, Node 22.23.4, after `reference` (Q-120) | `contents: read`, no token used | `npm run package:windows -- --without-vc-redist`; `release-parts.cjs split`; `release-upload.cjs previous` (the newest published release, fetched as the Scheduler does: `releases/latest/download/release-manifest.json` and its parts, no login, no API, joined); its BUILD-MANIFEST.json read from that ZIP; `release-upload.cjs pack`; the privacy scan against the reference (artifact `reference-files`) and with this machine's own folders; the release folder uploaded as the artifact `release-files` (kept 1 day) |
| `reference` | master's checkout, Windows, Node 22.23.4 | `contents: read`, no token used | makes the third-party files again from their pins with master's tools: the runtime staged by `scripts/bundle-runtime.cjs` (pinned downloads, without the installer), `npm ci --omit=dev --ignore-scripts` of the built commit's own `package.json` and `package-lock.json`, Node's `node.exe` and licence; `release-upload.cjs reference` lists each file's path, size and SHA-256 as the build places it (artifact `reference-files`) |
| `write` | master's checkout, whole history | `contents: write` (the only job) | joins the artifact's parts, lists the ZIP (two entries of one name: `RELEASE_ZIP_DUPLICATE_ENTRY`) and extracts it (only unzip's backslash-separator warning is tolerated); the privacy scan with master's tools, against the reference and with the hosted runner's folders; `release-upload.cjs publish`, `readback`, `prune`; on failure or cancel `cleanup` |

Anything wrong with the previous release (none yet, missing, changed, not this job's, its BUILD-MANIFEST.json missing or invalid in its ZIP) means no pack (`PUBLISH_PREVIOUS_NONE reason=<code>` or `RELEASE_PACK_NONE reason=<code>`), never a failure: the full parts are always published.

**The privacy scan** (`release-upload.cjs scan <release folder> <build folder> --sha <sha> [--private-path <folder>]... [--known-runner-paths] [--reference <reference.json>]`, library `scripts/lib/release-privacy.cjs`). This repository is public, so a release may hold only what is already public. What each place of the build is checked against:

| Place | Build job | Write job |
|---|---|---|
| Files copied from the repository (`app/<path>` is `<path>`; the root `.cmd` files, the two READMEs and the example settings from `packaging/windows/`; `licenses/SPX-LICENSE.txt` is `LICENSE.txt`) | git's blob id at the commit, as is or with CRLF read as LF | the same |
| Third-party places: `runtime/`, `app/node_modules/`, `licenses/`, `THIRD-PARTY-NOTICES.md` | each file byte for byte as the reference lists it, and every reference file present; not searched once it matches (Q-120), except `THIRD-PARTY-NOTICES.md` and `app/node_modules/.package-lock.json`, which this repository's tools and npm write and are searched for the build machine's own folders | the same, searched for the hosted runner's folders |
| The helpers compiled from tracked sources (`app/build/windows/PiRaiders.JobHost.exe`, `PiRaiders.GraphicsCheck.exe`, `PiRaiders.Tray.exe`, `PiRaiders.LivePictures.exe`; not reproducible byte for byte) | searched for the build machine's own folders | searched for the hosted runner's folders |
| BUILD-MANIFEST.json, release-manifest.json, the pack's pack.json | searched | searched |
| Anything else | refused | refused |

**Why a pinned third-party file is not searched (Q-120).** The pinned CasparCG Server download carries `casparcg-scanner-v1.4.0-win32-x64.exe`, which its makers built with `pkg` on a GitHub-hosted Windows runner: its bytes name that runner's user folder, `C:\Users\runneradmin`, which is also the user folder of this workflow's build machine. Searching it refused every publish for a path that is in the makers' own published download, not a leak of this build. So the scan compares each third-party file, byte for byte, with what the reference job makes again from the pins with master's tools (the pinned downloads, each checked against its SHA-256, and `npm ci` of the commit's lock file), and does not search a file that matches: those bytes are already public, the same on any machine. A third-party file that differs from the reference is refused (`RELEASE_PRIVACY_THIRD_PARTY_MISMATCH`) before any search. The reference list was chosen over a per-file list kept in the pins because it already exists, covers Node and `node_modules` too, and stays right when a pin moves. Files this repository makes (tracked, compiled, BUILD-MANIFEST.json, release-manifest.json, pack.json, `THIRD-PARTY-NOTICES.md`) are searched as before; without `--reference` every third-party file is searched as before.

The build machine's own folders are its checkout, temporary folder and user folder (`GITHUB_WORKSPACE`, `RUNNER_TEMP`, `USERPROFILE`); the hosted runner's folders (`--known-runner-paths`) are the same three as every hosted Windows runner has them: `C:\Users\runneradmin`, `D:\a\_temp`, `D:\a\<repository>\<repository>`. The search is the proof jobs' existing private-path match (`scripts/proof-evidence-privacy.cjs`: any letter case, either separator, JSON-escaped, UTF-16). Refusals, one fixed code each:

| Code | Meaning |
|---|---|
| `RELEASE_PRIVACY_EXTRA_FILE` | the release folder holds anything besides `release-manifest.json`, the parts it names and its pack (or one of those is missing) |
| `RELEASE_PRIVACY_COMMIT_MISMATCH` | the manifest or the build's BUILD-MANIFEST.json is of another commit |
| `RELEASE_PRIVACY_BUILD_INVALID` | the build folder does not match its own BUILD-MANIFEST.json exactly |
| `RELEASE_PRIVACY_UNEXPECTED_FILE` | a build file in none of the places above: an operator's settings, a roster, anything else |
| `RELEASE_PRIVACY_CHANGED_FILE` | a repository file whose bytes differ from the commit's by more than line ends (a file that mixes both line ends in the repository is refused, never let through) |
| `RELEASE_PRIVACY_THIRD_PARTY_MISMATCH` | a third-party file not in the reference or not byte for byte the same, or a reference file missing from the build; refused once every file is counted, and (Q-128) printed with one part per place that differs, in fixed words and counts only: `<place> changed=N line-ends-only=N missing-from-the-build=N not-in-the-reference=N`, places `node`, `runtime`, `notices` (`THIRD-PARTY-NOTICES.md`), `dependencies`, `dependencies-lock` (npm's `app/node_modules/.package-lock.json`), `licenses`, joined by ` ; `; `line-ends-only` counts the changed files that match their pin once CRLF is turned to LF or LF to CRLF. Never a path or a file name |
| `RELEASE_PRIVACY_PRIVATE_PATH` | a searched file names one of the folders above |
| `RELEASE_PRIVACY_PACK_MISMATCH` | the pack is not readable, not of this version and commit, its BUILD-MANIFEST.json is not this build's byte for byte, or a file it carries differs from its record (so every file a pack carries is a scanned build file) |

**Why npm's hidden lock file differed (Q-130).** The first publish run that printed the place (master `2d57c59`) said `dependencies-lock changed=1 line-ends-only=1 missing-from-the-build=0 not-in-the-reference=0`: only `app/node_modules/.package-lock.json`, and only its line ends. npm (10.9) writes that file with the line ends of the `package.json` it reads. The build job's checkout on the hosted Windows runner (`core.autocrlf` on) wrote `package.json` with CRLF, and the build copies it into the bundle's `app/` before its `npm ci`, so the hidden lock file came out CRLF; the reference job reads both files with `git show` (as git stores them: LF), so its copy was LF. (Q-128's note that a CRLF `package.json` changes nothing was wrong: on Linux, `npm ci` with only `package.json` in CRLF writes the hidden lock file in CRLF, with only `package-lock.json` in CRLF it does not.) The fix is in `.gitattributes`: the root `package.json` and `package-lock.json` are checked out with LF on every platform, so both jobs give npm the same bytes; the scan is not loosened. `tests/release-upload.test.cjs` checks out both files as a Windows checkout would (`core.autocrlf=true`) and fails on the old attributes.

It prints `RELEASE_PRIVACY_CLEAN files=<n> tracked=<n> thirdParty=<n>[(pinned)] compiled=<n> searched=<n>`.

**Publishing** (`release-upload.cjs publish`, library `scripts/lib/release-upload.cjs`), in order; a state file records what this run made, each step before it is sent:

1. **The claim:** create the tag `engine-<version>` at the commit (`POST git/refs`). GitHub's "Reference already exists" → `PUBLISH_TAG_EXISTS`, exit 2, nothing made; any other refusal → `PUBLISH_TAG_FAILED` (red).
2. A **draft** release on that tag; its id is kept. The parts, the pack and the manifest (last) are uploaded to the draft by id; each upload's name and size are checked, and its content before anything is public: GitHub's `digest` when the answer carries one, else the draft's file read back by its asset id with the job's token; a difference is `PUBLISH_UPLOAD_MISMATCH`.
3. **The last look** (`liveDecision`): master still at the commit and no published release of this job with this count or a larger one. Otherwise the draft and the tag are deleted, `PUBLISH_NOT_HEAD` / `PUBLISH_NEWER_EXISTS` / `PUBLISH_ALREADY`, exit 2.
4. Made **live and latest** by id (`draft: false`, `make_latest: true`); `/releases/latest` is read up to 5 times (3, 6, 9, 12 s apart) until it is this release (`PUBLISH_NOT_LATEST` otherwise) or a newer build of this job. A newer build that went live between the last look and this step stays latest (marked latest again if needed); this one stays published: `PUBLISH_LIVE_NOT_LATEST tag=<tag> files=<n>`. Otherwise `PUBLISH_LIVE tag=<tag> files=<n>`.
5. **The read-back** (`readback`): every file downloaded through `https://github.com/<repo>/releases/download/<tag>/<name>` with no login (a few tries), each checked against the manifest, the parts joined to the build's SHA-256: `PUBLISH_READBACK files=<n> bytes=<n> sha256=<hex>`. The content was already checked on the draft (step 2); this proves a reader without a login gets it. A release that fails here is deleted by the cleanup.
6. **Prune** (`prune`): this job's releases beyond the newest 5 deleted by id, then their tags. Another release or tag is never touched.

**On failure or cancel** (`cleanup`, the job's `if: failure() || cancelled()` step, and the same inside `publish`): this run's release is deleted by id and the tag it created is deleted, unless the read-back passed; a rerun can then publish. Cleanup runs once: a second one, or one after the tag was found taken, deletes nothing (so it never deletes a tag another run claimed). A claim whose answer was lost deletes the tag only when it points at this commit and no release but this run's is on it. A run killed before its cleanup leaves the tag: the next `decide` says `PUBLISH_TAG_ORPHANED` (above).
