# How this workflow works

This guide explains how work moves in this repository and why we pair human judgment with structured AI agent workflows. Read this first if you are new to this repository or to AI coding agents.

## Why we use structured workflows instead of ad-hoc prompting

Left to ad-hoc prompting, AI agents rush to the first plausible answer, invent jargon, skip edge cases, and bury mistakes in large diffs. This repository installs three pinned open-source skill sets (listed in [skills-lock.json](../../skills-lock.json)) plus repo-owned skills to fix those failure modes:

- **Real engineering, not vibe coding (`mattpocock/skills` and `aihero.dev`).** Skills address four recurring problems: misalignment (fixed by interviewing you before acting), verbosity and jargon drift (fixed by a shared glossary and decision records), broken output (fixed by tight feedback loops and tests), and growing complexity (fixed by explicit specs, code review, and retrospectives).
- **Go deep first, then go fast (`backnotprop/pstack`).** Generating unverified output faster only creates more cleanup later. Our loop is understand, design, prove it works with real commands, and ship. When the same mistake repeats, fix the environment structurally through `/correct` (`Architecture > Types > Lint/CI > Tests > Docs`).
- **Skills encode how senior practitioners work (`addyosmani/agent-skills`).** Tools decide what an agent can read or run. Skills encode how to think through a task and resist shortcuts (such as skipping verification because a change looks small). Twelve Addy Osmani skills act as specialist advisors alongside Matt Pocock's workflow spine.

## How work moves from idea to shipped result

Most work enters through one of three starting points based on how clear the problem is today. Follow the path that matches what you have right now:

```mermaid
flowchart TD
    Start["What arrived?"]
    Start -->|"Huge foggy initiative (multi-session)"| Wayfinder["/wayfinder (decision map on GitHub)"]
    Start -->|"Clear idea or change (one session)"| Grill["/grill-with-docs (sharpen and record terms)"]
    Start -->|"Incoming bug or raw request"| OnRamp["/triage or /diagnosing-bugs"]

    Wayfinder -->|"Map clears"| ToSpec["/to-spec (pointer-first spec)"]
    Grill -->|"Need runnable proof?"| Proto["/prototype (optional)"]
    Proto --> ToSpec
    Grill -->|"Multi-session build"| ToSpec
    Grill -->|"Small single-session task"| Impl["/implement or /implement-spec (TDD)"]

    ToSpec --> ToTickets["/to-tickets (dependency graph)"]
    ToTickets --> Impl
    OnRamp --> Impl

    Impl --> Review["/code-review (Standards and Spec) and /pr"]
    Review --> Retro["/retro (improve agent environment)"]
```

Non-code work follows the same clarity discipline without forcing engineering tickets:

- A large strategic, design, or architectural uncertainty runs as a `/wayfinder` map of decision tickets until the route is clear.
- A single-session design, domain, or documentation change starts in `/grill-with-docs`, records any new domain terms in [GLOSSARY.md](../../GLOSSARY.md) or hard-to-reverse decisions in [docs/adr/](../adr/README.md), and delivers its target artifact directly.
- Primary-source planning, research, and prototype branches stay published on `origin` outside `main` and are linked from their deciding GitHub issue (see [docs/agents/git-workflow.md](../agents/git-workflow.md)).

## What skills are and who invokes them

A **skill** is a Markdown procedure stored under `.agents/skills/` that teaches an agent how to run a specific workflow. Skills split into two groups based on who triggers them:

- **User-invoked skills** run only when you ask for them. They orchestrate flows such as `/wayfinder`, `/grill-with-docs`, `/to-spec`, `/to-tickets`, `/implement`, `/implement-spec`, `/land-ready`, `/human-review`, `/retro`, `/art-sync`, `/art-upstream`, and all 13 `pstack` skills (`/how`, `/blast-radius`, `/unslop`, `/technical-writing`, `/correct`, and the `principle-*` skills).
- **Model-invoked skills** run when you name them or when the agent sees a matching situation. They carry reusable disciplines such as `tdd`, `code-review`, `pr`, `diagnosing-bugs`, `prototype`, `research`, `domain-modeling`, `taxonomy-carving`, and all 12 Addy Osmani specialist skills (`security-and-hardening`, `frontend-ui-engineering`, `accessibility-engineering`, and others).

Two skills help newcomers when they get stuck:

- Run **`/ask-matt`** whenever you do not know which workflow fits your situation. It routes Matt Pocock's workflow spine. Use [docs/agents/skills-map.md](../agents/skills-map.md) to look up `pstack`, Addy Osmani, and repo-owned skills.
- Run **`/wait-what`** the moment an agent reply feels confusing or jargon-heavy. The agent re-explains its last message in plain English using [GLOSSARY.md](../../GLOSSARY.md).

## Human-in-the-loop and away-from-keyboard work

Every ticket or step falls into one of two modes:

- **HITL (human in the loop):** You actively steer the session, answer questions, evaluate prototypes, and make judgment calls. Grilling, prototyping, and approvals are always HITL. An agent must never answer HITL questions on your behalf.
- **AFK (away from keyboard):** The task is bounded tightly enough for an agent to execute on its own and report back with proof. Primary-source `wayfinder:research` investigations, fully specified implementation tickets, and automated test runs are AFK.

## The human and agent contract

The repository runs mechanical checks (branch validation, diff previews, verification scripts, and CI). Humans always own product, business, security, and merge judgment.

| Agent responsibility | Human responsibility |
| --- | --- |
| Read canon (`AGENTS.md`, `docs/VISION.md` when present, `GLOSSARY.md`, ADRs) before proposing changes | Own product direction, priorities, and risk decisions |
| Gather facts from files, git history, GitHub issues, and primary sources | Answer grilling questions and decide trade-offs |
| Draft code, tests, docs, specs, and review findings on scoped branches or worktrees | Claim GitHub tickets by assigning yourself first |
| Present exact diff previews and run `node scripts/check.mts` before claiming done | Approve edits to `AGENTS.md`, `docs/agents/*`, repo skills, and `suppressions.json` |
| Prepare conventional commit messages and PR bodies with human `Author:` identity | Approve every commit on `main` or scoped branches, review cross-authored work via `/human-review`, and approve merges to `main` |

Talk to agents in any language you prefer. Everything committed to the repository, including code, commits, issues, PRs, ADRs, glossary entries, and docs, is written in English (see [CODING_STANDARDS.md](../../CODING_STANDARDS.md)).

## Next steps

- If you have not set up your machine yet, go to [Starter setup](02-starter-setup.md).
- If you are already set up and want to find work today, go to [Focus areas](03-focus-areas.md) or [Agent playbooks](04-agent-playbooks.md).
