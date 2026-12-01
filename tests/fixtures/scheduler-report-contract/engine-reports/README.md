# Engine report fixtures (contract section 8.7, draft 0.4.2)

Made by `tools/engine_report_fixtures.js` with the app's real ingestion code (`Core.engineReportRead`). Each case: `case.json` (the installation, feed, published generations, the pairing key and each read's files with their made-up Drive metadata), `read<N>/<file>` (the bytes as the Engine wrote them) and `expected.json` (hand-written). Everything is made up.

Pairing secret (mode B, key `k2`): base32 `R45JYHJOJNPWA4MCSOSLLRWX5D4QUGZMHVHF6YDRQKJ2JNOG27UA` = hex `8f3a9c1d2e4b5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8`. The retired key `k1` and the old secret `00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff` must be refused.

- `01-prepared`: A prepared report about a published generation, signed with the current key: applied; the button shows Engine ready (version 17).
- `02-preparation-failed`: A failed report naming a picture by its SHA-256: applied; the button shows Couldn’t prepare.
- `03-update-available`: The Engine plays 17 and has verified 18: applied; Engine has an update to load.
- `04-heartbeat`: A heartbeat: applied; Stadium PC last heard.
- `10-unreadable`: R1: a duplicate key. Inside the 10 minutes it waits (R2); after them it is recorded as UNREADABLE.
- `11-unknown-version`: R1: another contract version, set aside at once (no waiting).
- `12-schema-invalid`: R1: free text in a field; past the 10 minutes, SCHEMA_INVALID.
- `13-name-mismatch`: R3: the file name says sequence 2, the message says 1.
- `14-feed-mismatch`: R4: a prepared report from an Engine still bound to an old feed.
- `15-not-published`: R5: a descriptor whose sequence disagrees with its generation (never published).
- `16-not-authorized`: R6, mode B: a wrong mac.
- `17-message-conflict`: R7: the same messageId again with other bytes (the first is applied; the same bytes again would be ignored).
- `18-sequence-conflict`: R8: sequence 1 again under a new messageId.
- `19-stale`: R9: sequence 3 applied, then sequence 2 arrives: recorded as history, changes nothing.
- `20-partial-then-whole`: R2: half a file (Drive for desktop still uploading) waits; whole 3 minutes later, it is applied.
- `21-partial-never-whole`: R2: still half a file after 10 minutes: UNREADABLE.
- `22-new-report-epoch`: R9: epoch 1 sequence 40, then a reinstalled Engine starts epoch 2 at sequence 1: applied.
- `23-mode-b-keys`: Mode B: the current key k2 is applied; a mac made with the right secret but naming k1 (retired at re-pairing), and one made with the old secret, are NOT_AUTHORIZED.
- `24-shared-with-a-third-account`: 8.2: the stadium PC’s folder is also shared with someone else: nothing is read.
- `25-newest-revision-by-the-owner`: Mode A: the owner replaced the PC’s file (newest revision his): NOT_AUTHORIZED, never parsed; the PC’s own file is applied.
- `26-heartbeat-old-feed`: E1: a heartbeat on an old feed is recorded and shown (rebind it on the PC), never set aside.
- `27-validation-failed-null`: E2: VALIDATION_FAILED with no single V rule: applied.
- `28-second-heartbeat-replaces`: E5: a second heartbeat replaces the first: one heartbeat row per installation.
