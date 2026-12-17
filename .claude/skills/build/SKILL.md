---
name: build
description: Build one queue row on its branch, test-first, to the repository's rules. Use in a builder run (AGENTS.md › A run, step 8) or for "fix this now", before the land skill.
---

# Build one row

The row's file in `queue/todo/` holds, below its `---` line, what was asked, word for word, with its success
criteria. Build exactly that. A problem you notice outside the row becomes a new `queue/todo/` file (next free
`Q-nnn`, added to `queue/ORDER.md`), nothing more.

1. **Scope:** follow AGENTS.md (Run records and recovery). Read the claimed row and the design sections it names.
   For an existing branch, recover first. A removed row or a split already on that branch is not a new task.
2. **Branch:** fetch master. Use the original branch for a resume, otherwise branch from origin/master.
3. **Split fresh M/L or oversized work:** use a fresh Q-nnn per small part (check queue IDs and open PRs).
   Give each Size S, Parent, the original request and its own criteria. Replace the parent in ORDER.md with
   its parts, park the parent with a Parked reason and build only the first part under the parent claim.
   Keep the parent ID for recovery. Land these edits with that part.
4. **Before coding:** write the success criteria in this run’s record. Checkpoint the split if any.
5. **Test first:** every fix or feature gets a test that fails without the change. Prove it fails on the old code
   (stash the fix and run it), then passes. Never skip, loosen or delete a test to get green.
6. **Verification:** follow AGENTS.md › Commands and verification. Use focused tests during edits.
   Run the selected checks on the combined tree after the land skill’s step 3. Respect the hardware gates.
7. **Docs:** finish the run record and any required design note. No shared log or backlog update.
8. **Checkpoint:** use the session’s attribution lines. Renew before every push. Never force-push.
9. **Land:** use the land skill including its review step. Never start a duplicate review here.

**Comment review before final checks:** check only touched hunks during normal review. Remove obvious narration and correct verified stale claims. A shortcut needs a fix with a test or one deduplicated queue follow-up under the existing rules. Preserve licenses, directives and warnings. Keep a short reason at the call site. For a durable architectural choice, link the relevant `docs/decisions/` ADR or design note. Preserve playout timing, shutdown ordering, hardware limits and SPX attribution. Offer `/comment-audit` only on request.

## Rules that cut across every row

- Public repository: no student data, names of minors, district addresses, Drive ids or links, hostnames, IP
  addresses, tokens or real board names, in code, tests, commits, pull requests, queue files or logs.
- `.gitignore` ignores `*.md`, `*.txt`, `*.zip`, `*.log`, `*config*.json`: `git add -f` such files and read
  `git status --ignored` before every commit.
- Sender running, source discovered, receiver connected, board input selected and on-air are distinct states.
- No hardware, stadium PC, board or deployment claim from CI or a simulator. No Python in anything that runs on the
  Windows PC. Never change the exchange schemas or contract alone: propose in `docs/agent/FIXTURE_RESULTS_FOR_SCHEDULER.md`.
- Keep original SPX behaviour, licence and attribution intact.
