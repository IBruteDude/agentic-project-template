# Run implement-spec in this repository

Follow the vendored [implement-spec skill](../../.agents/skills/implement-spec/SKILL.md) with the repository rules below. Keep the upstream skill and `skills-lock.json` unchanged when adding repository policy.

Retain its task graph, exploration, ticket implementers in separate worktrees, merger subagents, TDD, final code review, and cleanup. Pass this policy to every implementer and merger as a context pointer.

## Check scope and ownership first

Identify the driving human, the spec, its complete set of in-scope tickets, and their blocking relationships. Use [the issue tracker](issue-tracker.md) to read GitHub bodies, comments, and current assignees.

Before creating implementation branches, launching implementers, committing, pushing, or opening a PR, check the spec and every in-scope ticket:

- Proceed only when each GitHub issue is assigned solely to the driving human.
- For unassigned work, investigate available ownership evidence and ask for an explicit decision. Invocation alone does not establish ownership. Assign issues only with explicit approval, then verify their actual assignments before proceeding.
- If an issue has multiple assignees or belongs to another human, stop until ownership or scope is explicitly resolved. This workflow has no exception to the multi-assignee branch rules.
- For local ticket files, use explicit ownership in the supplied material or a human confirmation covering the spec and enumerated tickets. Investigate and ask when ownership is missing. Record the confirmed owner in the local run record.

Recheck eligibility when scope or ownership changes. Keep external dependencies outside the selected implementation scope unless the human explicitly adds them and ownership passes this check.

## Authorize the selected run

Use normal PR mode by default. An explicit request for a local experiment or no PR selects [local mode](#keep-local-experiments-local).

Once ownership passes, invoking `implement-spec` authorizes the selected spec's ticket commits, integration commits, and merges between its implementation branches without per-commit approval. In normal mode it also authorizes integration branch pushes, creating the draft PR (or stacked PRs when selected below), updating them, and marking them ready for review.

Keep commits focused on individual tickets. Use the spec's owning issue for integration merge commits. Apply the [git workflow](git-workflow.md) requirements for human author identity, conventional messages, assistance attribution, staged-diff inspection, and commit hygiene. Verify the author before the first commit and whenever identity changes. Report the resolved author and branches at run setup, and confirm any cross-model `/code-review` preference once per [code review policy](code-review.md).

This authorization ends at the review handoff or when the run stops. Obtain separate approval for merging any PR into `main`. Ordinary approval rules apply to work outside this run.

## Set up the integration branches

In normal mode, identify the spec's owning GitHub issue. Name the integration branch `NN-<spec-slug>` from that issue's title. Name each implementer's branch from its own ticket issue using the existing branch rules.

When a spec exceeds 5 tickets or crosses a `/pr` one-way door, propose the [stacked-PR slice cut](#stacked-pr-option-large-specs-or-one-way-doors) here at run setup (before Wave 1) so each slice lands on its planned stack branch from the start instead of splitting a monolithic PR at handoff.

Record the integration base SHA for the final code review. Base each implementer's worktree on the integration branch and merge the current integration tip into it before handing it to the merger, as the upstream skill requires.

Inspect existing branches and worktrees (`git worktree list`, `git branch -a`) before creating or reusing them. If the intended branch contains unrelated work or retained planning evidence, stop and ask how to resolve the collision. Preserve retained source branches and their links during integration and cleanup.

## Advance the execution frontier

Use the selected tickets' dependency graph and a run record of integrated commits and verification evidence to schedule work. A ticket assigned to the driving human remains eligible for this run.

Treat an internal blocker as satisfied when its required work is integrated and verified at the boundary declared by the spec. Honor explicit intermediate verification boundaries, including expand-contract work whose full checks pass only at final integration. Record expected intermediate failures and require the final checks before review handoff.

External blockers still require normal resolution. Keep GitHub dependency edges intact. Leave the spec and ticket issues open until the final PR merges, even when their implementation has unblocked later tickets within this run.

Read [the toolchain](toolchain.md) before choosing validation commands. Isolate or serialize parallel test runners that share mutable state or a database.

Keep the Conductor thin and out of inline code edits: create a gitignored run directory under the primary checkout (`<primary-checkout>/.scratch/personal/runs/<run>/`), pass its resolved absolute path to every worker, redirect verbose check/test stdout there, and exchange structured worker receipts (`branch`, `HEAD SHA`, `actual model + harness`, `commands run + pass/fail`, `log paths`, `seam/migration/blocker notes`) instead of raw logs. Run a [PHASE-BOUNDARIES.md](../../.agents/skills/ask-matt/PHASE-BOUNDARIES.md) check between waves if Conductor context grows heavy.

Triage complex tickets upfront (those spanning >2 stack layers, complex UI, or complex concurrency, crypto, auth, or privacy state machines) for dedicated escalation routing. During integration merges, regenerate lockfiles and generated outputs instead of text-merging them.

When an implementer hits a non-trivial security, concurrency, crypto, or schema seam before committing, the implementer escalates the small extracted artifact and contract to the main session for in-flight `doubt-driven-development`. Never nest a review inside the subagent.

## Hand off the spec for review

### Default: whole-spec PR

In normal mode, push the integration branch and open one draft PR after the first ticket is merged into it. Target `main` and include closing references for the spec and its in-scope tickets. Keep the PR updated as implementation progresses.

Run `/code-review` and any bounded re-check per ticket before merging each ticket into the integration branch. Keep the fixer model distinct from the sole reviewer or sole re-checker per [code review policy](code-review.md). After all tickets are integrated, run a whole-spec `/code-review` against the recorded base when integration edits or conflict resolutions were added (or when any ticket skipped per-ticket review). Use an implementer to address blocking findings, then run the required automated checks against the final integration tip.

Mark the PR ready when the implementation criteria verifiable by the agent, required automated checks, and agent code review are complete. List human-only acceptance items explicitly as pending — never mark them verified on the human's behalf:

> Automated checks passed. Agent code review findings addressed. Human acceptance pending:
>
> - [ ] Verify `<human-only scenario 1>`.
> - [ ] Verify `<human-only scenario 2>`.
>
> Ready for human review. Merge awaits approval.

If implementation, automated verification, or review remains blocked, keep the PR draft and report completed work, evidence, and the blocker.

The whole-spec PR may cover the spec and all of its tickets. After separate human merge approval, use the explicit squash-message rules in [Landing PRs](git-workflow.md#landing-prs), using the spec as the squash scope and closing references for its tickets. This is the exception to one ticket per squash.

### Stacked-PR option (large specs or one-way doors)

When a spec is large or crosses a `/pr` one-way door (see [When to stack PRs](git-workflow.md#when-to-stack-prs)), cut the spec into a short stack by reversibility and architectural seam instead of one monolithic PR: safe two-way-door prep PRs first, followed by a small mandatory-review one-way-door final PR.

- Plan the stack slices before opening PRs and include the 2-line stack header at the top of each PR's `## Summary` (keeping `/pr`'s 3-section structure untouched).
- Run `/code-review` and any bounded re-check per ticket before bundling tickets into a stack slice. Keep the fixer model distinct from the sole reviewer or sole re-checker per [code review policy](code-review.md). When a slice bundles multiple tickets with cross-ticket integration edits, run a pre-PR `/code-review` on the slice tip as well to satisfy [Opening PRs](git-workflow.md#opening-prs). Verify all automated checks against the final tip of each PR.
- Place closing references for each ticket on the PR that completes it (and the spec closing reference on the final PR in the stack).
- Once the human approves merging the stack, a single focused agent runs the bottom-up landing sequence in [Landing PRs](git-workflow.md#landing-prs).

Clean up implementer worktrees only after their work is accounted for on the integration or stack branch(es). Preserve unfinished work and retained evidence when a run stops.

### Human seam gate, visual evidence, and post-merge cue

- **Security-critical stack gate.** Apply this gate when the spec issue carries a `security-critical` tag from the active Delivery Index or touches auth, crypto, privacy, ingress, or external-data boundaries. Cue the human to run `/blast-radius` across the stack's top cross-PR safety invariants before marking the final PR ready. Keep the final PR draft until executed code proves every core invariant and none remain `unproven`.
- **Visual UI evidence.** On PRs that add or change user-facing UI, keep GitHub PR `## Evidence` focused on command output and verified summaries. Offer inline screenshots or a short browser recording in the review session, and capture them when the human asks. Trim raw browser recordings with `node scripts/make-clip.mts` (see [the toolchain](toolchain.md)) before sharing them inline or handing them off for manual GitHub PR upload. Never commit visual evidence binaries to git.
- **Human pre-merge scope and contributor switch.** While a single driver runs specs, pre-merge human review covers `/pr` `## Summary`, `## Evidence`, and `## Merge Danger`, plus migrations and public contracts on one-way door PRs. It skips line-by-line PR review of internal implementation files. When additional contributors from root [`AUTHORS`](../../AUTHORS) author product PRs, require a second-human seam walkthrough before merge.
- **Hardening-docket deferrals.** Route non-blocking manual checks or rough edges to the active hardening docket only when they are two-way door items with a named swap seam. Resolve any one-way door defect or `unproven` core invariant before merge.
- **Post-merge boundary cue.** Immediately after landing a spec PR or stack, cue the human to run an optional `/how` walkthrough or live app inspection for 3 to 5 post-merge sweep notes, then run `/retro` with those notes. `/retro` owns the separate-session `milestone` and `verify-skill` cues in [post-retro phase-boundary cues](retro.md#post-retro-phase-boundary-cues).

## Keep local experiments local

Use `personal/<user>/<topic>` for both integration and implementer branches, with a distinct lowercase kebab-case topic for each. Create local draft commits automatically under the same ownership, identity, hygiene, implementation, and verification rules.

Keep all branches and commits local. Make no pushes, PRs, or GitHub issue changes, including assignment, comments, labels, or closure. If ownership of GitHub tickets needs changing, wait for explicit resolution before starting. Report the local integration branch, evidence, and any pending human acceptance at handoff.

Use one authoritative tracker per run:

- With GitHub tickets, use GitHub as the ticket source and the local run record for execution evidence. Leave the GitHub issues unchanged.
- With supplied local ticket files, use those files as the tracker and keep progress local. Reference their paths in commit footers instead of inventing GitHub issue numbers.

Promote only after an explicit human request. Before publishing file-based work, create or map the spec and tickets to GitHub with human authorization, then repeat the ownership check. Follow the personal-to-scoped promotion approval rules. Keep the personal originals local.
