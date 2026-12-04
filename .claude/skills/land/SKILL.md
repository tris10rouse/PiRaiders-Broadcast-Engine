---
name: land
description: Land a built row by pull request - queue file removed, handoff updated, every check green on the final commit, whole diff read, squash merge. Use after the build skill, in a builder run or for "fix this now".
---

# Land

Nothing reaches the default branch except through a pull request whose every check on its final commit is green.
Never push to the default branch, never force-push (a hook denies both).
"Renew" below means `node scripts/builder/claims.mjs renew` in a run holding a row's claim, or
`node scripts/builder/lease-git.mjs renew` when you hold the exclusive lease for a write that belongs to no row
(AGENTS.md › Mandatory claim before any write); exit 3 from either means the claim or lease is lost.

1. **Queue, in the same branch:** delete the row's file from `queue/todo/` and its line from `queue/ORDER.md`;
   `node scripts/builder/queue.cjs lint` must print `queue: ok`.
2. **Handoff, in the same branch:** the row's status in CLAUDE_HANDOFF.md › Road to the evaluation build becomes
   "landed by #<PR> on <date>" (write it once the pull request has its number), one line **appended at the end** of its
   Run log's second table (date, fence, outcome, part; one line per run) and the estimate recomputed as that page says.
3. **Merge the newest master into the branch** before the final checks (`git fetch origin master`,
   `git merge origin/master`; never rebase or force-push a branch that is already pushed). Another run may have landed
   meanwhile. Expect git conflicts in these shared places; each is **merged, never overwritten**:
   - `queue/ORDER.md`: keep both sides' lines in master's order; drop only your own row's line.
   - CLAUDE_HANDOFF.md › Road table: keep both sides' rows (adjacent rows conflict); only your own row's status changes.
   - The Run log's second table: two runs appending at its end conflict there; keep both lines, master's first.
   - The **Estimate** paragraphs: keep both, then write yours again from the merged table.
   - The single "Parts left · runs left" line: recompute it from the merged Road table.
   - `docs/planning/IMPLEMENTATION_BACKLOG.md`: the dated line each run adds at the top of its top section; keep both,
     newest first.
   - A new `queue/*/Q-nnn.md` of yours whose number master now uses: renumber yours (file, ORDER.md, mentions).
   Rerun the Linux suites if anything came in. Do it again whenever master moves before the merge in step 7.
4. **Renew** (see above). Exit 3: stop all writes; the run is over (A run, step 12).
5. **Push and open the pull request** with the GitHub tools: base the default branch, the repository's
   `.github/pull_request_template.md` headings filled in (tests actually run with PASS/FAIL, what was not tested and
   why, rollback), ending with the session's attribution lines.
6. **Wait for the checks** of the head commit: `node scripts/builder/wait-checks.cjs <sha>` in the background (it
   renews the claim, or the lease, every 10 minutes; exit 0 green, 1 red, 2 timeout, 3 claim or lease lost or
   three renews in a row failed).
   - **Red, caused by this change:** fix it with a test, push, wait again.
   - **Red, not caused by this change:** rerun the failing job **once** (`gh api -X POST repos/<this repo>/actions/jobs/<job id>/rerun`,
     then wait again). Green on that rerun: one Run log line (check, commit, job id, "flaky, passed on its one rerun"),
     an `Occurred:` line in the parked row of that cause if there is one, and carry on to step 7. Red again: never rerun
     it a second time. Record it in
     CLAUDE_HANDOFF.md (check, commit, job id, cause or "cause unknown"); if it is new, write a `Q-nnn` Fix row first
     in `queue/ORDER.md`. A known intermittent failure that is already a queue row: put this row back to `queue/todo/`
     with `PR: #<n>` and `Branch:` lines, first in `queue/ORDER.md`, and end the run (A run, step 12); the next run fixes that row first.
   - **Timeout or claim lost:** A run, step 12.
7. **Merge:** a pull request that changes anything besides `queue/` files and `docs/agent/CLAUDE_HANDOFF.md` has a
   review round first: a run started by the orchestrator renews, ends its turn with `Review: #<n> <full sha>` and merges
   only after the findings came back and were fixed (AGENTS.md › A run, step 1); a queue-only pull request has none.
   If master moved since the final checks, step 3 again. Read the whole diff of the pull request once more, renew,
   then squash-merge it with the GitHub tools
   (title `<what it is> (<row>)`). Never merge with a check red, pending or missing.
8. Leave the branch; branch deletion is not needed.

**Not part of landing:** no release, signing, deployment, Drive or Sheet access, and no message to the owner
unless AGENTS.md › A run says so.
