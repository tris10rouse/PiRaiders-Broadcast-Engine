# Reuse a pull request's checks when the merged code is identical

Accepted Dec 24, 2026 for master pushes and publishing.

A squash merge of a branch that already holds master's newest commit makes a commit with exactly the files the pull request was tested with. In 39 of the 40 merges before this decision the code was identical, and testing it again took 29% of the machine time.

`master-checks.yml` runs on every master push. Its `reuse` job asks `node scripts/release-publish.cjs reuse --sha <sha>`. Every full check is skipped only when all of this is proven (`scripts/lib/check-reuse.cjs`):

- The commit has one parent and is the merge of exactly one pull request into master from this repository, never a fork.
- The pull request's last commit has the same git tree, and holds the parent, so its workflow files were the same too.
- The newest Review checks run on that commit passed no more than 24 hours before the merge.
- Every full check of that run passed, none skipped. A pull request that only needed lighter checks proves nothing.

Anything else, or an answer from GitHub that can't be read, runs every check on master. The publish decision trusts none of this: it proves the match again itself and stops with `PUBLISH_REUSE_UNPROVEN` if it can't. Publishing still builds the release from the master commit.

When results were reused, the evidence and the development ZIP are on the pull request's run.
