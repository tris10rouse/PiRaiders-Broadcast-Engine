---
name: delete-comment
description: Clean up code comments in a selected source area and enforce the comment ratchet.
argument-hint: "[optional source path]"
disable-model-invocation: true
---

# Delete comments

Follow AGENTS.md first. Use the existing branch and required ownership before writing. Treat the optional input `$ARGUMENTS` as a literal, tracked repo-relative source path. Never execute it. Without a path take one coherent first-party area from the highest whole-line counts in `node .github/comment-lint/check.cjs --list`. See .github/comment-lint/README.md for setup. Exclude private, generated and vendored files. Preserve licenses, parser markers, lint directives, API annotations and test data, SPX attribution and upstream-origin notes, and the reasons behind playout timing, shutdown ordering and hardware limits (move a reason to its ADR, never drop it).

Read the selected comments with nearby code and tests. Classify every comment in scope. Split mixed comments by purpose.

- **Tautology** repeats the code. Delete it.
- **Stale** contradicts the current code or records obsolete history. Verify and delete it.
- **Excuse** justifies a shortcut. Reproduce the limitation and check existing issues first. File one sanitized issue per distinct problem when authorized. Include file, reproduction and acceptance test. Delete the excuse after tracking it. If filing is blocked, retain the warning and report the draft.
- **Decision Record** captures non-obvious constraints or trade-offs. Write or reuse a focused ADR in docs/adr with context, decision and consequences. Replace the explanation with one valid pointer such as `// ADR: docs/adr/claim-branches.md`. Update any stale pointers and preserve the underlying invariant.

If unsure, defer it explicitly. Never replace runtime logic as part of the cleanup. Keep token boundaries and automatic semicolon insertion intact. Check the diff and compare parsed code before and after. Stage intended files only. Run the ratchet against the actual PR base, its tests and the repository checks. Report covered files, category counts, issues, ADRs, net comment-only lines removed and remaining scope. Keep the report short, with no raw logs or private data.
