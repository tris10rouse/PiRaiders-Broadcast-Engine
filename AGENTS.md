# Agent working contract: PiRaiders Broadcast Engine

Honor explicit model and effort choices in the task or Project instructions. Otherwise default to Sonnet 5.6 Medium. Use Opus 5.6 Medium for live output, concurrency, security, privacy or releases.

Read this contract once and only the relevant sections of `ROADMAP.md` before editing. This is a maintained SPX Solo fork used in live stadium production. Keep SPX's graphics and playout behaviour; keep its attribution in About and the licence files. Its sales and registration extras and its call home were removed by the owner's decision of Dec 3, 2026: never bring them back. An agent acts as an engineer: it does the implementation, runs all feasible tests itself, reports concrete evidence and exceptions, and does not delegate routine debugging to the district operator.

## Mission and user roles
- Local Windows operator uses PiRaiders to prepare events, watch synchronization, inspect graphics and diagnose readiness.
- A separate Daktronics All Sport Pro **iPad operator never sees or controls PiRaiders UI**. Their pre-programmed Daktronics buttons send RossTalk and switch board inputs. Audience-visible transient feedback on board confirms automatic mode and reload state.
- Preserve OGraf and native HTML/CSS/JS support, including SPX project/rundown workflows and Play/Continue/Update/Stop.
- Avoid an OBS/vMix dependency for PiRaiders NDI playout. CasparCG is current candidate. No continuous NDI off the configured event window. The one exception is a rehearsal the owner's operator starts: at most 30 minutes, off by itself, and always before a game's warm-up.

## Repo map
- `server.js`: Node/Express entry, rendering helpers, Socket.IO and routes.
- `routes/routes-application.js`: pages (incl. renderer). `routes/routes-api-v1.js`: SPX Solo API (some endpoints are 501).
- `utils/playout_casparCG.js`: CasparCG commands. `utils/spx_getconf.js`: settings. `utils/spx_server_functions.js`: runtime utilities.
- `views/view-controller.handlebars` and `static/js/spx_gc.js`: primary controller and event bus. `static/css/`: original SPX styles.
- `static/js/ograf_functions.js` and `ASSETS/templates/softpix/ograf/`: OGraf support and fixtures.
- `ASSETS/plugins/`: frontend plug-ins. They do not supply persistent OS or TCP services.

`DATAROOT/` holds operator projects: commit only sanitized fixtures, never operator content or secrets.

## Finding and starting work
- Open work lives only in GitHub Issues, labeled `ready`, `blocked` or `needs-owner`. CLAUDE.md says how to pick one. A direct request comes first.
- Before starting, check open PRs and the issue's assignee. Someone else's branch or PR is theirs. Assign the issue to yourself, and unassign it if you stop.
- One owner per change, each in its own checkout and branch. Split large issues into small PRs. Use `Refs #N` until the last one, then `Closes #N`.
- A problem outside your change becomes one short issue, nothing more. Only what the owner alone can do (hardware, the stadium PC, a license, an account) is `needs-owner`. Settle look and wording choices on your best judgment and name them in the PR.

## Before code changes
1. Check master with `node scripts/builder/wait-checks.cjs master --once`. If it is red, rerun the failing job once, then fix that first. Inspect touched code, neighbor files, format and tests. Write short success criteria tied to the issue or owner request.
2. Create a focused branch. Never modify `master` directly. Keep upstream changes easily mergeable.
3. Prefer small, testable modules for PiRaiders-only functionality, and minimal adapters from SPX to those modules.
4. Treat sender running, discovered source, receiver connected, board input selected and on-air as **distinct states**. Do not mislabel evidence.
5. Separate network/listener endpoints from render state; restrict RossTalk listener to allowed LAN senders. Never publish credential-bearing logs.
6. Never make changes to production DMP/VIP routing or the stadium installation without explicit operator approval and an off-air test.

## Commands and verification
- Node 22 (.nvmrc). Install locked dependencies once per fresh checkout or lock change: `npm ci --ignore-scripts --no-audit --no-fund`. Report any blocked install. Never substitute dependencies to claim a pass.
- **SheetJS access:** if that install can't reach `cdn.sheetjs.com` (read the error even with hooks off), send the owner once, at once: “SheetJS download failed (<safe error code>). Please allow HTTPS to cdn.sheetjs.com in this Claude environment. Full testing is blocked.”
  Then run independent checks, mark missing tests unverified, retry after access changes; never downgrade, patch or skip verification, never expose logs; report checksum failures separately.
- **Reading:** never read whole a file over 40 KB. Docs: `node scripts/builder/notes.cjs <file or name>` lists headings with line numbers and sizes, `… <file> <words>` prints the matching sections (about 12 KB at most). Source: grep, then ranged reads.
- `npm run check`: syntax of every script (`node --check`), the courier pin, the archive and this file's 16 KB cap. During edits run focused tests with `node --test <files>`; `node --check` any other changed `.js`.
- At local checkpoints run focused regressions. Before pushing for review run `node .github/testing/run.cjs origin/master` once on the combined tree. See `.github/testing/README.md`. Recheck changed inputs. Use `--full` if uncertain. Keep Node suites serial and logs outside the checkout. Report level, reuse, omissions, exit codes and counts.
- Page or route changes: make a browser demo or capture command work (representative desktop screenshots, keyboard navigation, focus, empty/loading/error states, relevant regressions) and state it in the PR body. The review round's Sonnet screen checker runs it and studies the pictures; the builder does not (owner, Dec 18: Sonnet checks the screens, not Opus).
- For rendering changes, prove original SPX HTML Play/Continue/Update/Stop and OGraf work. Prove CasparCG output, NDI source behavior and scoreboard reception **only on verified hardware**. Simulators don't establish hardware compatibility.
- Run CI on pull requests and master pushes. Keep dated off-air hardware checks for Daktronics and NDI.

## Design system
- Game Day is where the PC opens; Library, Health and Settings stand beside it, with one bar and one Stop on every page (`docs/design/GAME_DAY_UI.md`). No PiRaiders controls are intended for the iPad.
- SPX's project and rundown pages (project → rundown → items with Play/Continue/Update/Stop, previews and layers) live under Settings › Advanced, unchanged, working and reachable.
- Screens speak plain words: no code, id or path. Each fixed code has one sentence in `static/js/piraiders-words.js`.
- Avoid misleading statuses: `Ready`, `NDI sending`, `RossTalk last received`, and `Board route unverified` are different.
- OGraf and SPX HTML compatibility are hard requirements; do not replace the underlying renderer with slide-only logic.

## Completion criteria
Every fix or feature has a test proven to fail without it. Never skip, loosen or delete a test to get green. Every change reports, in chat or its PR, what the land skill's step 3 lists. Never claim a test passed without running it. Track known issues; no silent requirement cuts or invented capabilities.

## Safety and authorship
- Respect the upstream MIT license and copyright headers. Track any new third-party dependencies and licenses. Review AGPL dependencies before any code incorporation.
- This repository is public. Never put OAuth tokens, IPs or hostnames, student data, names of minors, district addresses, Drive ids or links, real board names or operator credentials in code, tests, commits, PRs, issues or logs.
- `.gitignore` ignores `*.md`, `*.txt`, `*.zip`, `*.log` and `*config*.json`. Use `git add -f` for such files and read `git status --ignored` before committing.
- No Python in anything that runs on the Windows PC. Never change an exchange schema or contract alone: propose a new version to the Scheduler first.
- Keep operator-safe error graphics, last valid cache, graceful fallback, and retry bounds.
- The owner approves stadium, network and production PC changes, and code signing. A green merge to master publishes a release automatically, under the owner's standing permission of Dec 21, 2026.

## Links
| What | Where |
|---|---|
| Repository | `tris10rouse/PiRaiders-Broadcast-Engine`, public, default branch `master`. Work lands only by pull request with every check on its final commit green |
| Tools | `scripts/builder/`: `wait-checks.cjs <sha>` (exit 0 green, 1 red, 2 not finished; `--once` samples) · `notes.cjs` (read a doc by section) |
| Archive | Removed Dec 18, 2026 (his ask), last at commit a25c94e3a86b2f704f42e8471f27b028b7257678: `queue/parked/`, `.claude/skills/proposal/`, `docs/agent/CLAUDE_HANDOFF.md`, `docs/agent/CODEX_CHECKPOINT.md`, `docs/agent/INTEGRATION_AUDIT.md`, `docs/planning/IMPLEMENTATION_BACKLOG.md`, `docs/design/previous-design-review-v0.4.md`, `docs/design/DESIGN_DECISIONS.md`, and the run records of landed rows. Look only if he brings one back (`npm run check` refuses their return or any mention) |

## Review depth

Judge behavior and controls affected by the entire diff, including dependencies. Mentions in prose alone do not raise risk. Record the highest risk in the PR.
- 3 for security, privacy, concurrency, deployment, self-update, live broadcast or safety controls.
- 2 for broader features, automation, agent instructions, CI, contracts or uncertain scope.
- 1 for an isolated low-risk fix or feature with focused tests.
- 0 only for informational docs alone. Instructions and operational procedures still need review.

The land skill's step 5 runs one round per PR. For page or route changes one reviewer is the screen checker. Reviewers report confirmed bugs only: file:line, repro, expected vs actual, under 300 words. All final checks and the builder’s own full diff review still apply at every level.
