# Adopt art into a greenfield or brownfield repository

Disclosed guide for [SKILL.md](SKILL.md) when `docs/agents/art-sync.md` does not exist yet.

## Step A1: Inspect the target repository

Before proposing or writing any file, inspect the target repository directly:

1. Check the default branch name (`main`, `master`, or other), active branches, git remotes, and contributors from `git shortlog -sn --all`.
2. Read the top-level tree, `README.md`, existing docs, scripts, build commands, CI workflows, and `.gitignore`.
3. Identify read-only or live operational boundaries (such as generated snapshots, archive folders, decompiled references, or live deployment scripts) that agents must leave untouched.
4. Classify the repository as **greenfield** (minimal existing code or docs) or **brownfield** (lived-in codebase with existing conventions, legacy files, or custom tooling).

*Done when:* Default branch, stack, existing docs, read-only boundaries, and greenfield or brownfield classification are confirmed from the repository itself.

## Step A2: Select the adoption slice

Choose the smallest Day-1 slice that delivers the full workflow mindset without breaking existing code or docs.

### Greenfield repositories

Adopt the full `art` baseline:

- `AGENTS.md`, `docs/agents/*`, `AUTHORS`, `CODING_STANDARDS.md`, `GLOSSARY.md`, `suppressions.json`, `docs/adr/README.md`, `docs/adr/0000-template.md`, and `docs/knowledge/inbox/INDEX.md`.
- `skills-lock.json`, `skills-upstream-snapshot.json`, `.agents/skills/` (upstream skills plus repo-owned skills including `art-sync` and `art-upstream`).
- `scripts/*` (workflow helpers, tests, and `scripts/check.mts`) and `.github/workflows/*` adapted to the project's stack.
- `docs/onboarding/01-how-we-work.md` through `05-cheatsheet.md` adapted to the project's repo URL and stack.

### Brownfield repositories (sidecar adoption)

Keep existing product code, `README.md`, legacy docs, and build scripts untouched on Day 1. Adopt only files that add workflow clarity without failing on legacy files:

- **Adopt on Day 1:**
  - `AGENTS.md` tailored to the repository's real layout, read-only folders, live-server warnings, and existing documentation links.
  - Core `docs/agents/` policies (`git-workflow.md`, `code-review.md`, `domain.md`, `implement-spec.md`, `to-spec.md`, `retro.md`, `issue-tracker.md`, `triage-labels.md`, `skills-map.md`, `environment-review.md`, and a minimal `toolchain.md` listing the repo's real commands), adapted to the repository's actual default branch and team size.
  - `AUTHORS` seeded from real contributor handles.
  - `skills-lock.json`, `skills-upstream-snapshot.json`, and `.agents/skills/` (restored upstream set plus repo-owned skills `art-sync`, `art-upstream`, `human-review`, `land-ready`, `taxonomy-carving`).
  - Standalone zero-dependency helper scripts that never fail on legacy code (`diff-preview.mts`, `gh-retry.mts`, `publish-tickets.mts`, `inspect-workspace.mts`, `cleanup-local-repo.mts`, `check_branch_name.sh`, `lock-preflight.mts`, `skills-upstream-snapshot.mts`, `make-clip.mts`, plus matching unit tests).
  - Append `.scratch/` and untracked per-agent skill tool directories (`.claude/`, `.codex/`, `.opencode/`, and similar) to `.gitignore` without removing existing entries.
- **Defer until the project grows into them:**
  - Strict repository-wide checks (`quality-floor-check.mts`, `domain-docs-check.mts`, `check.mts`, `suppressions.json`, `.github/workflows/ci.yml`, `.github/workflows/review-gates.yml`, `.github/workflows/skills-drift.yml`). Turn these on later, scoped strictly to clean or new directories rather than legacy trees.
  - `GLOSSARY.md`, `docs/adr/`, and `CODING_STANDARDS.md`. Let `domain-modeling` and `/retro` create them lazily on the first real features rather than inventing upfront rules.
  - `docs/onboarding/` (defer when solo or when `README.md` already covers setup) and `publish-report` + `pages-reports.yml` (adopt only when static HTML report publishing is needed).

*Done when:* Every `art` file group is assigned to adopt verbatim, adapt for Day 1, defer for later, or ignore.

## Step A3: Write files, install skills, and record the sync pointer

Work on a new branch off the repository's default branch. Never push directly to the default branch.

1. Copy verbatim files and adapt tailored files (`AGENTS.md`, `docs/agents/git-workflow.md`, `docs/agents/toolchain.md`, `AUTHORS`). Preserve every existing file outside the adoption slice.
2. Restore pinned upstream skills with `npx skills@latest install` (or copy the pinned skill folders from the `art` checkout and verify with `node scripts/lock-preflight.mts`).
3. Create `docs/agents/art-sync.md` using the shape below:

```markdown
# ART sync pointer

- **Upstream repository:** `IBruteDude/art`
- **Last synced commit:** `<full-sha>` (`<YYYY-MM-DD>`)
- **Adoption mode:** `greenfield` or `brownfield-sidecar`
- **Local adaptations:** <default branch, team handles, read-only paths, stack notes>

## Adopted

- <short list of adopted groups>

## Deferred for later

- <item>: <why deferred and how to bring it in later with `/art-sync`>
```

*Done when:* All selected files are written cleanly, upstream skills are installed and verified, and `docs/agents/art-sync.md` records the exact `art` commit SHA and deferred list.

## Step A4: Verify and hand off

Run the standalone tests for every adopted helper script (`node --test scripts/*.test.mts`, `bash scripts/test_branch_name.sh`, `node scripts/lock-preflight.mts`) and any fast existing repository check that runs locally.

Return a five-part summary listing files copied verbatim, files adapted for Day 1, concepts tailored for Day 1, items deferred for later, and items ignored. Wait for commit approval, or push a Draft PR if the human authorized an autonomous draft run.

*Done when:* All adopted helper checks pass and the five-part adoption summary is ready for review.
