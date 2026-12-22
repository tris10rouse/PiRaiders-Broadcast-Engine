# PiRaiders

Follow AGENTS.md for this repository. Read it once before work (reviewers need only applicable sections). For a builder run follow
“A run” in order. For “start the builders” use the builders skill. Do not start work just
because this file loaded.

After a restart or context reset, use current master’s rules. Check live claims and the
existing branch and PR before repeating work. Never assume a previous session’s claim.
Use the queue and the relevant short run record.

During edits use `node .github/testing/run.cjs --focus` for matching unit tests. Read the summary, then only the failing lines from the numbered log if needed. Run `node .github/testing/run.cjs origin/master` before review. Focus never replaces final checks.
