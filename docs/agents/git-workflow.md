# Git workflow: branches, commits, pushes

Three lanes govern every agent git action: **primary** (shared integration, protected), **scoped** (one issue, shareable), and **personal** (one dev, local-only). Work in exactly one lane at a time.

## The three lanes

- **Primary**: `main` only — the shared integration branch where all approved work lands through a PR from a scoped branch. A direct commit on `main` needs separate explicit human confirmation of the diff plus the message, and is the exception, not the flow.
- **Scoped**: one GitHub issue per branch, with the spec-integration exception in [implement-spec policy](implement-spec.md). Branches intended to land changes are short-lived and deleted after merge. Branches retaining planning, research, or prototype primary sources stay published outside `main` and are never merged. Scope comes from the issue number, ownership from the issue assignee. On a multi-assignee issue, `NN-<slug>` is the shared integration branch — see the shared branch rule below.
- **Personal**: `personal/<user>/<topic>` branches plus files under `.scratch/personal/`. Local-only, never pushed, never opened as a PR. Learning, exploration, and experiments live here. This is the sole exception to the issue-number rule.

## Branch naming

- Create a scoped branch only with explicit human intent (ticket claimed or assigned first, or the human named the issue). Format is strict: `NN-<kebab-slug>`, where `NN` is the GitHub issue number, e.g. `35-extract-art-reference-workflow`. Lowercase kebab-case after the dash.
- **Title-derived slugs are mandatory**: derive the slug from the GitHub issue title. Never invent placeholder slugs (`feature-branch`, `feature`, `issue`, `work`, `fix`, `stuff`, `test`). Validation checks the full slug against placeholders while accepting legitimate multi-word title slugs whose last word resembles one (e.g. `31-add-branch-test`).
- **Operation-aware validation**: [`scripts/check_branch_name.sh`](../../scripts/check_branch_name.sh) `<branch-name> [local|publish]` reads canonical contributor handles from root [`AUTHORS`](../../AUTHORS). `local` (default) allows `personal/<user>/<topic>`, whereas `publish` (`push`, `pr`) refuses `personal/*`. CI runs in `publish` mode.
- **Harness branches**: accidental harness prefixes (e.g. `t3/*`) have no blanket exception and are rejected by the validator.
- **Shared branch rule (multi-assignee issues)**: when an issue is assigned to two or more people, `NN-<slug>` is the shared integration branch. Independent work does not happen on it directly. Each contributor works on `<username>/NN-<slug>` (where `<username>` is listed in root [`AUTHORS`](../../AUTHORS)), created from the shared branch and pushed to `origin`, then merges into the shared `NN-<slug>` branch with an explicit merge commit naming the contributor branch. Only the shared `NN-<slug>` branch opens the PR to `main`. Verify assignee count before creating either branch; stop and ask on mismatch.
- **Personal branches**: create `personal/<user>/<topic>` (lowercase kebab-case topic) freely without an issue; it stays local by construction.
- **Cross-session worktree isolation**: before creating a branch or editing tracked files for an issue, run `git worktree list`, `git branch -a`, `git status -sb`, and check remote refs. If an unexpected checkout exists, stop and ask rather than duplicating or overwriting an in-flight branch or worktree. Work on a scoped branch directly in the primary checkout when it is clean on `main` and no concurrent writer shares it, creating it with `--no-track` (`git switch --no-track -c <branch> origin/main`) so it never tracks `origin/main`. Create an isolated worktree from its intended base (typically `origin/main`) only when the primary checkout holds another active branch or uncommitted edits, when concurrent write sessions are running, or when [implement-spec policy](implement-spec.md) requires separate implementer worktrees. Prefer harness-managed worktrees so subagents stay inside the same root, and use `git worktree add --no-track -b <branch> <path> <base>` so the new branch never tracks the base ref. Read-only review or research subagents inherit the caller's checkout instead of creating a new worktree.
- Check `git branch` and the issue assignee before creating anything; a branch whose number has no issue, or whose issue belongs to someone else's ticket, is a naming bug — stop and ask.

## Issue labels (closed set)

- Use only documented labels: `wayfinder:map`, `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling`, `wayfinder:task`, `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`.
- Propose a new label in the issue body and wait for approval before applying anything ad-hoc. Scope and ownership live in the issue title, body (`Part of #<map>`, `Blocked by: #<n>`), and assignee, not in invented label strings.

## Commits: show, then wait

For every commit outside the `personal/*` draft, eligible [implement-spec run](implement-spec.md), eligible [land-ready run](../../.agents/skills/land-ready/SKILL.md), and `/implement` local pre-review checkpoint exceptions:

1. Stage only the ticket's scope. Check `git status --short` and inspect the exact staged diff.
2. Present the current staged changes (per the diff-preview and native-viewer rule in `AGENTS.md`), intended branch, resolved author, and proposed commit message. Ask for approval to commit that proposal.

   Proceed when the human's reply clearly authorizes the commit, using ordinary conversational language. If they request changes, apply them and present the revised commit proposal for approval. An edited message is input to the proposal; determine from the reply whether execution is also authorized.

   Before committing, verify that the staged changes, branch, author, and message still match the approved proposal.

Commits on `personal/*` are local-only drafts (never pushed, never PR'd): they may be created without waiting for explicit approval. On a pre-authorized scoped branch (`NN-<slug>`), `/implement` may also create strictly local, unpushed checkpoint commits before `/code-review` and commit review fixes on top; once `/code-review`, fixes, and `node scripts/check.mts` pass, fold them into one staged diff (`git reset --soft <base>`) and obtain explicit approval for that single final commit before committing and pushing (pre-edit diff approval for `AGENTS.md`, `docs/agents/*`, repo skills, and `suppressions.json` still applies before editing). Human author verification and commit hygiene apply throughout, and promoting `personal/*` work to `NN-<slug>` or `main` requires the approval above.
3. Message shape: conventional commits — `type(scope): imperative lowercase subject` on line one (e.g. `docs(agents): add stacked PR guidance`), body explaining what and why, footer naming `Part of #NN` (or `Closes #NN`). One ticket per commit, except the [local file-reference exception](implement-spec.md#keep-local-experiments-local). Types: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
4. Commit only on the intended branch. On `main` this needs separate primary confirmation; on a scoped branch the earlier branch intent plus this commit confirmation together authorize it.
5. Commit hygiene: never pass `--no-verify`, amend only your own unpushed commit, stage no secrets (`.env`, tokens), no `.scratch/personal/` paths, and no unrelated scopes in one commit.

## Commit identity and attribution

- **Human Git `Author:` only**: every commit is authored by a human listed in root [`AUTHORS`](../../AUTHORS). No AI actor commits under a bare agent or model identity.
- Before proposing any commit, read `git config user.name` and `git config user.email`, verify the name matches root [`AUTHORS`](../../AUTHORS), and show the resolved `Author: Name <email>` line in the commit proposal. If the config holds an unknown name or bare agent identity, stop and ask instead of committing. Never silently overwrite git config.
- Use the GitHub noreply email `USERNAME@users.noreply.github.com` so commits link to the right profile without exposing personal emails.
- Never fabricate agent `Co-authored-by:` trailers or fake email addresses.
- **Commit footers**:
  - Append `Assisted-by: <Model>, in <Harness>` (e.g. `Assisted-by: Gemini 4 Neon, in Antigravity`) when an AI actor drafted or materially assisted the commit.
  - Append `Reviewed-by: <Model>, in <Harness>` only when an independent agent reviewed the change before commit.
- **PR bodies and durable GitHub planning artifacts**:
  - Keep Matt's `/pr` 3-section structure (`## Summary`, `## Evidence`, `## Merge Danger`) untouched — do not add an extra attribution heading.
  - End PR bodies and durable agent-drafted GitHub planning artifacts (wayfinder maps, specs, final decision resolution comments, research/audit reports) with one quiet trailing line:
    `_Written with <Model>, in <Harness>._`
    (or `_Written with <Model>, in <Harness>; reviewed by <Reviewer Model>, in <Reviewer Harness>._` when independently reviewed).
  - Omit this trailing line on routine tactical comments (claims, pings, status updates, short replies).

## Pushes

- Commit approval on a pre-authorized scoped branch (`NN-<slug>` or `<username>/NN-<slug>`) carries push approval for that branch so review can proceed without a second prompt.
- Eligible normal `implement-spec` runs use [run authorization](implement-spec.md#authorize-the-selected-run) for integration pushes and PR management.
- Eligible `land-ready` runs use Contact Point 1 run authorization for claimed ticket commits, scoped-branch pushes, and Draft/Ready PR creation up to PR handoff (never merging to `main`, and keeping pre-edit diff approval on `AGENTS.md`, `docs/agents/*` policy rules, repo skills, and `suppressions.json`).
- Push nothing else on that approval: `personal/*` is never pushed under any approval, and `main` is never direct-pushed.

## Opening PRs

- **Run `/code-review` strictly pre-PR** on every PR before opening or marking ready. Fix in-scope findings per [code review policy](code-review.md) (`Full` or `Light` gear); route systemic or recurring defect classes during `/retro` ([retro policy](retro.md)).
- **Draft-PR CI offload:** Scoped branches may push after fast touched-scope local verification and open a **Draft PR**, letting GitHub Actions `repo-checks` run the single full `node scripts/check.mts` before marking the PR Ready for Human Review (see [the toolchain](toolchain.md)).
- **Sandboxed and pre-commit `/code-review` inputs**: pass fetched issue or spec text inline (including updates on re-checks). For pre-commit reviews, pass `git diff <base>` inline. When a sandboxed reviewer cannot reach a manual sibling worktree, pass a committed ref or inline diff.
- **PR body shape and prose:** follow the `/pr` 3-section structure written to the `technical-writing` standard (see [skills map](skills-map.md)).
- **Worktree PR head check:** when opening a PR from outside the primary checkout, pass the head branch explicitly and verify the created PR's head SHA matches local `HEAD` before reporting done.
- **No triage labels on PRs:** keep triage labels (such as `needs-triage` or `ready-for-human`) on GitHub issues only; leave PRs unlabeled unless explicitly asked.
- **Cross-author issue review:** follow [Cross-author issue review](issue-tracker.md#cross-author-issue-review) whenever a Ready PR closes or resolves an issue authored by another contributor.

## When to stack PRs

Default to a single PR per issue (or whole-spec PR in `implement-spec`). Split into a stacked PR sequence **only** when a change is large or crosses a `/pr` one-way door (hard-to-reverse schema, auth, security, or public-contract cutover):

- **Cut by reversibility and architectural seam** into short stacks: land safe two-way-door prep PRs first, followed by a small, mandatory-review one-way-door final PR.
- **Keep `/pr`'s 3-section shape untouched.** Place a compact 2-line stack header at the top of `## Summary` naming stack position, dependency order, and architectural surface:

  ```markdown
  **Stack:** PR 2 of 3 (depends on #101; unblocks #103)
  **Surface:** <architectural seam and reversibility note>
  ```

## Landing PRs

- **Maintainer merge approval (`main`):** merging any non-maintainer PR into `main` requires the repository maintainer's approving review on the exact current `HEAD` commit (verified by `.github/workflows/review-gates.yml` when enabled). Once approved and CI is green, either the maintainer or the PR author may run the squash merge below (preserving the PR author as Git commit `Author:`); agents still wait for explicit human merge approval in the active session.
- On a multi-assignee issue, `<username>/NN-<slug>` branches merge into shared `NN-<slug>` with explicit merge commits (never directly into `main`); only shared `NN-<slug>` opens the PR to `main`.
- Land every PR onto `main` with a squash merge and an explicit conventional-commit message (never the pre-filled default; PR titles stay free-form):
  `gh pr merge <N> -R <owner>/<repo> --squash --delete-branch --match-head-commit <sha> -t "<conventional subject> (#N)" -b "<what/why plus footer>"`, or a PR merge tool that accepts a custom squash title and body. If the available PR merge tool does not accept a custom squash title and body, run `gh pr merge` from outside any repository checkout so `--delete-branch` never switches a shared checkout or fails in a linked worktree.
- Squash message shape: conventional-commit subject + ` (#N)` suffix, body for what/why, footer `Part of #NN` (or `Closes #NN` when the PR finishes its issue). One ticket per squash, except the [whole-spec PR](implement-spec.md#hand-off-the-spec-for-review).
- **Stacked PRs land bottom-up**: once the human approves merging the stack, a single focused agent runs the full sequence — retarget each child's base to `main` *before* merging the base, squash-merge the base, transplant the next child with `git rebase --onto <new-main> <old-base> <child-branch>`, push with `--force-with-lease`, and repeat until the stack lands.
- Delete the scoped branch after merge (remote and local).
- After landing a spec PR or stacked spec sequence, emit the post-merge boundary cue in [implement-spec policy](implement-spec.md#human-seam-gate-visual-evidence-and-post-merge-cue).

## Retained planning, research, and prototype sources

Keep original planning, research, and prototype primary-source files on a published branch outside `main`, record the verdict or resolution on the owning issue, and link that issue to the source files. Keep validated decisions and current implementation guidance on `main`.

Retain these source branches on `origin` (never merge them to `main` and never delete them remotely). Once the remote branch is verified on `origin` and local work is accounted for, remove the local branch and any extra local worktree so local checkouts represent active work only.

Use the repository's issue-number naming rule for new branches. Preserve existing source branch names and links unless a rename is explicitly requested. Tags may remain supplementary references; they do not replace retained source branches.

## Personal stays local; findings get promoted

- Keep personal work invisible to the team: no `git push` involving `personal/*`, no PR from it, no issue comment pointing at personal paths. `.scratch/personal/` stays untracked and out of scoped commits.
- **Concrete `personal/*` lifecycle**: keep one topic branch per experiment — avoid retry-clone pileup (`-v2`, `-try2`). Close every personal branch through one of three explicit exits:
  1. **Promote** (decision-impact trigger: changes a shared decision, glossary term, or unblocks a ticket): propose the promotion and wait, then copy findings onto a clean `NN-<slug>` branch with normal commit/PR approval.
  2. **Discard**: delete the local branch and worktree once the experiment is concluded and no longer needed.
  3. **Bundle-archive**: write a verified git bundle outside tracked files (`.scratch/personal/archives/<topic>.bundle`), verify it restores cleanly, then delete the local branch and worktree.

## Local workspace hygiene

Local branches and worktrees should represent **active work only**:

- Immediately after a PR merges, remove its local worktree (if any), delete the merged local branch, and run `git fetch --prune`.
- For retained remote source branches, delete the local branch and worktree once verified on `origin`.
- During `implement-spec`, remove each implementer worktree as soon as its work is accounted for on the integration branch.

### Inspect the declared final workspace

To compare the primary checkout with an agreed finish condition, run [`scripts/inspect-workspace.mts`](../../scripts/inspect-workspace.mts) from a checkout of the same repository.

The command emits an indented JSON report with caller and target paths, branches, HEADs, staged/unstaged/untracked files, and linked worktrees. It verifies repository identity via the Git common directory, checks declared retained branches against expected OIDs, disables Git's optional index writes, and returns non-zero on any mismatch or inspection error.

```bash
# Require clean main only when that is the agreed final state.
node scripts/inspect-workspace.mts \
  --primary-path /path/to/primary/checkout \
  --expected-ref main \
  --expected-clean

# Verify exact HEAD and a remote-only retained branch OID after deleting its local branch.
node scripts/inspect-workspace.mts \
  --primary-path /path/to/primary/checkout \
  --expected-ref main \
  --expected-head "$expected_head" \
  --expected-clean \
  --expected-retained-branch "origin/$retained_branch:$retained_oid"
```

`--expected-retained-branch` accepts `<local-branch>:<oid>`, `<remote>/<branch>:<oid>` (such as `origin/<branch>:<oid>` after deleting a local branch), or `refs/...:<oid>`. `--expected-worktree` requires each listed path to exist; reserve `--expected-worktree-count` for explicit whole-repo cleanup plans rather than routine post-merge checks when unrelated worktrees exist. `--expected-ref` accepts a branch name, `refs/heads/<branch>`, or `HEAD` for a detached checkout. Omitting `--expected-clean` allows a dirty checkout when the agreed finish condition permits one.

### Plan and apply local cleanup

Use [`scripts/cleanup-local-repo.mts`](../../scripts/cleanup-local-repo.mts) to prepare a saved cleanup plan. Generating a plan does not authorize application. Keep the plan and any recovery bundle outside the checkouts.

```bash
node scripts/cleanup-local-repo.mts plan \
  --target-dir /path/to/repo \
  --integration-target main \
  --keep-branch retained-topic \
  --archive-branch unintegrated-topic \
  --archive-path /path/to/recovery.bundle \
  --out /path/to/cleanup-plan.json
```

Omit archive options when no unintegrated branch is selected. Unknown integration defaults to `keep`. For squash merges, pass `--pr-evidence /path/to/pr-nominations.json` (`[{"branch": "topic", "number": 123, "repository": "owner/repo"}]`); the helper verifies the merged PR's exact head and reachable merge commit against GitHub.

Review the complete inventory, OIDs, actions, reasons, recovery commands, and exact expected survivors. After the human approves that specific plan, apply it with its approved digest:

```bash
node scripts/cleanup-local-repo.mts apply \
  --plan /path/to/cleanup-plan.json \
  --approved-digest "$approved_digest"
```

Application rechecks fresh branch and checkout state before each deletion and verifies final state even on a no-op retry. Unintegrated refs require a recovery bundle restored and verified at exact approved OIDs in an isolated repository before deletion. Worktree removal is non-forced, ref deletion checks the approved OID, the invoking checkout/branch is protected, and remote refs are never touched. Use a quiet workspace. Run disposable Git fixture tests with `node --test scripts/cleanup-local-repo.test.mts`.
