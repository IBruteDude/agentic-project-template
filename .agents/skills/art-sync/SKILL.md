---
name: art-sync
description: Adopt IBruteDude/art into a repository or pull new workflow commits from art into an adopted repository.
disable-model-invocation: true
---

# Sync workflow files from art

Adopt workflow files from `IBruteDude/art` into the current repository, or pull new commits from `art` since the last recorded sync.

Keep `art-sync` separate from `/retro` (local workflow improvements) and `/art-upstream` (pushing local workflow improvements back to `art`). Follow `docs/agents/git-workflow.md` for branch isolation, diff previews, and commit approval.

## Step 1: Locate the art source and pick the mode

Check for a local checkout of `IBruteDude/art` first (inspect sibling directories or any local path noted in `docs/agents/art-sync.md`). If no local checkout exists, clone `https://github.com/IBruteDude/art.git` (or `https://github.com/IBruteDude/agentic-project-template.git` before rename) into a temporary directory under `/tmp/` and fetch its default branch.

Inspect whether `docs/agents/art-sync.md` exists in the current repository:

- If `docs/agents/art-sync.md` is absent, run Adopt mode by reading [ADOPT.md](ADOPT.md) and following its steps to completion.
- If `docs/agents/art-sync.md` exists, run Update mode in Steps 2 through 5 below.

*Done when:* The `art` source path and current `HEAD` commit SHA are verified, and the run has entered either Adopt mode or Update mode.

## Step 2: Inspect upstream commits since the sync pointer

Read `docs/agents/art-sync.md` to collect three facts: the recorded `art` commit SHA, the list of deferred or skipped areas, and the local adaptation notes (default branch, stack, and domain overlays).

Run `git log --oneline <recorded-sha>..HEAD` and `git diff --stat <recorded-sha>..HEAD` inside the `art` checkout. If the range is empty, report that the repository is up to date and stop.

*Done when:* Every commit and changed file in `art` since the recorded SHA is listed, or the run has stopped because zero upstream commits exist.

## Step 3: Classify each incoming change

Read the unified diff for each changed file in `art` and sort it into one of four actions:

- **Apply verbatim:** Generic workflow files that have zero local divergence in the current repository.
- **Adapt locally:** Files that carry local project rules, stack commands, or default-branch differences in this repository. Merge only the generic workflow improvement while preserving every local rule intact.
- **Defer or skip:** Changes inside areas listed as deferred in `docs/agents/art-sync.md`, or changes that conflict with this repository's stack or phase. Record any new opt-out in `docs/agents/art-sync.md` with a one-line reason.
- **Pull a deferred area (on request):** If the human asked to enable a previously deferred area, bring that area in now and remove it from the deferred list in `docs/agents/art-sync.md`.

Present the file-by-file plan before editing when the sync changes `AGENTS.md`, `docs/agents/*`, repo-owned skills, or `suppressions.json`, unless the human already granted autonomous branch or draft PR permission.

*Done when:* Every changed file in the upstream range has an assigned action and any required pre-edit approval is settled.

## Step 4: Apply edits and refresh skills

Apply the accepted edits cleanly on a scoped branch or draft PR branch (never push directly to the default branch).

If `skills-lock.json` changed, run `npx skills@latest install` to restore pinned upstream skills and run `node scripts/lock-preflight.mts` when present. Update `docs/agents/art-sync.md` to record the new `art` commit SHA and any updated deferred items.

*Done when:* All accepted file updates are applied, skills are restored if the lock changed, and `docs/agents/art-sync.md` points to the new `art` commit SHA.

## Step 5: Verify and present the diff

Run the repository's live checks (such as `node scripts/check.mts` or the project's verification commands listed in `docs/agents/toolchain.md`). Run `/code-review` on non-trivial diffs when required by `docs/agents/git-workflow.md`.

Present a concise summary grouped by applied verbatim, adapted locally, deferred, and skipped, then wait for explicit commit or PR approval (or open a Draft PR if the human authorized an autonomous draft run). If further follow-up work remains and context approaches 130k tokens, check `.agents/skills/ask-matt/PHASE-BOUNDARIES.md`.

*Done when:* Verification commands have passed with observed output reported, and the diff is presented for approval or pushed to the authorized Draft PR.
