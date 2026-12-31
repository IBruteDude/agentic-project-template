---
name: art-upstream
description: Generalize a workflow improvement from the current repository and propose it back into IBruteDude/art.
disable-model-invocation: true
---

# Upstream workflow changes to art

Move a reusable workflow improvement from a downstream project back into `IBruteDude/art` so other repositories can pull it cleanly with `/art-sync`.

Keep `art-upstream` separate from `/retro` (identifying local workflow fixes) and `/art-sync` (pulling updates from `art` into a downstream project). Follow `docs/agents/git-workflow.md` in both repositories.

## Step 1: Identify the candidate changes

Determine what the human wants to upstream:

- If the human named specific commits, PRs, or files, inspect their exact diffs (`git show <sha>` or `git diff`).
- If the human asked to scan recent improvements, inspect workflow paths (`AGENTS.md`, `docs/agents/`, `docs/onboarding/`, `scripts/`, `.agents/skills/`, `.github/workflows/`, `skills-lock.json`, `CODING_STANDARDS.md`) changed since the date or commit noted in `docs/agents/art-sync.md`.

*Done when:* The exact source commits or file diffs in the downstream project are read in full.

## Step 2: Separate reusable workflow changes from project-local rules

Review every hunk in the source diff and split it into two lists:

- **Reusable in `art`:** Generic agent policies, skill improvements, standalone helper scripts, unit tests, CI checks, onboarding improvements, or curated upstream skill updates.
- **Keep project-local:** Brand names, product domains, legal or regulatory overlays, project-specific stack commands, hard-coded issue numbers, and local repository paths.

When a hunk mixes both, rewrite the `art` version in plain project-agnostic terms instead of copying project identifiers.

*Done when:* Every hunk is classified as reusable or project-local, and zero project-specific names, issue numbers, or stack assumptions remain in the planned `art` edit.

## Step 3: Open a clean branch in the art checkout

Locate the local `IBruteDude/art` checkout (check sibling directories or the path noted in `docs/agents/art-sync.md`). If no local checkout exists, stop and ask the human where to clone `IBruteDude/art`.

Inside the `art` checkout, run `git status -sb`, `git worktree list`, and `git fetch origin`. Create a clean scoped branch (or isolated worktree if the primary checkout holds active work) from `origin/main` using `--no-track`. Never commit or push directly to `main`.

*Done when:* A clean scoped branch based on `origin/main` is checked out in `IBruteDude/art`.

## Step 4: Integrate and verify in art

Apply the generalized changes in `IBruteDude/art`:

- Update matching unit tests whenever a script under `scripts/` changes.
- Update `docs/agents/skills-map.md` whenever a skill is added, removed, or has a boundary change.
- Update `docs/agents/toolchain.md` whenever a script or CI check is added or changed.
- Check prose changes in skills and docs against `.agents/skills/writing-for-agents/SKILL.md`, `.agents/skills/technical-writing/SKILL.md`, and `.agents/skills/unslop/SKILL.md`.
- Run `node scripts/check.mts` inside `IBruteDude/art` (plus `node scripts/lock-preflight.mts` if `skills-lock.json` changed) and fix every failure before presenting the diff.

*Done when:* All changes are integrated into `art` and `node scripts/check.mts` passes with zero errors.

## Step 5: Present the diff and update the source pointer

Present a clear summary of:

1. Files changed in `IBruteDude/art` (with exact diff preview via `node scripts/diff-preview.mts` when small, or the diff viewer when large).
2. Project-local hunks intentionally left behind in the source repository.
3. Verification command outputs from `art`.

Wait for explicit approval to commit and open the PR in `IBruteDude/art` (or open a Draft PR if the human authorized an autonomous draft run). Once the PR lands on `art`'s `main`, remind the human to update the commit SHA in the source project's `docs/agents/art-sync.md` so later `/art-sync` runs skip re-pulling the same change. If the next phase crosses into a different repository or context approaches 130k tokens, check `.agents/skills/ask-matt/PHASE-BOUNDARIES.md`.

*Done when:* The `art` diff is presented for approval (or pushed to the authorized Draft PR) and the source pointer follow-up is clearly stated.
