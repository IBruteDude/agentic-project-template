# ART (Agentic Repository Template)

ART (`IBruteDude/art`) is a working reference repository for structured, agent-assisted software engineering. Instead of token-rendered templates or custom sync CLIs, this repository dogfoods the exact policies, scripts, workflows, and skills it ships, and uses two skills (`/art-sync` and `/art-upstream`) to move workflow changes between `art` and real projects.

## What is inside

```text
.
├── AGENTS.md                         # Agent entrypoint linking all workflow policies
├── CODING_STANDARDS.md               # Baseline enforcement ladder and suppression policy
├── GLOSSARY.md                       # Shared repository vocabulary
├── AUTHORS                           # Canonical human Git handles for branch and commit checks
├── suppressions.json                 # Fail-closed registry for approved lint exceptions
├── skills-lock.json                  # 52 pinned upstream skills across 3 vendors
├── skills-upstream-snapshot.json     # Baseline snapshot for weekly upstream skill drift checks
├── .agents/skills/                   # 52 upstream skills + 6 repo-owned skills (including art-sync, art-upstream)
├── docs/
│   ├── agents/                       # Modular workflow policies (git, code review, specs, retro, skills map)
│   ├── onboarding/                   # Five human onboarding guides replacing monolithic CONTRIBUTING docs
│   ├── adr/                          # Architecture Decision Records
│   └── knowledge/inbox/              # Capped 10-note knowledge staging inbox
├── scripts/                          # Zero-dependency Node 22+ workflow helpers and unit tests
└── .github/workflows/                # CI checks, weekly skills-drift sensor, review gates, Pages reports
```

## Start here

| Goal | Go here |
| --- | --- |
| Understand the workflow and human-agent deal | [How this workflow works](docs/onboarding/01-how-we-work.md) |
| Set up a machine and AI client in 10 minutes | [Starter setup](docs/onboarding/02-starter-setup.md) |
| Copy-paste prompts for daily work | [Agent playbooks](docs/onboarding/04-agent-playbooks.md) |
| Look up a skill, git lane, label, or term | [Workflow cheatsheet](docs/onboarding/05-cheatsheet.md) |
| Adopt ART into a new or existing repository | Read [.agents/skills/art-sync/SKILL.md](.agents/skills/art-sync/SKILL.md) |
| Push a workflow fix from a project back into ART | Read [.agents/skills/art-upstream/SKILL.md](.agents/skills/art-upstream/SKILL.md) |

## Adopt ART in another repository

Run `/art-sync` in your target repository (or install the `art-sync` and `art-upstream` skills from this repository into `.agents/skills/` and ask your agent to run `art-sync`).

- **Greenfield repositories:** Adopt the full workflow, restore pinned upstream skills with `npx skills@latest install`, and record the synced `art` commit SHA in `docs/agents/art-sync.md`.
- **Existing brownfield repositories:** Start with sidecar adoption. Install `AGENTS.md`, core `docs/agents/` policies, skills, and standalone helper scripts first, and record deferred checks (`quality-floor-check`, `domain-docs-check`, CI workflows, onboarding guides) in `docs/agents/art-sync.md` so legacy code does not break on Day 1.
- **Ongoing updates:** Run `/art-sync` again later. The agent reads `git log` and `git diff <last-sha>..HEAD` from `IBruteDude/art`, skips deferred areas, and adapts new improvements into your local files without overwriting project rules.
- **Upstreaming improvements:** Run `/art-upstream` in a downstream repository whenever you refine a workflow doc, script, or skill. The agent removes project-specific rules, runs `node scripts/check.mts` in `art`, and opens a PR.

## Verify locally

This repository runs on Node 26 Active LTS (compatible with Node 22+).

```bash
npm ci
node scripts/check.mts
```

See [docs/agents/toolchain.md](docs/agents/toolchain.md) for the complete command inventory and rule-to-enforcer map.
