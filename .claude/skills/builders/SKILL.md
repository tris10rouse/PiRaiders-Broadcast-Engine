---
name: builders
description: Start, stop or size the builders, or report their status, and run them as the orchestrator. Use when the owner says "start the builders", "stop the builders", "set builders to N" or "status" (or asks how the builders or the queue are doing), and when a run ends.
---

# The builders

The builders are runs, each a background subagent of the orchestrator chat (below), each in its own clone. Each run
claims one row from `queue/` (`scripts/builder/claims.mjs`), builds it and lands it by pull request (AGENTS.md › A run).
`Builders: N` near the top of AGENTS.md is how many runs may hold a claim at once; two live claims never share an Area
(Build and CI count as one). A run that finds N live claims ends at once.

## "start the builders"
1. Read `N` from the `Builders:` line in AGENTS.md. N of 0: say "Builders are set to 0; say 'set builders to N' first." and stop.
2. Read the claims (`node scripts/builder/claims.mjs status`). N live claims already: answer "N builders are already
   working on <rows>." and stop.
3. Otherwise this chat becomes the orchestrator (below): start runs up to N as its step 1 says. No scheduled task is
   needed (step 4 below); if the old task "Engine builders watchdog" still exists in this chat, delete it.
4. Answer in one line: started (how many runs), and how many requests are in `queue/todo/`.

## "stop the builders"
1. Start no new run. Set the line to `Builders: 0` in AGENTS.md on a branch, open a pull request, and merge it when
   every check is green (the land skill's steps 4 to 7). It belongs to no queue row, so it is written under the
   exclusive lease, taken once no claim is live (The orchestrator, step 5).
2. Answer: "Stopped. A run in progress finishes its current request, then stops."

## "set builders to N"
Same as stop, with `Builders: N`. Then answer in one line. Starting them is a separate "start the builders".

## "status"
Run `node scripts/builder/tracker.cjs` and answer in five lines, in plain words:
1. Building now (each live claim: the row's title, its Area, since when), or nothing
2. Waiting on you (title and its one sentence; the link if any)
3. Up next (the next 3 titles)
4. Merged in the last 7 days (count, and the newest)
5. Counts per folder, and `Builders: N`

## Builder run
A background subagent (Agent tool, `subagent_type` general-purpose, `description` "Engine builder run",
`run_in_background` true, `model` and `effort` by Models below), up to `Builders: N` at once, each in its own clone, its `prompt`
exactly: `HOOKS ON` (only if the orchestrator's own session started with that line) then a new line and `You are a builder for this repository, started as a subagent of the orchestrator. Read AGENTS.md and follow its section "A run" exactly: one request, then stop. If AGENTS.md has no section "A run", do nothing and end.`
(the orchestrator adds its facts after it: The orchestrator, step 1).

## Models
The orchestrator picks each agent's model. A run never picks its own. Read the picked row's header and relevant success criteria on current master. Include its ID in the facts. If a re-pick would change rows, return for routing before claiming the other row.

Pass both `model` and `effort` on a non-fork Agent call. Use the aliases below with Claude 5.6 when available. Respect explicit owner choices and report unavailable settings. Route by the actual change, regardless of Kind or Size. Higher risk takes priority over a quick diagnosis.

- Use `sonnet` + `medium` by default for bounded features, fixes, tests, UI, routine reviews and screen checks. Use `sonnet` + `low` only for mechanical edits, summaries or status.
- Use `opus` + `low` for cross-module diagnosis with a clear test. Use `opus` + `medium` for live playout, concurrency, security, privacy, release behavior, ambiguous contracts or an unreadable resume. Reserve high effort for a hard blocker that survives medium.
- `Model: opus` overrides the default. Use Opus medium for that row. Give Sonnet runs the fact "You run on Sonnet." Follow AGENTS.md step 12 for a single retry with the existing branch, failed test and attempted fix. Start the retry on Opus. Resuming an agent keeps its model.
- For a three-reviewer round assign one of the three reviewers to the highest risk using `opus` + `medium`. Keep the other reviews and screen checker on Sonnet medium. Keep review counts unchanged.

Read closing lines and failure excerpts only. Reviewers use the shared diff.

## The orchestrator
A chat the owner started (not a builder) that runs the builders as its own background subagents. It does not build or
write itself, except a write the owner asks for in that chat (step 5). It acts when a run ends or when the owner speaks,
never on a timer. Never change, enable or delete the old scheduled task
"Broadcast Engine takeover" (off since Nov 20; his words, Nov 23).
1. **Start runs, up to N, one at a time:** `git fetch origin master`; use current `origin/master`’s AGENTS.md and this skill (refresh if changed), including `Builders: N`. Count live claims with `claims.mjs status` (› `live`), plus a run started under 15 minutes ago whose claim does not show yet, plus each row whose `Review:` this chat has not yet answered (never start a `resume` for that row: resume the waiting run instead, step 2); never the runs this chat remembers: a run with no live claim and no closing lines is dead and holds no slot. If that count is below N and `node scripts/builder/claims.mjs pick` (in the orchestrator's own checkout; it only reads) answers a `row` or a `resume`, start **one** run as Builder run says: its prompt, then a new line and the facts this chat adds, always including "Work in your own clone of origin in a new scratch folder." Start the next one only once `claims.mjs status` shows the first one's claim, or the first one has ended: `pick` only reads, so two runs started together would get the same row until one has claimed it. Waiting on that condition is not a timer. Each run makes its own clone in its own new scratch folder; never two runs in the session's own checkout under `/home/user/` or in one checkout. `pick` answering `full`, `lease` or `row: null`: start nothing.
2. **When a run ends with `Review: #<n> <sha>`** (its pull request open, every check on that commit green, not merged): run the Review round below. When all reviewers have answered, send the confirmed findings to that run with SendMessage (or "no confirmed bugs") within 60 minutes of its `Review:` line (the run renewed its claim just before it, for 90 minutes); if the reviewers are slower, resume the run once with a message to renew its claim. Only then does the run fix, wait for green and merge. Its fixes get no second full round: the run rereads its own changes since the reviewed SHA (land skill, step 7). Only a pull request in the 3-reviewer class ends again at `Review: #<n> <new sha> fix-only <reviewed sha>`, and exactly 1 reviewer gets the diff between the two SHAs and the findings before it merges. Wait for it again; meanwhile step 1 may start other runs up to N. A queue-only pull request has no review round.
3. **When a run ends otherwise:** read its closing lines; send each `Notify: <message>` line as one push notification, and nothing else to the owner. Then step 1 again. Endings on `RACE_LOST`, `CLAIM_BUSY`, `AREA_BUSY`, `BUILDERS_FULL`, "Builders full" or "Lock held" are not failures; step 1 decides whether to start another. A run that ended on a `CORRUPT_LEASE` (fail closed): run `claims.mjs status`; only when it fails with `CORRUPT_LEASE` and names the one malformed file, give the next run the fact "Run `node scripts/builder/claims.mjs repair <that file>` before your pick" (the owner's approval in Q-101); never otherwise. A run that ended with "Lock held" while no run of this chat is active: wait for the owner's next message, do not loop. When a run ends, `queue/todo/` is empty and no claim is live (or `Builders: 0`): send one push notification, "Engine builders finished: queue empty" (or "stopped: Builders 0").
4. **No watchdog** (the owner, Dec 18, 2026: a crash should not hold things up, and no timer should be needed). A run that dies loses nothing: its claim expires by itself (at most 90 minutes), and because step 1 counts live claims, the next run that ends after that fills the slot and `pick` hands the dead row back as a `resume` (AGENTS.md › A run, step 4). When no run is left to end (the last live run died, or the container restarted), nothing wakes the orchestrator: the owner's next message in this chat, or "start the builders", runs step 1. The old scheduled task "Engine builders watchdog" is deleted by the orchestrator chat that made it.
5. **An owner-requested write** outside the queue uses scoped maintenance in a free slot. For a queue addition use Build, reconcile current master and avoid duplicate IDs. If busy, wait for the next run to end and try again. For a global change (including setting or stopping builders), start no new runs, wait for zero live claims, then take the exclusive lease (`lease-git.mjs acquire`). Use the land skill and honor any review-only request. Release, then return to step 1.

## Review round
Apply AGENTS.md › Review depth to the whole PR diff yourself. Fetch `pull/<n>/head` and verify it matches `<sha>`; if the
head changed, return to the builder for fresh checks and review. Write `git diff origin/master...<sha>` to one file
outside any checkout and make one read-only clone of origin at `<sha>` in a new scratch folder: the round's
reviewers share both, and none writes in that clone. Each gets just the diff file, the applicable contract sections and
a distinct angle (logic, privacy/security, test gaps), and reports confirmed bugs only (AGENTS.md › Review depth).
- **Page or route changes:** one of the round's reviewers (not an extra one) is the **screen checker**, a Sonnet agent
  in its own scratch clone at `<sha>`: it runs the capture or browser-demo command the builder put in the PR body, looks
  at every picture and reports each concrete failure against AGENTS.md › Design system and the design docs the PR names
  (the screen, what it sees, what the rule asks). A command that does not run is a confirmed finding. The owner's rule,
  Dec 18: Sonnet checks the screens, not Opus.
