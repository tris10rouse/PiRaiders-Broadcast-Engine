# Agent working contract: PiRaiders Broadcast Engine

Builders: 2

Read this contract once and only the relevant sections of `ROADMAP.md` before editing. This is a maintained SPX Solo fork used in live stadium production. Keep SPX's graphics and playout behaviour; keep its attribution in About and the licence files. Its sales and registration extras and its call home were removed by the owner's decision of Dec 3, 2026: never bring them back. An agent acts as an engineer: it does the implementation, runs all feasible tests itself, reports concrete evidence and exceptions, and does not delegate routine debugging to the district operator.

## Mission and user roles
- Local Windows operator uses PiRaiders to prepare events, watch synchronization, inspect graphics and diagnose readiness.
- A separate Daktronics All Sport Pro **iPad operator never sees or controls PiRaiders UI**. Their pre-programmed Daktronics buttons send RossTalk and switch board inputs. Audience-visible transient feedback on board confirms automatic mode and reload state.
- Preserve OGraf and native HTML/CSS/JS support, including SPX project/rundown workflows and Play/Continue/Update/Stop.
- Avoid an OBS/vMix dependency for PiRaiders NDI playout. CasparCG is current candidate. No continuous NDI off the configured event window.

## Repo map (verified SPX upstream)
- `server.js`: Node/Express entry; rendering helpers, Socket.IO and routes.
- `routes/routes-application.js`: pages (incl. renderer); `routes/routes-api-v1.js`: SPX Solo API (some endpoints are 501).
- `utils/playout_casparCG.js`: CasparCG command construction; `utils/spx_getconf.js`: settings; `utils/spx_server_functions.js`: runtime utilities.
- `views/view-controller.handlebars` and `static/js/spx_gc.js`: primary controller and event bus; `static/css/`: original SPX styles.
- `static/js/ograf_functions.js` and `ASSETS/templates/softpix/ograf/`: OGraf support and fixtures.
- `ASSETS/plugins/`: frontend plug-ins; plugins do not automatically supply persistent OS/TCP services.
- `DATAROOT/`: projects/rundowns; avoid committing operator content/secrets; use sanitized fixtures.

## Mandatory claim before any write (BE-000)
Before **any** GitHub mutation (branch creation, commits, PRs, merges, issue writes, workflows), hold and verify the appropriate lock on `coordination/agent-lease`. All writers use non-force compare-and-swap, owner, fencing token and expiry. Renew every 15 minutes and before each push. Release on completion or failure. Stop writes if ownership, coordination data or master cannot be verified. Read-only work needs no lock.

- **Queued work** uses `claims.mjs claim` on its row. Keep the claim through checks and review to prevent duplicate picks.
- **Owner requests outside the queue** in one Area use `claims.mjs maintain`, including a fix to an existing PR. Use CI for workflows and test policy. Follow [Scoped maintenance](docs/agent/LOCKING_PROTOCOL.md#scoped-maintenance) for release during passive waits and fresh ownership before more writes.
- Both use the same `Builders: N` slots. Never share a row, branch or Area. Build and CI count as one. AGENTS.md, the locking protocol and workflows require Build/CI or an exclusive lease.
- **Exclusive lease** only for global changes such as setting or stopping builders, changing coordination or shared writer rules, or work that cannot be isolated to one Area. It and all claims exclude each other.

## Before code changes
1. Hold and verify the row's claim, then inspect touched code, neighbor files, format and tests. Write short success criteria tied to `ROADMAP.md` and the claimed queue row or owner request.
2. Create a focused branch. Never modify `master` directly. Keep upstream changes easily mergeable.
3. Prefer small, testable modules for PiRaiders-only functionality, and minimal adapters from SPX to those modules.
4. Treat sender running, discovered source, receiver connected, board input selected and on-air as **distinct states**. Do not mislabel evidence.
5. Separate network/listener endpoints from render state; restrict RossTalk listener to allowed LAN senders. Never publish credential-bearing logs.
6. Never make changes to production DMP/VIP routing or the stadium installation without explicit operator approval and an off-air test.

## Commands and verification
- Node 22 (.nvmrc). Install locked dependencies once per fresh checkout or lock change: `npm ci --ignore-scripts --no-audit --no-fund`. Report any blocked install. Never substitute dependencies to claim a pass.
- **SheetJS access:** if the locked install can't reach `cdn.sheetjs.com` (read the error even with hooks off), send once, immediately, in or outside a row (a subagent: as a separate `Notify:` message the orchestrator forwards once, even during review): “SheetJS download failed (<safe error code>). Please allow HTTPS to cdn.sheetjs.com in this Claude environment. Full testing is blocked.”
  Then do independent checks, mark missing tests unverified, retry after access changes; never downgrade, patch or skip verification, never expose logs; report checksum failures separately.
- `npm run check` checks syntax and the courier pin. During edits run focused tests with `node --test <files>`.
- Before final review run check and the full `npm test` (serial by design), plus `npm run test:browser` for page or route changes. Repeat after changes to the tested tree. Keep verbose logs outside the checkout, preserve exit codes and report totals and relevant failure excerpts only.
- `node --check server.js`: quick syntax check, not an integration test.
- Check every changed `.js` with `node --check` where applicable; lint/format tooling may be added in separate PR.
- For UI changes, run a browser demo and capture representative desktop screenshots, keyboard navigation, focus, empty/loading/error states and relevant regressions.
- For rendering changes, prove original SPX HTML Play/Continue/Update/Stop and OGraf work. Prove CasparCG output, NDI source behavior and scoreboard reception **only on verified hardware**. Simulators don't establish hardware compatibility.
- CI should run on pull requests and pushes to the working branch, not require any stadium machine. Tests involving Daktronics/NDI become manual hardware gates documented with date and equipment.

## Design system
- Keep the SPX-native controller hierarchy: project → rundown → items, items with Play/Continue/Update/Stop, graphics previews and output layers.
- Add a distinct Game Day preparation view without repurposing original graphic controls or concealing them. No PiRaiders controls are intended for the iPad.
- Avoid misleading statuses: `Ready`, `NDI sending`, `RossTalk last received`, and `Board route unverified` are different.
- OGraf and SPX HTML compatibility are hard requirements; do not replace the underlying renderer with slide-only logic.

## Completion criteria
For every change, provide in chat/PR: (1) plain-language summary, (2) files affected, (3) commands run and actual PASS/FAIL results, (4) screenshots or tests where appropriate, (5) behavior not tested and why, (6) operational risk/rollback, (7) recommended next step. Do not claim test success without executing it. Track known issues; no silent requirement cuts or invented capabilities.

## Safety and authorship
- Respect the upstream MIT license and copyright headers. Track any new third-party dependencies and licenses. Review AGPL dependencies before any code incorporation.
- Never commit OAuth tokens, IPs/hostnames that reveal protected network topology, student data, private Google Drive links, or operator credentials.
- Keep operator-safe error graphics, last valid cache, graceful fallback, and retry bounds.
- Human must approve production deployment, network changes, and code signing/release publication.

## Links
| What | Where |
|---|---|
| Repository | `tris10rouse/PiRaiders-Broadcast-Engine`, public, default branch `master`. Work lands only by pull request with every check on its final commit green |
| Queue | `queue/ORDER.md` (the top line in `todo/` is next) and `queue/todo`, `needs-you` (only what he alone can do), `blocked`. No private data in any queue file: `node scripts/builder/queue.cjs lint` refuses it |
| Builder run | A background subagent (Agent tool, `subagent_type` general-purpose, `description` "Engine builder run", `run_in_background` true) of the orchestrator chat (section "The orchestrator"), up to `Builders: N` at once, each in its own clone, its `prompt` exactly: `HOOKS ON` (only if the orchestrator's own session started with that line) then a new line and `You are a builder for this repository, started as a subagent of the orchestrator. Read AGENTS.md and follow its section "A run" exactly: one request, then stop. If AGENTS.md has no section "A run", do nothing and end.` (the orchestrator adds its facts after it: The orchestrator, step 1). |
| Claims | `node scripts/builder/claims.mjs status / pick / claim <row> --branch <branch> / renew / assert / release / repair <row or path>`: one claim file per row on the coordination branch. Each command fetches master and reads the queue and `Builders: N` from it, whatever the checkout is on; the checkout's owner, fence and row are kept in its git dir (`builder-claim.json`). Exit 0 done · 3 busy, full, lost or race lost · 1 fail closed. `--queue worktree` reads the checkout's files instead: only for a fix-now row that is not on master yet |
| Maintenance | `node scripts/builder/claims.mjs maintain --area CI --branch feature/<topic>` (use the actual Area). For an existing branch append `--expect-head <full SHA>`. Same renew, assert and release as queued work |
| Exclusive lease | `node scripts/builder/lease-git.mjs status / acquire / renew / assert / release` for global writes |
| GitHub checks | `node scripts/builder/wait-checks.cjs <sha>` (reads check runs, renews the checkout's claim, or its lease if it holds no claim, every 10 minutes while it waits); `--once` for one read or `--read-only` to monitor without renewing after release |
| Status | `node scripts/builder/tracker.cjs` (the builders skill's "status": every live claim with its row, Area, branch and since) |
| Scheduled task "Engine builders watchdog" | Hourly, fires into the orchestrator chat (owner's request, 2026-11-27: "if something crashes I don't have to message you again"). Its turn follows "The orchestrator" › Watchdog turn, whatever step number its prompt names. Only the orchestrator chat that made it changes, pauses or deletes it |
| Archive | Removed Dec 18, 2026 (his ask), last at commit a25c94e3a86b2f704f42e8471f27b028b7257678: `queue/parked/`, `.claude/skills/proposal/`, `docs/agent/CLAUDE_HANDOFF.md`, `docs/agent/CODEX_CHECKPOINT.md`, `docs/agent/INTEGRATION_AUDIT.md`, `docs/planning/IMPLEMENTATION_BACKLOG.md`, `docs/design/previous-design-review-v0.4.md`, `docs/design/DESIGN_DECISIONS.md`, and the run records of landed rows. Look only if he brings one back. `npm run check` fails if one of these paths reappears or any other file names it |

## Run records and recovery

- For each implementation run use one public, short `docs/agent/runs/<fence>-<row>.md` (use a short topic for an exclusive lease). First line: one heading naming the change. Keep the body under 200 words: date, criteria, branch/PR if known, outcome, verification, remaining risk and next action. Update in place. Omit secrets and operator data. No record required for queue maintenance alone. The record is a checkpoint on the branch only: the pull request that lands the work deletes it (the PR keeps the evidence), so `docs/agent/runs/` holds only unfinished work.
- Batch checkpoints at meaningful boundaries before long tests or low context. Only if work changed since the last push, update the record, commit coherent work, renew and push the feature branch. Keep final check results in the PR so reporting alone does not invalidate them. Never push after claim loss. An abrupt cutoff can lose unpushed work.
- On resume after step 5, look up the remote branch and PR. Reuse them when present. Only if the lookup succeeded and nothing was pushed, start from the claimed row on current master. Compare its head with master, read the matching latest record if present, inspect the diff summary and check results for that SHA. Older runs can lack a record: use the PR, commits and queue changes, including splits or removed rows. Do not recreate a split, duplicate the PR or overwrite existing work. Continue at the first unverified step. Use current master’s instructions even on older branches. Recheck after changes.

## Review depth

Choose from the **entire** PR diff, highest risk wins. Record the reason in the PR. Count independent Sonnet reviewers:
- 3 for security, privacy, concurrency, claim logic, deployment, self-update, live broadcast or safety controls.
- 2 for ordinary features, automation, agent instructions, CI, contracts or uncertain scope.
- 1 for a small isolated low-risk fix with focused tests.
- 0 only for queue maintenance, run records or informational docs alone. Instructions and operational procedures still need review.

Use separate scratch copies at the exact PR head. Share just the diff and applicable contract sections. Give distinct angles (logic, privacy/security, test gaps). Require confirmed bugs only, file:line, repro, expected vs actual, under 300 words. All final checks and the builder’s own full diff review still apply at every level.

## A run
1. If the session did not start with the line `HOOKS ON`, say "hooks off" in your closing line and carry on.
   **Subagent runs:** every run is started as a subagent of the orchestrator: you never start another run or session and send no push notification yourself: a notification that step 7 or 12 asks for (except SheetJS access above) goes in your closing lines as `Notify: <message>`, and the orchestrator sends it. **Your own clone:** a subagent run works in its own clone of origin in a new scratch folder (`git clone https://github.com/tris10rouse/PiRaiders-Broadcast-Engine <new scratch folder>`), never in `/home/user/PiRaiders-Broadcast-Engine` or a checkout another run uses; its claim's owner file lives in that clone's git dir, so every `claims.mjs` command of the run is run there. **Reviews:** every PR with a nonzero count under Review depth gets a review round; a queue-only pull request lands without one. You cannot start agents, so at the review round (the pull request open, every check on its final commit green) renew the claim **immediately before** you end your turn with the one line `Review: #<n> <full sha>`, so the review has a fresh 90 minutes. The orchestrator runs the reviewers and sends you their confirmed findings (or "no confirmed bugs") as a message; renew the claim and carry on from there: fix each confirmed finding with a test, wait for green again, then merge. If your claim expired meanwhile (renew exits 3), make no write: `pick` offers your own row as `resume`; claim it again (step 5) and carry on with the new fence; anything else, step 12. Never skip the review round.
2. Read `Builders: N` above. N of 0 means stop: end with no message.
3. **A current checkout:** `git fetch origin master` and start from `origin/master`. The claim tool reads the queue and `Builders: N` from freshly fetched master itself at every `pick`, `claim`, `renew` and `release` (a run's queue must be current master then); never pass it `--queue worktree` in a run.
4. **Pick:** `node scripts/builder/claims.mjs pick`. Its answer:
   - `{"resume": {row, area, branch, owner}}`: a run died holding that row (its claim, or the old lease, expired while the row is still in `queue/todo/`). It is yours first: claim it (step 5) and inspect its branch and any open pull request from it before anything else. `branch` may be null: then look for `feature/<row>-*` on origin (`git ls-remote origin 'refs/heads/feature/<row>-*'`) and any open pull request from it.
   - `{"row": "<row>", "area": …}`: the first row in `queue/ORDER.md` that is in `queue/todo/`, has no claim, and whose Area differs from every live claim's. Claim it (step 5).
   - `{"row": null}`: nothing free. End with no message.
   - exit 3 `{"full": true}`: N live claims already. End at once with one line, "Builders full; nothing done".
   - exit 3 `{"lease": "held"}`: someone holds the exclusive lease. End at once with one line, "Lock held; nothing done".
   - exit 1: fail closed, end with one line naming the error.
5. **Claim it:** `node scripts/builder/claims.mjs claim <row> --branch feature/<row>-<short-name>` (on a resume, the branch it named). The claim is the file on the coordination branch; there is no claim commit on master. Its answers:
   - exit 0: the row is yours. A `resume` in the answer names the branch and owner of the dead run: that branch and any open pull request from it come first. A row whose file has `PR:` and `Branch:` lines is resumed from them the same way.
   - exit 3 `RACE_LOST`, `CLAIM_BUSY` or `AREA_BUSY` straight after your own pick: another run took that row or Area a moment ago (the same event shows as any of the three, by chance). Back to step 4 (pick again), at most 3 times; then end with one line, "<code>; nothing done".
   - exit 3 `BRANCH_BUSY`: stop. Inspect the branch and its owner before attempting to resume.
   - exit 3 `BUILDERS_FULL`: end at once with one line, "BUILDERS_FULL; nothing done". exit 3 `LEASE_BUSY`: end with "Lock held; nothing done".
   - exit 1 `BAD_ROW`: the row left master's `queue/todo/` since the pick. Back to step 4.
   - exit 1 `CORRUPT_LEASE` or anything else: fail closed, end with one line naming the error. `claims.mjs repair <row or path>` (the owner's approval in Q-101) removes one malformed claim file and never a valid claim; a run runs it only when the orchestrator's facts tell it to.
   **Renew** (`node scripts/builder/claims.mjs renew`) at least every 15 minutes and before every push; `wait-checks.cjs` renews it while it waits. Exit 3 from any `renew` or `assert` means the claim is lost: stop all writes at once. **Release** (`node scripts/builder/claims.mjs release`) at the end of every run, also when the run fails.
6. **The default branch's checks:** `node scripts/builder/wait-checks.cjs master --once`. A red check is rerun **once** (`gh api -X POST repos/<this repo>/actions/jobs/<job id>/rerun`, the owner's rule of Dec 1: "rerun known flaky checks once"), and only by the run that finds its job on attempt 1 (`gh api repos/<this repo>/actions/jobs/<job id>` › `run_attempt`); a job already on a later attempt was rerun by another run: leave it. Green on that rerun: one line in the run record (check, commit, job id, "flaky, passed on its one rerun"); nothing else. Red again: the run that reran it records it in the run record with its cause or "cause unknown", never reruns it a second time, and if it is not already a queue row, writes a `Q-nnn` Fix row first in `queue/ORDER.md` (in this run's pull request; if that number is taken on master when you merge it in, renumber yours).
7. **No proposals** (his words, Dec 18, 2026). A choice about what the operator or the audience sees is built on your best lean; the pull request names each such choice in plain words with the other option, and he settles details while testing. Only what he alone can do (hardware, the stadium PC, a licence, an account) stops a row: move its file to `queue/needs-you/` with one plain `Needs you:` sentence (a queue pull request), send one push notification, then step 11.
8. Otherwise build it with the `build` skill (split M or L first) and land it with the `land` skill. Keep unrelated queue changes from master.
9. Run `node scripts/builder/progress.cjs` on the updated checkout for the estimate (todo S/M/L count as 1/2/3 parts, times 1.09 rounded up). Use `tracker.cjs` for live status.
10. AGENTS.md, `docs/agent/LOCKING_PROTOCOL.md` and `.github/workflows/` change only in a run whose claimed row's Area is Build or CI, or under the exclusive lease for a global change (section "Mandatory claim before any write").
11. Release the claim and end: the orchestrator starts the next run.
12. **If anything fails:** never leave a row half-done without a trace. Push the branch as it is (without force); move the row's file to `queue/blocked/` with one plain line `Blocked: <why>` (or to `queue/needs-you/` with `Needs you:` if only the owner can clear it, then one push notification), add `Branch:` and `PR:` lines, land that queue change by its own pull request if the claim still holds, and release the claim. Lost the claim: stop all writes at once.
13. **Before your closing lines, check step 11 was done.** A run that ended a turn to wait for checks or a review and was woken by a message is still one run: its last turn does step 11 too. End with at most 10 plain lines: what is now true, what failed, what is next, and the "Parts left · runs left" line from progress.cjs. No other message to the owner unless step 7 or 12 says so.

## The orchestrator
A chat the owner started (not a builder) that runs the builders as its own background subagents, so the 8-deep limit on sessions started from sessions never applies. It does not build or write itself, except a write the owner asks for in that chat (step 5). It acts when a run ends or when the owner speaks (and on a watchdog turn), never on a timer of its own.
1. **Start runs, up to N, one at a time:** `git fetch origin master`; use current `origin/master`’s AGENTS.md (refresh if changed), including `Builders: N`. Count this chat's unfinished runs (started and not yet ended with closing lines; a run waiting on its review counts). If that count is below N and `node scripts/builder/claims.mjs pick` (in the orchestrator's own checkout; it only reads) answers a `row` or a `resume`, start **one** run as Links › Builder run says: a background subagent whose prompt is the Builder run prompt, then a new line and the facts this chat adds, always including "Work in your own clone of origin in a new scratch folder." Start the next one only once `claims.mjs status` shows the first one's claim, or the first one has ended: `pick` only reads, so two runs started together would get the same row until one has claimed it. Waiting on that condition is not a timer. Each run makes its own clone in its own new scratch folder; never two runs in `/home/user/PiRaiders-Broadcast-Engine` or in one checkout. `pick` answering `full`, `lease` or `row: null`: start nothing.
2. **When a run ends with `Review: #<n> <sha>`** (its pull request open, every check on that commit green, not merged): apply Review depth to the PR yourself. Start that many background Sonnet reviewers, each in a new scratch clone of origin. Fetch `pull/<n>/head`, verify it matches `<sha>` and review `git diff origin/master...<sha>`. If the head changed, return to the builder for fresh checks and review. When all have answered, send the confirmed findings to that run with SendMessage (or "no confirmed bugs") within 60 minutes of its `Review:` line (the run renewed its claim just before it, for 90 minutes); if the reviewers are slower, resume the run once with a message to renew its claim. Only then does the run fix, wait for green and merge. Wait for it again; meanwhile step 1 may start other runs up to N. A queue-only pull request has no review round.
3. **When a run ends otherwise:** read its closing lines; send each `Notify: <message>` line as one push notification, and nothing else to the owner. Then step 1 again. The claim tool's answers: `RACE_LOST`, `CLAIM_BUSY` and `AREA_BUSY` straight after a run's own pick make it pick again, at most 3 times, then it ends with one line ("<code>; nothing done"); `BUILDERS_FULL`, `Builders full` and `Lock held` end it with one line; none of these is a failure, and step 1 decides whether to start another. A run that ended on a `CORRUPT_LEASE` (fail closed): run `claims.mjs status`; only when it fails with `CORRUPT_LEASE` and names the one malformed file, give the next run the fact "Run `node scripts/builder/claims.mjs repair <that file>` before your pick" (the owner's approval in Q-101); never otherwise. A run that ended with "Lock held" while no run of this chat is active: wait for the owner or the watchdog, do not loop.
4. **Watchdog turn** (the scheduled task "Engine builders watchdog"): `git fetch origin master` and read the queue from `origin/master`. Count live claims with `claims.mjs status` (› `live`), not the runs this chat remembers: a run of this chat with no live claim and no closing line is dead. If there are N live claims, do nothing. Otherwise (the container restarted, a run died, or fewer than N run) step 1, counting only runs that are alive: a dead run's row comes back through `pick`'s `resume` once its claim has expired (A run, step 4). Nothing in `queue/todo/` and no run active, or `Builders: 0`: disable the watchdog with `update_trigger` (`enabled` false) and send one push notification: "Engine builders finished: queue empty" (or "stopped: Builders 0"). Say nothing else in a watchdog turn when nothing changed.
5. **An owner-requested write** outside the queue uses scoped maintenance in a free slot. For a queue addition use Build, reconcile current master and avoid duplicate IDs. If busy, wait for the next run to end and try again. For a global change (including setting or stopping builders), start no new runs, wait for zero live claims, then take the exclusive lease (`lease-git.mjs acquire`). Use the land skill and honor any review-only request. Release, then return to step 1.
6. Never change, enable or delete the old scheduled task "Broadcast Engine takeover" (off since Nov 20; his words, Nov 23).
