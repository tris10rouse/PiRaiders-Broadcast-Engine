# Claude workflow and interrupted builder recovery

Owner request outside the queue, exclusive fence 244. Roadmap › Change process.
Acceptance: bounded startup and progress output, isolated run records, review depth by risk,
same final checks, and recovery from the existing branch without replacing work or claims.

2026-12-14 · feature/claude-workflow. Added queue estimates and per-run checkpoints.
Node 22 focused tests and static checks passed. SheetJS returned HTTP 403 during
the locked install, so verify full CI before merging. After merge, start a fresh
orchestrator. Follow claims.mjs pick and inspect any existing PR before coding.
At inspection Q-146 had #263 and Q-091 had #264 with a split. Recheck live state.
