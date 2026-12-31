# ADR-0003: Pin multiple upstream skill vendors behind a single skills map

Status: accepted

## Context

The initial `mattpocock/skills` roster covers end-to-end engineering flows, but left gaps in anti-slop prose, verification skill creation and maintenance, runtime blast-radius proofs, measurement vetting, structural correction loops, and specialist craft lenses. Forking `ask-matt` to route extra vendors would require re-pinning and re-merging every upstream update.

## Decision

Pin curated skill subsets from `backnotprop/pstack` (13 skills) and `addyosmani/agent-skills` (12 skills) alongside `mattpocock/skills` (27 skills) in `skills-lock.json`. Keep `ask-matt` unmodified for the Matt vendor only, and route all additional vendors and repo-owned skills through `docs/agents/skills-map.md`. Incumbents win on name collision, and repository git and approval policies always override raw snippets inside vendored skills.

## Consequences

All upstream vendors ride the same lockfile, live availability preflight (`scripts/lock-preflight.mts`), and weekly drift snapshot (`scripts/skills-upstream-snapshot.mts`). Contributors consult `docs/agents/skills-map.md` for non-Matt skills instead of expecting `ask-matt` to know every pack.
