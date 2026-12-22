# PiRaiders

Follow AGENTS.md for this repository. Read it once before work (reviewers need only applicable sections). Do not start work just because this file loaded.

Open work lives in GitHub Issues, and nowhere else. A direct request from the owner comes first. Otherwise list only ready titles with `gh api "repos/{owner}/{repo}/issues?labels=ready&assignee=none&per_page=30" --jq '.[]|"\(.number) \(.title)"'`, pick one and read only that issue. Check open PRs and issue assignees before starting, then assign the issue to the owner's login so no other session takes it, and unassign it if you stop. Put `Closes #N` in the PR and land it with the land skill. After it merges, move any issue on its “Unblocks” line from `blocked` to `ready` once nothing else blocks it. Leave `blocked` and `needs-owner` issues alone until then. File newly found work as one short issue without private details. Never add queue files, trackers, claims or recurring backlog scans.

After a restart or context reset, use current master’s rules and check the existing branch and PR before repeating work.

During edits use `node .github/testing/run.cjs --focus` for matching unit tests. Read the summary, then only the failing lines from the numbered log if needed. Run `node .github/testing/run.cjs origin/master` before review. Focus never replaces final checks.
