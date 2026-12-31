# Exchange setup (item 5b)

Part 5b-1 (2026-11-23, fence 73). The operator's one setup step for a source machine, run on the PC before the first Game Day:

    node scripts/piraiders-setup.cjs --machine <absolute path to machine.json>

## What it does, in order

1. **machine**: loads the machine file with the real loader (`loadGameDayMachineConfig`); a file without a `source` block, or any object the loader did not make, is `SETUP_MACHINE_NOT_SOURCE`.
2. **source**: the media root must resolve to the retained canonical spelling (`SETUP_SOURCE_UNAVAILABLE`, `SETUP_SOURCE_ROOT_MISMATCH`). Same comparison as the source service (case-insensitive on Windows).
3. **feed**: feed and catalog are read from the canonical spelling and validated with the retained binding by the catalog reader; another feed is `SETUP_FEED_BINDING_MISMATCH`, anything else `SETUP_FEED_<reader code>`.
4. **journal**: missing, it is made (its parent folder too) and the binding confirmed (`initialized`); there without a binding, the binding is confirmed (`bound`); there with this binding, nothing changes (`present`). Another store id or an empty folder is the journal's own code (`JOURNAL_INVALID`); another binding is `SETUP_JOURNAL_BINDING_MISMATCH`.
5. **approvals**: missing, an empty list is made (`initialized`); there, nothing changes (`present`); another store id is `APPROVAL_INVALID`.

Nothing is made before steps 1 to 3 pass. A store that is there is never reinitialized, repaired or replaced: the operator decides. A half-done setup (journal without binding, or without an approval list) is finished by running it again.

## Offline pins (5b-3)

Part 5b-3 (2026-11-23, fence 75). After a button has been confirmed on the PC and prepared online once (the cache holds its pictures) (since Q-085, 2026-12, the PC confirms and loads each selection the Scheduler assigns to it by itself: its game shows Ready on Game Day; nobody presses Approve or Prepare):

    node scripts/piraiders-setup.cjs --machine <absolute path to machine.json> --pin-offline

It runs steps 1 to 5 first (so it needs the exchange folder, `SETUP_SOURCE_UNAVAILABLE` without it), then step 6, **offline**, through the source service (`pinOfflineSelections`; no screen or route calls it). For each of this machine's current confirmations (same provider, binding and machine-policy fingerprint) it inspects the button in the source and:

- not eligible (cancelled or finished): `ineligible`, nothing written;
- not complete, or no verified cache snapshot of exactly the current playback (feed, epoch, selection, tuple and playback fingerprint; every snapshot is checked by the cache loader): `notPrepared`, nothing written, an older pin stays;
- already pinned to that snapshot and playback: `unchanged`;
- otherwise it appends the same confirmation (window, machine policy, confirmation) with `offline: {snapshotId, playbackFingerprint}`: `pinned`. The confirmation is still good for online startup.

Just before each write it rereads the list: if the confirmation is no longer exactly the one it inspected (revoked or confirmed again meanwhile), it writes nothing and answers `APPROVAL_CONFLICT`. While another owner in the same process holds this machine's source boundary it is `SETUP_SOURCE_IN_USE`. The cache scan stops at 512 snapshot folders (`OFFLINE_PIN_CACHE_TOO_LARGE`). The answer adds `done.offline: {pinned, unchanged, notPrepared, ineligible}`, counts only.

**Cached startup.** The approved list reads only the approval list. When an approved button has an offline pin and the media root does not resolve at all (the exchange folder is gone), its profile asks for cached startup with that pin; with the folder there it stays a source startup, and a folder that resolves elsewhere stays a source startup and is refused. The startup mode is part of the catalog revision. The provider and the revalidator still decide: the approval must hold exactly that pin (`OFFLINE_AUTHORIZATION_REQUIRED` otherwise), the snapshot is verified again from the cache. A new PC confirmation (a changed window) writes no pin, so the button needs `--pin-offline` again before it can start offline; a revoke removes it.

## What it prints

One JSON line: `{ok, step, code, done}`, where `done` names the steps passed and what happened to each store. No path, store id or feed id. Exit 0 done, 1 refused, 2 wrong arguments (`SETUP_USAGE`).

## In the Windows ZIP (5f-1)

Part 5f-1 (2026-11-26, fence 98). The ZIP packages `scripts/piraiders-setup.cjs` and `scripts/piraiders-diagnose.cjs` (the build refuses without them), a source-mode machine example `app/config/piraiders-app.source.example.json` and two root entries beside `Launch-PiRaiders.cmd`: `Setup-PiRaiders.cmd [--pin-offline]` and `Diagnose-PiRaiders.cmd`. Each runs only the bundled Node with `--machine` set to the fixed `app/config/piraiders-app.json` and refuses any other argument (exit 2). The example's ids, folders and NDI runtime folder are `<REPLACE: ...>` placeholders that the loader refuses, so a copied example never runs with shared ids. Tests: `tests/windows-bundle-commands.test.cjs` (selection, templates, both entries' fixed lines, the example refused as shipped, accepted with every placeholder replaced and refused with any one left). Linux only; the Windows run of the entries is 5f-3.

Part 5f-2 (2026-11-26, fence 99): the ZIP's root also holds `OPERATOR-CHECKLIST.md` (`packaging/windows/`), the evaluation steps in order with each command's success output and the first thing to do on each refusal code. `tests/windows-operator-checklist.test.cjs` keeps it honest: every code it names is a literal of the setup, diagnose or launch command (or a store code setup forwards), every refusal code of those commands has its line, every Game Day control it names is on the page. The ZIP has no manifest-check command yet (Q-013).

## Not here

- The linked source root rule (5b-2): setup checks the resolved spelling and reads from it, so it accepts a media root reached through a link, while the reader refuses one when the service reads through the alias. 5b-2 decides.
- 5b-4 (2026-11-23, fence 76): the Windows exchange activation job now sets up its stores with this command (twice), pins with `--pin-offline` and proves a cached start with the exchange folder gone on hosted Windows with real Caspar and NDI software output (`EXCHANGE_ACTIVATION_WINDOWS_PROOF.md`, step 6). Same-machine CI evidence only.
- A pin to an older playback stays when the button's current playback is not prepared; cached startup then plays that older, verified snapshot. Not decided further here.
- Store ids are written into the machine file by whoever writes it; setup does not generate or change the machine file.
- No screen, route or source write. Nothing about Windows, the stadium PC or the board is shown by these tests.

## Tests

`tests/exchange-setup.test.cjs`, 6 tests on real temporary stores with the synthetic exchange documents of the activation fixture: first run and an unchanged second run; the command's printed answer and exit codes; machine without a source and a non-loader copy; absent and redirected roots, a foreign feed and a broken catalog making no store; foreign, empty and wrongly bound stores refused and left as they were; half-done setups finished. Each guard (loader check, root check, feed check, binding check, "missing only" for both stores, the binding confirmation) was removed in turn and at least one test failed every time.

`tests/exchange-offline-pins.test.cjs`, 6 tests (5b-3), same stores and fixture (the fixture gained `eligible: false` and `generation: 2`, the same button with its pictures reversed; its default output is unchanged): pin by the command, an unchanged second run, online startup kept, then with the folder renamed away a manager over the service prepares in cached mode, the cached pictures come in the source order, Next, Next and Stop dispatch; a missing pin, another snapshot id or playback, a changed approval and a revoke each refuse cached startup, and pinning refuses with the folder gone; nothing pinned for an unprepared button, a cache of an older playback, another machine's confirmation or an ineligible button; a cache over the scan bound refused with its own code; a revoke during pinning wins. Each guard (eligibility, playback match, machine-policy filter, the reread before the write, the scan bound's code, "folder gone", "pin present", startup in the revision) was removed in turn and a test failed every time; all fail on the code before 5b-3.

## Start at sign-in (Q-059)

`scripts/lib/autostart.cjs`. Setup (never Diagnose) can put a shortcut `PiRaiders.lnk` in the signed-in user's Startup folder (`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`, from `APPDATA`); it runs the extracted root's `Launch-PiRaiders.cmd --at-sign-in`, minimized (window style 7), in the extracted root. Chosen on the row's lean: the per-user Startup folder, not a Task Scheduler logon task (needs an administrator, harder to see or turn off) or a service (cannot open a browser on the desktop). Windows lists it in Task Manager › Startup apps.

- **Writing and reading:** the shell's own `IShellLinkW` and `IPersistFile` (wide-character), from fixed C# compiled by `Add-Type` in `System32\WindowsPowerShell\v1.0\powershell.exe`, sent as `-EncodedCommand`; the shortcut file, target and folder enter only as environment values, so spaces, Unicode and `!` are data. The answer is base64 of UTF-8 JSON. Removing is a plain file delete of `PiRaiders.lnk` (never a folder of that name). The first version used `WScript.Shell`; on hosted Windows it wrote nothing for a path with Unicode outside the ANSI code page (PR #189, error not captured). A PC where PowerShell cannot compile with `Add-Type` (locked-down language mode) gets `AUTOSTART_FAILED`.
- **States:** `on` (target and working folder are this root's, compared without case on Windows), `off` (no file), `moved` (another folder's), `unknown` (no usable Startup folder, not a regular file, or unreadable). Setup prints `{state, change}`; Diagnose `{state}`.
- **Setup:** `--autostart on|off` sets it without asking; otherwise, when the state is `off` or `moved`, an interactive console is asked once (the VC++ question's reader, 5 minutes = no); `--pin-offline` never asks. `on` requires the launcher file to exist and is read back after writing; anything else is `failed`, exit 1, with `AUTOSTART_FAILED` (or `AUTOSTART_UNAVAILABLE` without a Startup folder) on stderr.
- **A second launch** is the launcher's own: `APP_PORT_BUSY` before anything is spawned (`tests/piraiders-app.test.cjs`). With `--at-sign-in` (only the shortcut passes it) that refusal exits 3 and the entry skips its key wait, so no minimized console is left waiting; every other refusal and every launch without the flag keeps exit 1 and the wait. A shortcut without that argument reads `moved`.
- **Tests:** `tests/autostart.test.cjs` (fake Startup folder and shell on Linux; on hosted Windows a real shortcut in a temporary profile folder is written, read back, opened by the shell, replaced and removed). A real sign-in on the stadium PC is a manual gate.

## The machine file written by Setup (Q-077)

`scripts/lib/machine-file-setup.cjs`, called by `piraiders-setup.cjs` only when the fixed `app/config/piraiders-app.json` does not exist and Setup runs without `--pin-offline` or `--autostart` (the entry still refuses a missing file with either option). An existing machine file or `config.json` is never replaced (changing the playback system is below; adding the `courier` section is its own step: `COURIER_MODULE.md`, #325).

- **The exchange folder:** each drive letter's `My Drive` and its `PiRaiders` folder (the Scheduler's own), and in each the exchange at the place `exchangeOf` names (`docs/adr/exchange-place.md`), with `To Engine` holding `feed.json` (A to Z on Windows, probed together, each probe bounded to 5 s; none elsewhere), the same real folder counted once. One: used. Several: a numbered list. None: the fixed sentence and a prompt for a pasted path (the `To Engine` folder or the exchange folder holding it; Explorer's quotes taken off). `mediaRoot` and `expectedCanonicalRoot` are both the folder's real full path (`fs.realpath`), so the source step answers `direct`; JSON escaping is `JSON.stringify`'s.
- **The feed:** `feed.json` through the Engine's safe read (`exchange-safe-read.cjs`, 64 KiB), the reader's feed rule; a refusal is `SETUP_FEED_<code>`, before the confirmation is asked.
- **Store ids:** two `crypto.randomUUID()`; equal ids (only a broken generator) write nothing.
- **Which playback system (Dec 30, 2026):** `From Engine/paired.json` (the Scheduler's contract 8.2, `scripts/lib/paired-systems.cjs`) names each paired playback system with its folder. Setup lists its NDI Playback Engines by name and asks which one this PC is, also when there is one, since that one may be another PC. None yet: it says to press Pair…, and Enter looks again (30 minutes for an answer; `S` or no console goes on without). A chosen one whose folder Drive has not brought is not taken. The answer also decides the `courier` section's board, so nothing is asked twice. The state directory is `private/reports`, or `private/reports-<first 8 of the installation id>` when another system's key is in `private/reports`.
- **Setup again (`scripts/lib/reports-section-setup.cjs`):** without arguments, on a machine file that has no `source.reports`, or when the list has several Engines or not this PC's, the same question; Enter keeps what is there. It changes `source.reports` (and `courier.boards` when that is only the old system's board), checks the new file with the loader beside the old one and renames it over. The answer has `reports` `{state, change, code}`.
- **A code of another system:** the report writer's `pair` refuses a code whose key number and check are another entry's (`REPORT_PAIRING_CODE_OTHER`), and one whose key number is lower than this system's own in the list (a code from before Pair again…, `REPORT_PAIRING_CODE_INVALID`); the pairing there is stays. A missing, unread or slow list, or a code in no entry, pairs as before.
- **Reports, without that list:** the folders under `From Engine` beside `To Engine` whose names are lowercase UUID v4 (the writer's installation id rule; other names are not leaves). One: `source.reports` = `{folder: <its real path>, stateDirectory: "private/reports"}`. Several: a numbered list. None: as above. The console uses `>` and `...` for the Scheduler's menu path, since a Windows console may not show `›` or `…`.
- **Confirm:** the exchange folder, feed id, epoch and reports folder (or off) on stderr, then `Write this machine file? (Y/N)` (an interactive console only; 5 minutes, end of input or anything but `Y` is no: `MACHINE_FILE_DECLINED`). A bad list number is `MACHINE_FILE_NOT_CHOSEN`.
- **Writing:** the shipped `piraiders-app.source.example.json` with only its placeholders replaced (bench-test's `sourceMachineFromExample`, the same as `Test-PiRaiders.cmd`) and `source.reports` when found; no remote Game Day addresses. It goes to a new temporary file beside the target, is loaded by the real loader (`MACHINE_CONFIG_INVALID` and removed if refused), then `config.json` from `spx-app.example.json` when missing (with `DATAROOT`, `LOG`, `events`; a later refusal takes back what this run wrote), then the temporary file is hard-linked to the target name (never over an existing file) and removed. The JSON answer is `"step":"machine-file"` with the code on a refusal, or the usual Setup answer with `machineFile` `written` (no `machineFile` when the file was there, so that answer is unchanged).
- **Tests:** `tests/machine-file-setup.test.cjs` (Linux: injected drive roots and console: one, several, none and a pasted path, a folder without the feed, a bad feed, reports none, one and several, an existing file untouched, N and no answer, a loader refusal; Windows CI: a `subst` drive letter found by the default search, the loader accepting the file). Google Drive for desktop itself is not tested.
