# The courier module (Q-072 to Q-076)

The Engine carries files to its own PC the way the PiRaiders Courier does (the courier's plan, decision C: the courier
repository owns the courier; the Engine copies its core in, pinned, and runs it with no screen).

## What it does

On a PC whose machine file has a `courier` section, the source service runs one pass at start and every 10 minutes:
it reads each served board's list from Drive for desktop (Q-074), delivers what its jobs take into each job's folder
by the courier's safe copy (Q-075; School colours and Logos), checks each served board's Daktronics buttons against
the files really in their jobs' folders (Q-076), and reports all of it to the Scheduler through the Engine's one report
writer: `delivered`, `delivery_failed`, `no_space` and `courier_heartbeat` (report version 2) and
`button_check` (report version 3, the courier's contract 1.1).

## The machine file's `courier` section (Q-074)

Optional. Absent: the module is off and nothing changes. It needs `source.reports`: its reports go through the Engine's
one report writer (report-2.md E1). Example (made up):

```json
"courier": {
  "driveFolder": "G:\\My Drive\\PiRaiders",
  "stateDirectory": "private/courier",
  "boards": ["BD0001"],
  "jobs": {
    "school_colours": { "on": true, "folder": "C:\\PiRaiders Files\\Colours" },
    "logos": { "on": true, "folder": "C:\\PiRaiders Files\\Logos" }
  }
}
```

- `driveFolder`: the PiRaiders folder in Drive for desktop, absolute and as written. Lists are read at
  `PiRaiders Broadcast Exchange/To Boards/<boardKey>/list.json` under it, and each entry's file at its `drivePath`.
  It holds no private root (cache, runtime, catalog, journal, approvals, the report and courier state) and no config
  file. The media root and the report leaf may be inside it.
- `stateDirectory`: the module's own private folder (relative to the app folder, or absolute), apart from every other
  root, Drive and the exchange folder. It keeps `lists/<boardKey>.json`, the last list applied per board, and since Q-075
  `Previous/` (the versions replaced, with `Previous/index.json`) and `ondisk.json` (what it last put in each job's folder).
- `boards`: the board keys this PC serves, each once, at most 8 (a `courier_heartbeat` carries at most 8; D6 says it
  lists exactly the boards served). An empty list is a PC not set up yet.
- `jobs`: the courier's job ids (`hype_videos`, which takes every video, `game_night_stills`, `logos`, `school_colours`), each `{ on, folder }`,
  checked by the courier's own rules (`vendor/courier/core/jobs.js`); a job left out is off. `folder` is null (the job
  is then `NO_FOLDER`) or an absolute folder on this PC: never a network path, never in Drive, a private root or the
  state folder.

Anything else refuses the whole machine file with `COURIER_CONFIG_INVALID` (the diagnose and setup commands answer that
code too); any other problem keeps `MACHINE_CONFIG_INVALID`.

**Setup adds it (#325, `scripts/lib/courier-section-setup.cjs`).** Run without arguments, on a machine file with reports and
no `courier` section, Setup reads the exchange's board lists by the module's own rules, asks which playback system this PC is (not when `From Engine/paired.json` says it, `EXCHANGE_SETUP.md`),
makes the two folders above (fixed, on the system drive, outside the app so an update never moves them) and adds the
section with School colours and Logos on. Every other byte of the file stays; the real loader checks the new file before
it is renamed over the old one. An existing section is never changed. No list that reads is `COURIER_SETUP_NO_BOARD_LIST`:
nothing is asked or written and the rest of Setup stands.

## Reading the lists (Q-074, `scripts/lib/courier-module.cjs`)

Started by the source service with its report writer (not by the setup command), a pass at start and every 10 minutes
(the courier's pass), one at a time:

1. Each served board's list is read with the Engine's safe read (`scripts/lib/exchange-safe-read.cjs`: no link on the
   way, inside the PiRaiders folder, the same file before, during and after, 5 s) and the pinned core's L1-L8 and L10
   (`readList`), against the last list applied for that board. An applied list is kept in `lists/` before it counts;
   at start the kept lists are read again as first lists (one that no longer reads is dropped). A refused list keeps the
   last one; it is logged by code once per bytes, ten minutes after they were first seen (L4).
2. Once any list is applied: `boardListReceived` (E-f).
3. Each job's state (a folder check that writes and removes one empty file of its own) and each entry as the courier's
   pass decides it before a copy (L10 across the served boards, the job that takes it, the job's state); an entry it
   would copy has its file in Drive looked at (L9, L11: waiting while Drive syncs, `SYNC_TIMEOUT` after 15 minutes,
   `FOLDER_MISSING` when its place in Drive is not there).
4. Delivering (Q-075, below).
5. `courier_heartbeat`: `paused` false, the served boards with the sequence applied (or null), every job with its state,
   waiting count and its folder's free space (null when not known). The writer writes it at start, on a change of
   anything but `folderFreeBytes`, and every 15 minutes.

Logs carry a fixed code and numbers only (a board's position in the machine file, counts): never a path, a board name
or a file name.

## Delivering (Q-075)

Each entry a job takes whose file in Drive matches the list is delivered by the courier's own safe copy, pinned like
its core (`vendor/courier/machine/copy.js`, with `ondisk.js` it needs; commits in `PIN.json`, copied as is), in
the order the courier's pass uses (piraiders-courier `src/machine/pass.js`). Only **School colours** (the `data` entry
tagged `colours`, and the school names file, which carries that tag too) and **Logos** are delivered; any other job that is on keeps its entries waiting, nothing copied or
reported about them. An entry whose saved name ends in `.courier-new` or `.courier-old` (any case:
the copy's own temp and old names, which its crash recovery would take for another file's leftovers) is refused by
the pinned core (`core/copy.js`, the courier's C-028): nothing copied or deleted, reported as
`INTERNAL_ERROR`, as the courier reports it.

- **Never in a game** (the courier's hold rules, `vendor/courier/core/hold.js`): a file a game uses waits from that
  game's start until it ends, unless Send now was pressed in that game; on any served board that saves the same file in
  the same job's folder. Asked by the clock before the copy and again just before the swap (a game that starts while a
  file copies keeps the old file; the temp file goes). A held file whose list version is already in the folder is
  reported as delivered.
- **An open file is never replaced, even with Send now:** `FILE_IN_USE` (on Windows the copy opens the file with no
  sharing first, and the swap's rename is refused while a player holds it).
- **Safe copy:** free space first (the size plus 10%, plus the old version when `Previous` is on the same drive):
  short means `NO_SPACE` and nothing copied, one `no_space` per job (D4); then `<name>.courier-new` in the same
  folder, its size, MD5 and SHA-256 checked against the list (`CHECKSUM_MISMATCH` deletes it, the old file stays), then
  the swap. The old version goes to `<stateDirectory>/Previous/<job>/<day>/` and stays there: nothing
  goes by itself, also not at a rollover (the courier's contract 1.6).
- **Reports:** `delivered` and `delivery_failed` (closed codes) through the one writer, once per outcome (D3); entries
  no job here takes are `NOT_TAKEN`, as the courier sends them. The heartbeat's waiting count is what still waits.

There is no Restore and no Pause here (no screen), so no `restored.json`.

## Logos (Q-100)

The `logos` job keeps every school's logo in one fixed folder as `<teamCode>.png`, the school's Shorthand in capitals.
A logo is copied again only when its version in the list changes, so a new game copies nothing. Setup makes
the folder, outside the app folder, and names it in the machine file. `scripts/lib/school-logos.cjs` answers for it.

- **Address:** the renderer page loads `/piraiders-logos/<CODE>.png` (`LOGO_ADDRESS`, a graphic's `logoFolder`). Only a
  code of 1 to 12 capitals or digits is answered; there is no listing, and anything else is `404 LOGO_NOT_FOUND`. The
  same computers may read it as the renderer page itself, another one only signed in.
- **Never another school's:** a file counts only while an applied list names its code for one school and the bytes are
  that list's, or an older version this module delivered for the same `fileKey`. A code that moved to another school,
  is shared by two, is in no list, or whose file is not a PNG shows no logo.
- **Is there one?** `hasLogo(code)` on the courier module. `logoState()` lists the codes with no logo for games not over
  yet in the lists (7 days ahead). The app's diagnostics and the Diagnose command carry it as `logos`. A school with
  no PNG or no usable Shorthand has no entry, so this list cannot name it: ask `hasLogo` for a lineup's own codes.
- **Names in the Scheduler:** its Logos folder in Drive uses names such as `Example Hawks (AAA).png`. Those are only a
  list entry's `drivePath`. The saved name always comes from `teamCode`. Girls' logos are not in version 1 of the list.

## Button checks (Q-076)

After the deliveries and before the heartbeat, each served board with a list applied gets a `button_check` (the
courier's `report-3.md`, B1 to B3), made exactly as the courier's pass makes it (piraiders-courier
`src/machine/pass.js`): the pinned core's pointer checks (`vendor/courier/core/buttons.js`) over the real files in
each button job's folder (`vendor/courier/machine/buttons.js` `realFiles`, pinned at courier `3256748` as is; the
safe copy's temp and old files and folders are not files). `buttonCount` is the list's buttons for that board,
`missingCount` those whose file is not in their job's folder (Windows compares names without case),
`uncheckedCount` those whose job is not ok here (off, no folder, missing or not writable), `missing` the missing
buttons' keys, sorted. A new button's suggested file is not a button (decision N): it is not in the check, but the
log's missing count includes it, as the courier logs it.

- **Cadence:** the module asks the writer at every pass, so at least once an hour. The writer (Q-073) writes each
  board's first check after it starts, then on a change of the four values, then when the last is 23 hours old: every
  board's gap stays under 24 hours (B3). The writer keeps the last check per board in `courier.json`.
- **No edits:** the module has no screen, so the operator never renames or repoints a button here, there is no
  `buttons.json` and no `button_map` is sent; the buttons are the list's own.
- Logs: `BUTTON_POINTERS_MISSING` with the count when it changes, `BUTTON_CHECK_SENT` with how many were written.

## What it never does

- Copy during a game: a file a game uses waits from that game's start until it ends unless Send now was pressed in it;
  an open or playing file is never replaced, even then.
- Show a screen, ask the operator anything, or change anything on the Game Day page: it has no UI (the courier's plan,
  decision C).
- Write outside its own folders and the jobs' folders: never in Drive, the exchange folder (but the report leaf,
  through the one writer), a private root or the media root; never delete a file in a job's folder but its own temp
  and check files (the old version goes to `Previous`).
- Put a path, a file name, a board name or a button name in a report or a log (keys, closed codes and counts only).
- Run without the `courier` section: absent, the copy is never even loaded.

## How its pin is renewed

`vendor/courier/` is the courier's code, never edited here (hard rule of both repositories). `npm run check` runs
`scripts/check-courier-pin.cjs`, which fails when a copy differs from `vendor/courier/PIN.json` (its courier path,
commit and SHA-256) or a file there is not pinned. `node scripts/check-courier-pin.cjs --courier <courier checkout>`
also lists the originals the courier has changed since (exit 4). To renew one: an issue with the reason, copy the
courier's file at its new commit byte for byte, update its entry (`commit`, `originalSha256`, `sha256`, and
`changed` null when copied as is, or why it was adapted), add a line to the pin's note, and land it with a test that
fails on the old copy.

## In the Windows ZIP

`vendor/courier/` (the pinned core, the safe copy, the folder listing and `PIN.json`) goes into the ZIP beside `scripts/lib/`. The loader and the source
service require the copy only when the machine file has `courier`, so a machine without it never loads it.

## Not tested

Windows (a drive-letter Drive for desktop folder, its placeholders, the folder check on NTFS rights, the open-file
check against a real player, a button job's folder listing) is not tested; the Linux tests use real folders and a symbolic link for the unsafe case,
and stand in for an open file with the copy's `fileInUse` hook.
