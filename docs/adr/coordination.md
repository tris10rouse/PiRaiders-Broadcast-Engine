# Serialize claims on a dedicated Git branch

Accepted for builder coordination. See [locking protocol](../agent/LOCKING_PROTOCOL.md) and AGENTS.md for commands.

Builders need a single observation of the lease, claims and fence without an API token. Read them at one coordination head. Commit the proposed file changes with that sole parent and push without force. A concurrent writer wins by fast-forward. On an ambiguous result, check the stored owner and fence before assuming a claim failed. Renewal and release reread after races. An expired owner with unfinished work leaves a branch to resume.

Use a fresh default-branch snapshot for queue order, area and capacity so topic branches cannot grant extra slots. A missing queue is an error. Only the explicit fix-now exception can supply a local request. Renew and release can continue without pruning when a fresh queue is unavailable. Never silently repair valid claims. Keep owner files local to each checkout.

The public queue rejects private identifiers and stores no ownership. A tracker display is advisory. It filters implausibly distant expiries and cannot authorize writes. A malformed record must still fail closed in claim operations. The release reminder exists because stopping before handoff once left queued requests idle.

Keep estimates comparable with the archived handoff by weighting sizes 1, 2 and 3 and rounding 1.09 runs per part up. Never use that estimate to grant a slot.
