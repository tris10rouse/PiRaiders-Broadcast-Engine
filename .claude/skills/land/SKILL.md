---
name: land
description: Land a built row by pull request - queue reconciled, progress recorded, every check green on the final commit, whole diff read, squash merge. Use after the build skill, in a builder run or for "fix this now".
---

# Land

Nothing reaches the default branch except through a pull request whose every check on its final commit is green.
Never push to the default branch, never force-push (a hook denies both).
"Renew" below means `node scripts/builder/claims.mjs renew` for a queue row or scoped maintenance, or
`node scripts/builder/lease-git.mjs renew` when you hold the exclusive lease for a global change
(AGENTS.md › Mandatory claim before any write); exit 3 from either means the claim or lease is lost.

1. **Queue:** remove only a completed row and its ORDER.md line. For splits remove just the completed
   part, keeping the parked parent. Preserve proposals, blocked work and new requests in their correct folders.
   Skip queue edits for unrelated owner requests.
2. **Record:** follow AGENTS.md › Run records and recovery. Keep final results in the PR.
3. **Merge current master** into the branch (`git fetch origin master`, `git merge origin/master`).
   Never rebase a pushed branch. Preserve both sides’ unrelated queue updates in master’s order.
   Renumber a colliding new row everywhere. Keep both sides’ legacy history if present.
   Run `node scripts/builder/queue.cjs lint` (must print `queue: ok`). Verify the combined tree per
   AGENTS.md › Commands and verification. Repeat if master moves before merge.
4. **Renew** (see above). Exit 3: stop all writes; the run is over (A run, step 12).
5. **Push and open or update the existing pull request** with the GitHub tools: base the default branch, the repository's
   `.github/pull_request_template.md` headings filled in (tests actually run with PASS/FAIL, what was not tested and
   why, rollback), ending with the session's attribution lines.
6. **Scoped maintenance** follows docs/agent/LOCKING_PROTOCOL.md › Scoped maintenance. Save the PR, Area, branch, head and base, release before passive waits and add `--read-only` to the wait command. Reacquire with `--expect-head` and recheck the PR and base before any edits, reruns or merge. For review-only handoff release and stop after step 5. Keep ordinary queued claims through landing.

   **Wait for the checks** of the head commit: `node scripts/builder/wait-checks.cjs <sha>` in the background (by default it
   renews the claim, or the lease, every 10 minutes; exit 0 green, 1 red, 2 timeout, 3 claim or lease lost or
   three renews in a row failed).
   - **Red, caused by this change:** fix it with a test, push, wait again.
   - **Red, not caused by this change:** rerun the failing job **once** (`gh api -X POST repos/<this repo>/actions/jobs/<job id>/rerun`,
     then wait again). Green on that rerun: one PR evidence line (check, commit, job id, "flaky, passed on its one rerun"),
     an `Occurred:` line in the parked row of that cause if there is one, and carry on to step 7. Red again: never rerun
     it a second time. Record it in
     the run record (check, commit, job id, cause or "cause unknown"); if it is new, write a `Q-nnn` Fix row first
     in `queue/ORDER.md`. A known intermittent failure that is already a queue row: put this row back to `queue/todo/`
     with `PR: #<n>` and `Branch:` lines, first in `queue/ORDER.md`, and end the run (A run, step 12); the next run fixes that row first.
   - **Timeout or claim lost:** A run, step 12.
7. **Review and merge:** apply AGENTS.md › Review depth. Skip independent review only for zero.
   For a nonzero count, a builder subagent
   renews immediately before ending its turn with `Review: #<n> <full sha>` for the orchestrator (A run,
   step 1). For that same nonzero count a standalone builder arranges reviewers itself. If unavailable,
   leave the PR for review and report the blocker. Fix confirmed findings with tests and verify again.
   Reassess risk and review changes since the reviewed SHA. Never skip required review.
   If master moved since the final checks, step 3 again. Read the whole diff of the pull request once more, renew,
   then squash-merge it with the GitHub tools
   (title `<what it is> (<row>)`). Never merge with a check red, pending or missing.
8. Leave the branch; branch deletion is not needed.

**Not part of landing:** no release, signing, deployment, Drive or Sheet access, and no message to the owner
unless AGENTS.md › A run says so.
