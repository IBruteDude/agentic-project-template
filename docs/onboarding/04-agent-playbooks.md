# Agent playbooks

Use these five playbooks for everyday work. Each playbook gives you a copy-paste prompt and tells you what the agent should do in return.

## Playbook 1: Claim and work an open frontier ticket

A **frontier ticket** is an open, unassigned child issue whose blockers are all closed. Always assign yourself on GitHub before starting work so parallel sessions skip it.

1. Open the map or delivery index on GitHub and find an unassigned ticket with zero open blockers.
2. Assign it to yourself on GitHub (or let the agent run `gh issue edit <number> --add-assignee @me` as its first action).
3. Start a fresh agent session and paste:

```text
Work on GitHub issue #<number>.
Read the issue, its parent map or spec, and any linked ADRs first.
Confirm it is assigned to me and has zero open blockers before starting.
Follow the exact skill matching its label (wayfinder:grilling, wayfinder:research,
wayfinder:prototype, wayfinder:task, or ready-for-agent).
```

**What to expect back:**

- On a `wayfinder:grilling` ticket, the agent reads `GLOSSARY.md` and relevant ADRs, then asks you round 1 of the decision frontier with a recommended answer on every question.
- On a `wayfinder:research` ticket, the agent runs an AFK research pass against primary sources and saves a cited Markdown report on a retained issue-numbered branch `NN-<title-slug>` (pushed to `origin` with no PR, per [docs/agents/git-workflow.md](../agents/git-workflow.md)).
- On a `wayfinder:prototype` ticket, the agent builds a cheap throwaway artifact on a retained issue-numbered branch `NN-<title-slug>` (pushed to `origin` with no PR) so you can react to concrete behavior before locking the decision.
- On a `wayfinder:task` ticket, the agent runs the prerequisite work (AFK) or hands you a concise human checklist (HITL) to unblock the dependent decision.
- On an implementation ticket, the agent checks `git worktree list` and `git branch -a`, opens a scoped branch `NN-<title-slug>`, and works through TDD slices.

## Playbook 2: Capture a new idea or discovery properly

When you discover a missing decision, a research gap, or a bug during a meeting or session, do not leave it buried in chat and do not invent custom ticket metadata fields (`Owner`, `Priority`, `Status` blocks, or extra map sections). Track relationships through native GitHub sub-issues, native `blocked_by` edges, assignees (claims only), and the closed label set (see [docs/agents/issue-tracker.md](../agents/issue-tracker.md)).

Paste this prompt into your AI workspace:

```text
I found a new question or discovery:
"<describe the discovery in 2 to 4 plain sentences>"

Check open wayfinder:map issues and open tickets for duplicates first.
Do not decide the answer for me and do not create or edit any GitHub issue yet.
Tell me:
1. Whether an existing issue already covers this.
2. Which active map it belongs under (or whether it should be standalone or out of scope).
3. Which exact label fits (wayfinder:grilling, wayfinder:research, wayfinder:prototype,
   wayfinder:task, or needs-triage) and why.
4. Which existing issues block it or are blocked by it.
Draft the proposed issue body and parent-map update for my approval.
```

**Classification guardrails to double-check before approving:**

- **`wayfinder:grilling` (HITL):** The team must choose or define something. Never let an agent answer this alone.
- **`wayfinder:research` (AFK):** An agent investigates public docs, APIs, or repo knowledge and writes a cited report on a retained issue-numbered branch `NN-<title-slug>` (pushed to `origin` without a PR, per [docs/agents/git-workflow.md](../agents/git-workflow.md)).
- **`wayfinder:task` (HITL or AFK):** Manual action needed strictly to unblock a decision (such as provisioning access or gathering external input). Do not use `wayfinder:research` for human outreach, and do not use Wayfinder tickets to execute final deliverables unless the map's `Notes` explicitly say so.
- **`wayfinder:prototype` (HITL):** A throwaway UI or logic sketch needed to judge behavior before deciding.
- **Unassigned frontier:** Leave newly created tickets unassigned until someone actively claims them.

## Playbook 3: Run a grilling session and stay in control

Use `/grill-with-docs` for a single-session idea or feature, and `/wayfinder` grilling tickets for large multi-session maps.

Paste this to start a new single-session design:

```text
/grill-with-docs
I want to design <plain description of the problem or idea>.
Check docs/VISION.md (if present), GLOSSARY.md, and relevant ADRs first.
```

**How to drive the interview:**

- **Facts belong to the agent, decisions belong to you.** If the agent asks a question it could answer by reading the repo or GitHub issues, tell it to look it up itself.
- **Answer by number.** Every question is worded so `yes` accepts the agent's recommended answer (for example: `1. yes, 2. Option B because..., 3. yes`).
- **Use `/wait-what` immediately** if any question feels dense, abstract, or full of unfamiliar terms.
- **Watch domain docs update cleanly.** Terms enter [GLOSSARY.md](../../GLOSSARY.md) only with your explicit approval (four-check gate in [docs/agents/domain.md](../agents/domain.md)). ADRs are offered only when all three criteria hold: hard to reverse, surprising without context, and a real trade-off.
- **Expect a final `xhigh` review before closure.** Before confirming shared understanding, the agent runs `git fetch origin`, checks `origin/main` for collisions, audits the whole conversation for gaps, and runs the documentation check.

## Playbook 4: Ship a change safely (branch, checks, review, PR)

Every repository edit follows the same safety loop (full mechanics live in [docs/agents/git-workflow.md](../agents/git-workflow.md) and [docs/agents/code-review.md](../agents/code-review.md)):

1. **Work on a scoped branch `NN-<title-slug>`.** The slug comes from the GitHub issue title (never placeholders like `fix` or `test`, and never `t3/*`). If your main checkout already holds another active branch, ask the agent to create a linked worktree from `origin/main`. On multi-assignee issues, each contributor works on `<username>/NN-<slug>` and merges into shared `NN-<slug>`.
2. **Verify before claiming done.** Ask the agent to run `node scripts/check.mts` (required even on Markdown-only changes) and report exact pass or fail output.
3. **Run pre-PR `/code-review`.** The agent dispatches two parallel reviewers (`Standards` and `Spec`). On non-trivial diffs in a multi-model client, pick a second model family when prompted so one model does not grade its own work. Fix blocking findings before committing.
4. **Approve the commit explicitly.** For edits to `AGENTS.md`, `docs/agents/*`, repo skills, or `suppressions.json`, the agent shows a pre-edit diff preview first and waits. Before committing on `main` or a scoped branch, the agent shows the staged diff (via `node scripts/diff-preview.mts` for up to 5 files and 200 lines, or your native diff viewer for larger diffs), target branch, verified human `Author:` from [AUTHORS](../../AUTHORS), and proposed conventional commit message (`type(scope): imperative lowercase subject`). Your commit approval on a pre-authorized scoped branch also authorizes pushing that branch.
5. **Open, review, squash-merge, and clean up.** The agent opens a PR using the three-section `/pr` structure (`Summary`, `Evidence`, `Merge Danger`). Reviewers can run `/human-review` to walk through grilling resolutions and Ready PRs step by step. Once approved and CI is green, land via squash merge with an explicit `-t`/`-b` conventional message, then delete the local branch and worktree and run `git fetch --prune`.
6. **Run `/retro` after a build or rocky session.** Before clearing context, run `/retro` so repeating mistakes become deterministic checks or tighter pointers instead of recurring bugs. If a workflow improvement applies to other repositories too, run `/art-upstream`.

## Playbook 5: Manage AI context (Smart zone and phase boundaries)

Early in a session, an AI agent reasons sharply inside its **Smart zone** (roughly 150k tokens on frontier models). As a session grows long with stale command logs and dead ends, attention degrades and the agent starts missing rules.

Make context decisions **at phase boundaries** (between grilling and implementation, or between tickets), never in the middle of a task. Walk Matt Pocock's five-step tree from [PHASE-BOUNDARIES.md](../../.agents/skills/ask-matt/PHASE-BOUNDARIES.md) top to bottom. The first **yes** wins:

1. **Continue:** Does the next phase need this conversation verbatim as a primary source, and do you still have Smart zone room? Stay put (standard for `/grill-with-docs` into `/to-spec` into `/to-tickets`).
2. **`/clear`:** Is everything in this session disposable for what comes next? Clear it. That is the cheapest reset (standard between independent `/implement` tickets).
3. **`/handoff`:** Are you switching clients, switching directories, passing the thread to a teammate, or forking a side task mid-phase? Write a portable handoff file.
4. **Subagent:** Can the next task run tightly scoped and AFK while keeping this session clean (such as a code review or focused lookup)? Dispatch a subagent.
5. **`/compact <focus note>`:** Relevant context, same client, same directory, and you still need to steer? Compact with a short focus note (such as `/compact we are about to run pre-PR code review`) so the summary keeps what matters.

Stay aware of the trade-off: **Continue** keeps the full primary source, while `/compact` and `/handoff` create a shorter, lossy secondary summary. Keep grilling through `/to-tickets` in one unbroken window whenever Smart zone room allows.
