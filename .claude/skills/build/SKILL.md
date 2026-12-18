---
name: build
description: Build one queue row on its branch, test-first, to the repository's rules. Use in a builder run (AGENTS.md › A run, step 8) or for "fix this now", before the land skill.
---

# Build one row

The row's file in `queue/todo/` holds, below its `---` line, what was asked, word for word, with its success
criteria. Build exactly that. A problem you notice outside the row becomes a new `queue/todo/` file (next free
`Q-nnn`, added to `queue/ORDER.md`), nothing more.

1. **Scope:** follow Run records and recovery below. Read the claimed row and the design sections it names.
   For an existing branch, recover first. A removed row or a split already on that branch is not a new task.
2. **Branch:** fetch master. Use the original branch for a resume, otherwise branch from origin/master.
3. **Split fresh M/L or oversized work:** use a fresh Q-nnn per small part (above every Q-nnn in the queue, open PRs and master's log: archived rows' numbers stay used).
   Give each Size S, Parent, the original request and its own criteria. Replace the parent in ORDER.md with
   its parts, delete the parent's file (each part carries its words and a `Parent:` line) and build only the first
   part under the parent claim. The parts' `Parent:` lines keep the parent ID for recovery. Land these edits with that part.
4. **Before coding:** write the success criteria in this run’s record. Checkpoint the split if any.
5. **Test first:** every fix or feature gets a test that fails without the change. Prove it fails on the old code
   (stash the fix and run it), then passes. Never skip, loosen or delete a test to get green.
6. **Verification:** follow AGENTS.md › Commands and verification. Use focused tests during edits.
   Run the final suite on the combined tree after the land skill’s step 3. Respect the hardware gates.
7. **Docs:** finish the run record and any required design note. No shared log or backlog update.
8. **Checkpoint:** use the session’s attribution lines. Renew before every push. Never force-push.
9. **Land:** use the land skill including its review step. Never start a duplicate review here.

## Run records and recovery
- For each implementation run use one public, short `docs/agent/runs/<fence>-<row>.md` (use a short topic for an exclusive lease). First line: one heading naming the change. Keep the body under 200 words: date, criteria, branch/PR if known, outcome, verification, remaining risk and next action. Update in place. Omit secrets and operator data. No record required for queue maintenance alone. The record is a checkpoint on the branch only: the pull request that lands the work deletes it (the PR keeps the evidence), so `docs/agent/runs/` holds only unfinished work.
- Batch checkpoints at meaningful boundaries before long tests or low context. Only if work changed since the last push, update the record, commit coherent work, renew and push the feature branch. Keep final check results in the PR so reporting alone does not invalidate them. Never push after claim loss. An abrupt cutoff can lose unpushed work.
- On resume after AGENTS.md › A run, step 5, look up the remote branch and PR. Reuse them when present. Only if the lookup succeeded and nothing was pushed, start from the claimed row on current master. Compare its head with master, read the matching latest record if present, inspect the diff summary and check results for that SHA. Older runs can lack a record: use the PR, commits and queue changes, including splits or removed rows. Do not recreate a split, duplicate the PR or overwrite existing work. Continue at the first unverified step. Use current master’s instructions even on older branches. Recheck after changes.

**Comment review before final checks:** no new explanatory comments. Move non-obvious reasons to a focused ADR and keep a one-line pointer. Preserve licenses and tool directives, SPX attribution and upstream-origin notes, and the reasons behind playout timing, shutdown ordering and hardware limits (in the code or its ADR). Follow `.github/comment-lint/README.md` to run the ratchet against the PR base. `/comment-audit` reports only. `/delete-comment` handles a cleanup batch.

## Repo map (verified SPX upstream)
- `server.js`: Node/Express entry; rendering helpers, Socket.IO and routes.
- `routes/routes-application.js`: pages (incl. renderer); `routes/routes-api-v1.js`: SPX Solo API (some endpoints are 501).
- `utils/playout_casparCG.js`: CasparCG command construction; `utils/spx_getconf.js`: settings; `utils/spx_server_functions.js`: runtime utilities.
- `views/view-controller.handlebars` and `static/js/spx_gc.js`: primary controller and event bus; `static/css/`: original SPX styles.
- `static/js/ograf_functions.js` and `ASSETS/templates/softpix/ograf/`: OGraf support and fixtures.
- `ASSETS/plugins/`: frontend plug-ins; plugins do not automatically supply persistent OS/TCP services.
- `DATAROOT/`: projects/rundowns; avoid committing operator content/secrets; use sanitized fixtures.

## Rules that cut across every row

- Public repository: no student data, names of minors, district addresses, Drive ids or links, hostnames, IP
  addresses, tokens or real board names, in code, tests, commits, pull requests, queue files or logs.
- `.gitignore` ignores `*.md`, `*.txt`, `*.zip`, `*.log`, `*config*.json`: `git add -f` such files and read
  `git status --ignored` before every commit.
- Sender running, source discovered, receiver connected, board input selected and on-air are distinct states.
- No hardware, stadium PC, board or deployment claim from CI or a simulator. No Python in anything that runs on the
  Windows PC. Never change the exchange schemas or contract alone: propose in `docs/agent/FIXTURE_RESULTS_FOR_SCHEDULER.md`.
- Keep SPX's graphics and playout behaviour, and its attribution in About and the licence files. Its sales and
  registration extras and its call home stay removed (the owner's decision, Dec 3, 2026).
