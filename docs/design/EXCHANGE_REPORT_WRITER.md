# Report writer (Q-054)

`scripts/lib/exchange-report-writer.cjs` writes `piraiders-engine-report/1` messages (the Scheduler's contract
section 8, mode B) built by `exchange-report.cjs` (Q-051). Q-055 calls it from the source coordinator and the
prepare path; Q-056 adds the pairing entry on the Game Day page. Until then nothing in the app creates a writer.

## Machine file

Optional, inside `source`:

```json
"reports": { "folder": "G:\\My Drive\\PiRaiders Broadcast Exchange\\From Engine\\<installationId>", "stateDirectory": "private/reports" }
```

- `folder` is the leaf the Scheduler's **Add the stadium PC…** made. It must be absolute. Its name is the
  `installationId` (E7): the writer writes nothing unless it is a lowercase UUID v4. It is never read when the
  machine file loads, so an absent Drive does not stop Game Day.
- `stateDirectory` is a private local folder, like the journal (relative to the app folder or absolute).
- The loader refuses either one overlapping the exchange folder, the cache, runtime, catalog, journal or approval
  folders, or each other, and a machine or SPX config file inside the leaf. The setting is not part of the approval
  policy fingerprint: adding it keeps every PC confirmation.

## What the writer keeps and writes

| What | Where | Rule |
|---|---|---|
| The paired key (`k<n>` and the 32 bytes) | `stateDirectory/pairing.json` (owner-only on Linux) | Replaced whole by re-pairing. Never returned, shown, logged or put in an answer: answers carry fixed codes, the key number and counts |
| The counter (last epoch and sequence, with the installationId) | `stateDirectory/counter.json` | Saved before its file is written, so a crash leaves a gap, never a reused number. Missing, unreadable or for another leaf: E6 (above every epoch named in the leaf, not below the hours since 2026-11-01) |
| Each report | `<folder>/reports/r<epoch>-s<10 digits>.json` | Written whole to a local temporary file in the state directory, then copied in with no replace (on Windows Drive for desktop is its own drive, so this is a copy Drive may see early: R2's grace, E8). A taken name is refused (`REPORT_NAME_TAKEN`) and the next write moves on |
| Clean-up | `<folder>/reports/` | After each write, report files (by name only) older than 14 days are deleted, always keeping the newest, so the leaf remembers the last epoch |

Heartbeat: `heartbeat(engine)` writes one at start and whenever `catalogSequence`, `rebindRequired` or
`waitingCount` changes; a timer writes one 15 minutes after the last. Pairing while running writes one at once.

Codes: `REPORT_NOT_PAIRED`, `REPORT_INSTALLATION_INVALID`, `REPORT_FOLDER_UNAVAILABLE`, `REPORT_STATE_IO_FAILED`,
`REPORT_WRITE_FAILED`, `REPORT_NAME_TAKEN`, `REPORT_STORAGE_FULL`, `REPORT_PAIRING_CODE_INVALID`,
`REPORT_WRITER_CLOSED`, and the producer's own (`REPORT_INVALID`, `REPORT_COUNTER_EXHAUSTED`, ...).

## Back-end choice

The row says the counter lives "in the exchange journal". The journal is an append-only ledger of source facts with
its own record rules; a report counter in it would change the ledger's event types for every reader. The counter
lives beside it instead, in the report state directory, with E6 recovering it from the leaf when lost. The
contract only requires that an epoch is never reused, which both places give.

## Not tested

Windows, Drive for desktop and the stadium PC (Q-053 checks a copy into another folder on hosted Windows; the real
run is the owner's, Q-045). Windows file permissions on `pairing.json` (owner-only mode applies on Linux only; on
Windows the folder's own permissions decide).
