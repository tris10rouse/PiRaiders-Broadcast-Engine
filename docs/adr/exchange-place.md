# Where the exchange is (Q-168)

Accepted for Q-167, part 1 (the courier module's board lists).

The Scheduler's Settings › General › Backup and move › Drive layout › Reorganize the Drive folder… moves `PiRaiders Broadcast Exchange` from the top of the PiRaiders folder into `PiRaiders › AppData`, names unchanged. The Courier learned to find it there in its C-040 (its `docs/adr/exchange-place.md`); the Engine runs the same rule from its pinned copy of the Courier's `src/core/boardlist.js` (`vendor/courier/`), never a second copy of it.

**One rule, the Courier's.** `exchangePlace`: the first of `AppData/PiRaiders Broadcast Exchange`, then `PiRaiders Broadcast Exchange`, whose `To Boards` is there; if neither has `To Boards`, the first that is there; if neither is there, the top. So an empty or half-synced AppData shell beside a full exchange at the top never hides it, and the reverse.

**Looked at each time, never saved.** The courier module's `exchangeOf` looks at those four folders (and only those) at the start of every pass, before it reads any board's list. Nothing about the place is kept in the module's state folder, so a move is followed both ways.

**Nothing else in AppData is opened.** AppData also holds the Scheduler's Data exports, Backups and Bug reports. Before any file of a list's entry is looked at, the pinned `ownPlace` refuses a `drivePath` in AppData other than the exchange's `To Boards`, and one in the Engine's part of the exchange (To Engine, From Engine and the rest); the entry is then a place the module can't reach, as with the Courier.

**The feed and the reports follow too (Q-169).** The machine file names the To Engine folder (`mediaRoot`, `source.expectedCanonicalRoot`) and the reports leaf (`source.reports.folder`, `From Engine/<installationId>`) as written. `scripts/lib/exchange-follow.cjs` `followMachine` finds the exchange's segment in each (the last `PiRaiders Broadcast Exchange` followed by `To Engine` or `From Engine`; with `AppData` before it, that place), asks `exchangeOf` on the folder above for the place now, and gives a machine with those paths at that place. `mediaRoot` follows only when it is the canonical spelling itself (a linked media root stays as written). A path whose rest has a segment Win32 would open under another name (the courier module's `winAlias`: a leading space, a trailing dot or space, a wildcard, an 8.3 short-name mark), a reports leaf under another PiRaiders folder than the feed, or anything else stays as written. The copy is made by the loader's own `machineAtPlace` (`game-day-catalog.cjs`), which refuses a moved path that overlaps a private root (cache, runtime, catalog, journal, approvals, report and courier state, the SPX config) or the other moved path; then the machine is used as written. So the canonical-root check holds in both places, and only the exchange's four folders are looked at.

**Where it is looked at.** Each time one of these starts: Game Day's source service (the feed, the media, Send now and the report writer; the courier module already looks at each pass), the setup command, Diagnose, and each look of Engine updates (its exchange folder). Never saved: the machine file and the loaded machine are unchanged.

**The approval policy.** Its fingerprint takes the To Engine and media paths at the top's spelling (`atTop`), so a move keeps every approval, and a machine written at the top keeps the fingerprint it had.

**A move while Game Day runs** is followed at its next start: the running source service keeps the place it started with (its provider and writer hold their folders, and rebuilding them under a playback could disturb a game); until then its reads say `SOURCE_UNAVAILABLE`. Considered: rebuilding the provider and writer live when nothing is on output. Not done in Q-169.

**Not yet:** the setup check (`machine-file-setup.cjs`) still finds the exchange only at the top (Q-170).
