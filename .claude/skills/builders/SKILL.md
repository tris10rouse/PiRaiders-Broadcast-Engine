---
name: builders
description: Start, stop or size the builders, or report their status. Use when the owner says "start the builders", "stop the builders", "set builders to N" or "status" (or asks how the builders or the queue are doing).
---

# The builders

The builders are runs, each started as AGENTS.md › Links › Builder run says: preferred as a background subagent of the
orchestrator chat (AGENTS.md › The orchestrator), each in its own clone, else as a session with `create_session`. Each run
claims one row from `queue/` (`scripts/builder/claims.mjs`), builds it and lands it by pull request (AGENTS.md › A run).
`Builders: N` near the top of AGENTS.md is how many runs may hold a claim at once; two live claims never share an Area
(Build and CI count as one). A run that finds N live claims ends at once.

## "start the builders"
1. Read `N` from the `Builders:` line in AGENTS.md. N of 0: say "Builders are set to 0; say 'set builders to N' first." and stop.
2. Read the claims (`node scripts/builder/claims.mjs status`). N live claims already: answer "N builders are already
   working on <rows>." and stop.
3. Otherwise this chat becomes the orchestrator (AGENTS.md › The orchestrator): start runs up to N as its step 1 says,
   each a subagent in its own clone. If the scheduled task "Engine builders watchdog" is missing or off, create (or
   enable) it: hourly, firing into this chat, prompt "Watchdog turn: follow AGENTS.md › The orchestrator › Watchdog
   turn." (an existing task whose prompt names a step number is left as it is: the watchdog turn is found by its name).
   Where subagents are not available, call `create_session` once with the fallback values instead.
4. Answer in one line: started (how many runs), and how many requests are in `queue/todo/`.

## "stop the builders"
1. Start no new run. Set the line to `Builders: 0` in AGENTS.md on a branch, open a pull request, and merge it when
   every check is green (the land skill's steps 4 to 7). It belongs to no queue row, so it is written under the
   exclusive lease, taken once no claim is live (AGENTS.md › The orchestrator, step 5).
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
