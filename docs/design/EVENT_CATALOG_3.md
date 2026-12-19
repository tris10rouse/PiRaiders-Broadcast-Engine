# Event catalog version 3: each media's output, 1, 2 or 3

**Contract version: `piraiders-event-catalog/3`.** Written by the Engine on 2026-12-18 (its row Q-161, the first part of
Q-142 "Three NDI outputs, each with its own lineup per game") as its answer to the Scheduler's draft 0.1
(`docs/engine/Q-108-outputs.md`, its row Q-108, Dec 11). Engine standing go (R-176).

**Status: agreed.** The Engine accepts the Scheduler's draft 0.1 as written; this text is that draft with the Engine's
six answers (section 8) and nothing else changed in substance. It is frozen once the Scheduler copies this file and
`catalog-3.schema.json` into its `docs/engine/` unchanged. After that a change is version 4, never an edit. Versions 1
and 2 (`EVENT_CATALOG_2.md`) are not edited by a word, and the Engine keeps reading both.

The schema is `scripts/lib/exchange-schemas/catalog-3.schema.json`, pinned in `provenance.json` beside versions 1 and 2
(the Scheduler copies it byte for byte). A made-up example is `tests/fixtures/event-catalog-3/three-outputs.json`.

## 1. In one paragraph

Every selection the Scheduler sends to an NDI Playback Engine playback system for a game (one button: every media under
that button name, R-176 2.2) carries **which of that system's three NDI outputs it plays on: 1, 2 or 3**. The number
lives on the catalog entry only. It is not part of a selection's identity, its manifest or either fingerprint, so moving
a button from Output 1 to Output 2 never prepares its media again, never prompts a reload and never makes a new
selection. A catalog of version 1 or 2 (no output number) means Output 1 for everything, so what is sent today keeps
working. The Scheduler publishes version 3 only once every paired Engine machine says it reads version 3.

The owner's words (Dec 11, 2026): "Let's do 3 outputs. Also 'board' and 'graphics' is confusing. Let's change it to
Output 1, Output 2, Output 3." So exactly three outputs per Engine playback system, named **Output 1**, **Output 2** and
**Output 3** on every screen. Neither side records where an output's NDI signal is wired.

## 2. What changes from version 2

Everything in version 2 stays, field for field and rule for rule, except these things.

1. **`contractVersion`** is `"piraiders-event-catalog/3"`. The file is still `To Engine/catalog.json`, written in the
   same fenced commit (R-176 4.2), with the same feed, epoch, catalog sequence and journal. No other file changes version.
2. **Each selection entry gets `output`** (required), placed just after `targetBoardKey`: the integer `1`, `2` or `3`.

   ```json
   { "selectionId": "sel_…", "identityTuple": ["2026-2027", "EV-1", "BD-9001", "event", "…"], "origin": "event",
     "targetBoardKey": "BD-9001", "output": 2, "displayLabel": "Synthetic hype video", "…": "every other member as version 2" }
   ```

   - **Chosen per button.** A selection is one button on one playback system (R-176 2.2), so everything under one
     button plays on one output. The Scheduler sets the output on the button for each playback system it plays on;
     if it ever finds two stored values under one button (old rows), the lowest number wins.
   - **What the Scheduler sends for each origin:** a game's own media, the output picked on its button for that game;
     group media (Scheduler Q-073), the output picked on the rule, and a game's own media under the same button name
     wins, as today; recurring season buttons (origin `season`), `1` for now; an entry with a null `targetBoardKey`
     (a game with no playback system yet), `1`; an entry on a playback system that is not one of `systems`
     (Daktronics, Switcher, Replay), `1`; a tombstone (R-176 5.4), `1`.
   - **What the Engine reads:** the `output` of every entry it keeps (version 2 section 4), whatever its origin, so a
     later Scheduler may offer the choice on season buttons without a new version. Entries it does not keep are not
     its business. It never infers an output from a label, a venue, a sport, a file kind or an event name.
   - The schema change is that one member on `events[].selections[]`, `"output": {"type": "integer", "enum": [1, 2, 3]}`,
     added to `required`, and `contractVersion` `{"const": "piraiders-event-catalog/3"}`. `additionalProperties: false`
     stays, so a version 2 catalog carrying `output` is refused, and so is a version 3 one without it.
3. **Version 1 and 2 catalogs mean Output 1** for every entry.

## 3. What stays the same (so nothing prepared is orphaned)

- **Identity.** `identityTuple` and `selectionId` are computed exactly as in versions 1 and 2; `output` is not in them.
  One selection is on one output per playback system; one button on two systems is two selections, each with its own
  output.
- **Manifests, `current.json`, fingerprints and generations** are unchanged. `output` is not in a manifest, so not in
  `playbackFingerprint` or `metadataFingerprint` (R-176 4.5), and changing it publishes no new generation. It publishes
  a new catalog (a new `catalogSequence`), as a changed event time does today.
- **The catalog descriptor** (R-176 4.7) is unchanged: V15 to V18 read the same.
- Bounds (800 events, 100 selections per event, 32 systems, 5,242,880 bytes), V1 to V20, waits, refusals, tombstones,
  the 14-day rules, version 2's set-aside codes (Q-081) and its keep rule (which machine keeps what) are unchanged.

## 4. What the Engine does with it (its row Q-142)

- **Game Day shows three lineups per game**, Output 1, Output 2 and Output 3, each holding the entries with that output,
  in the order the catalog lists them. An output with nothing on it says so; that is not a problem.
- **RossTalk** reaches each output on its own (Engine Q-092 and Q-143 settle the commands and their Settings). This
  contract adds no RossTalk command.
- **A move made at the PC** (drag and drop on Game Day) is the PC's own, for that game only. It is never written back
  to the Scheduler and does not change the Scheduler's number. If the Scheduler later sends a different `output` for an
  entry he moved at the PC for that game, the PC keeps his move for that game; at the next game the Scheduler's number
  applies again.
- **During a game** a changed `output` for that game waits until the game ends, like every other change from the
  Scheduler. A later Send now (`piraiders-send-now/1`) adds media; it never moves media between outputs mid-game.
- **Reports** (`piraiders-engine-report/1`) are unchanged and carry no output.

## 5. The changeover

As version 2 section 5, one version higher:

- **The Engine reads versions 1, 2 and 3** from the commit that lands its reading side (the part of Q-142 after this
  one). From that commit its capabilities file (`From Engine/<installationId>/capabilities.json`,
  `piraiders-engine-capabilities/1`, signed in mode B) lists `"piraiders-event-catalog/3"` in `catalogs`; never before.
- **The Scheduler publishes version 3** once every paired Engine machine (the paired rows of Kind NDI Playback Engine)
  has a valid capabilities file whose `catalogs` includes `piraiders-event-catalog/3`. Otherwise it publishes version 2
  under version 2's rule, else version 1, exactly as today. A machine whose newer file drops version 3 moves the
  Scheduler back on its next publish.
- **While the Scheduler publishes version 1 or 2**, media he put on Output 2 or Output 3 plays on Output 1. The
  Scheduler says so in one quiet line where he picks the output, until the PC reads version 3.
- Nothing in this changeover needs a step from the owner.

## 6. Graphics (`piraiders-graphics/1`, Scheduler draft 0.2)

The graphics draft carries the output on each lineup item: `"output": 1 | 2 | 3`, required. A lineup stays the graphics
of one game on one Engine playback system, so moving a graphic between outputs is a changed item, never a new lineup.
Unlike a selection, a lineup item's `output` is in that lineup's `playbackFingerprint` (a graphic's rundown is built per
output). A graphic is on a lineup at most once, so on one output. The Engine settles the rest of that draft in its own
answer (its row Q-093); this section only fixes the output.

## 7. What the Engine checks

| Rule | Engine behaviour | Code |
|---|---|---|
| Schema (section 2) | `catalog-3.schema.json`; `output` missing, not an integer, or outside 1 to 3; a version 2 catalog with `output` | `CATALOG_RECEIPT_SCHEMA_INVALID` (the catalog) |
| A version 1 or 2 catalog | every entry on Output 1 | none |
| The same entry with a new `output` and nothing else changed | no new preparation, no reload prompt; it moves to the other lineup (after the game, if the game is on) | none |
| Everything else | as version 2 | unchanged |

Pinned by `tests/exchange-catalog-3.test.cjs` (Linux): the schema is pinned and loaded beside versions 1 and 2 and
each refuses the others; `output` is required and only the integer 1, 2 or 3 (a fraction is refused earlier, by the
exchange JSON reader); the same entry keeps its `selectionId`. Since Engine Q-162 the receipt, catalog reader, source
check and Game Day listing read version 3 under version 2's rules, each kept entry carries its output (Output 1 in
versions 1 and 2), a move to another output prepares nothing again, and the capabilities file lists version 3.

## 8. The Engine's answers to the Scheduler's questions (draft 0.1 section 8)

1. **`output` on the catalog entry, outside identity, manifests and fingerprints:** agreed.
2. **Required in version 3, with versions 1 and 2 meaning Output 1:** agreed. Required keeps each entry explicit; the
   default lives only in the older versions.
3. **A move at the PC holds for that game even when the Scheduler later sends a different `output`:** agreed.
4. **A changed `output` during a game waits until the game ends:** agreed.
5. **In graphics, `output` on each lineup item and inside its `playbackFingerprint`:** agreed for the output; the rest
   of the graphics draft is answered under Engine Q-093.
6. **Exactly three outputs per Engine playback system, fixed:** agreed. `systems[]` does not say how many; a different
   count would be a new version.

One addition, compatible with the draft: the Engine reads the `output` of every entry it keeps whatever its origin
(section 2), so the Scheduler's "season buttons are always 1" is the Scheduler's choice today, not a rule the Engine
enforces.
