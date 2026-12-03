# The courier module (Q-072 to Q-076)

The Engine carries files to its own PC the way the PiRaiders Courier does (the courier's plan, decision C: the courier
repository owns the courier; the Engine copies its core in, pinned, and runs it with no screen). This note grows with
each part; Q-076 completes it (what it never does, how its pin is renewed).

## The machine file's `courier` section (Q-074)

Optional. Absent: the module is off and nothing changes. It needs `source.reports`: its reports go through the Engine's
one report writer (report-2.md E1). Example (made up):

```json
"courier": {
  "driveFolder": "G:\\My Drive\\PiRaiders",
  "stateDirectory": "private/courier",
  "boards": ["BD0001"],
  "jobs": { "school_colours": { "on": true, "folder": "C:\\PiRaiders\\Colours" } }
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
- `jobs`: the courier's job ids (`hype_videos`, `game_night_stills`, `logos`, `school_colours`), each `{ on, folder }`,
  checked by the courier's own rules (`vendor/courier/core/jobs.js`); a job left out is off. `folder` is null (the job
  is then `NO_FOLDER`) or an absolute folder on this PC: never a network path, never in Drive, a private root or the
  state folder.

Anything else refuses the whole machine file with `COURIER_CONFIG_INVALID` (the diagnose and setup commands answer that
code too); any other problem keeps `MACHINE_CONFIG_INVALID`.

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
its core (`vendor/courier/machine/copy.js`, with `ondisk.js` it needs; courier commit `5960e5f`, copied as is), in
the order the courier's pass uses (piraiders-courier `src/machine/pass.js`). Only **School colours** (the `data` entry
tagged `colours`) is delivered in this part; any other job that is on keeps its entries waiting, nothing copied or
reported about them, until its own row. An entry whose saved name ends in `.courier-new` or `.courier-old` (any case:
the copy's own temp and old names, which its crash recovery would take for another file's leftovers) is refused by
the pinned core (`core/copy.js` renewed at the courier's C-028, `3256748`): nothing copied or deleted, reported as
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
  the swap. The old version goes to `<stateDirectory>/Previous/<job>/<day>/` and stays until the next event using the
  file has ended (or a later school year, decision H); `Previous` is tidied after each applied list.
- **Reports:** `delivered` and `delivery_failed` (closed codes) through the one writer, once per outcome (D3); entries
  no job here takes are `NOT_TAKEN`, as the courier sends them. The heartbeat's waiting count is what still waits.

There is no Restore and no Pause here (no screen), so no `restored.json`.

## In the Windows ZIP

`vendor/courier/` (the pinned core, the safe copy and `PIN.json`) goes into the ZIP beside `scripts/lib/`. The loader and the source
service require the copy only when the machine file has `courier`, so a machine without it never loads it.

## Not tested

Windows (a drive-letter Drive for desktop folder, its placeholders, the folder check on NTFS rights, the open-file
check against a real player) is not tested; the Linux tests use real folders and a symbolic link for the unsafe case,
and stand in for an open file with the copy's `fileInUse` hook.
