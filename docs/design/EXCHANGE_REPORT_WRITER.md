# Report writer (Q-054)

`scripts/lib/exchange-report-writer.cjs` writes `piraiders-engine-report/1` messages (the Scheduler's contract
section 8, mode B) built by `exchange-report.cjs` (Q-051). Since Q-055 the source service starts one (with its
hooks) when the machine file has `source.reports`, and closes it with the service; the setup command makes none.
Since Q-056 the Game Day page pairs it (below); unpaired, nothing is written.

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
| What was already reported (Q-060): the hooks' wait clock, last outcome per descriptor, prepared selections and offers made, with the installationId, feedId and epoch | `stateDirectory/reported.json` | Saved after the counter and before the report file, and on its own when only it changed (a wait began). Read once at start; another leaf, feed or epoch, or an unreadable file, starts empty. Descriptors and hashes only, no path or key; at most 256 entries of each kind |
| Each report | `<folder>/reports/r<epoch>-s<10 digits>.json` | Written whole to a local temporary file in the state directory, then copied in with no replace (on Windows Drive for desktop is its own drive, so this is a copy Drive may see early: R2's grace, E8). A taken name is refused (`REPORT_NAME_TAKEN`) and the next write moves on |
| Clean-up | `<folder>/reports/` | After each write, report files (by name only) older than 14 days are deleted, always keeping the newest, so the leaf remembers the last epoch |

Heartbeat: `heartbeat(engine)` writes one at start and whenever `catalogSequence`, `rebindRequired` or
`waitingCount` changes; a timer writes one 15 minutes after the last. Pairing while running writes one at once.

Codes: `REPORT_NOT_PAIRED`, `REPORT_INSTALLATION_INVALID`, `REPORT_FOLDER_UNAVAILABLE`, `REPORT_STATE_IO_FAILED`,
`REPORT_WRITE_FAILED`, `REPORT_NAME_TAKEN`, `REPORT_STORAGE_FULL`, `REPORT_PAIRING_CODE_INVALID`,
`REPORT_WRITER_CLOSED`, and the producer's own (`REPORT_INVALID`, `REPORT_COUNTER_EXHAUSTED`, ...).

## What is reported, and when (Q-055, `exchange-report-hooks.cjs`)

The source coordinator tells the hooks what it accepted, prepared or refused (`trusted.reports`, never awaited;
an error there changes nothing). The provider passes it on; the source service builds it.

| Seen by the coordinator | Report |
|---|---|
| A preparation ended `CONTENT_PREPARED` (staged or reused, the snapshot verified) | `prepared`, once per descriptor until something else happens to it |
| A refusal of a preparation whose selection is in the accepted catalog | `preparation_failed` through the 8.4a map; the same failure twice in a row is written once |
| `INPUT_UNAVAILABLE` (manifest not there yet) or a picture not there yet (`SNAPSHOT_IO`, the file absent) | a wait: no failure; `waitingCount` rises; 15 minutes later one `TIMEOUT` (willRetry true), once per descriptor (E4). It ends when that descriptor is prepared or refused otherwise, or a catalog drops it or names a newer generation |
| An accepted catalog, or an accepted `current.json`, naming a newer generation of a prepared selection | `update_available` (subject = the prepared one), once per pair (E3) |
| A catalog accepted / `REBIND_REQUIRED` or `JOURNAL_BINDING_MISMATCH` / a wait starting or ending | a heartbeat with the new `catalogSequence`, `rebindRequired`, `waitingCount` |

The map, as built: `HASH_MISMATCH`/`LENGTH_MISMATCH` on a picture → `ASSET_MISMATCH` + its SHA-256; decoder codes →
`DECODE_FAILED` + its SHA-256; `IMAGE_TIMEOUT` → `decode_time`; `COORDINATOR_TIMEOUT`, `CAPTURE_TIMEOUT` →
`prepare_time`; the plan bound (`ASSET_PLAN_LIMIT` now carries which: assets, occurrences, bytes, dimensions,
pixels, total_bytes) and the snapshot's own limits → `LIMIT_EXCEEDED`; a full disk (`ENOSPC`) → `STORAGE_FULL`;
schema, metadata, timing and problem gates → `VALIDATION_FAILED` with null detail (no gate names a V rule yet);
anything else → `INTERNAL_ERROR`. The operator's abort and a close are not reported.

Not reported, by design: `MANIFEST_MISSING` and `MANIFEST_MISMATCH`. The metadata reader refuses a manifest whose
bytes differ from the descriptor with the same `METADATA_INVALID` as other metadata faults, so that is reported
as `VALIDATION_FAILED`; a manifest dropped by a newer catalog ends its wait instead. An absent picture is a wait,
so `ASSET_MISSING` is never sent; after 15 minutes it is the `TIMEOUT`. Waits, offers and outcomes are at most 256
each, and since Q-060 they survive a restart (`reported.json`, above): a restart writes no second `prepared`, no
second `TIMEOUT` and no second offer for the same descriptor, and a wait that began before the restart still times
out 15 minutes after it began. Events seen while the saved state is read wait for it (at most 1024). A report whose write is refused (not paired, folder
gone, disk full, a failed copy) is taken back, in memory and in the saved state, so the next time it is seen it is
written; only a crash between saving the state and the file landing can lose one.

## Back-end choice

The row says the counter lives "in the exchange journal". The journal is an append-only ledger of source facts with
its own record rules; a report counter in it would change the ledger's event types for every reader. The counter
lives beside it instead, in the report state directory, with E6 recovering it from the leaf when lost. The
contract only requires that an epoch is never reused, which both places give.

## Not tested

Drive for desktop and the stadium PC (Q-053 checks a copy into a drive letter of its own on hosted Windows, below;
the real run is the owner's, Q-045). Windows file permissions on `pairing.json` (owner-only mode applies on Linux only; on
Windows the folder's own permissions decide).

## Pairing on the Game Day page (Q-056)

A source machine's Game Day page has **Reports to the scheduler**: whether this PC is paired,
and a form for the one code that the Scheduler's **Pair…** shows. The code is 14 groups of 4: the 52 characters of the key,
then a group with the key's number and a check (`scripts/lib/exchange-pairing-code.cjs`, contract 8.2). People never see
or type the key number. Only a 52-character code from an older Scheduler has none: the page then asks for it.

| Route | Answer |
|---|---|
| `GET /game-day/api/source/reports` (the SPX login) | `{setUp, paired, keyId, problem}`: `setUp` false without `source.reports`; `keyId` only when paired; `problem` (Q-061) only when paired, the writer's fixed code when this PC cannot write reports (`REPORT_INSTALLATION_INVALID` while the leaf's name is not an installation id, else the last write's code, such as `REPORT_FOLDER_UNAVAILABLE`; `REPORT_NOT_PAIRED` from before the pairing is not one), otherwise null. Never the code, the key, the folder or a path |
| `POST /game-day/api/source/reports/pair` `{code}`, or `{keyId, code}` with a 52-character code (the SPX login, CSRF, same Origin, `Sec-Fetch-*`, an exact body) | `{setUp: true, paired: true, keyId, problem}` (`problem` as above, read once the key is saved); `REPORT_PAIRING_CODE_INVALID` (400) for a code that does not decode or fails its check, `REPORT_PAIRING_KEY_NEEDED` (400) for a 52-character code without `keyId`, `INVALID_REQUEST` (400) for a body that is not exact, `REPORT_NOT_SET_UP` (409) without `source.reports`, other `REPORT_*` codes (503) when the key could not be saved; `REPORT_PAIR_LOCAL_ONLY` (403) from a listed remote computer (Q-063), after its login, CSRF and Origin checks |

The code travels once, in the POST body (never in a URL, so the access log cannot hold it), goes to the writer and
nowhere else; the writer keeps only the decoded key in `stateDirectory/pairing.json`. The page's code field has
`autocomplete="off"` and is cleared after a pairing; the page never reads the code back. Pairing again replaces the
key. **Pairing only on the stadium PC itself (Q-063).** Remote Game Day is plain HTTP on the school network and the
code is the report-signing key, so a listed remote computer may read the GET answer but its POST is refused with
`REPORT_PAIR_LOCAL_ONLY` and never reaches the writer; its page has no form, only "Pair on the stadium PC itself."
(`pairHere` in the view). Tests: `tests/remote-game-day.test.cjs` (route) and `tests/browser/remote-game-day.browser.cjs`.

**Paired is not writing (Q-061).** A paired PC that cannot write its reports says so: "Paired, but this PC
cannot write reports: " and the reason with the first thing to do, from `problem`. The page reads the state again every
few seconds, so a report that fails after the pairing (the heartbeat sent on pairing, every 15 minutes after) shows
without a reload; a fixed problem clears with the next report written. Tests: `tests/game-day-report-pairing.test.cjs`
and `tests/browser/game-day-report-pairing.browser.cjs` (a leaf not named by an installation id, a missing folder).

Tests: `tests/game-day-report-pairing.test.cjs` (routes, checks, not set up) and
`tests/browser/game-day-report-pairing.browser.cjs` (desktop and 390 px; a reload shows only the key number).

## A copy into a Drive-like folder (Q-053)

On Windows, Drive for desktop is its own drive letter, so the writer's move from its state directory into the leaf is
a copy, and Drive can read the file before the copy ends (E8). `tests/exchange-report-drive-copy.test.cjs` checks
what a reader polling the leaf during the copies sees:

| What | How |
|---|---|
| The leaf | On Windows under a `subst` drive letter (required on hosted CI), on another volume than the state directory when the runner has one (`RUNNER_TEMP`, `GITHUB_WORKSPACE`); elsewhere a separate folder |
| The reader | A separate Node process (`tests/fixtures/report-leaf-reader.cjs`) reading every report file not yet whole, in a tight loop, while the writer writes 120 reports; a last pass reads every file again |
| A read's answer | `wait` (empty, not JSON, not schema-valid: R1, the Scheduler waits inside R2's 10 minutes), `not-authorized` (schema-valid, wrong mac: R6 refuses at once), `whole` (signed with the paired key) |
| Refused | A `whole` read that is not the finished file byte for byte (`WHOLE_LOOKING_NOT_WHOLE`), a `not-authorized` read, a `wait` after a `whole`, a file never whole or whole only after R2's 10 minutes, any other name in `reports/` |
| Evidence | One `REPORT_DRIVE_COPY` line of counts: platform, drive letter, other volume, reports, passes, waits, wholes, busy reads |

The check has teeth: a deterministic test shows every shorter prefix and a full-length file with a zero tail (a copy
that set the size first) answer `wait`, and that the file without its last newline parses and verifies, so a writer
that wrote it in two steps would be caught (a writer patched to do that failed this check on Linux). Hosted-CI evidence
only: not Drive for desktop, not the stadium PC; whether a read caught a copy part-way is luck and is only counted.
