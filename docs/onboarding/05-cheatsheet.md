# Workflow cheatsheet

Quick reference for skills, git lanes, GitHub labels, and workflow vocabulary. For full agent rules, follow the linked source of truth in each section.

## Which skill or path fits my situation?

Full skill inventory and vendor boundaries live in [docs/agents/skills-map.md](../agents/skills-map.md) and [ask-matt](../../.agents/skills/ask-matt/SKILL.md).

| Situation | Reach for | Who invokes it |
| --- | --- | --- |
| I am lost and do not know which workflow fits | `/ask-matt` (Matt flows) or [skills-map.md](../agents/skills-map.md) (`pstack`, Addy, repo-owned) | You |
| An agent reply is confusing or full of jargon | `/wait-what` | You |
| Huge, foggy multi-session effort | `/wayfinder` | You |
| Clear idea or feature in this repo | `/grill-with-docs` | You |
| Decision blocked on someone else's input | `/to-questionnaire` | You |
| Need external primary-source facts (AFK) | `/research` | You or agent |
| Need a cheap runnable UI or logic check | `/prototype` | You or agent |
| Turn an agreed design into a buildable plan | `/to-spec` then `/to-tickets` | You |
| Build one ticket (or a whole spec in parallel) | `/implement` or `/implement-spec` | You |
| Land 1..N `ready-for-agent` tickets end to end | `/land-ready` | You |
| Build or fix behavior test-first | `/tdd` | You or agent |
| Incoming raw bug reports or feature requests | `/triage` | You |
| Hard bug, flake, or regression | `/diagnosing-bugs` | You or agent |
| Understand how code works or where a change belongs | `/how` | You (`pstack`) |
| Check what a change could break beyond the diff | `/blast-radius` | You (`pstack`) |
| Clean up code clarity after tests pass | `code-simplification` | You or agent |
| Pre-PR two-axis review (Standards and Spec) | `/code-review` | You or agent |
| Discover work awaiting your review or walk through grilling resolutions and Ready PRs step by step | `/human-review` | You |
| Write a PR description | `/pr` (structure) + `/technical-writing` (prose) | Agent or you |
| Remove AI tells from prose or docs | `/unslop` | You (`pstack`) |
| Fix a repeating mistake structurally | `/correct` (or `/retro` after a session) | You |
| Adopt ART into a repo or pull workflow updates from `IBruteDude/art` | `/art-sync` | You |
| Push a generic workflow improvement back to `IBruteDude/art` | `/art-upstream` | You |
| High-risk security, UI, accessibility, or API diff | `security-and-hardening`, `frontend-ui-engineering`, `accessibility-engineering`, `api-and-interface-design`, `doubt-driven-development`, `source-driven-development` | Agent (or you) |
| Inventing or splitting categories, states, or tiers | `taxonomy-carving` | Agent (or you) |
| Move work to another client, directory, or teammate | `/handoff` | You |

## Git lanes at a glance

Full rules live in [docs/agents/git-workflow.md](../agents/git-workflow.md). Work in one lane at a time.

| Lane | Branch pattern | Commit approval | Push and PR |
| --- | --- | --- | --- |
| Primary | `main` (protected) | Separate explicit confirmation (exception only) | Never direct-pushed; PR squash merge only |
| Scoped | `NN-<title-slug>` (or `<user>/NN-<slug>` on multi-assignee issues) | Explicit human approval per commit (except eligible `/implement-spec` or `/land-ready` runs) | Commit approval on a pre-authorized scoped branch carries push approval; PR targets `main` |
| Personal | `personal/<user>/<topic>` plus `.scratch/personal/` | Local draft commits allowed without prompt | Never pushed, never opened as a PR; promote cleanly to a scoped branch if needed |

## Closed GitHub label set

Full tracker rules live in [docs/agents/issue-tracker.md](../agents/issue-tracker.md) and [docs/agents/triage-labels.md](../agents/triage-labels.md). Propose any new label in an issue body and wait for approval before adding it.

| Label group | Allowed labels | Rule |
| --- | --- | --- |
| Wayfinder planning | `wayfinder:map`, `wayfinder:grilling`, `wayfinder:research`, `wayfinder:prototype`, `wayfinder:task` | Planning maps and decision tickets only; never add triage labels here |
| Triage and delivery | `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix` | Issue tracker only; leave PRs unlabeled unless explicitly asked |

## Language and verification rules

- **Language:** Talk to agents in any language; write all committed code, commits, issues, PRs, ADRs, glossary entries, and docs in English (see [CODING_STANDARDS.md](../../CODING_STANDARDS.md)).
- **Pre-commit check:** Run `node scripts/check.mts` before every commit or PR, including Markdown-only edits (see [docs/agents/toolchain.md](../agents/toolchain.md)).
- **Human identity:** Every commit `Author:` must match a handle in root [AUTHORS](../../AUTHORS) using `<handle>@users.noreply.github.com`.

## Workflow glossary

These are workflow and tooling terms only. For repository-specific domain terms, read [GLOSSARY.md](../../GLOSSARY.md).

- **ADR (Architecture Decision Record):** A numbered Markdown file under `docs/adr/` recording a decision that is hard to reverse, surprising without context, and the result of a real trade-off.
- **AFK (Away from keyboard):** Bounded work an agent executes autonomously without live human steering, such as primary-source research or a fully specified implementation ticket.
- **Fog of war:** Known in-scope questions listed under `Not yet specified` on a Wayfinder map that are not yet sharp enough to become tickets.
- **Frontier:** The set of open, unblocked, unassigned child tickets on a map or spec that can be claimed right now.
- **HITL (Human in the loop):** Interactive work that requires live human judgment and answers, such as grilling, prototype reviews, and approvals.
- **Lane:** One of three Git working modes (`main`, scoped `NN-<slug>`, or local-only `personal/<user>/<topic>`).
- **Phase boundary:** The natural break between two stages of work (such as grilling and spec writing), where you choose Continue, `/clear`, `/handoff`, Subagent, or `/compact`.
- **Skill:** A reusable Markdown workflow stored in `.agents/skills/` that guides how an agent executes a task.
- **Smart zone:** The early part of a session (roughly 150k tokens) where the agent stays sharp before accumulated context causes drift.
- **Wayfinder:** A planning workflow that maps a large, foggy multi-session effort as a parent GitHub issue (`wayfinder:map`) with child decision tickets.
- **Worktree:** A linked Git checkout folder sharing repository history so you can work on a second branch without disturbing your primary checkout.
