# Wait for workflows as well as visible checks

Accepted for the check waiter.

A slow workflow can register jobs after every visible check has passed. Consider pending workflows, count a failed workflow even if it produced no checks, and use the latest equivalent attempt after replacement.

Require two identical completed reads in the normal wait. For a pull request, verify that the successful review workflow and its successful verification job belong to the same GitHub Actions suite on this exact commit. For master, require the expected release checks. Incomplete responses cannot establish success. This replaces the fixed three-minute registration delay.

Renew the actual remote owner while waiting. If both local ownership files remain, compare them with the coordination branch. Only a successful renewal restarts the ten-minute interval. Stop writes immediately on loss, or after three consecutive renewal errors.

Run `node scripts/builder/wait-checks.cjs <sha>` to wait or add `--once` to sample. Exit 0 means green, 1 failure, 2 incomplete or timed out, and 3 lost ownership.
