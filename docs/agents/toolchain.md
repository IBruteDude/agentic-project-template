# Run the current repository checks

Authoritative inventory of the commands, scripts, and CI workflows that exist in this checkout today. Update this file in the same PR whenever a new runtime, package, or check command lands.

## Root package (`package.json`)

The repository runs on **Node 26 Active LTS** (`.nvmrc`; compatible with Node 22+) with `npm`:

- `npm ci` — locked reproducible install of devDependencies (`typescript`, `@types/node`) from `package-lock.json`.
- `node scripts/check.mts` (or `npm run check`) — unified offline check suite: verifies local `node_modules/typescript`, then runs `typecheck`, `quality-floor-check.mts`, `domain-docs-check.mts`, `node-tests` across all `scripts/*.test.mts` suites, and `test_branch_name.sh`.
- `npm run typecheck` — runs `tsc --noEmit` across `scripts/**/*.mts`.
- **Linked worktrees**: fresh Git worktrees do not share gitignored `node_modules/`. `node scripts/check.mts` fails fast when local `node_modules/` is absent instead of falling back to a global `tsc`; run `npm ci` first. Every standalone helper script under `scripts/` runs natively on Node 22+ without `node_modules/`.

## Repository hygiene and workflow scripts (`scripts/`)

- `node scripts/check.mts` — unified offline check runner (also wired to `npm run check`); tests: `node --test scripts/check.test.mts`.
- `node scripts/quality-floor-check.mts` — fail-closed scanner enforcing root `suppressions.json` schema, active/unexpired/referenced entries, zero unregistered suppressions, zero skipped or focused tests, and analyzer/lint threshold integrity; tests: `node --test scripts/quality-floor-check.test.mts`.
- `node scripts/domain-docs-check.mts` — checks `GLOSSARY.md`, `docs/adr/`, `docs/VISION.md`, `CODING_STANDARDS.md`, `docs/standards/*.md`, `README.md`, and `docs/onboarding/*.md` (relative links, Mermaid syntax, unclosed code fences, `VERIFY-TODO` markers, ADR Nygard headings, and prose hygiene). Pass `--mermaid [file|-]` to check a draft diagram; tests: `node --test scripts/domain-docs-check.test.mts`.
- `node scripts/lock-preflight.mts` — runs natively without `node_modules/`; verifies every pinned upstream skill in `skills-lock.json` resolves live (`HTTP 200`) on upstream `main`.
- `node scripts/skills-upstream-snapshot.mts diff|refresh` — compares `skills-lock.json` and `skills-upstream-snapshot.json` against upstream `main` for pinned drift, added/removed/renamed skills, and deprecations; tests: `node --test scripts/skills-upstream-snapshot.test.mts`.
- `bash scripts/check_branch_name.sh <branch-name> [local|publish]` — validates branch naming against root `AUTHORS` and [git workflow](git-workflow.md); tests: `bash scripts/test_branch_name.sh`.
- `node scripts/inspect-workspace.mts ...` — read-only checkout verification against an expected final state; tests: `node --test scripts/inspect-workspace.test.mts`.
- `node scripts/cleanup-local-repo.mts plan|apply ...` — plans and safely applies approved local branch/worktree cleanup; tests: `node --test scripts/cleanup-local-repo.test.mts`.
- `node scripts/gh-retry.mts <gh args...>` — zero-dependency `gh` wrapper with bounded retries on pre-connect transport timeouts and idempotent calls (never retries post-connect `POST` creates); tests: `node --test scripts/gh-retry.test.mts`.
- `node scripts/publish-tickets.mts --plan <file|-> [--dry-run] [--assign-me]` — idempotent bulk GitHub ticket publisher for `/to-tickets` with duplicate-title guard, native sub-issue/`blocked_by` wiring, and GraphQL DAG verification; tests: `node --test scripts/publish-tickets.test.mts`.
- `node scripts/diff-preview.mts` — deterministic HTML and safe-fenced Markdown word-level diff previewer supporting `--proposal`, `--staged`, `--working`, and `--base <ref>` (`--help` for manifest shape; flags staged commits above 5 files or 200 changed lines); tests: `node --test scripts/diff-preview.test.mts`.
- `node scripts/make-clip.mts <recording> [--poster] [--gif] [--dry-run] [--json]` — trims static idle pauses from MP4/WebM browser recordings using optional host `ffmpeg` and `ffprobe`; tests: `node --test scripts/make-clip.test.mts`.
- `node scripts/review-gates.mts` — deterministic GitHub Actions helper for cross-author issue review, maintainer fresh-`HEAD` merge approval, and `main` push approval verification (configure maintainer via `REVIEW_GATES_MAINTAINER`); tests: `node --test scripts/review-gates.test.mts`.
- `node scripts/build-reports-index.mts` — builds the GitHub Pages index for published HTML reports (`publish-report`).

## CI and scheduled workflows (`.github/workflows/`)

- `.github/workflows/ci.yml` — runs on `push` to `main` and `pull_request`: `branch-name` (`publish` mode), `pr-body`, `repo-checks` (`npm ci` + `node scripts/check.mts`), and `skills-preflight` (`node scripts/lock-preflight.mts`).
- `.github/workflows/skills-drift.yml` — weekly and manual read-only workflow running `node scripts/skills-upstream-snapshot.mts diff` and writing findings to the run summary only.
- `.github/workflows/review-gates.yml` — runs `node scripts/review-gates.mts` on non-draft PRs and `main` pushes.
- `.github/workflows/pages-reports.yml` — deploys static reports from `gh-pages`.

## Updating vendored skills (manual)

Vendored upstream skills are never auto-bumped in PR CI. To update manually:

1. Run `npx skills update` (or `npx skills@latest install` to restore exact pins from `skills-lock.json`).
2. Complete the [Skill integration & update audit](skills-map.md#skill-integration--update-audit) before committing.

## Rule-to-enforcer map

| Rule | Enforced by |
|---|---|
| Local and CI run the same offline check suite | `node scripts/check.mts` + CI `repo-checks` |
| Local `node_modules/` installed before `typecheck` in linked worktrees | `scripts/check.mts` preflight check |
| Fail-closed `suppressions.json` registry, zero skipped/focused tests, and analyzer/lint floor | `node scripts/quality-floor-check.mts` (in `node scripts/check.mts`) |
| Domain-doc structure, ADR prose hygiene, `CODING_STANDARDS.md`, `GLOSSARY.md`, `README.md`, `docs/onboarding/`, and Mermaid syntax | `node scripts/domain-docs-check.mts` (in `node scripts/check.mts`) |
| Branch lane & `AUTHORS` naming (`publish` blocks `personal/*` and `t3/*`) | `scripts/check_branch_name.sh` + CI `branch-name` |
| Upstream `skills-lock.json` pins resolve live | `scripts/lock-preflight.mts` + CI `skills-preflight` |
| Cross-author PR review and maintainer fresh-`HEAD` approval | `scripts/review-gates.mts` + `.github/workflows/review-gates.yml` |
| Semantic glossary `_Avoid_` usage, prose polish (`technical-writing`), ADR criteria judgment, built-in features before custom code | Pre-PR `/code-review` (judgment-only; not mechanically linted) |
