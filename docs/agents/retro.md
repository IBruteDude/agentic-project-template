# Follow through after `/retro`

Follow the vendored [retro skill](../../.agents/skills/retro/SKILL.md) to identify environment improvements, then apply this policy so accepted findings turn into durable fixes rather than dying in the chat thread. Keep the upstream skill and `skills-lock.json` unchanged.

## Primary inputs and coverage

Gather evidence from both of these primary sources when reviewing completed work:

- **Contributing local session logs** for the work under review.
- **Human review inputs**: PR review comments, merged PR review threads, or post-merge sweep notes from pre-merge seam checks and live app inspection. When a spec merged without line-by-line PR comments and no sweep notes appear in the prompt, ask the human for 3 to 5 observations before drafting the retrospective.

State explicitly which sources were inspected and which were unavailable or uninspected (for example, teammates' local sessions on other machines or unarchived threads). Never imply full team coverage when only local sessions were read.

## Evidence bar before proposing rules or checks

In every retrospective summary, distinguish three facts clearly:

1. **Source availability** — what sessions, logs, and PR threads exist and were accessible.
2. **Review coverage** — which sources were actually read vs skipped.
3. **Disposition** — the concrete next action for each finding.

Before adding a new lint rule, automated check, or policy constraint, cite concrete **bad** (observed failure) and **valid** (acceptable pattern that must stay allowed) examples from the evidence. Keep `/retro`'s ordering: prefer deterministic checks over prose rules, put genuine judgement calls in `CODING_STANDARDS.md`, and keep `AGENTS.md` sparse.

## Route accepted findings

In the retrospective proposal itself (before asking the human to pick exits), group findings into an ordered execution plan rather than a flat list:

- Name which findings bundle into one small immediate-fix branch in this session and which exit to separate fresh sessions per [PHASE-BOUNDARIES.md](../../.agents/skills/ask-matt/PHASE-BOUNDARIES.md). Note any sequencing dependency on active PRs or threads.
- State the recommended skill flow per exit (for example, `/grill-with-docs` followed by `/implement` with `/tdd` and `/code-review`, or `/correct`). Use single-session flows for single-session environment fixes.

Once the human agrees on which candidates matter, route each accepted finding to one of three explicit exits:

1. **Immediate small environment fix**: targeted pointer, wording clarification, small check, or regression test. Open one scoped issue and branch (`NN-<slug>`) for the accepted batch while honoring repository approval gates (present proposed diffs before editing `AGENTS.md`, `docs/agents/*`, or repo skills; present commit proposals before committing).
2. **Linked GitHub issue**: larger engineering changes, debatable design/policy trade-offs, cross-cutting refactors, or project-wide audits (for example, scheduling `/grill-with-docs` or `/improve-codebase-architecture`). File a focused GitHub issue carrying the evidence, bad/valid examples, and recommended next skill, using only the closed label set in [triage labels](triage-labels.md).
3. **Explicit skip**: note why a candidate is intentionally skipped (already covered by an existing check or doc, one-off noise, or out of scope) so future runs do not re-litigate it without new evidence.

## Post-retro phase-boundary cues

Keep `/retro` focused on environment upgrades and route recurring defect classes (observed twice or more) to `/correct`. Before closing a post-spec `/retro`, check two separate-session cues:

- **Architecture deepening.** When the completed spec carries a `milestone` tag from the active Delivery Index or closes a major multi-PR spine, remind the human to run `/improve-codebase-architecture` in a fresh session.
- **Live verification skill.** When the completed spec carries a `verify-skill` tag from the active Delivery Index or adds user-facing UI routes beyond initial shells, cue `/create-verification-skill` if no project `verify-*` skill exists yet. Once a `verify-*` skill exists, cue `/maintain-verification-skill` instead.
