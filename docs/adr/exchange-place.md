# Where the exchange is (Q-168)

Accepted for Q-167, part 1 (the courier module's board lists).

The Scheduler's Settings › General › Backup and move › Drive layout › Reorganize the Drive folder… moves `PiRaiders Broadcast Exchange` from the top of the PiRaiders folder into `PiRaiders › AppData`, names unchanged. The Courier learned to find it there in its C-040 (its `docs/adr/exchange-place.md`); the Engine runs the same rule from its pinned copy of the Courier's `src/core/boardlist.js` (`vendor/courier/`), never a second copy of it.

**One rule, the Courier's.** `exchangePlace`: the first of `AppData/PiRaiders Broadcast Exchange`, then `PiRaiders Broadcast Exchange`, whose `To Boards` is there; if neither has `To Boards`, the first that is there; if neither is there, the top. So an empty or half-synced AppData shell beside a full exchange at the top never hides it, and the reverse.

**Looked at each time, never saved.** The courier module's `exchangeOf` looks at those four folders (and only those) at the start of every pass, before it reads any board's list. Nothing about the place is kept in the module's state folder, so a move is followed both ways.

**Nothing else in AppData is opened.** AppData also holds the Scheduler's Data exports, Backups and Bug reports. Before any file of a list's entry is looked at, the pinned `ownPlace` refuses a `drivePath` in AppData other than the exchange's `To Boards`, and one in the Engine's part of the exchange (To Engine, From Engine and the rest); the entry is then a place the module can't reach, as with the Courier.

**Not yet:** the To Engine feed, the reports folder and the setup check still use the paths the machine file names (Q-169, Q-170).
