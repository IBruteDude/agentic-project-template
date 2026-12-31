# ADR-0004: Direct reference repository and skill-driven sync instead of token templates

Status: accepted

## Context

Quarantining a parameterized `template/` directory with `{{TOKEN}}` substitution and bespoke sync scripts ([ADR-0001](0001-quarantine-template-in-subdir.md)) created two chronic failure modes. First, maintaining both dogfooded root files and mirrored `.tmpl` blueprints caused constant drift between what active projects ran and what the template shipped. Second, mixing universal workflow rules with project-specific stack and domain details inside the same rendered files made upstreaming improvements back from lived-in projects painful and broke adoption on existing brownfield repositories.

## Decision

Retire the `template/` directory, `.tmpl` token rendering, legacy `brief` and `wrap` skills, and custom bootstrap or sync CLIs. Run this repository (`IBruteDude/art`) directly as the clean, dogfooded reference repository of the workflow extracted from active production usage. Move changes in both directions through two user-invoked skills, `art-sync` (adopt into greenfield or brownfield repos and pull git-diff updates) and `art-upstream` (generalize workflow fixes from a downstream project back into `art`), coordinated by a short `docs/agents/art-sync.md` sync pointer in each downstream project.

## Consequences

There is one copy of every workflow policy, script, test, workflow file, and skill in `art`, tested directly by `node scripts/check.mts`. Downstream projects keep full local customizations without fighting deterministic template conflicts, and messy brownfield repositories can adopt workflow docs, skills, and standalone helpers on Day 1 while deferring strict repository checks until ready. The trade-off is that syncing relies on an agent reading git diffs and human PR review rather than a single deterministic copy command.
