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
   part. Preserve blocked work, needs-you rows and new requests in their correct folders.
   Skip queue edits for unrelated owner requests.
2. **Record:** follow the build skill › Run records and recovery. Keep final results in the PR; the landing commit deletes the run record.
3. **Merge current master** into the branch (`git fetch origin master`, `git merge origin/master`).
   Never rebase a pushed branch. Preserve both sides’ unrelated queue updates in master’s order.
   Renumber a colliding new row everywhere. Keep both sides’ legacy history if present.
   Run `node scripts/builder/queue.cjs lint` (must print `queue: ok`), focused regressions and the comment check
   against the merge base. Commit the final tree. Repeat if master moves before merge.
   For a long suite, push this clean checkpoint through steps 4 and 5 so GitHub can start while the local checks run.
   For quick changes finish local verification here. Use AGENTS.md › Commands and verification in both cases.
4. **Renew** (see above). Exit 3: stop all writes; the run is over (A run, step 12).
5. **Push and open or update the existing pull request** with the GitHub tools: base the default branch, the repository's
   `.github/pull_request_template.md` headings filled in, ending with the session's attribution lines. It holds (as does
   any report in chat; AGENTS.md › Completion criteria): (1) a plain-language summary, (2) files affected, (3) commands
   run with actual PASS/FAIL results, (4) screenshots or tests where appropriate, (5) behavior not tested and why,
   (6) operational risk and rollback, (7) the recommended next step.

   **Overlap long checks.** Open the PR once with pending results clearly marked. Run the required local plan
   immediately alongside the hosted checks on the same commit. Keep the local exit status, renew while working
   and use the wait command below. Use the wait to inspect the diff and prepare review evidence. Update results
   in the PR body without another commit. Keep each Node suite serial. Before requesting review, verify both
   results passed, the tree is clean and the PR head and base still match. A failure or missing result blocks
   review and merge. Recheck changed inputs. Keep the scoped maintenance release and reacquisition rules below.
6. **Scoped maintenance** follows docs/agent/LOCKING_PROTOCOL.md › Scoped maintenance. Save the PR, Area, branch, head and base, release before passive waits and add `--read-only` to the wait command. Reacquire with `--expect-head` and recheck the PR and base before any edits, reruns or merge. For review-only handoff release and stop after step 5. Keep ordinary queued claims through landing.

   **Wait for the checks** of the head commit: `node scripts/builder/wait-checks.cjs <sha>` in the background (by default it
   renews the claim, or the lease, every 10 minutes; exit 0 green, 1 red, 2 timeout, 3 claim or lease lost or
   three renews in a row failed).
   - **Red, caused by this change:** fix it with a test, push, wait again.
   - **Red, not caused by this change** (and a red check on master, AGENTS.md › A run, step 6): rerun the failing job
     **once** (`gh api -X POST repos/<this repo>/actions/jobs/<job id>/rerun`, the owner's rule of Dec 1: "rerun known
     flaky checks once"), and only a job on attempt 1 (`gh api repos/<this repo>/actions/jobs/<job id>` › `run_attempt`);
     one on a later attempt was rerun by another run: leave it. Then wait again. Green on that rerun: one evidence line
     (check, commit, job id, "flaky, passed on its one rerun"), in the PR (for master: the run record), and carry on.
     Red again: never rerun it a second time. Record it in the run record (check, commit, job id, cause or "cause
     unknown"); if it is not already a queue row, write a `Q-nnn` Fix row first in `queue/ORDER.md` (in this run's pull
     request; if that number is taken on master when you merge it in, renumber yours). On a PR, a known intermittent
     failure that is already a queue row: put this row back to `queue/todo/` with `PR: #<n>` and `Branch:` lines, first
     in `queue/ORDER.md`, and end the run (A run, step 12); the next run fixes that row first.
   - **Timeout or claim lost:** A run, step 12.
7. **Review and merge:** apply AGENTS.md › Review depth. Skip independent review only for zero. For a nonzero count a
   builder subagent ends its turn at `Review: #<n> <full sha>` (AGENTS.md › A run, step 1); a standalone builder
   arranges the round itself (builders skill › Review round). If unavailable, leave the PR for review and report the
   blocker. Fix confirmed findings with tests and verify again.
   Reassess risk and reread your changes since the reviewed SHA yourself; a 3-reviewer pull request ends again at `Review: #<n> <new sha> fix-only <reviewed sha>` for one reviewer on that difference. Never skip required review.
   If master moved since the final checks, step 3 again. Read the whole diff of the pull request once more, renew,
   then squash-merge it with the GitHub tools
   (title `<what it is> (<row>)`). Never merge with a check red, pending or missing.
8. Leave the branch; branch deletion is not needed.

**Not part of landing:** no release, signing, deployment, Drive or Sheet access, and no message to the owner
unless AGENTS.md › A run says so.
