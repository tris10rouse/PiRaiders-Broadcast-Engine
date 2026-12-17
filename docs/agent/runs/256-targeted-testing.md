# Select tests for the changed files

2026-12-17 · Owner request · feature/targeted-testing · exclusive lease 256

Keep routine review quick. Require full checks for unknown or critical changes, keep serial suite isolation and preserve master publication evidence. One pull request workflow selects checks and requires the selected results before reporting success.

Under lease 260, reconciled #267 on PR #268. The comment policy now runs once during selection. The waiter keeps the decision record link. Verification and remaining platform checks are recorded on #268. See .github/testing/README.md for commands and fallback. Review the final verification job and Windows results before landing. No hardware or release work.
