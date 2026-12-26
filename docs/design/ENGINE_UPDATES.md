# The Engine updates itself (Q-090)

The owner's words (Dec 3, 2026): "propose a solution so updating the ndi engine is less painful", and the same day: "I need the automatic installs to come nice and quick while we're working on it together and testing. Maybe there's a setting somewhere that switches it to safe update mode", and "Make sure the courier doesn't break with all these changes". The Scheduler's side is its row Q-079 (its contract document `docs/engine/Q-079-engine-updates.md`): it copies each published build (RELEASE_PARTS.md, format 1) into the exchange folder and marks it complete with a note signed for each paired Engine. This side reads that note and installs, never near a game.

Q-090 was split on 2026-12-12 (claim fence 241) into six parts, each Size S:

| Part | What |
|---|---|
| Q-145 | The note and the folder check: which version may be installed (this section, built) |
| Q-146 | When to install: Fast or Safe, and every hold before a game (Engine and courier lists) (section "When to install", built) |
| Q-147 | Unpack beside: the new version made from the parts or the pack, this PC's own state kept (section "Unpack beside", built) |
| Q-148 | The switch and going back: the watcher restarts into the new version, or goes back by itself (section "The switch", built) |
| Q-149 | The app does it; split on 2026-12-17 (fence 264) into Q-155 the look every minute (section "The look", built), Q-156 wired into the running app and the restart (section "The running app", built), Q-157 Update now, Q-158 the words and Diagnose |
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
- **Pack** (`kind: pack`): the manifest has a `pack` whose `appliesTo` is the note's; it applies to exactly the installed version and build SHA-256 (`UPDATE_PACK_NOT_FOR_THIS`: also for a build installed by hand until its record is written, see The look); its size, then its SHA-256 (`UPDATE_PACK_MISSING`, `UPDATE_PACK_MISMATCH`). Unpacking it, and every file it makes, is checked again by `applyPack` (Q-147).
- **Q-145's verdict is not trusted at install time.** Its checks read each file by path after an `lstat`, and a file can be swapped for a link or changed after it was checked. So Q-147 re-verifies each part, the pack and the manifest when it unpacks (opened once, still a regular file, size and SHA-256 again from those same bytes) and installs nothing that differs; `UPDATE_READY` only says which version to try.

## Which version

The 64 newest folders under `Engine updates` whose names are versions and that are above the installed version (the Scheduler's order: semver, `-build.10` after `-build.9`), newest first. The first that passes every check is offered (`UPDATE_READY` with its version, kind, mode, `now`). Each newer one that failed is listed in `refused` with its version and code, so Diagnose can say why (Q-149). Nothing at or below the installed version is ever offered. A link, a file or a name that is not a version under `Engine updates` is never read as a version.

Other answers: `UPDATE_NONE` (nothing to install; also when the folder is not there yet), `UPDATE_NOT_PAIRED` (no pairing key: nothing can be checked, so nothing is installed), `UPDATE_FOLDER_UNREADABLE`. `UPDATE_NOTE_MISSING`: the Scheduler has not finished copying that version, or it was written for another PC only. Answers never carry a path, a key or a mac.

## When to install (Q-146)

`scripts/lib/engine-update-timing.cjs`, `decideInstall`: pure, the clock and this PC's UTC offset for that instant passed in (Q-149 passes `-new Date(now).getTimezoneOffset()`, so a change to or from daylight time is read at each look). It answers `install` (`UPDATE_INSTALL`), `wait` with one fixed reason, or `ask` (`UPDATE_ASK_GAME_SOON`), and the mode it read (`fast` only for exactly `fast`; else `safe`). Never a game, a time or a path. The first that applies wins:

1. A clock or offset it cannot use (`UPDATE_WAIT_CLOCK`); game lists not read, or a game window it cannot time, including a date that is not on the calendar such as 30 February or a time of 24:00 (`UPDATE_WAIT_GAMES_UNKNOWN`). The safe side, as the courier's own `hold.js` holds what it cannot time.
2. A game on, from its start until its end, on the Engine's list (each event's `productionWindow`) or on any of the courier module's applied lists (`courierWindows(lists)` reads their `windows`): `UPDATE_WAIT_GAME_ON`. Also with Update now and a yes.
3. Anything on the output, media loading, a file being copied, a courier pass under way: `UPDATE_WAIT_ON_OUTPUT`, `_LOADING`, `_COPYING`, `_COURIER_PASS`. Each holds unless it is exactly `false`, so a state not known holds.
4. A game starting within 2 hours (exactly 2 hours before included): `UPDATE_WAIT_GAME_SOON`; with Update now, `UPDATE_ASK_GAME_SOON` first, and a yes (`confirmed`) installs.
5. Update now installs in either mode. **Fast** installs at this look, however recently it installed. **Safe** installs only from 01:00 to 05:00 local time (`UPDATE_WAIT_NIGHT` outside it), and at most once a night: an install at or after tonight's 01:00, or one dated after now (the clock went back), holds it (`UPDATE_WAIT_INSTALLED_TONIGHT`). Only now's offset is known and a change to or from daylight time can fall between tonight's 01:00 and now, so an install in the hour before tonight's 01:00 holds too: on the night the clocks go back, 01:30 daylight time then 01:10 standard time is one night, not two.

Back-end choices (not what the operator sees): the night window 01:00 to 05:00 (after a late game and its 2-hour hold, before a morning event's); a game that is on is never asked about, even with Update now, since the owner's rule is "never disturb a game"; Fast counts no earlier installs. Q-149 calls it at every look and shows the reason in plain words.

## Unpack beside (Q-147)

`scripts/lib/engine-update-unpack.cjs`, `unpackBeside({ exchangeFolder, update, installedRoot, outDir, installed })`: `update` is Q-145's `UPDATE_READY` answer, `installedRoot` the running build's folder (the one holding its `BUILD-MANIFEST.json`), `outDir` a new folder beside it (same parent, another name; anything else is `UPDATE_OPTIONS_INVALID`, thrown). It answers `UPDATE_UNPACKED` with the version, kind and counts, or one fixed code; never a path.

1. **Nothing trusted from Q-145 but the signed values.** The manifest is read again from one open handle (a regular file, not a link; the handle's own size and identity are the `lstat`'s) and its SHA-256 must still be the note's `manifestSha256` (`UPDATE_MANIFEST_CHANGED`), its version, commit and build SHA-256 the note's (`UPDATE_NOTE_MISMATCH`).
2. **Full build:** each part opened once the same way, its size, its SHA-256 and the whole build's SHA-256 computed from the very bytes written into the joined ZIP (`UPDATE_PART_MISSING`, `UPDATE_PART_MISMATCH`, `UPDATE_BUILD_MISMATCH`). It does not call `joinParts`, which checks each part by path and then reads it again. The ZIP is then read from that joined file, one entry at a time (stored or deflated; no encryption, no ZIP64; one top folder; every name a safe bundle path): its `BUILD-MANIFEST.json` first (the release's commit), then exactly the files it lists, each never inflated past its listed size and its SHA-256 checked as written (`UPDATE_BUILD_INVALID`).
3. **Pack:** only for exactly the installed version and build SHA-256 (`UPDATE_PACK_NOT_FOR_THIS`, also for a build installed by hand); the pack read once, its size and SHA-256 checked over the bytes copied into the work folder (`UPDATE_PACK_MISSING`, `UPDATE_PACK_MISMATCH`), then `applyPack` on that copy (`UPDATE_INSTALLED_CHANGED` when the running build no longer matches its own manifest, `UPDATE_PACK_INVALID`). Its memory note above still holds.
4. **Read back:** the new folder must hold exactly `BUILD-MANIFEST.json` and the files it lists, each its size and SHA-256 read from disk (`UPDATE_RESULT_MISMATCH`).
5. **This PC's state is carried, never taken from the build:** every file and folder in the running folder that its own `BUILD-MANIFEST.json` does not list (the machine file and settings under `app/config/` and `app/config.json`, the pairing and report counter, approvals and journal under `app/data/`, prepared media, cache, events, logs, and the courier module's state folder with its Previous folder and report counter), copied by reading each file once and checking the copy against the bytes read. Not carried: `app/installed-version.json` (written new) and `runtime-software/` (the software copy of Caspar, rebuilt from the new build's Caspar on its first software start). A state file where the new build has a file (any letter case) is `UPDATE_STATE_CONFLICT`; a link or anything that is not a file or folder is `UPDATE_STATE_UNSUPPORTED`. State kept outside the Engine's folder (an absolute path in the machine file) is not touched. A build file the PC changed is the build's: the new build's copy replaces it.
6. **Recorded:** `app/installed-version.json` (`piraiders-engine-installed`, format 1: version, commit, build SHA-256). `readInstalled(root)` gives Q-145's `installed` from it, only when its commit is that folder's own build's; a build installed by hand gets one at a look, only when it is proven to be that release to the byte (`docs/adr/engine-look.md`); until then only a full build above the version whose note names its commit is offered to it, and nothing while no note does (Q-159).
7. **Nothing half-made:** all of it is made in a hidden work folder beside the new one (`.<name>.<pid>.<random>.unpacking`) and renamed to `outDir` only at the end; any refusal or failure removes the work folder. The running folder is only read; the version before stays until the next update (removing older versions is Q-148's). A process killed midway can leave the hidden work folder; it is never taken for a build.
8. **Space:** before anything is written, free space on that drive must cover the joined ZIP (or the pack and the installed build's size) plus the state plus 256 MiB; again once the build's own size is known from its manifest. Not enough, a free space that cannot be read, or a full disk midway: `UPDATE_NO_SPACE`.

**For Q-148:** the state can change while the old version runs, so `carryState(fromRoot, toRoot)` is exported: it copies the state into a work folder in `toRoot` first, then replaces whatever `toRoot` holds that its manifest does not list (an earlier carry), never `runtime-software/`, the installed-version record or the switch record; a carry that cannot finish leaves `toRoot` as it was. Q-148 runs it after the old version stopped and before the new one starts, and the other way when it goes back, so the report counters continue where they were. A machine file whose state paths are absolute is outside both folders and needs nothing.

## The switch (Q-148)

`scripts/lib/engine-update-switch.cjs`; why it is built so: `docs/adr/engine-switch.md`. The folder extracted by hand stays the entry: its app entry reads `app/engine-switch/record.json` (`piraiders-engine-switch`, format 1; never carried) and runs itself or the current version beside it as a child.

- `requestSwitch({home, to, timing})` (Q-149, after `unpackBeside`): `to` a folder beside home with its `installed-version.json`; only when settled (`SWITCH_BUSY`, `SWITCH_TARGET_INVALID`); `timing` is `decideInstall`'s input, asked again: anything but install writes nothing and answers its code. The record keeps a quiet time (until the next game, at most 30 minutes). The app then ends and the tray's watcher starts it again.
- `prepareStart({home, now})` at each start: a pending switch carries the state again and starts a 5-minute trial (`SWITCH_TRIAL`); a carry that fails is `UPDATE_SWITCH_FAILED` and nothing switches. A trial past 5 minutes goes back (`UPDATE_DID_NOT_START`), state carried back. Outside the quiet time (or a clock before it) nothing is disturbed: a pending switch is dropped (`SWITCH_REQUEST_EXPIRED`) and a trial keeps the version that was running (`SWITCH_TRIAL_KEPT`).
- `runVersion`: the trial ends when the new version prints `controller-available` and answers `GET /game-day/internal/alive` (no Diagnostics pass); else it is stopped at the 5 minutes and goes back, only inside the quiet time. A version on trial that cannot start, ends before it answered (not by the tray closing) or is gone goes back at any time: nothing of it is running. A settle that cannot be written is tried again.
- `wentBack` `{from, to, code, at}` in the record is what Q-149 shows ("Went back to 1.4.2: the update did not start"). Codes go to home's app log.
- `removeOld({home})` before the next unpack: removes the version before and failed ones, never home or the current one.

## The look (Q-155)

`scripts/lib/engine-update-look.cjs`, `createUpdateLook({home, root, context, timingInput, courier, restart})`; why it is built so: `docs/adr/engine-look.md`. One look at start and a minute after each: check (Q-145, read again only when the folder, the pairing or the installed version changed; a newer version refused by a read that may fail only now is read again alone, with the check's `only` option), the record (`SWITCH_BUSY` while a switch is pending or on trial), when (Q-146), `removeOld`, unpack into `PiRaiders-Engine-<version>` beside home (Q-147), `requestSwitch` with the timing input gathered again (Q-148). Only then the courier module is closed (its pass finishes first), the timing asked again, and the app restarts; a refused switch removes the folder it unpacked, and a switch whose quiet time passed during the pass, or a restart that fails, is dropped and the courier reopened. A failure after the unpack waits 5 minutes, doubling to 6 hours, before the same offer is tried again (`UPDATE_WAIT_RETRY`). An installed version that cannot be read now skips the look (`UPDATE_INSTALLED_UNREADABLE`). A version that went back waits for a newer one or Update now (`UPDATE_WAIT_WENT_BACK`). `status()` keeps codes, versions and the mode for the words (Q-158).

## The running app (Q-156)

`scripts/lib/engine-update-running.cjs`, `startRunningLook`; why it is built so: `docs/adr/engine-running-look.md`. The Game Day server starts the look for a source machine inside an extracted build: the exchange folder and this PC's id from the report folder, the key from the report writer's `pairing.json`, the timing input from the games it lists (`gameWindows()`), the courier module's lists, the playback manager, the media loading and the courier pass (`passing()`). The courier is given as the source service's `courierControl` (`close` waits for the pass, `reopen` makes the module again with the same writer). The restart closes Game Day and ends the server with exit code 75; the launcher ends with 75 instead of starting SPX again, the tray's watcher (also when started from `Launch-PiRaiders.cmd`) starts home's entry again, and the entry reads the pending switch. A version kept on trial after its quiet time ends with 75 at a look where Q-146 (Fast's rules) says install, and home's entry goes back (`UPDATE_GOING_BACK`).

## The words (Q-158)

`scripts/lib/engine-update-words.cjs`, `updateView(status)`; why it is built so: `docs/adr/engine-update-words.md`. The look's `status()` becomes `{line, mode, diagnose}`: one line for the tray menu and **Settings › Updates** ("Version 1.4.2 · up to date", "Updating tonight to 1.4.3", "Updating to 1.4.3 after the game", "Went back to 1.4.2: the update did not start"), the mode the Scheduler set ("Updates: Fast (testing)", "Updates: Safe (game season)"), and for Diagnose the fixed codes of a held, failed or refused update with its version. The tray state (`/game-day/internal/tray-state`) and Diagnostics answers carry it; versions and codes are checked against their patterns, so no path or key can reach the words. With nothing waiting, the mode is read from the installed version's own signed note (`noteMode`), and a version that went back is read from the switch record at each look.

**Reports** carry that installed version with its build number (`engineVersion`, `scripts/lib/engine-own-version.cjs`), read at start; with no record of this build, the package's version alone, which says nothing about the build.

## Not decided here

What the operator sees (Q-149). The note's `completedAt` is not compared with the clock: a newer version is a newer folder, and the Scheduler rewrites the note when the mode, Update now or the key changes.
