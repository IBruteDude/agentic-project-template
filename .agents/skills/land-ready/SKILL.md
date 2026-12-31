---
name: land-ready
description: Orchestrate 1..N ready-for-agent tickets from pre-flight brief through delegated implementation, review gears, non-blocking PRs, and two-beat retro routing.
disable-model-invocation: true
---

# Land Ready

Drive `1..N` open `ready-for-agent` tickets through delegated implementation, cross-model `/code-review`, non-blocking Draft-to-Ready PRs (or stacked PRs), and two-beat `/retro` routing while keeping the Conductor out of the implementation trenches.

Keep all vendor and model choices out of this skill; resolve per-host compute budgets and concrete seats from optional machine-local `.scratch/personal/HOST-PROFILE.md` (see [ROUTING.md](ROUTING.md)). Authoritative repository rules live in `docs/agents/git-workflow.md`, `docs/agents/code-review.md`, `docs/agents/retro.md`, `docs/agents/issue-tracker.md`, `docs/agents/toolchain.md`, and `docs/agents/triage-labels.md`.

## Steps

### 1. Discover frontier and present Contact Point 1

- Fetch open `ready-for-agent` issues (and open `ready-for-human` issues plus standing dockets for retro-target awareness) with `node scripts/gh-retry.mts` using the REST fallback in `docs/agents/issue-tracker.md`, inspecting native `blocked_by` edges and touched-file overlaps.
- Inspect host capacity (`t3_environment_read`), linked machines (`t3_environment_links`), available providers (`orchestrator_capabilities`), and `.scratch/personal/HOST-PROFILE.md` (bootstrap lazily if absent, or auto-refresh drifted host/provider snapshots with a `> [!NOTE]` delta callout at the top of Contact Point 1 per [ROUTING.md](ROUTING.md)).
- Create a gitignored run directory under the primary checkout (`<primary-checkout>/.scratch/personal/runs/queue-<date>/`) holding the run ledger (`ledger.json`), exploration map, and verbose logs, and pass its resolved absolute path to every worker.
- Optionally dispatch a read-only `Scout` (`ROUTING.md`) into `<run-dir>/explore-map.md` when multi-ticket exploration would otherwise bloat the Conductor.
- Rank candidates by **leverage** → product/readiness value → file disjointness per [ROUTING.md](ROUTING.md), and present **Contact Point 1** in one compact brief:
  1. Proposed execution order, wave/stack plan, and any non-obvious trade-offs.
  2. Proposed `/tdd` test seams (`Seam | Catches | Misses`) per ticket so workers never stall mid-slice.
  3. Active review gear (`Full` or `Light`) and run seat map (incorporating any quota screenshot or note from the human).
  4. One-shot run authorization covering: claiming listed unassigned issues (`@me`), spawning per-ticket worktree threads (`t3_thread_launch` when `N >= 2`), ticket commits, scoped-branch pushes, Draft/Ready PR creation and stacking, and concise retro-evidence comments on already-open waiting issues. (Human always retains squash-merge approval on `main`.)

*Done when:* Human explicitly approves Contact Point 1, every approved ticket is assigned `@me`, and the ledger records the authorized frontier.

### 2. Launch the thin-Conductor frontier

- Keep the Conductor strictly high-level: delegate all code writing, debugging, and review fixes. Pass context pointers (issue number, canon docs, pre-agreed seams, external log path) and collect structured receipts only.
- Choose the execution primitive by queue size:
  - **Multi-ticket runs (`N >= 2`):** Launch each ready ticket in its own top-level worktree thread via `t3_thread_launch` (`workspaceStrategy: { type: "worktree", baseRef: ... }`), titled `↳ #<N> — <short title>`. Independent tickets branch from `origin/main` (`startFromOrigin: true`); dependents stack onto their upstream PR's local branch (`startFromOrigin: false`).
  - **Single-ticket runs (`N = 1`):** Keep one top-level Conductor thread and dispatch a `delegate_task` implementer (and later fixer) on a clean scoped branch/worktree.
- Gate every launch on the compute buckets and 3-level backpressure ladder in [ROUTING.md](ROUTING.md) (including permission-gated Modal devbox `--mode wake` / `--mode sleep` when local pressure persists).
- Any ticket modifying steering policy (`AGENTS.md`, `docs/agents/*` policy rules, repo skills, or `suppressions.json`) pauses *only itself* for pre-edit `node scripts/diff-preview.mts` approval while sibling tickets keep running.

*Done when:* Unblocked tickets up to compute capacity are running with resolved external log paths and recorded `threadId` / `taskId` entries in the ledger.

### 3. Implement, run touched-scope checks, and drive review gears

- Each implementer runs `/tdd` at the pre-agreed seams, optional post-green `code-simplification`, and fast touched-scope verification from `docs/agents/toolchain.md` (fast root guards plus the exact touched stack's inner-loop checks), redirecting verbose stdout to `<run-dir>`.
- Wait for **all** parallel cross-model `/code-review` axes (`Standards` + `Spec`, read-only `delegate_task`, explicit `<base-sha>...<tip-sha>`) and any risk-gated specialist passes, then execute the active `Full` or `Light` review gear, single-fixer pass, and any-severity scope/intent escalation strictly per `docs/agents/code-review.md`.
- On quota or rate-limit errors, run the failover protocol in [ROUTING.md](ROUTING.md) (`task_cancel` + cooldown for delegates; `t3_thread_configure` hot-swap for worktree threads; ask for a fresh usage screenshot when headroom is uncertain).

*Done when:* The active review gear passes clean and fast touched-scope checks exit 0 on the final `HEAD` SHA.

### 4. Push Draft PR, verify CI, and advance non-blocking frontier

- Verify `git config user.name` against root `AUTHORS`, commit on `NN-<slug>` with conventional message + `Assisted-by:` / `Reviewed-by:` footers, push, and open a **Draft PR** targeting `main` (or the upstream PR branch with the 2-line stack header from `docs/agents/git-workflow.md`) written to `/pr` + `technical-writing`. Link via `link_pull_request` and monitor via `watch_pull_request`.
- Let GitHub Actions `repo-checks` execute the single full `node scripts/check.mts` on the Draft PR (for any base branch). If CI fails, fix on the Draft PR branch and re-verify until green.
- Once CI is green, mark the PR **Ready for Human Review**. Stop before merging to `main`.
- Immediately unblock dependent tickets (stacking onto this PR's branch) and re-check open `ready-for-agent` issues on GitHub between waves to dynamically re-rank **waiting** tickets (with a quick mini-brief if the human filed a brand-new issue externally). Never auto-preempt a running thread unless a stop-the-line invalidation occurs or the human asks.

*Done when:* PR is Ready with green CI, and any newly unblocked frontier wave is launched before pausing for Contact Point 2.

### 5. Run Beat-1 execution `/retro` and route every finding

- Run a structured Beat-1 `/retro` turn inside the PR-Ready ticket thread (`t3_thread_send` with the `outputSchema` in [ROUTING.md](ROUTING.md)) while under ~130k tokens to preserve the primary source; fall back to a fresh read-only subagent reading its thread log if heavier.
- Enforce the `Bad` + `Valid` evidence bar (`docs/agents/retro.md`), flag recurring defect classes (≥2 occurrences, any severity) for `/correct`, and route **every** surviving finding per [ROUTING.md](ROUTING.md):
  - **Running parallel thread owns target:** `t3_thread_send(mode: "queue")` for pre-review pickup (with scope check), or `mode: "steer"` strictly on stop-the-line invalidations.
  - **Waiting open issue owns target:** append to launch brief (if queued) and post a concise evidence comment via `node scripts/gh-retry.mts`.
  - **Completely new → Contact Point 2:** after launching any unblocked next wave, present **one** batched prompt per ticket (`Publish & queue` / `Publish to backlog` / `Edit` / `Skip`) and record skips in the ledger so later retros never re-ask.

*Done when:* Every evidence-backed finding is accounted for in `{sent-to-running, routed-to-waiting, surfaced-to-human, explicit-skip}` and all accepted publications are filed with closed-set labels (`docs/agents/triage-labels.md`).

### 6. Guard Conductor context between waves

- Between waves, run the `.agents/skills/ask-matt/PHASE-BOUNDARIES.md` tree on the Conductor thread itself. Keep raw command output and full diffs out of the Conductor; hand off or compact cleanly if approaching the ~150k smart zone.

### 7. Beat-2 post-merge delta, cleanup, and settle

- Keep each ticket's bound worktree and `↳ #<N> — <short title>` thread **unsettled** until its PR merges so retroactive human interception works cleanly (if you steer a PR-Ready ticket, re-run touched-scope checks, push, and rebase any stacked child branches onto the updated tip).
- After the human approves and lands the PR (squash-merge, bottom-up for stacks per `docs/agents/git-workflow.md`), run a brief Beat-2 delta if human PR review comments added new findings, close out all retro exits, call `unwatch_pull_request`, remove the local worktree and merged branch, run `git fetch --prune`, and settle the thread via `t3_thread_organize(action: "settle")`.
- If a Modal devbox was woken for this run, run `--mode sleep` once all devbox threads reach PR-Ready + Beat-1 retro routed.

*Done when:* Merged worktrees and branches are removed, all retro exits are resolved, devbox (if woken) is sleeping, and ticket threads are settled.
