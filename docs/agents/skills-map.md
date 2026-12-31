# Skills map: when to reach for which skill

Three pinned upstream sets live in `.agents/skills/`, restored from `skills-lock.json`: `mattpocock/skills` (the flows this repository runs end to end), `backnotprop/pstack` (the 13-skill pack below), and `addyosmani/agent-skills` (the 12 specialist craft, epistemic, and operations skills below). Alongside them sit repo-owned skills listed below. This file is the when-to-reach map; it says when to reach for each, never duplicates the `SKILL.md` files.

## The router and its boundary

`ask-matt` is the router: any situation you can't name, ask it. It routes the matt vendor only — it is pinned upstream and never forked to route the other vendors. For the `pstack` pack, the `addyosmani/agent-skills` pack, and repo-owned skills it does not know, this map is the bridge: find the situation in the tables below and reach for that skill directly.

## The pstack pack: when to reach

| Situation | Reach for | Notes |
|---|---|---|
| Docs, readmes, or PR prose that reads machine-written | `unslop` | Cuts the AI tells from any writing before it ships |
| Writing or reviewing docs, RFCs, readmes, commit messages | `technical-writing` | Layered standard: Diátaxis structure, plain sentences, instruction rules. Sets the prose; `pr` sets the PR body's structure (see boundaries) |
| No scripted way to prove UI/CLI/service behavior | `create-verification-skill` | Generates a project-local verification skill that drives the app the way a user does |
| The verification skill drifting from the app it proves | `maintain-verification-skill` | Periodic pass: parallel source readers per feature, one live session driving every feature, at most one PR of proven corrections |
| "What could this change break?" | `blast-radius` | Finds breakage beyond the diff and proves the one fact it's safe because of by running real code — or names the unproven state when it can't |
| "How does X work?" / "where should this live?" | `how` | Code walkthroughs before changing something; placement, ownership, and layering questions — the companion to `blast-radius` |
| About to report a measured speedup or regression | `benchmark-checklist` | Vets the measurement (limiter, repeatability, relevance, whether the work happened) before you report or act on it |
| The same mistake keeps coming back | `correct` | Finds what agents keep repeating here and makes each one impossible — architecture first, then types, then a lint, then a test, docs last |
| Two or more fixes sharing one premise have failed | `principle-attack-the-premise` | Write the premise down and test it directly before writing another fix that assumes it |
| Wiring validation, error handling, or framework adapters | `principle-boundary-discipline` | Concentrate guards at system boundaries; trust internal types, keep business logic in pure functions |
| Commands or loops that meet crashes, restarts, retries | `principle-make-operations-idempotent` | Converge to the same end state regardless of partial prior runs |
| About to trust, report, or act on a number you measured | `principle-explain-the-number` | Find what limits it, and rule out that it measured something other than the work you think |
| Non-trivial work about to be done by hand | `principle-build-the-lever` | Build the tool that does it or proves it — codemod, script, generator, or a check; the tool is the artifact a reviewer can rerun |

## The Addy Osmani pack: when to reach

| Situation | Reach for | Notes |
|---|---|---|
| Hardening auth, input handling, storage, secrets, PII, or external-data boundaries | `security-and-hardening` | Require concrete exploit paths for `Critical:` or required security findings (`docs/agents/code-review.md`) |
| Designing HTTP APIs, module contracts, or stable public boundaries | `api-and-interface-design` | Complements `codebase-design` (internal module depth) |
| Building or revising user-facing web UI components, states, or layouts | `frontend-ui-engineering` | Pair with project UI standards when present |
| Auditing or remediating WCAG 2.2 AA accessibility | `accessibility-engineering` | Tag static checks that need live assistive tech/browser verification as `manual` (`docs/agents/code-review.md`) |
| Optional behavior-preserving clarity cleanup after `tdd` slices are green | `code-simplification` | Run post-green before `/code-review`, never mid-slice inside `tdd` |
| Diagnosing or optimizing frontend, backend, or database performance | `performance-optimization` | Pair with `benchmark-checklist` / `principle-explain-the-number` and the Metric-Honesty Rule (`docs/agents/code-review.md`) |
| Grounding non-trivial API, SDK, or library decisions in official docs | `source-driven-development` | Verify against primary documentation before implementing |
| Stress-testing a high-risk decision or diff with fresh adversarial eyes | `doubt-driven-development` | Bounded single-subagent dispatch compatible with `AGENTS.md` (see Locked boundaries) |
| Building or updating CI/CD build, test, or deployment pipelines | `ci-cd-and-automation` | Align with `docs/agents/toolchain.md` and `.github/workflows/` |
| Adding structured logging, metrics, tracing, or alerting | `observability-and-instrumentation` | Protect privacy and avoid logging secrets or PII |
| Retiring or migrating APIs, schemas, connectors, or subsystems | `deprecation-and-migration` | Coordinate with `docs/adr/` and `docs/agents/git-workflow.md` stacked PRs for one-way doors |
| Preparing a production launch or release readiness check | `shipping-and-launch` | `docs/agents/git-workflow.md` commit/push approval and lane rules override raw git rollback snippets inside the skill |

### Uninstalled Addy skill redirects

Six pinned Addy skills (`ci-cd-and-automation`, `deprecation-and-migration`, `doubt-driven-development`, `observability-and-instrumentation`, `security-and-hardening`, `shipping-and-launch`, including bundled references) reference six uninstalled Addy skills by name. Because vendored skills stay untouched, route those references here:

| Uninstalled Addy skill name | Use this installed equivalent instead |
|---|---|
| `debugging-and-error-recovery` | `diagnosing-bugs` |
| `code-review-and-quality` | `code-review` + `docs/agents/code-review.md` |
| `test-driven-development` | `tdd` |
| `incremental-implementation` | `implement` / `implement-spec` |
| `planning-and-task-breakdown` | `wayfinder` / `to-tickets` |
| `documentation-and-adrs` | `domain-modeling` + `docs/agents/domain.md` + `technical-writing` |

### Intentionally excluded Addy skills (do not install)

Fourteen `addyosmani/agent-skills` skills stay out of `skills-lock.json` on purpose:

- **11 incumbent overlaps:** `using-agent-skills`, `interview-me`, `spec-driven-development`, `planning-and-task-breakdown`, `incremental-implementation`, `git-workflow-and-versioning`, `documentation-and-adrs`, `context-engineering`, `test-driven-development`, `code-review-and-quality`, `debugging-and-error-recovery` (covered by `matt + pstack` and `docs/agents/*`).
- **3 structural/harness clashes:** `browser-testing-with-devtools` (hard-coupled to `chrome-devtools-mcp`), `idea-refine` (writes `docs/ideas/`, colliding with `grilling` and GitHub Issues), and `constraint-driven-development` (creates a rival `CONSTRAINTS.md` competing with `CODING_STANDARDS.md`; floor-guard mechanics live in `scripts/quality-floor-check.mts` and `suppressions.json`).

## Repo-owned skills

| Situation | Reach for | Notes |
|---|---|---|
| Adopt `IBruteDude/art` into a greenfield or brownfield repo, or pull new workflow commits from `art` | `art-sync` | User-invoked skill (`disable-model-invocation: true`); reads `docs/agents/art-sync.md` to choose Adopt vs Update mode and adapts diffs semantically while keeping local customizations |
| Push a generic workflow refinement from a downstream project back into `IBruteDude/art` | `art-upstream` | User-invoked skill (`disable-model-invocation: true`); strips project-specific coupling, opens a PR in `art`, and advances the source project's `docs/agents/art-sync.md` pointer |
| Grilling or design invents, splits, or reshapes categories, tiers, enums, axes, layers, or partitions | `taxonomy-carving` | Model-invoked skill that tests real examples and rival cuts before proposing a roster (see Locked boundaries below) |
| Land `1..N` `ready-for-agent` tickets end to end with delegated execution, review gears, non-blocking PRs, and retro routing | `land-ready` | User-invoked Conductor skill (`disable-model-invocation: true`); enforces thin-Conductor hygiene, compute guardrails, and optional machine-local `.scratch/personal/HOST-PROFILE.md` |
| Discover work awaiting your human review or walk through grilling resolutions and Ready PRs step by step with skill lenses | `human-review` | User-invoked HITL review mode (`disable-model-invocation: true`); pairs linked grilling issues and PRs in one pass and requires explicit confirmation before any GitHub write |
| Publish or unpublish a static HTML report folder to GitHub Pages | `publish-report` | Model-invoked skill publishing `reports/<date>-<slug>/` to `gh-pages` |

## Locked boundaries

- **`art-sync` and `art-upstream` vs `retro` and `setup-matt-pocock-skills`**: `retro` improves the local repository's agent environment; `art-upstream` generalizes accepted local improvements back into `IBruteDude/art`; `art-sync` pulls those improvements into other repositories or onboards a new repository without replacing `setup-matt-pocock-skills`.
- **`pr` vs `technical-writing`**: `pr` sets the PR body's structure; `technical-writing` sets the prose inside it. A PR body carries the `pr` shape written to the `technical-writing` standard — neither replaces the other.
- **`taxonomy-carving` vs `grilling` and `domain-modeling`**: `taxonomy-carving` carves classifications and returns surviving cuts, deciding examples, and a recommendation; `grilling` owns the interview rounds and non-taxonomy trade-offs, and `domain-modeling` owns `GLOSSARY.md` edits and ADRs.
- **`land-ready` vs `implement` and `implement-spec`**: vendored `/implement` and `/implement-spec` stay untouched; `/land-ready` is the repo-owned Conductor workflow for `1..N` `ready-for-agent` tickets across independent or stacked PRs with two-beat retro routing, while `/implement-spec` remains the single-spec integration-branch orchestrator.
- **`human-review` vs `code-review`, `triage`, `wayfinder`, and `land-ready`**: `human-review` is the user-invoked HITL review mode for proposed or completed work awaiting human sign-off (Ready PRs from teammates or agents, plus grilling resolutions). It does not replace AFK pre-PR `/code-review` (it can invoke it on a distinct frontier model when provenance is thin), raw incoming `/triage`, unclaimed `/wayfinder` authoring, or `/land-ready` build orchestration.
- **`tdd` vs `code-simplification` vs `code-review` and `correct`**: Matt's `tdd` stays strictly `RED → GREEN → REPEAT` during slices; `code-simplification` is an optional post-green behavior-preserving pass before `/code-review`; `/code-review` (`Standards` + `Spec`, guided by `docs/agents/code-review.md`) audits the full diff; recurring defects go to `correct`.
- **`ask-matt` routes the matt vendor only.** It is never forked or edited to route `pstack`, `addyosmani/agent-skills`, or repo-owned skills; the tables above are their router.
- **Incumbents win on collision.** Where pinned vendors (`mattpocock/skills`, `backnotprop/pstack`, `addyosmani/agent-skills`) overlap, the incumbent stays and the colliding skill is never installed — matt's `tdd` and `teach` against `pstack` and the 11 overlapping Addy skills above are the standing examples.
- **Repository git & approval policy overrides vendored snippets.** `docs/agents/git-workflow.md` (explicit human commit/push approval and three-lane rules) and `AGENTS.md` override raw git commands inside vendored skills (for example `git revert && git push` in `shipping-and-launch`).
- **`doubt-driven-development` bounded subagent dispatch.** `doubt-driven-development` spawns one fresh-context adversarial reviewer subagent as a skill-specified bounded dispatch compatible with `AGENTS.md` (multi-agent fan-out still requires explicit approval).
- **Subsumed principles are absorbed as wording, not installed.** Where a pstack principle's ground is already covered by a skill or rail here, its delta lives in this map's wording; the five `principle-*` skills above are the clean remainder, invoked explicitly when judgment is needed.

## You-typed, not model-invoked

The entire `pstack` pack is you-typed: all 13 skills disable model invocation, so none of them fires on its own triggers. When a situation in the table appears, type the skill (`/unslop`, `/blast-radius`, `/correct`, …) or name it in the prompt. The `matt` vendor splits: the agent fires the skills whose triggers are situations itself (`tdd`, `pr`, `code-review`, `diagnosing-bugs`, `prototype`, `research`, `grilling`, `wizard`), and the rest are you-typed. All 12 `addyosmani/agent-skills` skills are model-invoked upstream. Outside the vendors, `publish-report` and `taxonomy-carving` are model-invoked (and also callable directly), while `art-sync`, `art-upstream`, `land-ready`, and `human-review` are you-typed (`disable-model-invocation: true`). `ask-matt` decides which matt skill applies; the tables above decide for `pstack`, Addy Osmani skills, and repo-owned skills.

## Skill integration & update audit

Before adding a skill, running `npx skills update`, or changing any repo skill, audit the incoming changes and wait for explicit human approval:

1. **Cross-skill collisions**: check incoming names, triggers, templates, and steps against installed `mattpocock/skills`, `backnotprop/pstack`, `addyosmani/agent-skills`, repo-owned skills, and the **Locked boundaries** above (`pr` owns PR structure while `technical-writing` owns prose; `ask-matt` routes matt only; incumbents win on collision).
2. **Repository-policy conflicts**: check incoming rules against `AGENTS.md`, `docs/agents/*`, `CODING_STANDARDS.md`, `README.md`, `docs/onboarding/*`, `GLOSSARY.md`, and `docs/VISION.md` — especially commit/PR/diff approval gates, branch and worktree rules, attribution format, and domain vocabulary. Keep vendored skills untouched; record any repository delta in `docs/agents/` linked from `AGENTS.md`.
3. **Trigger & check footprint**: verify `disable-model-invocation` on you-typed skills, run `node scripts/lock-preflight.mts` to verify all `skills-lock.json` entries resolve live, and run `node scripts/check.mts`.
4. **Diff & conflict report**: present the exact proposed diff (`skills-lock.json`, `.agents/skills/*`, and any `docs/agents/*` updates) together with a concise conflict report (collisions, policy deltas, or an explicit "none found"), and wait for human approval before applying or committing.
