# Choosing tests

Use Node 22 and the normal repository dependencies. Fetch the current base first. From the repository root run

```sh
node .github/testing/run.cjs origin/master --plan
node .github/testing/run.cjs origin/master
node --test --test-concurrency=1 .github/testing/*.test.cjs
```

For a stacked PR use its actual base. The comparison starts at the merge base and includes commits, staged files, the working tree and non-ignored untracked files. Never point at HEAD to hide earlier changes. Run the regression directly while editing. At each checkpoint and on the final tree run the selected plan, keep the exit status and report its level, checks, reuse and omissions. Recompute after rebasing or merging. Use `--full` when in doubt.

| Level | Coverage |
| --- | --- |
| 0 | Allowlisted prose, queue or verified non-code edits. Run repository safeguards. |
| 1 | Isolated work with focused regression checks. |
| 2 | Mapped features and related tests. Mixed diffs take the union. |
| 3 | Full validation for unknown, empty or unreadable diffs, removals of code, policies, dependencies, test infrastructure, contracts and critical code. |

Engine runs the queue and builder checks even for prose. Progress and tracker edits add syntax and pin checks. Game Day CSS adds web, SPX integration and browser coverage. Keep the Node suite serial. The PR workflow owns native Windows evidence. Publishing on master retains the existing full check names.

The mappings live in `policy.cjs`. Add tests for new mappings. Keep independent review and hardware gates. When the comment checker is installed, supported JavaScript files can use the prose path only if their parsed code matches and no protected annotations are present. Missing parser means ordinary code checks.

Local focused checks may reuse a success for 24 hours in this checkout's Git directory. The digest includes the task, code, tests, installed dependencies, configuration, runtime and environment. Ordinary notes, ADRs and run logs do not invalidate it. A selected browser receipt requires an explicit CHROMIUM_PATH and hashes the executable and both test pages. Use `--fresh` to bypass reuse. CI, full runs and packaging never rely on these receipts. In a fresh session consult the PR for the exact checked commit and pending work before starting another run.
