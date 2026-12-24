# Wait for workflows as well as visible checks

Accepted for the check waiter.

A slow workflow can register jobs after every visible check has passed. Consider pending workflows, count a failed workflow even if it produced no checks, and use the latest equivalent attempt after replacement.

Require two identical completed reads in the normal wait. For a pull request, verify that the successful review workflow and its successful verification job belong to the same GitHub Actions suite on this exact commit. For master, require the same of its Master checks workflow, whose verification job accepts only every full check passed or a proven reuse (reuse-pr-checks.md). Incomplete responses cannot establish success. This replaces the fixed three-minute registration delay.

Run `node scripts/builder/wait-checks.cjs <sha>` to wait or add `--once` to sample. Exit 0 means green, 1 failure and 2 incomplete or timed out.
