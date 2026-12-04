# Published parts: the Engine build in parts the Scheduler can fetch

Q-089 (the owner's Dec 3 words: "propose a solution so updating the ndi engine is less painful ... since GitHub is blocked on that machine"), split on 2026-12-04 (fence 190) into Q-103 (this format and the tool), Q-104 (the small update pack) and Q-105 (CI publishes a release for every green master commit, newest 5 kept). The Scheduler's side is its row Q-079: it fetches a release and puts it in the exchange folder the playback PC already syncs; the Engine's side that installs it is Q-090.

**Status: format 1 is proposed, not agreed.** Neither side depends on it until the Scheduler agrees (its row Q-079). A change after that is a new `formatVersion`, never an edit of format 1.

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
- `version` and `pack.appliesTo`: `major.minor.patch`, optionally `-` and dot-separated letters and digits (no spaces, no slashes). How CI chooses it is Q-105's to write down here.
- Every `name`: 1 to 128 characters of letters, digits, `.`, `_`, `-`, starting with a letter or digit (no folder, no drive), not ending in a dot, not a Windows device name with or without an extension (`CON`, `PRN`, `AUX`, `NUL`, `COM0` to `COM9`, `LPT0` to `LPT9`), and not `release-manifest.json`. Part names, and the pack's name, are unique ignoring case.
- `partBytesMax` at most 40,000,000; every part 1 byte to `partBytesMax`; 1 to 99 parts; their bytes add up to `build.bytes`.
- The build is the parts joined in the listed order; its SHA-256 is `build.sha256`.
- `pack` (Q-104, only when just the PiRaiders code changed since `appliesTo`): one file of at most 40,000,000 bytes that turns the build of version `appliesTo` (whose `build.sha256` is `appliesToBuildSha256`) into this one. The full parts are always there too.

## Trust

The manifest is not signed. It is safe to rely on only while its source is trusted (this repository's own release, fetched by the Scheduler). The SHA-256s prove the parts make the build the manifest names, not who wrote the manifest. Signing, or checking a signature, belongs to the row that installs a downloaded build (Q-090: a version is acted on only with a note signed by this machine's pairing key).

## What a release holds (Q-105)

`release-manifest.json`, the parts, and the pack when there is one; program files only, read without a login; nothing for a commit with a red or missing check. The repository is public: no student data, district names, Drive ids, hostnames or keys; the privacy scan runs on everything a release carries. No release is published in format 1 until the Scheduler's side (its row Q-079) has agreed the format in writing in both repositories, so the first published release never becomes the contract by accident.
