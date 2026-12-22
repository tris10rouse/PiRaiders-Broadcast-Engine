# Agent working contract: PiRaiders Broadcast Engine

Builders: 2

Default to Sonnet 5.6 Medium. Use Opus 5.6 Medium for live output, concurrency, security or releases. See builders › Models.

Read this contract once and only the relevant sections of `ROADMAP.md` before editing. This is a maintained SPX Solo fork used in live stadium production. Keep SPX's graphics and playout behaviour; keep its attribution in About and the licence files. Its sales and registration extras and its call home were removed by the owner's decision of Dec 3, 2026: never bring them back. An agent acts as an engineer: it does the implementation, runs all feasible tests itself, reports concrete evidence and exceptions, and does not delegate routine debugging to the district operator.

## Mission and user roles
- Local Windows operator uses PiRaiders to prepare events, watch synchronization, inspect graphics and diagnose readiness.
- A separate Daktronics All Sport Pro **iPad operator never sees or controls PiRaiders UI**. Their pre-programmed Daktronics buttons send RossTalk and switch board inputs. Audience-visible transient feedback on board confirms automatic mode and reload state.
- Preserve OGraf and native HTML/CSS/JS support, including SPX project/rundown workflows and Play/Continue/Update/Stop.
- Avoid an OBS/vMix dependency for PiRaiders NDI playout. CasparCG is current candidate. No continuous NDI off the configured event window.

## Repo map
Where the SPX entry, routes, playout, controller, OGraf, plug-ins and `DATAROOT/` live: the build skill › Repo map. `DATAROOT/` holds operator projects: commit only sanitized fixtures, never operator content or secrets.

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
- **SheetJS access:** if that install can't reach `cdn.sheetjs.com` (read the error even with hooks off), send once, at once, in or outside a row (a subagent: one `Notify:` line the orchestrator forwards once, even during review): “SheetJS download failed (<safe error code>). Please allow HTTPS to cdn.sheetjs.com in this Claude environment. Full testing is blocked.”
  Then run independent checks, mark missing tests unverified, retry after access changes; never downgrade, patch or skip verification, never expose logs; report checksum failures separately.
- **Reading:** never read whole a file over 40 KB. Docs: `node scripts/builder/notes.cjs <file or name>` lists headings with line numbers and sizes, `… <file> <words>` prints the matching sections (about 12 KB at most). Source: grep, then ranged reads.
- `npm run check`: syntax of every script (`node --check`), the courier pin, the archive and this file's 16 KB cap. During edits run focused tests with `node --test <files>`; `node --check` any other changed `.js`.
- At local checkpoints run focused regressions. Before pushing for review run `node .github/testing/run.cjs origin/master` once on the combined tree. See `.github/testing/README.md`. Recheck changed inputs. Use `--full` if uncertain. Keep Node suites serial and logs outside the checkout. Report level, reuse, omissions, exit codes and counts.
- Page or route changes: make a browser demo or capture command work (representative desktop screenshots, keyboard navigation, focus, empty/loading/error states, relevant regressions) and state it in the PR body. The review round's Sonnet screen checker runs it and studies the pictures; the builder does not (owner, Dec 18: Sonnet checks the screens, not Opus).
- For rendering changes, prove original SPX HTML Play/Continue/Update/Stop and OGraf work. Prove CasparCG output, NDI source behavior and scoreboard reception **only on verified hardware**. Simulators don't establish hardware compatibility.
- Run CI on pull requests and master pushes. Keep dated off-air hardware checks for Daktronics and NDI.

## Design system
- Keep the SPX-native controller hierarchy: project → rundown → items, items with Play/Continue/Update/Stop, graphics previews and output layers.
- Add a distinct Game Day preparation view without repurposing original graphic controls or concealing them. No PiRaiders controls are intended for the iPad.
- Avoid misleading statuses: `Ready`, `NDI sending`, `RossTalk last received`, and `Board route unverified` are different.
- OGraf and SPX HTML compatibility are hard requirements; do not replace the underlying renderer with slide-only logic.

## Completion criteria
Every change reports, in chat or its PR, what the land skill's step 5 lists. Never claim a test passed without running it. Track known issues; no silent requirement cuts or invented capabilities.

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
| Builder run | A background subagent of the orchestrator chat, each in its own clone; its prompt, model and review round are in the builders skill (only the orchestrator needs them) |
| Tools | `scripts/builder/`: `claims.mjs` (row claims, and `maintain` for owner requests: `docs/agent/LOCKING_PROTOCOL.md` › Scoped maintenance; exit 0 done · 3 busy, full, lost or race lost · 1 fail closed; `--queue worktree` only for a fix-now row not on master yet) · `lease-git.mjs` (the exclusive lease) · `wait-checks.cjs <sha>` (renews the claim, else the lease, every 10 minutes while it waits; `--once`, `--read-only` after release) · `tracker.cjs` (status) · `queue.cjs lint` · `notes.cjs` |
| Archive | Removed Dec 18, 2026 (his ask), last at commit a25c94e3a86b2f704f42e8471f27b028b7257678: `queue/parked/`, `.claude/skills/proposal/`, `docs/agent/CLAUDE_HANDOFF.md`, `docs/agent/CODEX_CHECKPOINT.md`, `docs/agent/INTEGRATION_AUDIT.md`, `docs/planning/IMPLEMENTATION_BACKLOG.md`, `docs/design/previous-design-review-v0.4.md`, `docs/design/DESIGN_DECISIONS.md`, and the run records of landed rows. Look only if he brings one back (`npm run check` refuses their return or any mention) |

## Review depth

Judge behavior and controls affected by the entire diff, including dependencies. Mentions in prose alone do not raise risk. Record the highest risk in the PR. Count independent reviewers per builders › Models.
- 3 for security, privacy, concurrency, claim logic, deployment, self-update, live broadcast or safety controls.
- 2 for broader features, automation, agent instructions, CI, contracts or uncertain scope.
- 1 for an isolated low-risk fix or feature with focused tests.
- 0 only for queue maintenance, run records or informational docs alone. Instructions and operational procedures still need review.

The orchestrator runs one round per row (builders skill › Review round; for page or route changes one reviewer is the screen checker). Reviewers report confirmed bugs only: file:line, repro, expected vs actual, under 300 words. All final checks and the builder’s own full diff review still apply at every level.

## A run
1. If the session did not start with the line `HOOKS ON`, say "hooks off" in your closing line and carry on.
   **Subagent runs:** every run is started as a subagent of the orchestrator: you never start another run or session and send no push notification yourself: a notification that step 7 or 12 asks for (except SheetJS access above) goes in your closing lines as `Notify: <message>`, and the orchestrator sends it. Work in your own clone of origin in a new scratch folder, never in `/home/user/PiRaiders-Broadcast-Engine` or a checkout another run uses, and run every `claims.mjs` command there (its owner file is in that clone's git dir). **Reviews:** a PR with a nonzero count under Review depth gets one review round; a queue-only pull request lands without one. With every check on its final commit green, renew the claim **immediately before** you end your turn with the one line `Review: #<n> <full sha>`, so the review has a fresh 90 minutes. The orchestrator's message brings the confirmed findings (or "no confirmed bugs"): renew, fix each with a test, wait for green again, then merge. If renew exits 3 meanwhile, make no write: `pick` offers your own row as `resume`; claim it again (step 5) and carry on with the new fence; anything else, step 12. Never skip the review round.
2. Read `Builders: N` above. N of 0 means stop: end with no message.
3. **A current checkout:** `git fetch origin master` and start from `origin/master`. The claim tool reads the queue and `Builders: N` from freshly fetched master itself (a run's queue must be current master); never pass it `--queue worktree` in a run.
4. **Pick:** `node scripts/builder/claims.mjs pick`. If assigned a different row, return for model selection before claiming. `{"row": "<row>"}` (the first free row of `queue/ORDER.md`): claim it (step 5). `{"resume": {row, branch, …}}`: a run died holding that row; claim it, then its branch (if null, `git ls-remote origin 'refs/heads/feature/<row>-*'`) and any open pull request from it come first. `{"row": null}`: end with no message. exit 3 `{"full": true}`: N live claims already. End at once with one line, "Builders full; nothing done"; `{"lease": "held"}`: "Lock held; nothing done". exit 1: fail closed, end with one line naming the error.
5. **Claim it:** `node scripts/builder/claims.mjs claim <row> --branch feature/<row>-<short-name>` (on a resume, the branch it named; the claim is a file on the coordination branch, no commit on master). exit 0: the row is yours; a `resume` in the answer, or `PR:` and `Branch:` lines in the row's file, name existing work that comes first (build skill › Run records and recovery).
   - exit 3 `RACE_LOST`, `CLAIM_BUSY` or `AREA_BUSY` straight after your own pick: another run was faster. Back to step 4 (pick again), at most 3 times; then end with one line, "<code>; nothing done". exit 1 `BAD_ROW`: back to step 4.
   - exit 3 `BRANCH_BUSY`: stop and inspect the branch and its owner before attempting to resume. exit 3 `BUILDERS_FULL`: end at once with one line, "BUILDERS_FULL; nothing done"; `LEASE_BUSY`: "Lock held; nothing done".
   - exit 1 `CORRUPT_LEASE` or anything else: fail closed, end with one line naming the error. `claims.mjs repair <row or path>` (the owner's approval in Q-101) removes one malformed claim file, never a valid claim; run it only when the orchestrator's facts say so.
   **Renew** (`node scripts/builder/claims.mjs renew`) at least every 15 minutes and before every push; `wait-checks.cjs` renews it while it waits. Exit 3 from any `renew` or `assert` means the claim is lost: stop all writes at once. **Release** (`node scripts/builder/claims.mjs release`) at the end of every run, also when the run fails.
6. **The default branch's checks:** `node scripts/builder/wait-checks.cjs master --once`. A red check: the land skill's "Red, not caused by this change" (one rerun, only of a job on attempt 1; red again: recorded, and a `Q-nnn` Fix row first in `queue/ORDER.md` if it is not one yet).
7. **No proposals** (his words, Dec 18, 2026). A choice about what the operator or the audience sees is built on your best lean; the pull request names each such choice in plain words with the other option, and he settles details while testing. Only what he alone can do (hardware, the stadium PC, a licence, an account) stops a row: move its file to `queue/needs-you/` with one plain `Needs you:` sentence (a queue pull request), send one push notification, then step 11.
8. Otherwise build it with the `build` skill (split M or L first) and land it with the `land` skill. Keep unrelated queue changes from master.
9. Run `node scripts/builder/progress.cjs` on the updated checkout for the estimate; `tracker.cjs` gives live status.
10. AGENTS.md, `docs/agent/LOCKING_PROTOCOL.md` and `.github/workflows/` change only as "Mandatory claim before any write" says (Build or CI row, or the exclusive lease).
11. Release the claim and end: the orchestrator starts the next run.
12. **If anything fails:** never leave a row half-done without a trace. Push the branch as it is (without force); move the row's file to `queue/blocked/` with one plain line `Blocked: <why>` (or to `queue/needs-you/` with `Needs you:` if only the owner can clear it, then one push notification), add `Branch:` and `PR:` lines, land that queue change by its own pull request if the claim still holds, and release the claim. A run told "You run on Sonnet." that still fails the same regression after one focused fix keeps the row in `queue/todo/` with `Model: opus`, `Branch:` and `PR:` lines, so it is retried once on Opus. Never escalate flaky checks or infrastructure failures. Lost the claim: stop all writes at once.
13. **Before your closing lines, check step 11 was done.** A run woken by a message after waiting for checks or a review is still one run: its last turn does step 11 too. End with at most 10 plain lines: what is now true, what failed, what is next, and the "Parts left · runs left" line from progress.cjs. No other message to the owner unless step 7 or 12 says so.

## The orchestrator
Its steps and step 5 (owner-requested writes) are in `.claude/skills/builders/SKILL.md` › The orchestrator.
