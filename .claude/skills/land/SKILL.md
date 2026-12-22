---
name: land
description: Land a finished change by pull request - every check green on the final commit, independent review, whole diff read, squash merge. Use when a change is built and ready for review or merge.
---

# Land

Nothing reaches the default branch except through a pull request whose every check on its final commit is green.
Never push to the default branch and never force-push (a hook denies both).

1. **Merge current master** into the branch (`git fetch origin master`, `git merge origin/master`). Never rebase a pushed branch.
2. **Verify:** follow AGENTS.md › Commands and verification on the clean combined tree. A long local suite may run alongside the hosted checks on the same commit.
3. **Push and open or update the pull request** with the headings of `.github/pull_request_template.md` and `Closes #N`. It holds
   (1) a plain summary, (2) files affected, (3) commands run with actual PASS or FAIL results, (4) screenshots or tests where appropriate,
   (5) behavior not tested and why, (6) operational risk and rollback, (7) the recommended next step. Update results in the body without a new commit.
4. **Wait for the checks** of the head commit with `node scripts/builder/wait-checks.cjs <sha>` or PR events.
   - **Red, caused by this change:** fix it with a test, push, wait again.
   - **Red, not caused by this change:** rerun the failing job once, only on its first attempt
     (`gh api -X POST repos/<this repo>/actions/jobs/<job id>/rerun`). Green on the rerun: note the check, commit and job id in the PR.
     Red again: never rerun it again. File or update an issue with the evidence, and fix that first.
5. **Review:** apply AGENTS.md › Review depth to the whole diff. For a nonzero count run one round of independent agents.
   Give them `git diff origin/master...<sha>` as one file, a read-only checkout at `<sha>`, the applicable contract sections and a distinct angle each
   (logic, privacy and security, test gaps). They report confirmed bugs only. For a three-reviewer round one uses Opus medium. The rest use Sonnet medium unless the owner chose otherwise.
   - **Page or route changes:** one of them is the screen checker. It runs the capture command from the PR body, looks at every picture and checks it against AGENTS.md › Design system. A command that does not run is a finding.
   - Fix confirmed findings with tests and verify again. After a three-reviewer round one reviewer checks the fixes. If review is unavailable, leave the PR open and say so.
6. **Merge:** if master moved, repeat from step 1. Read the whole diff once more, then squash-merge. Never merge with a check red, pending or missing.

**Not part of landing:** signing, stadium deployment, and Drive or Sheet access. A green merge to master publishes a release automatically.
