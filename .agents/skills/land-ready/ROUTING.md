# Land Ready: Ordering, Seats, Compute, and Retro Routing

Disclosed reference for [`SKILL.md`](SKILL.md). Consult only at the steps that point here.

## 1. Value ordering and dynamic waiting queue (Step 1 & Step 4)

Rank open `ready-for-agent` tickets using three ordered keys:

1. **Compounding leverage / unblocking:** tickets with open dependents (`blocking > 0`) or tooling/verification wins that accelerate later tickets in the batch rank first.
2. **Product / readiness value:** tickets unblocking the next delivery milestone or closing high-risk operational hazards rank next.
3. **File disjointness & clean stacking:** parallelize file-disjoint tickets; serialize or stack tickets touching overlapping files onto the upstream ticket's two-way-door PR branch once PR-Ready + CI green.

Between waves (and whenever the human selects `Publish & queue` at Contact Point 2), re-fetch open `ready-for-agent` issues and re-rank the **waiting** queue. Externally filed mid-run tickets get a brief trade-off, test-seam, and claim confirmation before launch. Keep running threads uninterrupted unless a new discovery invalidates their base assumption (**stop-the-line**) or the human explicitly requests preemption.

## 2. Logical roles and `.scratch/personal/HOST-PROFILE.md` (Step 1 & Step 3)

Tracked repository files stay vendor-neutral and hardware-agnostic. Store machine-local host capacity snapshots, calibrated compute caps, and seat mappings in untracked `.scratch/personal/HOST-PROFILE.md` (resolved as an absolute path from the primary checkout):

- `Conductor` (high-level planning, routing, receipts)
- `Scout` (optional read-only exploration into `<run-dir>/explore-map.md`)
- `Standard Implementer` / `Hard-UI Implementer` (upfront complexity triage: >2 stack layers, complex UI, or complex concurrency/crypto/auth/privacy state machines route to `Hard-UI`)
- `Standards Reviewer` & `Spec Reviewer` (cross-family independent from implementer and fixer per `docs/agents/code-review.md`)
- `Fixer` (distinct model family from the sole reviewer / sole re-checker)
- `Retro` (structured Beat-1 audit)

**Lazy bootstrap, catalog checks, and research-backed refresh:** If `.scratch/personal/HOST-PROFILE.md` is absent on this machine, probe `t3_environment_read` and the full `orchestrator_capabilities` catalog and offer two paths inside Contact Point 1: (a) **quick seed** from the human's preferred live seats right now, or (b) **researched bootstrap** dispatching a read-only `/research` pass across the exact live catalog. Prioritize real-world practitioner reports and independent agentic evaluations (speed, tool-calling reliability, quirks, and hidden failure modes) alongside provider billing/subscription rules and rate-limit tiers, treating official model cards and vendor benchmarks as secondary reference, to propose an evidence-backed role-to-seat table and record a `lastResearched` date. On subsequent runs, compare recorded `host`, `cpuCount`, `memoryTotalGb`, enabled `providerInstanceIds`, and every pinned model ID against live probes: auto-refresh drifted hardware/provider snapshots immediately, flag any removed pinned model ID, and emit one `> [!NOTE]` callout at the top of Contact Point 1 showing the exact before → after delta. Never silently overwrite curated seat picks; when new catalog models appear or `lastResearched` is older than ~30 days, include a one-line offer inside that callout to run a background `/research` seat refresh. Keep live CPU/RAM pressure out of the file; always read it fresh from `t3_environment_read`. Each machine (laptop, WSL, Modal devbox) owns its own `.scratch/personal/HOST-PROFILE.md`.

**Quota posture & failover:**
- Accept an optional 1-line quota note or usage screenshot at Contact Point 1 (and ask for a fresh screenshot mid-run whenever unexpected limits hit or a reset window rolls over).
- **Drain-expiring-first:** among eligible seats in the same family, spend the seat with the earliest reset window and real remaining quota before touching fresh reserves.
- **Scarce-pool protection:** when a model family is down to one remaining weekly seat, shift routine two-way-door reviews and per-ticket retros to healthy cross-family seats while preserving 3-way or 2-way family independence (`Implementer` ≠ `Standards` / `Spec` / `Fixer`).
- **Live failover:**
  - `delegate_task` child hits quota/rate limit → call `task_cancel(taskId)` immediately (blocking stale `limit-resume`), record `{ instanceId, family, coolDownUntil }` in the run ledger, and launch the next open cross-family seat.
  - Persistent worktree thread (`t3_thread_launch`) hits quota/rate limit → record cooldown and call `t3_thread_configure(threadId, modelSelection: ...)` to hot-swap seats in place on the same worktree. Below ~120k–130k tokens, resume with normal `t3_thread_send` (provider context handoff); near ~150k tokens, extract a 3–5 bullet discovered-gotchas note (via `t3_thread_read` or `<run-dir>/handoff-<N>.md`) and wake with `t3_thread_send(..., freshContext: true)` plus the gotchas, branch, `git diff`, and remaining acceptance criteria pointers.
  - Crossing the quota floor in `HOST-PROFILE.md` downgrades subsequent reviews from `Full` to `Light` gear automatically. If all eligible seats are cooled down, persist the ledger and pause with the earliest reset time.

## 3. Compute buckets and 3-level backpressure ladder (Step 2)

Read calibrated `Light / Medium / Heavy` caps from `.scratch/personal/HOST-PROFILE.md` (falling back to the conservative defaults below when absent) and call `t3_environment_read` live before every launch or heavy verification.

| Bucket | Workload examples | Conservative default cap (calibrated in `HOST-PROFILE.md`) |
|---|---|---|
| **Light** | Docs, Markdown, Python stdlib tests, small Node script tests | Up to 2–3 concurrent worktree threads |
| **Medium** | Targeted backend or frontend unit tests, lint checks | Max 2 concurrent while `memoryAvailableGb >= 3.5` and `pressure.memory == "none"` |
| **Heavy** | Full `node scripts/check.mts`, end-to-end smoke, container + headless browser suites | Strictly **1 serial slot** locally (Draft-PR CI offload eliminates most local Heavy runs) |

**Backpressure ladder when saturation hits:**
1. **Level 1 (Admission pause):** If `pressure.memory != "none"`, `memoryAvailableGb < 2.0`, or `cpuUsedPercent > 85%`, hold new launches until active checks clear; prune only orphaned stopped test containers if RAM stays pinned after runs complete.
2. **Level 2 (Degrade to serial without breaking open threads):** Pause lower-leverage turns and stop active heavy child processes (compilers/Docker/browsers) so the highest-leverage ticket finishes solo. Keep bound worktrees of open/unsettled threads intact on disk until PR merge.
3. **Level 3 (Multi-machine overflow):** Check `t3_environment_links`. If a linked remote host is online, compare `t3_environment_read(environmentId)` and route heavy worktrees (`environmentId`) or `t3_thread_handoff` to the least-loaded host. If a configured cloud devbox is sleeping and local pressure persists (or Contact Point 1 sees multiple Heavy tickets), ask **one yes/no permission prompt** before waking it, dispatch overflow worktrees using that host's local `.scratch/personal/HOST-PROFILE.md`, and put it back to sleep once all devbox threads reach PR-Ready + Beat-1 retro routed. Keep first-time cold onboarding strictly human-only.

## 4. Beat-1 structured retro schema and routing table (Step 5)

Request structured JSON via `t3_thread_send(..., outputSchema: ...)` with one array `findings[]` where each item contains:
- `findingId` (string), `category` (`navigation | automated-check | coding-standard | agents-md | tool-economy | no-op | information-access | recurring-defect`)
- `severity` (`high | medium | low`), `recurringClass` (boolean; true when observed ≥2 times across any severity → recommend `/correct`)
- `targetSurface` (files, scripts, skills, or subsystem touched)
- `badExample` (concrete observed failure from this ticket's run) & `validExample` (acceptable pattern to preserve)
- `summary` (1–2 sentences), `recommendedSkill` (`/implement | /correct | /grill-with-docs | /land-ready`), `recommendedLabel` (closed set from `docs/agents/triage-labels.md`)

Drop any candidate lacking concrete `badExample` + `validExample` into the ledger as `explicit-skip`. Route every surviving finding in order:

| Match against live ledger + all open GitHub issues | Action | Human prompt? |
|---|---|---|
| Matches an active **running parallel thread** | Default: `t3_thread_send(mode: "queue")` for pre-review scope check (*fix if in ticket scope; else reply `OUT_OF_SCOPE` for re-routing*). Use `mode: "steer"` strictly on **stop-the-line invalidations**. | No |
| Matches a **waiting open issue** (queued `ready-for-agent` or open standing docket) | Append `Bad`/`Valid` addendum to launch brief (if queued) and post concise evidence comment via `node scripts/gh-retry.mts`. | No |
| **Completely new** (no running thread, no open issue, not previously skipped in ledger) | Launch any newly unblocked frontier wave first, then present **one batched Contact Point 2 prompt** per ticket (`Publish & queue` / `Publish to backlog` / `Edit` / `Skip`). Record skips in ledger. | Yes (Contact Point 2) |
