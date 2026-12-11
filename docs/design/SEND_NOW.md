# Send now for the Engine: the Engine's answer to `piraiders-send-now/1`

**Contract version: `piraiders-send-now/1`.** Written by the Engine on 2026-12-11 (rows Q-111, Q-131) in answer to the
Scheduler's proposal (its `docs/engine/Q-085-send-now.md`, draft 0.1, Dec 4, for its row Q-085).

**Status: the Engine agrees to the proposal as written, with the answers and the two additions below.** It is frozen
(1.0) once the Scheduler copies this note and the schema into its `docs/engine/` unchanged, or answers with changes
(then the Engine writes the agreed text here before either side depends on it). After that a change is version 2,
never an edit. The catalog (versions 1 and 2), selection, current, feed and report contracts are not changed by a word.

The schema is `scripts/lib/exchange-schemas/send-now.schema.json` (pinned in `provenance.json` beside the others; the
Scheduler copies it byte for byte). Made-up examples are in `tests/fixtures/send-now/`: a press, an undo, a newer
generation after a press, a mark for another game (and one carried from an earlier game), a game with two machines.
The reader is `scripts/lib/exchange-send-now.cjs` (pure; Linux tests `tests/exchange-send-now.test.cjs`).

## 1. The owner's words

Chat, Dec 4, 2026: asked "Media added to a game while it's on is held and never reaches the Engine. Do you want a way to
push it mid-game?", he answered "I want a way to push it mid game as well." Engine standing go (R-176).

## 2. The file (as proposed)

`To Engine/send-now.json`, written by the same fenced publication as everything else, before `catalog.json`, with the
same `feedId`, `epoch` and the `catalogSequence` of the catalog it goes with. Absent means no marks: never an error,
never a wait. Each mark is `{eventKey, selectionId, generationSequence, sendNow, until}` with the meanings of the
proposal's section 2. At most 500 marks and 262,144 bytes; UTF-8 without a BOM; no other member anywhere (the schema
says `additionalProperties: false` at both levels).

## 3. Answers to the Scheduler's five questions

1. **A separate file: yes.** An Engine without Q-111 never opens it, so nothing it does changes, and the catalog stays
   as it is in both versions. A mark is not part of the descriptor (S6): no fingerprint, no new generation.
2. **The hold window is the Scheduler's own.** Since Q-095 there is no operator confirmation: the Engine holds a game
   from its catalog `timing.broadcastWindow.startsAt` minus 15 minutes until its `endsAt`, and also inside any window it
   saved earlier for that game (so a window the Scheduler moves during the game still holds by the old one too). The
   Scheduler's row can show exactly when the Engine holds; no report of holds is needed.
3. **Never over what is on air, for every kind.** The Engine plays pictures today (a single picture and a picture loop
   are both a slideshow of pictures). A new generation of media that is on output or cued waits until it is off output
   or the game ends; it is never swapped into a running loop, not even at an item boundary. Media that is not on
   output loads beside what plays and is offered as Ready. Built in part 3 (Q-133), which also proves the load never
   touches the open playback's files. As built, "off output" is stricter than Stop: the new version waits
   (`MEDIA_ON_OUTPUT`) while that media's playback is open on this PC (prepared, cued or playing), and loads once it is
   closed; after the game the usual rule holds (no load while any playback is open, `PLAYBACK_OPEN`).
4. **Taking it back (S5): keep what is loaded.** If the Engine already loaded the generation it keeps it until the game
   ends; if not, it is held again.
5. **The bounds fit.** 500 marks is more than a game's 100 selections times the few games that overlap; 262,144 bytes
   holds 500 marks with room. The Engine checks the size before it parses.

## 4. What makes a mark count (the Engine's rule, built in Q-131 to Q-133)

A mark lifts the in-game hold (`HELD_IN_GAME`) for **one selection of one game** only when all of these hold:

- the file is version 1, for this feed and epoch, and for the **same `catalogSequence`** as the catalog the Engine
  reads (the file is written before the catalog, so for a moment it may be newer: then it is ignored until the
  catalog catches up);
- its selection is listed under its `eventKey` in that catalog, with the **same `generationSequence`** (a newer
  generation is not covered: it is held again and the Scheduler shows a new row);
- the Engine is **inside that game's window now** (warm-up to end), the press (`sendNow`) is **inside that same window**,
  and now is before `until`.

So a press before the warm-up changes nothing, and a mark from an earlier game never counts in a later one (S4). Each
mark that does not count has a fixed code; Diagnose counts them by code, never with a key or a name.

| Code | Means | Scope |
|---|---|---|
| `SEND_NOW_READ` | the file was read; its marks are kept (each mark may still be ignored below) | the file (not an error) |
| `SEND_NOW_ABSENT` | no file: no marks | the file (not an error) |
| `SEND_NOW_INPUT_INVALID` | the Engine called the reader without its feed or catalog, or with bytes that are not a buffer (a fault in the Engine, never in the file); mark checks: a mark or windows it cannot read | the whole file ignored |
| `SEND_NOW_TOO_LARGE` | over 262,144 bytes | the whole file ignored |
| `SEND_NOW_UNREADABLE` | the Engine could not read the file safely (a link on the way, a file that changed while read, a timeout); added by Q-132, an Engine-side code only, the file's format is unchanged | the whole file ignored |
| `SEND_NOW_MALFORMED` | not UTF-8 JSON, a BOM, a duplicate member | the whole file ignored |
| `SEND_NOW_SCHEMA_INVALID` | another version, a missing or extra member, over 500 marks | the whole file ignored |
| `SEND_NOW_BINDING_MISMATCH` | another `feedId` or `epoch` than `feed.json` | the whole file ignored |
| `SEND_NOW_SEQUENCE_MISMATCH` | not the catalog's `catalogSequence` | the whole file ignored |
| `SEND_NOW_DUPLICATE_MARK` | one (`eventKey`, `selectionId`) listed twice | the whole file ignored |
| `SEND_NOW_NOT_LISTED` | the selection is not under that event in the catalog (or the event was set aside) | that mark |
| `SEND_NOW_GENERATION_OTHER` | the catalog lists another generation of it | that mark |
| `SEND_NOW_NOT_IN_GAME` | its game is not in its window now (nothing is held) | that mark, now |
| `SEND_NOW_PRESSED_OUTSIDE_GAME` | pressed before this game's warm-up, in an earlier game, or stamped after its end | that mark |
| `SEND_NOW_EXPIRED` | now at or after `until` or the game's end | that mark |

A whole file ignored never Stops, never revokes and never fails a catalog: the Engine holds as it would without marks.

## 5. What a mark never does

- **Removals are not sped up (S3):** a removed selection, a cancelled or removed game still waits until the game ends.
- **Nothing on air changes:** media on output and the cued item are never replaced, removed or reordered; the hold
  is checked again before every write (as Q-095 does).
- **Which machine keeps it** is the catalog's keep rule (Q-109): one file serves every Engine machine; each acts only on
  marks for selections it keeps. Two machines serving one playback system both take the same mark.

## 6. Additions to the proposal

- **Engine releases:** a press changes nothing on an Engine without Q-133 (it keeps holding, as today). The Engine's
  release that carries Q-133 says so in its update note; the Scheduler may offer Send now for an NDI Playback Engine
  playback system from then on. No new signal in `capabilities.json` (its version 1 stays as it is).
- **The Engine's own screen:** media held in its game shows on the Game Day page as it does today (Loading, held in its
  game, `HELD_IN_GAME`; its words now say Send now in the Scheduler loads it now); with a mark that counts it shows
  Loading, then Ready (part 3); a new version of media whose playback is open shows Loading with `MEDIA_ON_OUTPUT`.

## 7. Parts

| Part | What | Row |
|---|---|---|
| 1 | This answer, the schema, the fixtures, the pure reader | Q-131 |
| 2 | Acceptance confirms marked media in its game; revocations still wait; Diagnose counts ignored marks (`game-day-acceptance.cjs` `marks` and `heldFor`; the service reads the file on each acceptance pass; `sendNow` in Diagnostics and Diagnose) | Q-132 |
| 3 | Marked media loads during its game, never over what is on air; the Game Day page (`exchange-source-service.cjs` loads a selection whose mark counts now, asked again before every load; `exchange-source-provider.cjs` `prepareSelection` `beside`: a new cache folder beside an open playback, `MEDIA_ON_OUTPUT` for media whose playback is open, a playback's own work first, `LOAD_PREEMPTED`) | Q-133 |
