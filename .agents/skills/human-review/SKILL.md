---
name: human-review
description: Discover work awaiting your human review or walk through grilling resolutions and Ready PRs step by step with adaptive depth, model-provenance checks, and skill lenses.
disable-model-invocation: true
---

# Human review

Interactive human-in-the-loop review mode for proposed or completed work awaiting human sign-off (Ready PRs from teammates or your own agents, grilling resolutions, or both linked in one pass).

Keep this mode distinct from `/code-review` (AFK two-axis diff audit), `/triage` (raw `needs-triage` requests), `/wayfinder` (unclaimed decision authoring), and `/land-ready` (unclaimed implementation work). Never post to GitHub, close an issue, or merge a PR without explicit human confirmation of the exact draft.

## Steps

### 1. Discover and rank the review target

- Identify the current GitHub user with `gh api user --jq .login`.
- Handle the invocation shape:
  - **Bare (`/human-review`):** Query GitHub via REST (`node scripts/gh-retry.mts` or `gh api`) for (1) open non-draft PRs not yet approved by the current user at `head.sha`, grouped into *Teammates' PRs* and *Your agent-built PRs* (flagging requested reviews and issues authored by the current user), and (2) open grilling or decision issues awaiting review (issues authored by the current user with a resolution comment from another contributor, or open issues where another contributor `@mentioned` the current user for review). Exclude raw `needs-triage`, unclaimed `wayfinder` frontier tickets, and unclaimed `ready-for-agent` build tickets.
  - **Single target (`/human-review #N` or URL):** Resolve `#N` as a PR (`gh pr view`) with fallback to an issue (`gh issue view`).
  - **Batch (`/human-review #A #B #C`):** Resolve every listed target.
- **Auto-pair linked items:** When a PR closes or references a grilling or decision issue (via closing keywords, scoped branch prefix `NN-<slug>`, or explicit link in the PR body), combine them into **one linked single-pass item**.
- **Rank and confirm:** Order multi-item queues by stakes: (1) one-way doors and blockers, (2) linked grilling and PR pairs, (3) remaining items oldest-first. Present the ordered queue and confirm which item to start first.

*Done when:* One active review item (or linked pair) is selected before deep reading begins.

### 2. Load the matching review guide

- **Grilling or decision resolution only:** Read [GRILLING-REVIEW.md](GRILLING-REVIEW.md) and follow it end to end.
- **Ready PR only:** Read [PR-REVIEW.md](PR-REVIEW.md) and follow it end to end.
- **Linked grilling resolution and PR (single pass):** Read both [GRILLING-REVIEW.md](GRILLING-REVIEW.md) and [PR-REVIEW.md](PR-REVIEW.md). Run the Grilling Pre-Flight Audit and Decision Tour inside Layer 1 of the PR walkthrough, then continue through Layers 2 to 5 of the PR so you verify that the PR matches the settled decisions.

*Done when:* Every required guide for the active item is loaded and primary sources (issue, comments, PR diff, linked ADRs, `GLOSSARY.md`) are read via read-only commands.

### 3. Walk the item interactively

- Gather every repo, git, and GitHub fact yourself. Put only judgment calls, stress tests, probes, and skill-lens choices to the human.
- On teammates' work, preserve **Author-Owned** accountability: cite stated rationale verbatim, mark missing rationale as a question for `@<author>` instead of inventing it, and classify every human note as `Back`, `Question`, `Addition` (non-blocking), or `Pushback` (concrete downside).

*Done when:* Every high-stakes decision, uncovered edge, and chosen PR layer or skill lens is settled with the human.

### 4. Draft and confirm GitHub output

- Present a concise shared-understanding summary and the exact drafted GitHub review or issue comment (Approve, Comment, Request Changes, issue sign-off comment, or merge readiness note).
- Wait for explicit human approval of the exact text and action before running any write command (`gh pr review`, `gh issue comment`, `gh issue close`, or `gh pr merge`). Follow `docs/agents/issue-tracker.md#cross-author-issue-review` and `docs/agents/git-workflow.md`.

*Done when:* The approved GitHub action completes cleanly, or the human chooses to keep the draft local.

### 5. Check phase boundaries before the next batch item

- If more items remain in the queue or batch, check context load against `.agents/skills/ask-matt/PHASE-BOUNDARIES.md`. Continue in-session when comfortably under ~130k tokens; otherwise print the remaining ordered item numbers and suggest `/clear` so the next item starts in a fresh Smart Zone.

*Done when:* The next item starts in a sharp window or the remaining queue is handed back cleanly.
