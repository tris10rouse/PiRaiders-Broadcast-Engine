# Choosing tests

Use Node 22 and the normal repository dependencies. Fetch the current base first. From the repository root run

```sh
node .github/testing/run.cjs origin/master --plan
node .github/testing/run.cjs origin/master
node --test --test-concurrency=1 .github/testing/*.test.cjs
```

For fast feedback during edits, run `node .github/testing/run.cjs --focus`. It finds same-name unit tests for scripts, changed top-level CommonJS tests and specific release helpers. It only runs those matches. No match returns an error. Use the normal command above for final verification. Local summaries show counts and the first failure. Full numbered logs stay in the printed Git directory. Use `--verbose` to stream them instead. CI streams the complete output.

For a stacked PR use its actual base. The comparison starts at the merge base and includes commits, staged files, the working tree and non-ignored untracked files. Never point at HEAD to hide earlier changes. Run the regression directly while editing. Use focused regressions at local checkpoints. Before pushing for review, run the selected plan once on the clean final tree, keep the exit status and report its level, checks, reuse and omissions. Rerun for any change to head, base, inputs or environment. Stage new files first. Local code or decision-record changes run comment checks first using Bash and the locked parser, installed with npm if missing. Use `--full` when in doubt.

| Level | Coverage |
| --- | --- |
| 0 | Allowlisted prose, queue or verified non-code edits. Run repository safeguards. |
| 1 | Isolated work with focused regression checks. |
| 2 | Mapped features and related tests. Mixed diffs take the union. |
| 3 | Full validation for unknown, empty or unreadable diffs, removals of code, policies, dependencies, test infrastructure, contracts and critical code. |

Scoped plans check for archived references. Queue changes add queue lint. Builder skills run builder tests, and related AGENTS.md edits retain the size check. Progress and tracker work runs focused tests with syntax checks for changed scripts. Game Day CSS adds web, SPX integration and browser coverage. Changes confined to known updater and release tests run the changed suites serially on Linux and Windows. The allowlist lives in policy.cjs. Changes to the updater itself require full validation. Keep Node suites serial. Full PR checks and master publication keep their native Windows evidence.

The mappings live in `policy.cjs`. Add tests for new mappings. Keep independent review and hardware gates. When the comment checker is installed, supported JavaScript files can use the prose path only if their parsed code matches and no protected annotations are present. Missing parser means ordinary code checks.

Local focused checks may reuse a success for 24 hours in this checkout's Git directory. The digest includes the task, code, tests, installed dependencies, configuration, runtime and environment. Ordinary notes, ADRs and run logs do not invalidate it. A selected browser receipt requires an explicit CHROMIUM_PATH and hashes the executable and both test pages. Use `--fresh` to bypass reuse. CI, full runs and packaging never rely on these receipts. In a fresh session consult the PR for the exact checked commit and pending work before starting another run.
