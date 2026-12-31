# Code review policy

Repository review rules read alongside Matt's two-axis `/code-review` (`Standards` + `Spec`). This file supplies review mechanics, evidence-honesty rules, and risk-gated specialist triggers; it never duplicates the checklists inside pinned skills.

## How this pairs with `/code-review`

- **Two-axis baseline stays intact:** Run Matt's parallel `Standards` and `Spec` subagents and report them under separate headings without merging or reranking findings.
- **Cross-model reviewer independence:** On non-trivial diffs (code, schemas, security, privacy, or policy) in a multi-model harness, ask the human once per session (or at `/implement-spec` run setup) which different model family to use on at least one reviewer axis, and reuse that choice across bounded re-checks. When the human reviews the diff line by line, accept "same model" only as explicit opt-in, and skip asking on `Nit:`-only edits and single-model harnesses. When the human skips line-by-line PR review, require a different model family on the reviewer and on any bounded re-check (no "same model" opt-in). The model that writes review fixes may run an advisory self-check, but it never acts as the sole reviewer or sole re-checker. If no second model family is available, fall back to human line-by-line PR review. Name no vendor or fallback models.
- **Pre-review clarity pass (author-side, optional):** After `tdd` slices are green and before requesting `/code-review`, the author may run `code-simplification` as a strictly behavior-preserving cleanup pass.
- **Standards inputs:** The `Standards` axis loads this file, `CODING_STANDARDS.md` (plus any matching `docs/standards/*.md` guide for touched stacks), and whenever a diff touches docs or Markdown files, the repository docs conventions ([GLOSSARY-FORMAT.md](../../.agents/skills/domain-modeling/GLOSSARY-FORMAT.md), [ADR-FORMAT.md](../../.agents/skills/domain-modeling/ADR-FORMAT.md), [writing-for-agents](../../.agents/skills/writing-for-agents/SKILL.md), [technical-writing](../../.agents/skills/technical-writing/SKILL.md), and [unslop](../../.agents/skills/unslop/SKILL.md) on changed prose). Whenever a diff edits `AGENTS.md`, `docs/agents/*`, or `.agents/skills/*`, also load [ask-matt](../../.agents/skills/ask-matt/SKILL.md) and [PHASE-BOUNDARIES.md](../../.agents/skills/ask-matt/PHASE-BOUNDARIES.md) so the reviewer audits both workflow fit and placement/pruning.
- **Docs-only ADR contract checks:** On docs-only PRs, skip code-smell heuristics on plain prose, but when ADRs or standards guides embed schemas, state machines, cross-ADR rosters, or API/auth contracts, verify those semantic invariants against the primary `## Decision` and rejected-alternatives sections of cited ADRs alongside the docs conventions.
- **ADR clarity-sync and conciseness checks:** On pre-implementation reconciliation errata or terminology-only clarity syncs to accepted ADRs (see [docs/adr/README.md](../adr/README.md); use `git diff --word-diff=plain` on multi-ADR syncs), verify that clarity syncs preserve every technical, legal, product, and rejected-option decision without new ambiguity and that errata match the approved reconciliation scope. Flag new ADRs that drift past a concise decision-and-why record ([ADR-FORMAT.md](../../.agents/skills/domain-modeling/ADR-FORMAT.md)) or leak session shorthand.
- **Glossary semantics:** Treat `_Avoid_:` lines in `GLOSSARY.md` as optional and flag false-friend collisions or context-sensitive `_Avoid_:` misuse in changed docs and code.
- **Built-in features and current scope:** Extend `CODING_STANDARDS.md` adopt-over-build and the `Speculative Generality` baseline to flag custom tables, registries, session stores, or abstractions when built-in framework or database features cover the need. Also flag complexity that serves hypothetical scale instead of current scope.
- **Review-before-fix ordering & gears (`Full` default / `Light` under tight quota):** Wait for all review axes and any risk-gated specialist passes to finish before launching the single review fixer.
  - **Full gear (default):** Dispatch one fixer subagent for every in-scope `Critical:`, Required, `Nit:`, and `Optional:` finding, then loop `re-review → fixer` on the affected axis (or both axes when both raised findings) using a distinct model family until zero in-scope findings remain, capped at **3 cycles** (at cycle 3, ask the human whether to continue fixing or ship what is already clean). When the initial review returns zero findings across both axes, ask the human whether to run a second independent model family before opening the PR.
  - **Light gear (tight quota):** Run one cross-model review, one fixer pass addressing all in-scope `Critical:`, Required, and `Nit:` findings (routing questionable `Optional:` items to `/retro`), and one bounded distinct-model re-check on the affected axis (re-run both axes only when both raised `Critical:` findings) when fixes resolve a `Critical:` finding or alter a schema, state-machine, or auth contract (skip re-checks on strictly `Nit:` or linter-verified edits).
- **Scope and intent escalation (any severity):** When a finding at any severity (`Critical:`, Required, `Nit:`, or `Optional:`) falls outside ticket scope, contradicts a settled ADR/decision, or depends on unstated human intent, hold it instead of blindly coding or silently dropping it; bubble it up with the reviewer's claim, the fixer's objection, and a one-line recommendation.
- **Clean-ref check:** Verify `git status --short` is clean (or state the exact uncommitted diff scope for pre-commit reviews per `docs/agents/git-workflow.md`), record the exact fixed-point base, branch, and `HEAD` SHA under review, and pass explicit `<base-sha>...<tip-sha>` (or `git diff --merge-base <base-sha>` inside the clean checkout under review, never bare `HEAD` in an unrelated checkout).

## Severity taxonomy and ordering

Prefix every finding with one explicit severity level and lead with what matters most (highest severity first; never bury a blocker under nits):

- **`Critical:`** — Must fix before merge. Correctness bugs, security or privacy regressions, data-loss risks, broken contracts/invariants, or hard standard violations.
- **Required (unprefixed)** — Must fix before merge, or explain concretely why the current shape should stay. Clear logic, error-handling, maintainability, or test-coverage defects that degrade code health.
- **`Optional:` / `Consider:`** — Non-blocking improvement worth weighing; author decides whether to apply now or defer.
- **`Nit:`** — Minor polish (naming, phrasing, or unautomated style). Explicitly non-blocking; never hold a merge on nits alone.
- **`FYI`** — Observation, context, or pre-existing issue requiring no edit in this PR (route systemic issues to `/retro` or `/correct`).

## Precision and signal rules

- **Caller-reachability check:** Before flagging an unhandled state, missing guard, or nullability edge, trace callers to confirm the path is actually reachable rather than already guaranteed at a system boundary (aligns with `principle-boundary-discipline`).
- **Pre-existing vs. regression separation:** Separate defects introduced by this diff from pre-existing issues in touched files. Mark pre-existing issues as `FYI` (or propose a separate follow-up issue) unless the diff worsens them or relies on broken behavior.
- **Zero findings is valid:** When a diff satisfies standards, spec, and risk criteria cleanly, report zero findings explicitly. Do not invent low-value nits to appear thorough.
- **Skip tooling-enforced rules:** Do not repeat issues already checked deterministically by `node scripts/check.mts`, compilers, or configured linters.

## Dead code hygiene

Inspect touched modules for helpers, imports, types, flags, exports, or files orphaned by the change. List every orphaned item with its path and symbol, and ask before deleting it unless removal is unambiguously inside the current ticket's scope.

## Test-strength sanity check (mutation check)

For behavioral changes, mentally mutate at least one key condition, boundary, or guard (invert a predicate, drop a validation branch, swap a returned field/status) and verify that the added or updated tests would actually go red. Flag tests that mirror internal implementation details, assert tautologies, or fail to exercise the claimed failure mode (complementing Matt's `tdd` anti-patterns).

## Approval bar and concrete pushback

- **Approve when the change definitely improves overall code health** and carries zero unresolved `Critical:` or unaddressed required findings, even when it is not perfection.
- **Never rubber-stamp:** Push back with concrete downsides, failure scenarios, or simpler alternatives whenever a change degrades maintainability, widens blast radius, or adds unjustified complexity.

## Evidence-honesty rules

- **Security (`Critical:` or required findings):** Every `Critical:` or required security finding must state a concrete exploit path or realistic abuse scenario (attacker position, trigger input or boundary, and impact) instead of citing an abstract smell or CWE name alone.
- **Accessibility (`manual` tag):** Tag checks that require live assistive technology, screen readers, keyboard focus flow, or visual verification in a running browser as `manual` whenever they were inspected statically. Never claim WCAG conformance from static markup review alone.
- **Performance (Metric-Honesty Rule):** Tag performance concerns inferred from code reading as `potential impact` without inventing numbers. Mark unmeasured Core Web Vitals, query timings, or latency budgets as `not measured` — never fabricate measurements or deltas. Vet any reported benchmark with `benchmark-checklist` and `principle-explain-the-number`.

## Risk-gated specialist passes

When the diff crosses a risk surface below, load the pinned specialist skill directly alongside (or immediately after) the two-axis baseline:

On already-grilled docs-only ADR PRs, the two-axis baseline suffices unless an ADR introduces an un-grilled security or one-way-door seam, or the human asks for a specialist pass.

| Risk surface in diff | Specialist skill | Review lens |
|---|---|---|
| Auth, authorization, input parsing, storage, crypto, secrets, PII, or external-data boundaries | `security-and-hardening` | Require a concrete exploit path for `Critical:` or required findings |
| User-facing UI components, forms, navigation, layout, or interactive flows | `accessibility-engineering` (`frontend-ui-engineering` for states/structure) | Tag unverified screen-reader/focus/visual checks `manual` |
| Hot paths, database queries, bundle size, caching, rendering loops, or latency budgets | `performance-optimization` (+ `benchmark-checklist`) | Apply Metric-Honesty Rule (`potential impact` for static reads; `not measured` for unmeasured budgets) |
| Architectural seams, one-way doors, high-risk refactors, or disputed design trade-offs | `doubt-driven-development` (in-flight), `/blast-radius` (pre-merge stacks) | Run `doubt-driven-development` in-flight on small extracted units before committing, grounded in primary sources (`source-driven-development`). For pre-merge cross-PR safety proofs on security-critical spec stacks, cue `/blast-radius` to prove each core invariant with executed code or mark it `unproven`. |

## Routing non-blocking and systemic findings

Fix blocking defects before merge. Treat defensive or workaround comments (`// workaround`, `// hack`, `// do not remove`) as a review and `/retro` signal asking whether a built-in feature exists, an ADR is missing, or a follow-up issue should track the debt rather than blocking implementers mid-slice. Route recurring mistakes and process friction to post-merge `/retro` (`docs/agents/retro.md`) or `/correct` (`Architecture > Types > Lint/CI > Tests > Docs`) rather than accumulating ad-hoc review prose.
