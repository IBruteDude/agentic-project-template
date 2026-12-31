# Coding standards

Engineering standards for humans and agents working in this repository. Keep domain vocabulary bound to [GLOSSARY.md](GLOSSARY.md) and hard-to-reverse choices recorded in [docs/adr/README.md](docs/adr/README.md).

## Live checks versus accepted targets

Keep implemented checks separate from planned targets, and never claim a check ran before its command exists. [docs/agents/toolchain.md](docs/agents/toolchain.md) is the single source of truth for which `node scripts/check.mts` gates and commands are live today. Update [docs/agents/toolchain.md](docs/agents/toolchain.md) in the same PR whenever a new check activates.

## Enforcement ladder and review split

Fix recurring defects at the highest layer that can block them mechanically:

`Architecture > Types > Lint/CI > Tests > Docs`

- **Deterministic checks (skipped by `/code-review`):** A rule qualifies as deterministic only when it has a repeatable command and a negative test showing the check fails on a bad change. Once enforced in CI, `/code-review` skips repeating it.
- **Judgment rules (enforced by `/code-review`):** Follow [docs/agents/code-review.md](docs/agents/code-review.md). Separate behavioral, structural, typing, migration, runtime, and provider claims, and state a written reason when no automated check applies.

## Quality-floor guard (`suppressions.json`)

Fix failing checks and tests at the root cause. Keep the quality floor intact across scripts and product code:

- **Fail-closed scanner (`scripts/quality-floor-check.mts`):** Rejects unregistered inline warning suppressions (`@ts-ignore`, `@ts-expect-error`, `oxlint-disable`, `#pragma warning disable`, `[SuppressMessage]`, `# noqa`, `# type: ignore`), skipped or focused tests (`.skip`, `.only`, `@pytest.mark.skip`), and lowered analyzer or lint thresholds.
- **Approved exception format:** Every legitimate suppression requires a matching entry in root `suppressions.json` (`{ id, file, rule, issue, reason, compensating_evidence, owner, expires }`) paired with an inline `// suppress(<id>)` pointer in code (or `# suppress(<id>)` in Python). The guard fails closed on unregistered, expired, or unreferenced stale entries.
- **Human-approval wall:** Agents never edit `suppressions.json` autonomously. Adding or widening an entry requires explicit human diff approval per [AGENTS.md](AGENTS.md).
- **Evidence over coverage quotas:** Require behavioral tests proving happy paths and failure cases rather than a blanket line-coverage percentage gate.

## Language and dependencies

- **English engineering records:** Write all code, identifiers, comments, commits, PRs, ADRs, glossary entries, and operational docs in English. Sole exception: human-facing reference HTML under `docs/knowledge/` may carry another language when the project calls for it.
- **Built-in features before custom code:** Prefer standard language, runtime, and framework features before adding dependencies or custom abstractions. Name the concrete gap before hand-rolling.
- **Upgrade hygiene:** Read upstream changelogs before bumping versions, isolate single-dependency upgrades from feature PRs, and review lockfile diffs explicitly.
- **Defensive comments as review signal:** Treat workaround comments (`// workaround`, `// hack`, `// do not remove`) as a `/code-review` and `/retro` prompt to check for a built-in feature, missing ADR, or follow-up issue rather than blocking mid-slice.
