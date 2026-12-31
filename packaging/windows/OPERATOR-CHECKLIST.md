# PiRaiders operator checklist (evaluation bench)

## Quick test: run Test-PiRaiders.cmd

Quick test: run `Test-PiRaiders.cmd` from the extracted folder (no arguments, nothing to edit). It works only in its own new folder `app\bench-test\` with demo data and says so in its first line; your machine file, SPX config, stores and exchange folder are not touched, and a second run removes only that folder and starts clean. One thing outside that folder is the app's own and stays: on its first start with the software renderer the app makes its copy of CasparCG, `runtime-software\` beside `app\`, and keeps it for later starts (made again only when the bundled files change); the bench's first line says so, and `Verify-PiRaiders.cmd` then counts those files as extra (`extraIn`, `softwareMirror`). It prints each step's code as it finishes: Verify, a demo exchange folder, a machine file with two new random store ids, Setup, Diagnose, the app started with `--no-browser`, the demo media loaded by itself (nothing to approve or prepare), a wait of about two minutes until the demo game's warm-up begins (Ctrl+C ends it), the demo media started with one press, slides 1 to 2, Stop black, the app closed, Diagnose again. The last line is `PASS`, or `FAIL` with the failing step and its code, then the path of one plain-text summary file (codes, counts and timings only: no paths, ids, user or PC names); send that file back. Exit 0 on PASS, 1 on FAIL; Ctrl+C ends the running step and still closes what it started. `Test-PiRaiders.cmd` is in the evaluation build recorded since Q-036; the build recorded by Q-022 predates it, so compare your ZIP's SHA-256 with the current record (step 1).

Double-click is fine: started by a double-click, each of the five `.cmd` entries ends with `Press any key to close this window.` and waits for a key, after `PASS`, `FAIL` and every refusal, so its last line stays readable; its exit code does not change. Run from an open console (Command Prompt or PowerShell), from another script or from CI it never waits; the environment variable PIRAIDERS_NO_PAUSE, set to any value, turns the wait off. Tested on a hosted Windows runner with Explorer's own command line, not by double-clicking in Explorer.

- **What it proves:** on this PC, the extracted ZIP's own app, CasparCG and NDI sender run every step above with demo data, as the app itself reports each step.
- **What it does not prove:** the stadium, the display, on air or your real exchange folder; "NDI sender running" is not "received" (nothing here receives the picture).
- **On the stadium PC:** One owner bench run on the stadium PC (reported 2026-12-03, demo data) passed all 13 steps. That build came before Q-127: its bench approved, prepared and activated its demo button. Its summary, codes and timings only: VERIFY `BUNDLE_VERIFIED` files=6540 extra=0, the demo exchange, the machine file, SETUP `SETUP_DONE`, Diagnose, the app started, approve, prepare, ACTIVATE `BUTTON_ACTIVE_RENDERER_READY` slides=3, PLAY slides 1 to 2, STOP `STOPPED_BLACK` 56 ms, close, Diagnose again; 15134 ms in all. The summary names neither the build nor the renderer: a build carrying `Test-PiRaiders.cmd` (Q-036 or later), renderer not in the summary. Still not the display, on air, a soak or a receiver; "NDI sender running" is not "received".

A `FAIL` at `VERIFY`: step 1 below. Any other `FAIL`: keep the summary file and the console output, and send both back. The 11 steps below are the manual steps for the real exchange; follow them by hand only for that.

For a disposable, nonproduction Windows x64 PC only. Do the steps in order. Each step says what the command or page shows when it worked, and what to do first when it refuses. The commands print fixed codes only: no paths, ids or names. Before any of them runs, the five `.cmd` entries refuse on their own with a plain sentence and exit 2: a wrong argument, or "Bundled Node runtime is missing" (extract the whole ZIP again); Diagnose and Launch also refuse with "Application configuration is missing" (step 3), and so does Setup with `--pin-offline` or `--autostart` (without them Setup writes that file for you, step 3), Verify never does (it runs before step 3), and Test never does (it needs no file of yours). Background and limits: `README-WINDOWS.md` in this folder.

Every step here is behaviour that exists and is tested, on Linux and, where it says so, on a GitHub-hosted Windows runner. On the stadium PC only the one owner bench run (Quick test above, demo data) has run; these steps are not tested there. Windows evidence for steps 6 to 11 comes from the same application run from the source tree on a hosted runner; from this extracted ZIP, CI launches with an empty local catalog only, and runs Verify, Setup and Diagnose from the ZIP (parts 5f-3 and Q-013). If a step does not match what you see, stop and keep the console output; do not work around it.

**Not shown by any test yet:** these steps on the stadium PC (only the demo bench run has run there), Windows 10, a cold-booted PC, a synced or linked Google Drive folder as the exchange folder, NDI over a network, an NDI receiver other than the test receiver, the display's input, and anything on air. "NDI sender running" in Diagnose means this PC's sender process runs; it does not mean a receiver found it, the board shows it, or it is on air.

## Evaluation build

The evaluation build is the one ZIP that CI built from a single master commit on which every check passed; that commit, its CI run and the ZIP's SHA-256 are recorded in the source repository's `docs/operations/EVALUATION_BUILD.md`. In step 1, the ZIP's SHA-256 must match that record as well as the sidecar file; a ZIP from any other run is a development ZIP, not the evaluation build. It is not signed, not a release, not deployed and not an installer, and it was not tested on the stadium PC, the display or on air (see **Not shown by any test yet** above). The build recorded since Q-068 carries reports to the scheduler (pairing), remote Game Day and start at sign-in; the builds recorded before it (Q-036 and earlier) predate them. See step 4a and **Game Day from your work PC** below; reports are set up as README-WINDOWS.md › "Reports to the scheduler (pairing)" says.

## 1. Check the download

- Keep the ZIP beside its `PiRaiders-Development-win-x64.zip.sha256` file. Before extracting, compare the ZIP's SHA-256 with that file (for example, PowerShell `Get-FileHash -Algorithm SHA256` on the ZIP). Different: do not extract; get the ZIP again.
- Extract the whole ZIP into a new, empty, writable folder. Spaces, non-English letters and `!` in the folder path are fine. Do not run anything from inside the ZIP.
- Leave `BUILD-MANIFEST.json` and the licences as they are.
- Run `Verify-PiRaiders.cmd` from the extracted folder now, before step 3 writes any file of yours: it checks every extracted file against `BUILD-MANIFEST.json` and takes no arguments. The manifest is not signed: it finds a damaged or incomplete extraction, not a forged download (the SHA-256 comparison above is for that).

**Worked:** exit 0 and one line with the code `BUNDLE_VERIFIED` and the number of files checked, for example `{"ok":true,"code":"BUNDLE_VERIFIED","files":1234}`.

| Code | First thing to do |
|---|---|
| `BUNDLE_DIFFERS` | `differences` says which kinds were found: `missing` (a listed file is not there), `changed` (a listed file has other bytes, or is a folder or link) or `extra` (a file the ZIP did not hold), with a count of each, and `extraIn` says where the extra files are (counts only): `app` (under `app\`, such as your own files), `appLog` (the app's own log in `app\logs\`, written from its first start), `softwareMirror` (the app's own copy of CasparCG in `runtime-software\`, made on its first start with the software renderer) or `other`. Delete the folder and extract the whole ZIP again into a new, empty folder. `extra` alone after step 3, or after the app's first start, only means your own files, the app's log or the app's copy are there; run this check before step 3. |
| `MANIFEST_INVALID` | `BUILD-MANIFEST.json` is missing, unreadable or not a valid manifest: delete the folder and extract the whole ZIP again; if it repeats, get the ZIP again. |
| `VERIFY_USAGE` | Only when `app\scripts\piraiders-verify-bundle.cjs` is run directly with an argument (exit 2); use `Verify-PiRaiders.cmd` instead. |
| `VERIFY_FAILED` | A file or folder in the extracted folder could not be read (another program, such as antivirus, may hold it open), or the check stopped unexpectedly: close other programs and run it again; if it repeats, keep the console output and extract the whole ZIP again into a new, empty folder. |

## 2. Choose local or source mode

- **Local mode**: SPX and Game Day without an exchange folder. Start from `app\config\piraiders-app.example.json`. It has no events and no video output; an empty Game Day list is expected. Setup does not apply (it answers `SETUP_MACHINE_NOT_SOURCE`).
- **Source mode**: Game Day loads the media the Scheduler assigns to this PC from an exchange folder, by itself. Start from `app\config\piraiders-app.source.example.json`. Steps 4 to 11 are written for source mode.

## 3. Write the machine file and its ids

**Source mode: Setup writes it for you.** Run `Setup-PiRaiders.cmd` (double-click is fine) while `app\config\piraiders-app.json` does not exist yet. Setup looks on each drive letter for Google Drive for desktop's `PiRaiders Broadcast Exchange\To Engine` folder holding the feed file, in `My Drive` or its `PiRaiders` folder, directly or in `AppData` there; when it finds several it lists them with numbers and you type the number; when it finds none it says "Couldn't find the PiRaiders Broadcast Exchange folder in Google Drive. Is Drive for desktop running and signed in?" and you may paste the folder's full path (or press Enter to stop). It reads the feed id and epoch from the feed file, makes the two store ids, and asks which playback system this PC is, by the name it has in the Scheduler. Not in the list, or no list yet? In the Scheduler, open **Settings › General › Playback Systems**, press **Pair…** for this PC, leave its window with the code open, wait a minute for Google Drive, and press Enter here: Setup looks again. `S` goes on without it (this PC then gets no games until you run Setup again and choose it). With a Scheduler older than this list, it uses the report folder under `From Engine` instead (several: a numbered list). It prints what it found (playback system, exchange folder, feed id, epoch, reports folder or off) and asks **Write this machine file? (Y/N)**; no answer in 5 minutes is no. Only on `Y` it writes the file (and `app\config.json` with `app\DATAROOT`, `app\LOG` and `app\events` when `app\config.json` is missing), checks it, and carries on with step 4 in the same run. Anything else writes nothing: the answer is `"step":"machine-file"` with one of the codes below. Setup never replaces a machine file or `app\config.json` that is already there. It can change two things in a machine file: which playback system this PC is, and school logos and colours (step 4b). Chose the wrong playback system? Run Setup again and type the right number (Enter alone changes nothing), restart PiRaiders and enter that system's pairing code. Remote Game Day addresses stay a by-hand step (README-WINDOWS.md). Tested on Linux and on a hosted Windows runner with a drive letter made by `subst`, not with Google Drive for desktop itself.

| Code | First thing to do |
|---|---|
| `MACHINE_FILE_EXCHANGE_NOT_FOUND` | No exchange folder was found and no usable path was pasted: start Google Drive for desktop, sign in, wait until the PiRaiders Broadcast Exchange folder shows in Explorer, then run Setup again. |
| `MACHINE_FILE_NOT_CHOSEN` | A list was shown and the answer was not one of its numbers: run Setup again and type a number from the list. |
| `MACHINE_FILE_DECLINED` | You answered something other than `Y`, or nothing (5 minutes, or not run from a console): nothing was written; run Setup again from its own window and answer `Y`. |
| `SETUP_FEED_…` | The feed file in the exchange folder could not be read, or is not a feed (`SETUP_FEED_METADATA_INVALID`); the same codes as step 4: wait for Drive to finish syncing, then run Setup again. |
| `MACHINE_FILE_EXAMPLE_MISSING` | The shipped example `app\config\piraiders-app.source.example.json` is missing or changed: extract the whole ZIP again (step 1). |
| `MACHINE_FILE_WRITE_FAILED` or `MACHINE_FILE_SPX_CONFIG_FAILED` | The file could not be written in `app\config` (or `app\config.json` beside it): check the extracted folder is writable and not open in another program, then run Setup again. |
| `MACHINE_CONFIG_INVALID` | The file Setup made was refused by its own check and was not kept: keep the console output and report it; meanwhile write the file by hand (below). |
| `REPORTS_SETUP_REFUSED` or `REPORTS_SETUP_WRITE_FAILED` | The playback system could not be saved in the machine file, which is as it was: check that `app\config` is writable and the file is not open in another program, then run Setup again. |

**By hand** (local mode, or if Setup cannot find the folder):

- Copy the chosen example to `app\config\piraiders-app.json`. That exact name is the only one the three commands read.
- Leave out a `caspar` block and the NDI `runtimeDirectory` (the examples have neither): the app then uses the CasparCG, Mesa and NDI runtime in this ZIP. Nothing else needs to be installed (only the Microsoft Visual C++ Runtime, which Setup offers in step 4).
- Source mode: replace every `<REPLACE: ...>` value. The two store ids are two different new random v4 UUIDs (PowerShell `New-Guid`, twice). The feed id and the epoch come from the exchange; the epoch is a number without quotes. `expectedCanonicalRoot` is the exchange folder's real full path.
- For a new SPX bench, also copy `app\config\spx-app.example.json` to `app\config.json` (README-WINDOWS.md, step 2).
- A file with any placeholder left, or any other mistake, is refused by every command: Setup and Diagnose print `MACHINE_CONFIG_INVALID`, Launch prints `APP_CONFIG_INVALID`. Fix the file; nothing was written.

## 4. Run Setup

Run `Setup-PiRaiders.cmd` from the extracted folder, with the application closed.

**Worked:** exit 0 and one line that starts `{"ok":true,"step":"done"` with `journal` and `approvals` each `initialized` (made now) the first time. Run it again: `present` and `present`, nothing changed. (`bound` means a journal that was already there got its binding now.) `"source":"direct"` or `"linked"` says how the exchange folder was reached.

The same line ends with `"graphics"`: whether this PC's graphics driver gives OpenGL 4.5 (`GPU_OPENGL_45`, `GPU_OPENGL_TOO_OLD` or `GPU_OPENGL_UNKNOWN`), whether the check ran (`ran`; `missing`: the bundled check is not there, extract the whole ZIP again; `failed`: it gave no answer in 15 s, which counts as unknown), the machine file's `renderer` setting (`auto` unless you set `gpu` or `software`) and the renderer chosen: `gpu` only for `GPU_OPENGL_45` under `auto`, otherwise `software`. It is a report, never a refusal. When the app starts it runs the same check and starts the bundled CasparCG with that renderer (README-WINDOWS.md › Bundled CasparCG, renderer and NDI). It is tested on a hosted Windows runner without a graphics card (too old or unknown, `software`). One owner bench run on 2026-11-29 (Windows 11, NVIDIA card, demo data) passed on the `gpu` renderer: Diagnose printed `graphics` `GPU_OPENGL_45`, setting `auto`, renderer `gpu`, and `caspar` `from` `bundle`, `renderer` `gpu`, `layout` `not-needed` (no `runtime-software\` made); `Test-PiRaiders.cmd` passed all 13 steps. That is one run on one PC with demo data, not a soak and not receiver evidence: still a manual gate for the stadium PC, a soak and a receiver.

After `"graphics"` comes `"vcRuntime"`: whether this PC has the Microsoft x64 Visual C++ Runtime that CasparCG needs. `check` is `VCRUNTIME_PRESENT` (installed, this version or newer), `VCRUNTIME_OLD` (an older version), `VCRUNTIME_MISSING` or `VCRUNTIME_UNKNOWN` (the system files could not be read; nothing is asked). When it is missing or older, Setup asks **Install the Microsoft Visual C++ Runtime now? (Y/N)**. Type `Y` and Enter to run the bundled `runtime\vcredist\VC_redist.x64.exe`: Microsoft's own window shows its licence terms, and Windows asks for an administrator. Anything else, or no answer within 5 minutes, installs nothing and prints `VCRUNTIME_MISSING` with the next step. Nothing is downloaded. A published build does not include Microsoft's installer: there Setup asks nothing, runs nothing and prints one line, `VCRUNTIME_MISSING: …` (or `VCRUNTIME_OLD: …` when this PC's runtime is older than needed), with the address of Microsoft's own download page for the Visual C++ Redistributable. Microsoft's installer needs an administrator: on a district PC, ask the district's IT to install the x64 runtime from that page once, then run Setup again. A PC that already has it (for example one where an earlier Engine build installed it) needs nothing. `install` says what happened: `not-needed`, `not-checked`, `declined`, `not-asked` (not an interactive console, or `--pin-offline`, which never asks), `not-bundled` (this build has no installer; the line above was printed), or one of the codes below; `after` is the check again once the installer ran. A report, never a refusal: Setup's exit code does not change. Hosted Windows runners have the runtime installed, so the question and the installer on a PC without it are **not tested** (a manual check on a clean PC).

| Code | First thing to do |
|---|---|
| `VCRUNTIME_MISSING` | The runtime is not installed (or `VCRUNTIME_OLD`: older): run `Setup-PiRaiders.cmd` again from a console and answer `Y`; you need a Windows administrator's password for the prompt. |
| `VCRUNTIME_UNKNOWN` | The system folder's runtime files could not be read: keep the line and report it; do not copy DLLs by hand. |
| `VCRUNTIME_INSTALLED` | Installed: `after` should now be `VCRUNTIME_PRESENT`; nothing more to do. |
| `VCRUNTIME_INSTALLED_RESTART` | Installed, Windows needs a restart: restart the PC, then run Setup again and check `VCRUNTIME_PRESENT`. |
| `VCRUNTIME_NEWER_PRESENT` | A newer runtime is already installed: run Setup again; it should say `VCRUNTIME_PRESENT`. |
| `VCRUNTIME_INSTALL_CANCELLED` | The installer or the administrator prompt was cancelled: run Setup again and answer `Y` when ready. |
| `VCRUNTIME_INSTALL_FAILED` | The installer did not finish: restart the PC and run Setup again; if it repeats, keep the line and report it. |
| `VCRUNTIME_INSTALLER_MISSING` | The bundled installer is not in `runtime\vcredist\`: extract the whole ZIP again (step 1). |

| Code | First thing to do |
|---|---|
| `SETUP_USAGE` | Only when `app\scripts\piraiders-setup.cjs` is run directly with wrong arguments (exit 2); use `Setup-PiRaiders.cmd` instead. |
| `MACHINE_CONFIG_INVALID` | Fix `app\config\piraiders-app.json` (step 3). |
| `SETUP_MACHINE_NOT_SOURCE` | The machine file is a local-mode file; Setup is for source mode only (step 2). |
| `SETUP_SOURCE_UNAVAILABLE` | The exchange folder cannot be opened: check it exists on this PC and is fully synced, then run Setup again. |
| `SETUP_SOURCE_ROOT_MISMATCH` | The exchange folder resolves somewhere other than `expectedCanonicalRoot`: correct one of the two so they name the same real folder. |
| `SETUP_FEED_BINDING_MISMATCH` | The folder holds another feed or epoch: check the feed id and epoch in the machine file against the exchange. |
| `SETUP_FEED_…` (any other) | The feed or catalog in the folder could not be read or checked: let the exchange finish writing, then run Setup again; if it repeats, keep the line for the scheduler side. |
| `JOURNAL_INVALID` | A journal folder is there but is not this machine's (another store id, or empty): do not delete it; check `journalStoreId`, or point the machine file at a new folder. |
| `SETUP_JOURNAL_BINDING_MISMATCH` | This machine's journal is bound to another feed or epoch: do not edit it; ask before rebinding. |
| `SETUP_JOURNAL_PARENT_FAILED` | The journal's parent folder could not be made: check the path and that this Windows user can write there. |
| `APPROVAL_INVALID` | An approval list is there but is not this machine's: check `approvalStoreId`; do not delete the folder. |
| `SETUP_APPROVALS_PARENT_FAILED` | The approval list's parent folder could not be made: check the path and write permission. |
| `SETUP_FAILED` | Unexpected failure: keep the line, run Diagnose (step 5) and report both. |

## 4a. Start at sign-in (optional)

PiRaiders can start by itself when you sign in to this PC: a shortcut named **PiRaiders** in your own Startup folder runs this folder's icon program, `app\build\windows\PiRaiders.Tray.exe --at-sign-in`, as a double-click on `Launch-PiRaiders.cmd` does: the PiRaiders icon appears by the clock, no Command Prompt window, and Game Day opens in the default browser. No administrator, no service, no scheduled task. It is only for the Windows user who turns it on.

- On a console, Setup asks **Start PiRaiders when you sign in to this PC? (Y/N)** when it is not on yet. Type `Y` and Enter to turn it on; anything else, or no answer within 5 minutes, leaves it as it is. `Setup-PiRaiders.cmd --autostart on` turns it on without asking; `Setup-PiRaiders.cmd --autostart off` turns it off. `--pin-offline` never asks.
- **Worked:** Setup's line ends with `"autostart":{"state":"on","change":"added"}` and the console says `Start at sign-in is on`. Diagnose prints `"autostart":{"state":"on"}` and never changes it. `state` is `on`, `off`, `old` (the shortcut an earlier Setup made, which runs this folder's `Launch-PiRaiders.cmd` in a Command Prompt window: run `Setup-PiRaiders.cmd` once and it replaces it without asking, saying `Start at sign-in now starts the PiRaiders icon by the clock`), `moved` (a PiRaiders shortcut runs another, older extracted folder: answer `Y` or use `--autostart on` to point it at this one) or `unknown` (the shortcut or the Startup folder cannot be read). `change` says what Setup did: `not-asked`, `declined`, `unchanged`, `added`, `replaced`, `removed` or `failed`.
- **Turn it off:** Task Manager › Startup apps › PiRaiders › Disable, or `Setup-PiRaiders.cmd --autostart off`. If you move or delete this extracted folder, turn it off first (or run the new folder's Setup and answer `Y`).
- If PiRaiders is already running when it starts again (you signed in, then double-clicked the launcher), nothing second starts: a double-click opens Game Day, the shortcut only ends. If another program (an earlier PiRaiders in a console included) holds the SPX port, the icon's application stops with `APP_PORT_BUSY`, is started again after a wait, and the icon turns red after three such stops.
- Not covered: signing in to Windows by itself (the PC's and the district's setting), waking the PC, and the launcher's event window rules, which are unchanged. Tested on a hosted Windows runner in a temporary profile folder (written, read back, an old one opened and replaced, removed); starting at a real sign-in on the stadium PC is a manual check.

| Code | First thing to do |
|---|---|
| `AUTOSTART_FAILED` | The shortcut could not be changed (`change` `failed`, exit 1): check that `app\build\windows\PiRaiders.Tray.exe` is in this extracted folder (run `Verify-PiRaiders.cmd`), run `Setup-PiRaiders.cmd --autostart on` (or `off`) again; if it repeats, keep the line and report it. |
| `AUTOSTART_UNAVAILABLE` | This Windows user has no Startup folder Setup can use: start PiRaiders with `Launch-PiRaiders.cmd` (step 6). |

## 4b. School logos and colours (optional)

This PC can keep each school's logo and colours, copied from Google Drive by itself. When reports are on and the machine file does not turn them on yet, Setup turns them on for the playback system you chose in step 3 and asks nothing. With a Scheduler older than that list, it shows the playback systems in the exchange by name and asks **Type the number of the playback system this PC is (its NDI Playback Engine in the Scheduler) and press Enter.** The Scheduler makes this PC's list once it is paired: when it isn't there, press Enter alone, pair it and run Setup again. Enter alone, or no answer within 5 minutes, leaves them off; run Setup again to be asked again.

- On an answer Setup makes `C:\PiRaiders Files\Logos` and `C:\PiRaiders Files\Colours` (on the drive Windows is on) and adds one part, `courier`, to `app\config\piraiders-app.json`. The rest of that file stays as it was. Setup never changes a `courier` part that is there; to change the choice later, edit its `boards`, or remove the whole part and run Setup again.
- **Worked:** Setup's line has `"courier":{"state":"present","change":"added","code":null}`. The files start copying the next time PiRaiders starts; **Settings › Logos** says which coming schools have none.
- Not tested: a stadium PC with Google Drive for desktop.

| Code | First thing to do |
|---|---|
| `COURIER_SETUP_REPORTS_OFF` | Reports are off, and logos and colours need them: turn reports on first (step 3), then run Setup again. |
| `COURIER_SETUP_NO_BOARD_LIST` | The exchange has no playback system list this PC can read: pair this PC with the Scheduler (**Settings › This PC**), let Google Drive for desktop finish copying, then run Setup again. The rest of Setup is done. |
| `COURIER_SETUP_NOT_CHOSEN` | The answer was not a number from the list: run Setup again and type the number of this PC's playback system. |
| `COURIER_SETUP_FOLDER_FAILED` | The `PiRaiders Files` folder could not be made or written, or PiRaiders itself is inside it: check that this Windows user can write there, then run Setup again. |
| `COURIER_SETUP_REFUSED` | The changed machine file did not pass its own check, so the old one was kept: keep the console output and report it. |
| `COURIER_SETUP_WRITE_FAILED` | The machine file could not be changed, or something else changed it meanwhile: close other programs that have it open and run Setup again. |

## 4c. Windows Firewall

On a console, Setup asks **Let PiRaiders through Windows Firewall? Windows asks once for an administrator, and not again after updates. (Y/N)** when it is not done yet. Type `Y` and Enter, then answer Windows' own question for **Node.js JavaScript Runtime** with Yes (or an administrator's name and password). What it allows, what an older PiRaiders needs once and what to do on a district PC: README-WINDOWS.md › Windows Firewall.

- **Worked:** Setup's line ends with `"firewall":{"state":"ready","change":"added"}`, and Health says **Windows Firewall · Allowed**. Windows then no longer asks about Node.js or CasparCG, updates included. `state` is `ready`, `missing`, `changed`, `blocked`, `shut` (Windows is set to block every incoming connection), `managed` (the district's IT controls it), `off` (Windows Firewall is off here) or `unknown`. `change` is `not-asked`, `unchanged`, `added`, `removed`, `declined` or `failed`.
- `Setup-PiRaiders.cmd --firewall on` does it without Setup's question; `--firewall off` takes the rules away. Run that before you delete PiRaiders.
- Tested on a hosted Windows machine with real Windows Firewall questions. Not tested: a switcher or a display on a real network, and a district-managed PC.

| Code | First thing to do |
|---|---|
| `FIREWALL_DECLINED` | The administrator question was not answered with Yes: run `Setup-PiRaiders.cmd --firewall on` and answer Yes, or ask the district's IT to run it once as administrator. |
| `FIREWALL_FAILED` | Windows did not take the rules (exit 1): run it again; if it repeats, keep the line and report it. |
| `FIREWALL_SHUT` | Windows is set to block every incoming connection: in Windows Security › Firewall & network protection, choose the active network and turn that setting off, then run Setup again. |
| `FIREWALL_MANAGED` | The district's policy decides: ask IT to add the rules in README-WINDOWS.md › Windows Firewall. |

## 5. Run Diagnose

Run `Diagnose-PiRaiders.cmd`. It reads only; it never writes. It works with the application open or closed.

**Worked:** exit 0 and one line with `"ok":true` and six states. With the application closed, in source mode: `exchangeFolder` is `reachable`, `catalogSequence` is `read` with a number, `approvals` is `readable`; `prepared`, `renderer` and `ndiSender` are `unknown` with `APP_NOT_RUNNING`, and `app` is `not-running`. In local mode the three exchange states are `not-used`. `"ready":false` is always printed: Diagnose never says ready or on air.

Beside the six states, `"graphics"` is the same OpenGL 4.5 check and renderer choice as Setup prints (step 4), and `"vcRuntime"` the same Visual C++ Runtime check (`check` and `probe` only): Diagnose never asks and never installs. `"caspar"` says which CasparCG runs: `from` `bundle` (the ZIP's) or `machine-file`, `renderer` `gpu`, `software` or `unknown`, and `layout`: for the bundled software renderer whether the app has made its copy yet (`ready`; `missing` before the first launch, which makes it), else `not-needed`.

`"reports"` says whether this PC's report folder (`source.reports`'s folder in the machine file) can be reached: `reachable`, `unreachable` with `REPORT_FOLDER_UNAVAILABLE` (Google Drive for desktop is not running or signed in, or the folder is gone or moved: pair this PC again in the Scheduler and put the new folder in the machine file), or `not-used` when the machine file names none. This PC never makes that folder again by itself.

`"logos"` says whether the coming games' school logos are on this PC, read from the running application: `ready`, or `missing` with the team codes in `missing` and a code. `LOGO_MISSING`: check that school's logo and Shorthand in the Scheduler, then let Google Drive for desktop finish copying; this PC looks again every 10 minutes. `NO_FOLDER`, `FOLDER_MISSING` or `FOLDER_NOT_WRITABLE`: the Logos folder in the machine file is not set, not there or cannot be written. `not-read` means no board list has arrived, `off` that the machine file does not turn logos on, `not-used` local mode. A graphic shows no logo for a missing one, never another school's.

`"loading"` says what this PC loaded by itself, read from the running application: `state` `read` with `games` counts (`ready`, `loading`, `waiting`, `couldNotLoad`, `noMedia`, `finished`) and `code` (null, or why the last load pass stopped, for example `SOURCE_UNAVAILABLE`); `not-run` before the first load pass; `not-used` in local mode; `unknown` with a code (`APP_NOT_RUNNING` with the application closed, as the three application states). `couldNotLoad` lists each code that holds games back, its `reason` and how many games: the same reason Game Day shows in plain words under **Could not load** (step 7). Diagnose never names a game. To see which game, open Game Day: the code is printed under the game.

| Reason | Codes | First thing to do |
|---|---|---|
| `file-missing` | `MEDIA_FILE_MISSING` | A picture is not in the exchange folder on this PC yet: let Google Drive for desktop finish copying. This PC tries again by itself (every 5 minutes, or press [Check for new media]). |
| `storage-full` | `STORAGE_FULL` | This PC's disk is full: free space on the drive that holds the extracted folder. This PC tries again by itself. |
| `file-changed` | `SOURCE_CHANGED`, `HASH_MISMATCH`, `LENGTH_MISMATCH`, `CACHE_CHANGED` | A picture changed while this PC copied it, or differs from what the Scheduler sent: usually Drive is still copying. If it stays once Drive is up to date, publish the game again from the Scheduler. |
| `picture-unreadable` | `IMAGE_DECODE_FAILED`, `INVALID_IMAGE`, `UNSUPPORTED_IMAGE`, `IMAGE_FORMAT_MISMATCH`, `IMAGE_METADATA_MISMATCH` | A picture is damaged or not a PNG or JPEG: replace it in the Scheduler. |
| `video-unplayable` | `VIDEO_KIND`, `VIDEO_DAMAGED`, `VIDEO_HDR`, `VIDEO_NO_PICTURE`, `VIDEO_TURNED`, `VIDEO_TOO_LARGE`, `VIDEO_TOO_FAST`, `VIDEO_TOO_LONG` | This PC can't play a video. Choose it on Game Day to see why, export it again as an MP4 (H.264), and add it again in the Scheduler. |
| `too-large` | `TOTAL_LIMIT`, `FILE_LIMIT`, `FILE_COUNT_LIMIT`, `IMAGE_DIMENSION_LIMIT`, `IMAGE_TOO_LARGE`, `ASSET_PLAN_LIMIT` | More pictures, or bigger ones, than this PC loads for one media: make it smaller in the Scheduler. |
| `too-slow` | `IMAGE_TIMEOUT`, `COORDINATOR_TIMEOUT`, `CAPTURE_TIMEOUT`, `PROVIDER_TIMEOUT` | The load ran out of time. This PC tries again by itself; if it repeats, keep the Diagnose line and report it. |
| `checks-failed` | `METADATA_INVALID`, `METADATA_SCHEMA_INVALID`, `METADATA_CONFLICT`, `METADATA_STALE`, `DESCRIPTOR_CONTEXT_INVALID`, `INVALID_SOURCE_MANIFEST`, `INVALID_MANIFEST`, and codes that start with TIMING_ or PROBLEM_ | The Scheduler's files for the game did not pass this PC's checks: publish it again from the Scheduler; if it stays, report the code. |
| `other` | any other code | Keep the Diagnose line and report the code. |

Diagnose refuses (exit 1) only with `MACHINE_CONFIG_INVALID` or `DIAGNOSE_FAILED`. Every other code below is one of the state codes inside an exit-0 line with `"ok":true`: read each state's `code`, not only the exit.

| Code | First thing to do |
|---|---|
| `DIAGNOSE_USAGE` | Only when `app\scripts\piraiders-diagnose.cjs` is run directly with wrong arguments (exit 2); use `Diagnose-PiRaiders.cmd` instead. |
| `MACHINE_CONFIG_INVALID` | Fix `app\config\piraiders-app.json` (step 3). |
| `SOURCE_UNAVAILABLE` | Exchange folder not reachable: as `SETUP_SOURCE_UNAVAILABLE` in step 4. |
| `SOURCE_ROOT_MISMATCH` | As `SETUP_SOURCE_ROOT_MISMATCH` in step 4. |
| `CATALOG_UNAVAILABLE` | The catalog could not be read now: wait for the exchange to finish writing and run Diagnose again. |
| `APPROVAL_UNREADABLE` | The approval list cannot be read: run Setup (step 4) and read its code. |
| `APP_NOT_RUNNING` | Expected before step 6. After step 6, the application is not running. No PiRaiders icon by the clock: start it (step 6). The icon is there: it starts the application again by itself, so wait a minute and run Diagnose again. If it keeps stopping, read the end of its log, `app\logs\piraiders-app.log` (after an update by itself it is in another folder: step 6, The icon by the clock), and look up in step 6 the last code that is not `APP_CLOSING` or `APP_CLOSED`: those two only say that it closed. |
| `APP_NO_ANSWER` | Something listens on the SPX port but did not answer in time: wait a few seconds, run Diagnose again; if it repeats, close the application (step 9) and launch again. |
| `APP_AUTH_REQUIRED` | SPX asks for a login and Diagnose cannot sign in (signing in in the browser does not change this): read the **Health** page (at the top of Game Day) instead. |
| `APP_UNAVAILABLE` | The application answers but Game Day is not available yet: wait and run Diagnose again. |
| `APP_PORT_INVALID` | The SPX configuration's port cannot be read: check `app\config.json` (`general.port`). |
| `APP_ANSWER_INVALID` | Another program, not this application, answers on the SPX port: close it, or change the SPX port. |
| `APP_MODE_MISMATCH` | The running application uses another machine file (local against source): close it and launch with this one. |
| `LOADING_NOT_REPORTED` | In `loading` only: the running application is older than this build and does not report what it loaded. Close it (step 9) and launch this folder's `Launch-PiRaiders.cmd`. |
| `STATE_UNAVAILABLE` | A store or the application gave a code Diagnose does not print as it is: run Setup (step 4) and read its code; if the application is running, read the **Health** page (at the top of Game Day). |
| `DIAGNOSE_FAILED` | Unexpected failure: keep the line and report it. |

## 6. Launch

Run `Launch-PiRaiders.cmd`. It starts the PiRaiders icon by the clock and its window closes at once: no Command Prompt window stays (tested on a hosted Windows runner). The icon starts the application and opens Game Day in the default browser; `Launch-PiRaiders.cmd --no-browser` starts it without opening the browser. Right-click the icon for Open Game Day, Diagnose, Restart and Quit. Run again while PiRaiders runs, `Launch-PiRaiders.cmd` only opens Game Day.

**Worked:** the icon is by the clock and Game Day opens. Run Diagnose again: `"app":"answered"`. Before the icon, the launch console printed `controller-available` and `"browserOpened":true`; the application now writes such lines to its own log only. `Launch-PiRaiders.cmd --console` still runs the application in a console as before (for the CI proofs, not for game nights).

**Then pair this PC, once (source mode).** Open **Settings › This PC**, type the code from the Scheduler's **Pair…** window for this PC in **Pairing code** and press **Pair this PC**. It says "Paired." Until then no games come. Lost the code? Press **Pair again…** in the Scheduler for a new one. The first games come a few minutes later: the Scheduler has to hear from this PC first.

Open the Game Day address exactly: the numeric address `127.0.0.1`, then the port from `app\config.json`, then `/game-day`; `localhost` is refused, as is any other name for this PC (SPX's own welcome page may link to `localhost`). Game Day then shows a short page, "Open Game Day at this address", with the right address as a link: follow it.

| Code | First thing to do |
|---|---|
| `APP_OPTIONS_INVALID` | Only `--no-browser` (and `--at-sign-in`, which the start-at-sign-in shortcut passes, step 4a, and `--console`) is accepted. |
| `APP_CONFIG_INVALID` | Fix `app\config\piraiders-app.json` (step 3) or `app\config.json` (README-WINDOWS.md, step 2). |
| `APP_PORT_BUSY` | Another program uses the SPX port: close it (an earlier PiRaiders included), or change the port in `app\config.json`. |
| `APP_PORT_UNAVAILABLE` | The SPX port could not be checked: wait, then launch again. |
| `WINDOWS_REQUIRED` | This bundle runs only on Windows. |
| `APP_HOST_MISSING` | The process containment helper is missing: extract the whole ZIP again into a new folder. |
| `APP_START_FAILED` | Start failed for another reason (also when the containment helper is missing): extract again, then report the line. |
| `APP_STARTUP_TIMEOUT` | SPX did not become available in time: close any other SPX, then launch again; if it repeats, report it. |
| `APP_PROCESS_FAILED` | SPX kept stopping: read `app\LOG`, check `app\config.json`, then launch again. |
| `APP_IDENTITY_STALE` | SPX restarted during start: launch again. |
| `APP_CLOSED` | The application was closed while it started: launch again. |

### The icon by the clock

PiRaiders starts as a round icon with a P on it by the clock, with no Command Prompt window (Windows may keep a new icon under the ^ arrow beside the clock until you drag it out). Its colour says how things are; the **Health** page leads with the same words.

| Colour | Means | What to do |
|---|---|---|
| Green | Ready: "Nothing needs you." | Nothing. A game waiting for the Scheduler is still green: Game Day lists it. |
| Amber | Working: "Working." PiRaiders is starting or restarting, media is loading onto this PC, or an event is being prepared or closed. | Wait; it turns green or red by itself. |
| Red | Needs you: "Needs you." Something on this PC needs a look; also when the icon could not read the application three times in a row, or the application stopped three times within a minute of starting or before it was ready. | Right-click the icon, choose **Diagnose** and read its first line: it says what is wrong and what to do. Diagnose opens Game Day only once the application is running; while it keeps stopping no page opens: run `Diagnose-PiRaiders.cmd` in the extracted folder instead (step 5), which works with the application closed. |

Right-click the icon for its menu. Its first line, greyed, says the version and what the update is doing ("Version 1.4.2 · up to date", "Updating tonight to 1.4.3", "Went back to 1.4.2: the update did not start"), and the next one the mode the Scheduler set ("Updates: Fast (testing)" or "Updates: Safe (game season)"). **Settings › Updates** and the **Version** line on Health say the same.

| Menu item | What it does |
|---|---|
| **Open Game Day** | Opens Game Day in the default browser (a double-click on the icon does the same). |
| **Diagnose** | Opens the **Health** page, once the application is running. |
| **Update now** | Installs a new version the Scheduler sent, now, in Fast or Safe mode. If a game starts within 2 hours it asks first ("A game starts within 2 hours. Update PiRaiders now anyway?"); while a game is on it does not update. Game Day's **Update now** does the same. |
| **Restart** | Closes the application and starts it again; the icon stays. It does not ask, even during a game: what plays stops while it restarts, so use it off air or when Diagnose says to. |
| **Quit** | Closes PiRaiders and the icon goes away. During a game it asks first (step 9). |

If the application stops by itself, the icon starts it again after a short wait (1, 2, 5, 10, 30, then 60 seconds); it never gives up. What the application used to print in the Command Prompt window now goes to its own log, `app\logs\piraiders-app.log` (the one before it is `app\logs\piraiders-app.log.1`; together at most about 2 MB). Once PiRaiders has updated itself, the running version keeps its log in its own folder beside this one: `PiRaiders-Engine-A`, `PiRaiders-Engine-B` or `PiRaiders-Engine-C`. The log has one line per event: a time, a fixed code and at most four fields (each a whole number, true or false, or a fixed word), then a count of any field it left out, never a name, address or path. `Verify-PiRaiders.cmd` counts it apart from your own files (`extraIn` `appLog`, step 1). (The icon program is built and its start, restart and quit are checked on a hosted Windows runner; its colours and menu are not clicked there.)

### Updates by themselves

The first build that updates itself is installed the old way, once: download it, extract it and run Setup as in steps 1 to 6. After that, updates come by themselves: you do not download, carry or extract a build or run Setup again.

- The Scheduler puts each new version in the `Engine updates` folder of the exchange folder, with a note signed by this PC's pairing key. PiRaiders looks there every minute. It installs a version only when its note is this PC's own and every file matches; anything else is refused, and Diagnose shows the code.
- **Fast (testing)** installs within a couple of minutes of a version arriving. **Safe (game season)** installs between 01:00 and 05:00, at most one a night. The Scheduler sets the mode; a version that names no mode is Safe.
- It never installs from 2 hours before a game until that game ends (the games on Game Day and the games on the courier's lists), and it waits while anything is on the output, media is loading or a file is being copied.
- The new version is unpacked beside the running one; this PC's settings, pairing, prepared media, logs and the courier's files come along. If it does not start within 5 minutes, PiRaiders goes back to the version before by itself. The version before is kept until the next update.

| The icon's first line says | What it means |
|---|---|
| "Version 1.4.2 · up to date" | Nothing to install. |
| "Updating to 1.4.3 now" | Installing; PiRaiders restarts by itself in a moment. |
| "Updating tonight to 1.4.3" | Safe mode: it installs during the night. |
| "Updating to 1.4.3 after the game" | Fast mode, and a game is on or starts within 2 hours. |
| "Updating to 1.4.3 once nothing is on the output" | It waits for the output to be clear first; the same for "once media finishes loading", "once a media file finishes copying" and "once the courier finishes copying". |
| "Went back to 1.4.2: the update did not start" | The new version did not start, so this PC runs the version before. It does not try that version again by itself; **Update now** tries again. |
| "Version 1.4.2 · the update to 1.4.3 was refused; see Diagnose" | The version's files did not match its note, or the note was not signed for this PC. |
| "Version 1.4.2 · updates start once this PC is paired" | Pair this PC first: in the Scheduler, open **Settings › General › Playback Systems**, find this PC's row and press **Pair…**; in PiRaiders' **Settings › This PC** enter its code in **Pairing code** (README-WINDOWS.md › Reports to the scheduler). |
| "Installed by hand: install a release once, then updates come by themselves" | This build was not installed from a release the Scheduler sent: install one release by hand, once. |

(Checked on a hosted Windows runner with the extracted ZIP, a made-up `Engine updates` folder and a made-up pairing key; not yet on the stadium PC or with a real Drive folder.)

## 7. Check the games and play one on Game Day

On the Game Day page (the iPad operator never uses this page). There is nothing to approve or prepare: this PC accepts and loads the media the Scheduler assigns to it by itself.

1. Under **Game**, choose a game. Beside it is its state: Ready, Loading, Waiting for the Scheduler (with the reason), Could not load (why, in plain words; the code is in Diagnose: step 5 › `loading` has the same reasons and what to do), Finished, or No media assigned. Nothing there asks you to prepare or approve: a game that could not load tries again by itself. **This game’s media** lists its items and where each one plays. Press [Check for new media] to read the Scheduler's catalog again now.
   During a game (from 15 minutes before its start until it ends) a change to its media waits until it ends, and the game says so. When **Send now** is pressed for that media in the Scheduler during the game, this PC loads it by itself (Loading, then Ready) beside what plays: nothing on output or cued is replaced, removed or reordered. A new version of media whose playback is open on this PC waits (`MEDIA_ON_OUTPUT`) until that playback is closed. A removal still waits for the end of the game.
2. When the warm-up begins (15 minutes before a game's start), its outputs turn on by themselves if the game shows Ready: the picture stays black until [Play], and they turn off when the game's window ends. When two or more games are in their window at once, nothing turns on by itself (PiRaiders can't tell which one you want): open **Settings › NDI outputs** and press [Start NDI output now] beside the one to play. One press reads it from this PC's copy, checks every picture and opens its playback. It also works before the warm-up, on a game that shows Ready.
3. Each output shows its own lineup. Press [Play] beside an item to put it on that output; the round buttons under the picture are Previous, Stop and Next for that output only.
4. To play an item somewhere else, drag it onto another output, or onto **This game’s media** to take it off. Without a mouse: choose the item, then press Output 1, 2, 3 or No output under **Plays on**. It counts for this game only, and an item that is on its output can't be moved. When the game is already on, stop every output and press [Use the new lineup now].
5. Choose an item for its slideshow: [Auto] and [Manual] switch the mode; [Get its newest pictures] reloads.

**Worked:** Settings says `Started. Play its media on Game Day.`; after [Play] the page names the item and its output, and that output says "On the output". The **Health** page (right-click the icon by the clock and choose **Diagnose**, or press Health at the top) starts with one plain line, the same as the icon's colour: "Nothing needs you.", "Working." or "Needs you.", what it means and what to do; under it is one line for each part, each with a word and a sentence. [Check again] reads them again; [Copy a report] copies the fixed codes and counts, never a game, a name or a folder. **Graphics** says whether the graphics card or software draws the pictures ("Needs you" there: the app could not make its software copy of CasparCG; use [Copy a report] to report it, and extract the whole ZIP again into a new folder). An output that says "Black" or "On the output" is only sending: whether the network has it and whether a display shows it are separate words under it (see the top of this page).

**Refused:** the page says why in its own words and nothing new starts. First run Diagnose (step 5) and read its codes. [Start NDI output now] is refused while another game's production window is on, and when the Scheduler changed or removed the media: its current media loads by itself; press it again when its game shows Ready. A game that stopped and cannot restart offers [End this game] on Game Day. When only one output stopped, look at its display and press [Start Output 1 again] (or 2 or 3) under it: the others play on, and it stays black until [Play].

## 8. Stop

Press [Stop · black output]. **Worked:** the output goes black; the event stays active and the sender stays up inside the production window. Stop is not closing the application. On a hosted Windows runner Stop was black every time, also during a four-hour run (240 of 240).

## 9. Close

Right-click the PiRaiders icon by the clock and choose **Quit**. While a game is on (from its warm-up until it ends, or while an event is active on this PC) it first asks "A game is on. Quit PiRaiders anyway?": **No** (the default) changes nothing; **Yes** quits. (No test clicks that question; its rule is checked on Linux and the icon program is built on a hosted Windows runner.) **Worked:** the icon goes away and everything it started is closed within seconds (tested on a hosted Windows runner). Closing the browser tab does not close the application. Run with `--console`, the application closes as before: Ctrl+C (or Ctrl+Break, or close the console window) in that console; Windows may then ask `Terminate batch job (Y/N)?`: `Y` closes the window.

| Code | First thing to do |
|---|---|
| `APP_CLOSE_FAILED` | Some started process may still run: do not launch again yet; keep the log, `app\logs\piraiders-app.log` (step 6, The icon by the clock, says where it is after an update), and report it (README-WINDOWS.md, step 6). |

## 10. Pin offline

With the application closed (step 9) and the exchange folder present, run `Setup-PiRaiders.cmd --pin-offline`. It pins every media this PC accepted and loaded by itself online, so it can start from this PC's cache when the exchange folder is gone.

**Worked:** `{"ok":true,"step":"done"` with `"offline"` counts: `pinned` (pinned now), `unchanged` (already pinned), `notPrepared` (not loaded yet: wait until its game shows Ready, step 7, then pin again), `ineligible` (cancelled or finished in the exchange).

| Code | First thing to do |
|---|---|
| `SETUP_SOURCE_UNAVAILABLE` | Pinning needs the exchange folder: reconnect it first. |
| `SETUP_SOURCE_IN_USE` | This machine's exchange source is open: close the application (step 9), then pin again. |
| `SETUP_SERVICE_FAILED` | The source could not be opened for pinning: run Diagnose, then pin again. |
| `APPROVAL_CONFLICT` | An approval changed while pinning: run `--pin-offline` again. |
| `OFFLINE_PIN_CACHE_TOO_LARGE` | The cache holds too many snapshots to scan: report it; do not delete cache folders by hand. |
| any step 4 code | As in step 4. |

## 11. Cached start

Optional. With the exchange folder disconnected, launch (step 6): with no games to read, **Settings › NDI outputs** lists what this PC can start from its own copy; [Start NDI output now] on the pinned media, then [Play] on Game Day, plays the same pictures in the same order from the cache (tested on a hosted Windows runner through the routes). When the Scheduler changes a game's media or times, run `--pin-offline` again once its game shows Ready. Stop (step 8) and close (step 9) as before.

## The switcher's buttons (optional)

Off-air first, with the playback system on another source. **Settings › Switcher (RossTalk)** shows which button number does what: 1 to 8 for Output 1, 11 to 18 for Output 2, 21 to 28 for Output 3, and 99 for Stop everything.

1. A new PiRaiders hears only this PC. On **Settings › Switcher (RossTalk)**, on this PC, type the switcher's address in numbers under **The switcher's address** and press [Save address]. It counts when a game's outputs turn on next. No file to edit and no restart.
2. On **Settings › Switcher (RossTalk)**, press [Print the cheat sheet]: one page with the buttons, the address and the steps.
3. Open **Health** and look at Windows Firewall. If it says `Not set`, `Not up to date` or `Blocked`, press **Allow PiRaiders…** (step 4c): the switcher cannot reach this PC before that. Then turn a game's outputs on in **Settings › NDI outputs** (they stay black until Play), then press one button on the switcher. **Worked:** Last heard shows its number and its row lights up. **Refused** there means a device with another address than the one you typed. Press Stop everything once each time the outputs turn on: a switcher that held its connection from before may notice only at that press that it must connect again, so that first press can be lost.
4. Press Stop everything (GPI 99) and look at every display. **Worked:** all are black.

Every button goes to the one port in the machine file (7788). Outputs 2 and 3 no longer listen on 7789 and 7790.

## Game Day from your work PC (optional)

Not one of the 11 steps: do it after step 11 works on this PC. Off by default. There is one login, the SPX login (the SPX username and password); no second account, PIN or pairing code. On this PC:

1. In `app\config\piraiders-app.json`, add `"remoteGameDay": { "allowedAddresses": [] }` and put your work PC's numeric address, in quotes, between the square brackets (on the work PC, `ipconfig` shows it as the IPv4 address). Numeric addresses only; no names or ranges. A mistake is refused: `MACHINE_CONFIG_INVALID` (fix the file).
2. If the SPX login is blank, open SPX on this PC and choose to use a username and password.
3. Run `Setup-PiRaiders.cmd` and let PiRaiders through Windows Firewall (step 4c): that covers your listed address, and there is nothing else to do here. If that could not be done, its console shows `Remote Game Day:` and one command that starts `netsh advfirewall firewall add rule name="PiRaiders remote Game Day"`, for the SPX port only and your listed address only. Read it, then run that one line yourself in a Command Prompt opened as administrator (Start, type `cmd`, right-click, Run as administrator); Setup never runs it. Keep the `delete rule` line it also prints: it takes the rule away, and you run it before adding the rule again after you change the list. "no firewall command printed" means the SPX port in `app\config.json` could not be read: fix that file (README-WINDOWS.md, step 2) and run Setup again.
4. Quit PiRaiders from its icon and start it again as usual with `Launch-PiRaiders.cmd` (step 6), so it reads the list. **Worked:** on this PC, open **Settings › This PC**: **Game Day from another computer** says `Remote Game Day: on a listed computer, open` and the address to open. Otherwise it says why remote Game Day is off: the list is empty (step 1), the SPX login is not set (step 2), or this PC has no network address. That part is on this PC's page only, as it was when the page opened: reload the page after you set the SPX login.

On your work PC, open that address exactly and sign in with the SPX login. Then one off-air test, with nothing on the playback system: check the game's state on Game Day, then [Start NDI output now] on a Ready game under **Settings › NDI outputs**, [Play] and Next on Game Day, then [Stop · black output]. **Worked:** each section moves on as on this PC, and this PC's Game Day page shows the same state. Both can stay open; they share one Stop.

**Refused:** "This computer is not allowed to open Game Day" names the address the stadium PC saw: put that address in step 1 and launch again. "needs the SPX login": step 2. "Open Game Day at this address": open the address shown on this PC under Settings › This PC, not a name for this PC. The page does not open at all: the firewall rule (step 3) is missing, or the district network blocks computer-to-computer connections; only the district's technology department can change the second.

**Your SPX password crosses the school network unencrypted** when you sign in from your work PC: use one you use nowhere else. Pair with the Scheduler (Settings › This PC) on this PC only: your work PC shows "Pair on the stadium PC itself."

**Not covered:** access from outside the school network, HTTPS (the address is plain on the school network), more than the computers you list, and CasparCG's or RossTalk's network exposure, which this does not change. Not tested on Windows, a real second computer, the district network or the stadium PC: this off-air test is the first.

When the evaluation is over: close the application and delete the extracted folder only. Do not delete or overwrite an existing SPX installation or its media.
