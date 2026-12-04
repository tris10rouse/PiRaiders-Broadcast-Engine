# Exclusive GitHub agent lease protocol

**Status:** Adopted. Since Q-102 (2026-12-04) a builder run holds a **per-row claim** (section "Per-row claims"), so up to `Builders: N` runs write at once in different Areas; the exclusive lease described first is kept for a write that belongs to no queue row, and the two refuse each other.
**Coordination branch:** coordination/agent-lease
**Files on that branch only:** agent/lease.json (the exclusive lease) and agent/claims/<row>.json (one per claimed row)

## Why this is necessary

ChatGPT scheduled sessions may overlap with an existing agent session or a second manual coding agent. GitHub Actions concurrency controls only workflows started by GitHub Actions. The coordination branch is the shared lease record across otherwise separate coding environments. These rules are a **cooperative writer mutex**; they prevent participating agents from colliding, not arbitrary GitHub users or tools that intentionally bypass them.

## Before a write that belongs to no queue row (the exclusive lease)

A builder run working on a queue row holds a per-row claim instead (section "Per-row claims") and does not take this lease. The steps below are for a write that belongs to no row (the owner's "set builders to N", a queue row he asks the orchestrator for), including branch creation and PR merge. **An active lease owned by `row-claims` means row claims are live:** the exclusive writer stops (step 2), and a run holding its own claim does not stop for it.

1. Read this protocol and the coordination branch HEAD, then read agent/lease.json pinned to that exact commit SHA.
2. If the lease is active and expires in the future (owned by a run, or by `row-claims` while claims are live), the exclusive writer must **STOP all writes**, including branches, issues, commits, PRs, merges and workflow dispatches. Read-only analysis is permitted; end the run without spinning up another writer.
3. If idle or expired, claim a lease with a **unique owner ID** and increasing **fencing token**. Create a new Git tree using the observed coordination commit's tree as base; create a new commit with the observed coordination HEAD as its sole parent; update refs/heads/coordination/agent-lease with force:false. If the ref update fails (409 or 422), another agent won: discard the attempt and STOP writes. Never force-push this ref.
4. Store owner and fence in the current agent's own run context. Do not reuse them in another hourly scheduled run.
5. Before every mutating batch, fetch a fresh lease and verify owner, fence and expiry. Renew at least every 15 minutes, or sooner if a long operation is about to start. A 90-minute lease is the normal default. Do not make mutations if lock verification/heartbeat fails, even if the underlying GitHub operation would otherwise succeed.
6. After work, release by the same compare-and-fast-forward protocol. If a session crashes, the lease expires. New agents may reclaim only after the expiry and must increment fence. If the original session wakes up, it must stop all writes, detect lost ownership and abandon its old task.
7. Use distinct feature branches for independent tasks, review CI before PR merge, and avoid updating master without a validated lease. Do not use force on source-code branches.

## GitHub REST/Node client

Node 22+ with a scoped token exposing repository contents write access:
    
    node scripts/agent-lease.mjs status
    node scripts/agent-lease.mjs acquire --task BE-001 --branch feature/be-001
    node scripts/agent-lease.mjs assert --owner "returned-owner" --fence 1
    node scripts/agent-lease.mjs heartbeat --owner "returned-owner" --fence 1
    node scripts/agent-lease.mjs release --owner "returned-owner" --fence 1

GITHUB_TOKEN or GH_TOKEN must be in the environment. No credentials belong in commits or logs. Acquire generates an owner identifier; preserve the returned fence until release. Exit code 3 means another agent is active or a Git ref race occurred. The local script only accesses the dedicated coordination branch, not application code.

## ChatGPT / GitHub connector agents

When no Node environment or token exists, use the connected GitHub actions to perform the same steps: read exact coordination HEAD and tree; read lease pinned to that commit; run the pure state logic above; create_tree; create_commit(parent=observed head); update_ref(force=false, expected_sha=observed head). Verify via a fresh read. To release or renew, repeat under current ownership. Never simply edit agent/lease.json via a normal file update with no observed head/fast-forward check.

## Per-row claims (adopted: Q-094, parts Q-101 and Q-102)

`scripts/builder/claims.mjs` (rules in `scripts/lib/row-claims.mjs`) keeps one claim file per queue row, `agent/claims/<row>.json` (row, Area, owner, fence, branch, heartbeat, expiry), on this same coordination branch, written by the same compare-and-fast-forward commit. One branch means one atomic step checks the Area rule (two live claims never share an Area; Build and CI count as one), the `Builders: N` count and the exclusive lease. A claim is the departure from the parent row's words (a ref per row): a file per row on the one branch, so those three checks stay one compare-and-swap.

- **A run** (AGENTS.md › A run): `pick` (what to take: a dead run's row to resume first, else the first free row in `queue/ORDER.md` whose Area no live claim holds), then `claim <row> --branch <branch>`; renew at least every 15 minutes and before every push (`wait-checks.cjs` renews while it waits); release at the end, also on failure. Exit 3 `RACE_LOST`, `CLAIM_BUSY` or `AREA_BUSY` straight after the run's own pick (the same event, two runs after one row, shows as any of the three): pick again, at most 3 times, then end with one line. Exit 3 `BUILDERS_FULL` or `LEASE_BUSY`, or a pick that answers `full` or `lease`: end with one line. Exit 3 from renew or assert: the claim is lost, stop all writes. Exit 1: fail closed.
- **The queue is master's.** Every command line fetches the remote's master and reads `queue/ORDER.md`, the todo rows' Areas and `Builders: N` from that commit, whatever the checkout is on, so a run's queue is current master when it picks, claims, renews or releases. Master that cannot be fetched, or without `queue/ORDER.md`, fails closed (`QUEUE_UNREADABLE`), except that renew and release go ahead without removing dead claims and say so (`warning`). `claim <row> --queue worktree` reads the checkout's queue (a fix-now row not on master yet; `Builders: N` still master's) and says so (`warning`); a flag without its value, `--queue worktree` on any other command, or `--builders` is refused (`USAGE`) unless `--test` (tests only) is given. When renew, assert or release finds the claim gone (taken over), the checkout's owner file is removed.
- **Old and new never both own a row.** While any claim is live, `agent/lease.json` reads active with owner `row-claims` until the latest live claim's expiry, so the exclusive `acquire` refuses; while a run holds the exclusive lease, no claim is taken and every renew or assert of a standing claim refuses (`LEASE_NOT_HELD`). The fence is one counter for both. A run that died holding the exclusive lease with a row is offered by `pick` as a row to resume, like a dead claim.
- **Dead claims.** A claim whose expiry has passed is dead. A dead claim is taken over first only while its row is still in `queue/todo/` (new fence, its branch named); dead claims whose row has left it are removed in the same commit as the next claim, renew or release by any run. An expired claim nobody has taken over can still be released by its own owner (that only frees the row); renew and assert refuse it. A claim more than twice its expiry ahead counts as dead.
- **Fail closed.** One malformed or stray file under `agent/claims/` makes every command fail closed (`CORRUPT_LEASE`) until `claims.mjs repair <row or path>` removes that one file (the owner's approval in Q-101; it never removes a valid claim).
- **The exclusive lease** (`lease-git.mjs`, the steps at the top of this document) is for a write that belongs to no queue row (the owner's "set builders to N", a queue row he asks the orchestrator for). AGENTS.md, this document and CI workflows change only under a claim on a Build or CI row or under the exclusive lease, so two runs never change the rules at once.
- Each run works in its own clone or worktree, whose git dir keeps its owner file (`builder-claim.json`); two runs never share a checkout.

## Recovery and audit

- The lease branch is separate from master and is never merged into product code. It preserves a Git commit audit of acquisitions, renewals, recoveries and releases.
- Lease status is not a progress tracker; canonical tasks live in docs/planning/IMPLEMENTATION_BACKLOG.md and code in feature branches/PRs.
- If the lock branch is missing, malformed or unreachable: **fail closed**. Do not silently create a replacement or ignore it.
- A crashed agent's unmerged feature branch may remain. New owner must inspect it and open PRs before duplicating work. A stale original owner must never finish a push or merge after losing its lease.
- Clock skew: GitHub ref compare-and-fast-forward prevents two simultaneous claims. Long-running sessions must check against a fresh lock record; if their local clock is unreliable, stop and investigate.
- No production Daktronics machine changes without human approval. No automatic PR merge unless software tests pass and the implementation is fully evaluated.

## Limitations

This lock coordinates cooperating agents, not browser sessions, forks, manual Git pushes or malicious clients. It cannot stop an already-running process that ignores lease expiry. It does not replace secure credentials, branch protection, code review or hardware testing. A branch ref fast-forward is atomic per GitHub's documented semantics.
