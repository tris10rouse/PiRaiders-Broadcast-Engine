# The Engine updates itself (Q-090)

The owner's words (Dec 3, 2026): "propose a solution so updating the ndi engine is less painful", and the same day: "I need the automatic installs to come nice and quick while we're working on it together and testing. Maybe there's a setting somewhere that switches it to safe update mode", and "Make sure the courier doesn't break with all these changes". The Scheduler's side is its row Q-079 (its contract document `docs/engine/Q-079-engine-updates.md`): it copies each published build (RELEASE_PARTS.md, format 1) into the exchange folder and marks it complete with a note signed for each paired Engine. This side reads that note and installs, never near a game.

Q-090 was split on 2026-12-12 (claim fence 241) into six parts, each Size S:

| Part | What |
|---|---|
| Q-145 | The note and the folder check: which version may be installed (this section, built) |
| Q-146 | When to install: Fast or Safe, and every hold before a game (Engine and courier lists) |
| Q-147 | Unpack beside: the new version made from the parts or the pack, this PC's own state kept |
| Q-148 | The switch and going back: the watcher restarts into the new version, or goes back by itself |
| Q-149 | The app does it: the look every minute, Update now, the words on the tray and Game Day, Diagnose |
| Q-150 | Windows CI proof on the extracted ZIP, and the operator checklist (the first one by hand) |

## The note: the Engine accepts `piraiders-engine-update/1` as written

The Scheduler proposed the note on 2026-12-04 (its contract, section 3; it writes it from its release 2.235.0). **The Engine accepts it as written, with no change** (Q-145, 2026-12-12). A change is the note's `formatVersion` 2, never an edit of 1.

Where: `<exchange folder>/Engine updates/<version>/complete-<installationId>.json`, beside `release-manifest.json` and the parts (or the pack).

What the Engine checks, in this order (`scripts/lib/engine-update-check.cjs`, `noteProblem`):

1. At most 4096 bytes, a regular file (a link is not read), strict JSON (no duplicate keys, UTF-8).
2. `auth` present and `{ alg: "HMAC-SHA256", keyId: "k<digits>", mac: <64 lowercase hex> }`, else `UPDATE_NOTE_UNSIGNED`.
3. Exactly the keys `format`, `formatVersion`, `installationId`, `version`, `commit`, `kind`, `buildSha256`, `manifestSha256`, `appliesTo`, `now`, `completedAt`, `auth`, and `mode`, the only one that may be missing; each of its kind (`kind` `full` with `appliesTo` null, or `pack` with a version; `now` a boolean; `completedAt` an ISO 8601 time). Else `UPDATE_NOTE_INVALID`.
4. `installationId` is this PC's own (`UPDATE_NOTE_OTHER_MACHINE`); `keyId` is this PC's current key (`UPDATE_NOTE_OLD_KEY`: he paired again since the note was written; the Scheduler rewrites it).
5. The mac is HMAC-SHA256 with this PC's 32-byte pairing secret over JCS of the note without `auth`, compared in constant time (`UPDATE_NOTE_MAC`). The same signing as the reports (8.2 mode B). Checked on 2026-12-12 against the Scheduler's own `Core.engineUpdNote` (its `origin/main` at `82bcbac`): a note it made is accepted.
6. `version` is the folder's name (`UPDATE_NOTE_MISMATCH`).

**Mode:** exactly `fast` is Fast; a missing `mode`, `safe`, or anything else is Safe. **`now`** (Update now pressed) is passed on as written; Q-146 decides what it does.

## The files

- `release-manifest.json`: at most 64 KiB, a regular file; the SHA-256 of its bytes is the note's `manifestSha256` (`UPDATE_MANIFEST_CHANGED`), it is format 1 (`validManifest`, `UPDATE_MANIFEST_INVALID`), and its version, commit and `build.sha256` are the note's (`UPDATE_NOTE_MISMATCH`).
- **Full build** (`kind: full`): every part's size first, with no read of a part of the wrong size (`UPDATE_PART_MISSING`, `UPDATE_PART_MISMATCH`); then one pass over the parts in order that checks each part's SHA-256 and the whole build's SHA-256 (`UPDATE_BUILD_MISMATCH`). Reads are asynchronous, 1 MiB at a time, so the app keeps answering while about 440 MB is read; Q-149 reads it again only when the note changes.
- **Pack** (`kind: pack`): the manifest has a `pack` whose `appliesTo` is the note's; it applies to exactly the installed version and build SHA-256 (`UPDATE_PACK_NOT_FOR_THIS`: also for a build installed by hand, whose release version is not known; it takes a full build first); its size, then its SHA-256 (`UPDATE_PACK_MISSING`, `UPDATE_PACK_MISMATCH`). Unpacking it, and every file it makes, is checked again by `applyPack` (Q-147).
- **Q-145's verdict is not trusted at install time.** Its checks read each file by path after an `lstat`, and a file can be swapped for a link or changed after it was checked. So Q-147 re-verifies each part, the pack and the manifest when it unpacks (opened once, still a regular file, size and SHA-256 again from those same bytes) and installs nothing that differs; `UPDATE_READY` only says which version to try.

## Which version

The 64 newest folders under `Engine updates` whose names are versions and that are above the installed version (the Scheduler's order: semver, `-build.10` after `-build.9`), newest first. The first that passes every check is offered (`UPDATE_READY` with its version, kind, mode, `now`). Each newer one that failed is listed in `refused` with its version and code, so Diagnose can say why (Q-149). Nothing at or below the installed version is ever offered. A link, a file or a name that is not a version under `Engine updates` is never read as a version.

Other answers: `UPDATE_NONE` (nothing to install; also when the folder is not there yet), `UPDATE_NOT_PAIRED` (no pairing key: nothing can be checked, so nothing is installed), `UPDATE_FOLDER_UNREADABLE`. `UPDATE_NOTE_MISSING`: the Scheduler has not finished copying that version, or it was written for another PC only. Answers never carry a path, a key or a mac.

## Not decided here

When an offered version is installed (Q-146), how it is unpacked and what is kept (Q-147), the switch and going back (Q-148), and what the operator sees (Q-149). The note's `completedAt` is not compared with the clock: a newer version is a newer folder, and the Scheduler rewrites the note when the mode, Update now or the key changes.
