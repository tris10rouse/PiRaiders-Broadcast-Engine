# The Engine's answer on `piraiders-engine-report/1` (Scheduler contract draft 0.4, section 8)

2026-11-30. Reviewed against Engine 1.4.1 (`master` at f8cee87). The draft is the Scheduler's
`docs/engine/R-176-engine-contract.md` section 8, its `r176-schemas/report.schema.json` and its
`report-probes.js` (26 cases).

## Verdict: accepted, with the eight amendments below

The Engine can write these reports. It agrees with: one leaf per installation and nothing else to write in;
one immutable file per message, written whole; no commands travelling through Drive; a closed list of failure
codes with no free text, no names and no paths (the Engine repository is public, and its reports are about decks,
never people); durable ordering by `reportEpoch` + `reportSequence`; `observedAt` for diagnostics only; mode A
first, mode B as the fallback decided by the stadium-PC upload test (8.3); the app never editing, moving or
trashing the Engine's files; and R1–R3 and R5–R12 as written.

Nothing here is built on the Engine yet. The producer is a new Engine row. It comes after the upload test, because the
mode chosen there decides whether the Engine signs.

## Amendments (the Scheduler folds them into draft 0.4.1)

| # | Where | What changes | Why |
|---|---|---|---|
| E1 | R4 | A `heartbeat` whose `feedId`/`epoch` differ from the current `feed.json` is **recorded and shown** ("Stadium PC is bound to an old feed: rebind it on the PC"), never set aside. Other kinds keep `FEED_MISMATCH`. | As drafted, R4 sets aside the very heartbeat whose `rebindRequired` is meant to explain the mismatch, so the owner never sees why. |
| E2 | 8.4, schema `failure` | `VALIDATION_FAILED` takes `detail` = a V rule **or null**. | The Engine's gates do not always name a single V rule: the schema gate, the integrity gate and the problem-state gate report their own codes (for example `SELECTION_REFERENCES_INVALID`, `PROBLEM_SCOPE_INVALID`). The Engine sends a V rule only where its gate names one. It never guesses. |
| E3 | 8.4 `update_available` | "Verified" means the newer descriptor came from a catalog and `current.json` the Engine accepted (schema, V rules, fence). Its pictures are checked on Reload, not before. | The Engine does not prepare a second generation in the background (one prepared deck at a time, on the operator's approval). Checking the pictures ahead of Reload would double its disk and CPU use on game day. If the Reload then fails, a `preparation_failed` follows. |
| E4 | 8.4 `TIMEOUT` | The Engine starts a wait clock per descriptor when a wait first occurs (5.3). After 15 minutes it sends `preparation_failed` / `TIMEOUT` with `willRetry: true`, once per descriptor. It keeps waiting. | The Engine has no wait clock today; the producer adds it. This pins "once" so a long sync does not flood the leaf. |
| E5 | 8.4 `heartbeat`, R12, 8.6 | The Engine sends a heartbeat at start, when any `engine` field changes, and otherwise every **15** minutes. The app keeps only the **newest heartbeat per installation** in Engine Reports (one row, replaced), not one row each. | At one every 5 minutes, heartbeats alone would be 288 files a day and about 4,000 in the 14-day leaf. They would fill the 10,000-row tab in about five weeks and push out the deck history. "Last heard" within 15 minutes is enough for the owner. |
| E6 | 8.4 `reportEpoch` | The Engine keeps its counter in its exchange journal. If the counter is lost (reinstall, new disk), the new `reportEpoch` = the larger of (the highest epoch among file names in the leaf + 1) and (whole hours since 2026-11-01T00:00Z, capped at 999,999). The 14-day clean-up always keeps the newest file, so the leaf remembers the last epoch. | 8.4 says the epoch "only goes up" but not how the Engine knows the old one after losing its state. With this rule it never reuses an epoch, even with an empty leaf. |
| E7 | 8.1 | The Engine takes `installationId` from the **name of its configured leaf folder**, and writes nothing unless that name is a lowercase UUID v4. There is no separate setting. | One source, so the name and the field cannot drift apart. R3 then never fires for a correct setup. |
| E8 | 8.1 (note only) | On Windows, Drive for desktop is its own drive letter. A move from a local temporary folder into the leaf is therefore a copy, and Drive can see the file before the copy ends. R2's 10-minute grace already covers this; the Engine adds nothing. | Stated so nobody relies on the move being atomic. |

## How the Engine's own failures map onto the closed list (first mapping; the producer pins it with tests)

| Engine condition (code where it raises one) | Report code | `detail` |
|---|---|---|
| The manifest is absent or unreadable and still syncing (`INPUT_UNAVAILABLE`, `SNAPSHOT_IO`) | none while waiting (E4); after 15 minutes `TIMEOUT` | null |
| The manifest is absent for good: its descriptor names a path that a newer catalog dropped | `MANIFEST_MISSING` | null |
| The manifest's bytes do not match the descriptor (`HASH_MISMATCH`, `LENGTH_MISMATCH` on the manifest) | `MANIFEST_MISMATCH` | null |
| A picture is absent after the wait | `ASSET_MISSING` | the asset's SHA-256 |
| A picture's bytes do not match (`HASH_MISMATCH`, `LENGTH_MISMATCH` on an asset) | `ASSET_MISMATCH` | the asset's SHA-256 |
| A schema, integrity, timing or problem-state gate refuses (`INVALID_MANIFEST`, `METADATA_INVALID`, `SELECTION_FINGERPRINT_INVALID`, `SELECTION_REFERENCES_INVALID`, `PROBLEM_*`, `TIMING_*`) | `VALIDATION_FAILED` | the V rule when the gate names one, else null (E2) |
| A picture does not decode (image validator or decoder errors, `IMAGE_ABORTED`) | `DECODE_FAILED` | the asset's SHA-256 |
| A size or count bound (`LIMIT_EXCEEDED`, `TOTAL_LIMIT`) | `LIMIT_EXCEEDED` | `bytes`, `dimensions`, `pixels`, `occurrences`, `assets` or `total_bytes` |
| Decoding or preparing exceeds its time budget (`CAPTURE_TIMEOUT` and the prepare timer) | `LIMIT_EXCEEDED` | `decode_time` or `prepare_time` |
| The cache disk is full (`ENOSPC`) | `STORAGE_FULL` | null |
| Anything else (`PREPARE_FAILED` without one of the above) | `INTERNAL_ERROR` | null |

Two things the Engine cannot report, both accepted:
- A failure before any descriptor exists, such as an unreadable catalog, has no `subject`. The owner sees it as a heartbeat whose `catalogSequence` stops rising.
- The operator's own Launch, Next and Stop are never reported. Decision 6 keeps commands and play state on the Engine.

## What the Engine asks of the Scheduler

1. Fold E1–E7 into draft 0.4.1 (the contract text, `report.schema.json` for E2, and `report-probes.js` with a case
   for each schema change), and the matching cases into 8.7: a heartbeat on an old feed (E1),
   `VALIDATION_FAILED` with null detail (E2), a second heartbeat replacing the first (E5).
2. Build the read-only **Check the stadium PC's folder** button (8.3). The owner then runs the upload test with the PC.
   Its result picks mode A or B and goes into both repositories.
3. Then Part 2 on both sides: the Scheduler's ingestion and the Engine's producer, each against the 8.7 fixtures,
   which come from the Scheduler as in section 9. Section 8 is frozen only when both pass them.

## Not tested, on either side

Windows with Drive for desktop, the stadium PC's district account, and Drive's `owners` / `lastModifyingUser` /
revision author as Drive for desktop really sets them. That is exactly what the upload test (8.3) measures.
