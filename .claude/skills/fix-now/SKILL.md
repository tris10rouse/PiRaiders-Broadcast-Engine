---
name: fix-now
description: Fix something right away, ahead of the queue. Use when the owner says "fix this now" (or "fix it now", "this can't wait") in any session.
---

# Fix now

1. **A checkout of current master** of your own (`git fetch origin master`, a branch `feature/Q-nnn-<short>` from
   `origin/master`).
2. **Write the row** as `queue/todo/Q-nnn.md` (the next free `Q-` number across every `queue/` folder, open PRs and master's log) with the usual
   header (Title in his words, Kind Fix, Area, Size, Added) and below the `---` line his words, word for word, plus
   what he showed. Never anything private: this repository is public. Put it first in `queue/ORDER.md`.
3. **Claim it** from that checkout: `node scripts/builder/claims.mjs claim Q-nnn --branch feature/Q-nnn-<short> --queue worktree`
   (the row is not on master yet, so the claim reads this checkout's queue: current master plus the new row).
   Exit 3 `AREA_BUSY` or `BUILDERS_FULL`: tell him "A builder is working on <row> in that part; your fix is queued
   first and starts when it finishes", land the row alone (first in ORDER.md) under the exclusive lease once **no claim at all** is
   live (a free Area is not enough: `claims.mjs status` › `live` is 0; AGENTS.md › The orchestrator, step 5) or let
   the next run take it, and stop.
4. Build it with the `build` skill and land it with the `land` skill, as usual (tests first, every check green).
5. Release the claim (`node scripts/builder/claims.mjs release`). Tell him in one or two lines: what was wrong and the
   pull request it landed in.
