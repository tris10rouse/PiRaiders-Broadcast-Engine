---
name: fix-now
description: Fix something right away, ahead of the queue. Use when the owner says "fix this now" (or "fix it now", "this can't wait") in any session.
---

# Fix now

For an owner request to update an existing unqueued PR, use docs/agent/LOCKING_PROTOCOL.md › Scoped maintenance.
Global changes follow the builders skill › The orchestrator, step 5. For a fresh single-Area fix use the steps below.

1. **A checkout of current master** of your own (`git fetch origin master`, a branch `feature/Q-nnn-<short>` from
   `origin/master`).
2. **Write the row** as `queue/todo/Q-nnn.md` (the next free `Q-` number across every `queue/` folder, open PRs and master's log) with the usual
   header (Title in his words, Kind Fix, Area, Size, Added) and below the `---` line his words, word for word, plus
   what he showed. Never anything private: this repository is public. Put it first in `queue/ORDER.md`.
3. **Claim it** from that checkout: `node scripts/builder/claims.mjs claim Q-nnn --branch feature/Q-nnn-<short> --queue worktree`
   (the row is not on master yet, so the claim reads this checkout's queue: current master plus the new row).
   For existing work on master use the queued claim. On a busy row or branch, stop and inspect its owner.
   If the Area or slots are busy, follow the builders skill › The orchestrator, step 5 for a queue addition in a
   free Build slot. Report it as queued only after the queue PR lands. Never bypass a busy result.
4. Build it with the `build` skill and land it with the `land` skill, as usual (tests first, every check green).
5. Release the claim (`node scripts/builder/claims.mjs release`). Tell him in one or two lines: what was wrong and the
   pull request it landed in.
