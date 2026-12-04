# Event catalog version 2: a game's media on any playback system at its venue

**Contract version: `piraiders-event-catalog/2`.** Written by the Engine on 2026-12-04 (rows Q-087, Q-108) for the
Scheduler's row Q-073 (its last part: the Engine catalog reads each media's playback systems and the group rules).

**Status: the Engine agrees to this version as written.** It is frozen once the Scheduler copies it into its
`docs/engine/` unchanged, or answers with changes (then the Engine writes the agreed text here before either side
depends on it). After that a change is version 3, never an edit. Version 1 (`piraiders-event-catalog/1`, R-176 draft
0.3.2 with the Q-068 clarification) is not edited, and the Engine keeps reading it.

The schema is `scripts/lib/exchange-schemas/catalog-2.schema.json` (pinned in `provenance.json` beside version 1; the
Scheduler copies it byte for byte). Made-up examples are in `tests/fixtures/event-catalog-2/`.

## 1. Why

The owner approved the Playback Systems screens on Dec 3: one game can send media to several playback systems at its
venue (for example the NDI Playback Engine and Daktronics Playback at the stadium), each media item to the ones he
picks. Version 1 lets an event's own media target only the event's one board (`targetBoardKey` =
`eventBoard.boardKey`), and the Engine is never told which playback systems it serves.

## 2. What changes from version 1

Everything in version 1 stays, field for field and rule for rule, except these four things.

1. **`contractVersion`** is `"piraiders-event-catalog/2"`. The file is still `To Engine/catalog.json`, written in the same
   fenced commit (R-176 4.2), with the same feed, epoch, catalog sequence and journal. No other file changes version:
   `feed.json`, `current.json`, the selection manifests and the reports stay as they are.
2. **A new top-level `systems` list** (required, at most 32): every playback system of Kind "NDI Playback Engine",
   with the paired machines that serve it.

   ```json
   "systems": [
     { "systemKey": "BD-9001", "displayName": "Synthetic Engine A", "installationIds": ["11111111-1111-4111-8111-111111111111"] },
     { "systemKey": "BD-9003", "displayName": "Synthetic Gym Engine", "installationIds": [] }
   ]
   ```

   - `systemKey` is the Board Key of that playback system's row (1 to 64 characters). Each `systemKey` is listed once:
     a key listed twice fails the whole catalog (`CATALOG_RECEIPT_CONTEXT_INVALID`).
   - `displayName` is the playback system's name as it is on screen (at most 200 characters). Never a person's name.
   - **Keys are compared exactly**, letter case and spaces included: `bd-9001` and `BD-9001` are two different systems,
     and both are admitted. **Names are never compared** with each other or with keys (a name is not an identity): two
     systems may share a `displayName`. The same holds for `playbackSystems` below.
   - `installationIds` are the paired machines' installation ids (lowercase UUID v4, the name of each machine's
     `From Engine/<installationId>` folder): at most 8, each once. A system with no paired machine yet has `[]`. One
     machine may be listed under several systems.
   - This is the same shape as `systems` in the Scheduler's graphics catalog draft (its Q-080 section 5), so both use
     one rule: a machine keeps what targets a system that lists its own installation id.
3. **Each event gets `playbackSystems`** (required, at most 16), placed just before `eventBoard`: every playback
   system this game plays on, of any kind (Engine, Daktronics, Switcher, Replay), that is every playback system at
   its venue, plus his own pick if that is somewhere else. Each item is `{ "boardKey", "displayName" }` (`boardKey`
   1 to 64 characters, `displayName` at most 200), and each `boardKey` is listed once. A game at a venue with no
   playback system has `[]`.
4. **The membership rule** (the receipt check, R-176 V6 as changed for version 2):
   - An **event-origin** entry's `targetBoardKey` must be one of its event's `playbackSystems`. Only while the event has
     no playback system at all (`playbackSystems` is `[]`) do its entries keep version 1's unresolved form:
     `targetBoardKey` null with `eventBoard.boardKey` null (`BOARD_UNRESOLVED`, R-176 2c). A null target in an event
     whose list is not empty sets that event aside, even when its `eventBoard.boardKey` is null.
   - The receipt does **not** check a target against `systems`: an entry on a playback system that is in its event's
     list but is not an Engine system is admitted (section 3 says who keeps it: no one).
   - `eventBoard` keeps its version 1 shape and now means the game's own playback system (his pick, else its
     venue's). When it is not null, it must be one of `playbackSystems`.
   - **Season-origin** entries are unchanged: each keeps its own playback system (R-176 2.2).
   - If any of these does not hold, **that event is set aside** with `EVENT_BOARD_MISMATCH` (Q-081's codes): the
     Engine treats it as a missing event, and the rest of the catalog is used. It never fails the catalog.

## 3. What stays the same (so nothing prepared is orphaned)

- **Identity.** `identityTuple` = `[schoolYear, eventKey, targetBoardKey, origin, buttonIdentity]` and `selectionId`
  are computed exactly as in version 1. One media item on two playback systems of one game is two selections, one per
  system (same `buttonIdentity`, different `targetBoardKey`).
- **Keys never change.** A playback system's key is its row's Board Key, kept when the Scheduler converts its Board
  and Playback machine rows (its Q-073 part 3: BD0002 stays BD0002). So a selection that version 1 published has the
  same `selectionId` in version 2, and what an Engine has already prepared stays prepared through the changeover.
  If a key ever had to change, that is a new selection and a tombstone (R-176 2.1, 5.4), never a renamed one.
- **What the catalog carries.** The Scheduler sends only selections whose `targetBoardKey` is one of `systems` (Engine
  playback systems), or null while their event has no playback system. Daktronics media goes to the courier's board
  lists (`To Boards/`), as today. The Engine's receipt does not enforce this (section 2.4). If an entry on another
  playback system arrives anyway, **no Engine machine keeps it**, whether named in `systems` or not (section 4, the
  Engine's keep rule, Q-109): it is never accepted, prepared or reported as failed.
- **Tombstones (R-176 5.4).** As version 1, with the Q-068 clarification read for version 2: an event-origin
  tombstone is listed only while its `targetBoardKey` is still one of its event's `playbackSystems`. One catalog
  serves every Engine machine, and each keeps only its own (section 4), so the catalog no longer needs to leave out
  other machines' events or tombstones (the Scheduler's 2.224.3 served-boards filter and the Dec 3 open question
  about gym tombstones on the stadium Engine). The Scheduler may keep that filter for version 1 only.
- Bounds (800 events, 100 selections per event, 5,242,880 bytes), V1 to V20, waits, refusals and the 14-day rules are
  unchanged.

## 4. Which machine keeps what (the Engine's side, its row Q-109)

- A machine whose installation id is in some `systems[].installationIds` **serves** those systems. It keeps only
  selections whose `targetBoardKey` is one of them, and Game Day lists only events whose `eventBoard` or
  `playbackSystems` name one of them (so a game at its venue with no media is still listed, "No media assigned").
  Never by venue, sport or event names.
- A machine named in no `systems` entry (not paired yet, or not heard yet) keeps every entry whose `targetBoardKey` is
  one of `systems` or is null (an event with no playback system), that is everything a well-formed version 2 catalog
  sends, as today. An entry whose target is in no `systems` entry is kept by no machine.
- Every version 1 catalog: everything the catalog sends is kept, as today.
- Entries a machine does not keep are not its business: never accepted, prepared, reported or counted as failed.

## 5. The changeover

An Engine that reads only version 1 refuses a version 2 catalog (schema) and keeps its last good snapshot, so it gets
no new media. To avoid that the Scheduler switches by what the machines say:

- **The Engine reads both versions** from the Engine commit that lands Q-108 on. Q-109 adds the filter of section 4.
- **The Engine says which versions it reads** (its row Q-110) in one small file in its own report folder,
  `From Engine/<installationId>/capabilities.json`, written whole, never in place (R-176 8.1), and signed exactly as a
  report in mode B (R-176 8.2: `auth` with HMAC-SHA256 over JCS of the rest, with that machine's pairing key). This is
  the capabilities file the Scheduler drafted in its Q-080 section 6, with one more member, `catalogs`, and with
  `graphics` present only once the Engine plays graphics (agreed with Q-080):

  ```json
  { "contractVersion": "piraiders-engine-capabilities/1", "installationId": "…", "engineVersion": "…",
    "writtenAt": "…", "catalogs": ["piraiders-event-catalog/1", "piraiders-event-catalog/2"],
    "auth": { "alg": "HMAC-SHA256", "keyId": "k1", "mac": "…" } }
  ```

  `catalogs` lists contract versions only (at most 8, each once). No names, paths or free text.
  The members, pinned by `scripts/lib/report-schemas/capabilities.schema.json`
  (`$id` `https://schemas.piraiders.invalid/exchange/engine-capabilities-1.schema.json`); no other member, at most
  4,096 bytes, UTF-8 without BOM, written as `JSON.stringify(message, null, 2)` plus a newline:

  | Member | Rule |
  |---|---|
  | `contractVersion` | exactly `piraiders-engine-capabilities/1` |
  | `installationId` | lowercase UUID v4, the leaf's own name (E7) |
  | `engineVersion` | `^[0-9A-Za-z][0-9A-Za-z.+-]{0,39}$` (as in reports) |
  | `writtenAt` | date-time, `^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?(Z\|[+-][0-9]{2}:[0-9]{2})$`, local time with its offset (as `observedAt`) |
  | `catalogs` | 1 to 8 entries, each once, each `^piraiders-event-catalog/[1-9][0-9]{0,2}$` |
  | `auth` | exactly `{alg, keyId, mac}`: `alg` `HMAC-SHA256`, `keyId` `^k[0-9]{1,4}$`, `mac` 64 lowercase hex, HMAC-SHA256 with the pairing key over JCS of every other member |

  Built in Q-110 (`scripts/lib/exchange-report-writer.cjs`, `report.buildCapabilities`). The file is written whole to
  a local temporary name in the Engine's private state directory, never in the synced leaf (R-176 8.1), then moved over
  `capabilities.json`: a rename where both share a volume, a copy where they do not (Drive for desktop is its own
  drive letter, E8; a reader that sees a cut-off copy fails its `mac` or parse and ignores it until the next read). It
  is written with the first heartbeat of each start, after each new pairing, and again with each heartbeat after a
  failed write; never without a paired key. Deleted while the Engine runs, it is not rewritten until the next start or
  pairing. Pinned by `tests/exchange-capabilities.test.cjs` (Linux).
- **The Scheduler publishes version 2** once every paired Engine machine (the paired rows of Kind NDI Playback
  Engine) has a valid capabilities file whose `catalogs` includes `piraiders-event-catalog/2`; until then it
  publishes version 1 exactly as today. A file that fails its `mac` is ignored. Should a machine's newer file drop
  version 2, the Scheduler goes back to version 1 on its next publish (the Engine keeps reading version 1 until a
  version 3 retires it).
- Nothing in this changeover needs a step from the owner.

## 6. What the Engine checks (built in Q-108)

| Rule | Engine behaviour | Code |
|---|---|---|
| Schema (section 2) | `catalog-2.schema.json`; a version 1 catalog with `systems` or `playbackSystems` is refused, and so is a version 2 one without them | `CATALOG_RECEIPT_SCHEMA_INVALID` (the catalog) |
| A `systemKey` listed twice | the catalog fails | `CATALOG_RECEIPT_CONTEXT_INVALID` |
| An event-origin entry outside its event's `playbackSystems`, `eventBoard` outside them, a `boardKey` listed twice, or a null target while the event's list is not empty | that event is set aside | `EVENT_BOARD_MISMATCH` |
| An entry on a listed playback system that is in no `systems` entry | admitted; kept by no machine (Q-109) | none |
| Keys differing only in case or spaces; equal display names | distinct keys; names never compared | none |
| Everything else | as version 1 (Q-081) | unchanged |

Pinned by `tests/exchange-catalog-2.test.cjs` (Linux): one game with media on two systems admitted whole; an entry on a
system outside its event's list sets only that event aside; a null target in an event with playback systems sets it
aside; an entry on a non-Engine system is admitted; the length limits (64, 200) at their edges; version 1 admitted as before with its one-board rule; the
same entry has the same `selectionId` in both versions; the catalog reader captures a version 2 catalog from disk.
