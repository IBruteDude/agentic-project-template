# Run `/to-spec` and `/to-tickets` in this repository

Follow the vendored [to-spec](../../.agents/skills/to-spec/SKILL.md) and [to-tickets](../../.agents/skills/to-tickets/SKILL.md) skills with the repository rules below. Keep the upstream skills and `skills-lock.json` unchanged.

## Before starting `/to-spec`

1. **Check any Delivery Index and serial gate.** If the repo tracks an open Delivery Index issue, fetch it with `gh issue view` to confirm the next unblocked spec, its assigned ADR sections, its review gate tags, and any prerequisite chore or pre-spec spike. Run one active spec targeting `main` at a time unless disjoint parallel specs are explicitly marked. Confirm the preceding spec is merged and its `/retro` findings are routed before drafting the next spec. Confirm that no one-way door defect or `unproven` core invariant was deferred to a hardening docket.
2. **Load only the slice's canon.** Read `docs/VISION.md` (when present), `GLOSSARY.md` (when present), `CODING_STANDARDS.md` (when present), any matching `docs/standards/*.md` branch guides, and only the exact `docs/adr/` files relevant to this spec.
3. **Complete any blocking pre-spec spike first.** When a spec depends on a short technical spike, finish and record the spike outcome before publishing the spec.

## Write pointer-first specs (`/to-spec`)

Keep `docs/adr/` and `docs/standards/` as the single source of truth so each spec stays concise and well under GitHub's issue limit:

- **Cite, then wire.** Reference the exact ADR numbers and section headings this spec builds or extends instead of restating settled schemas, state machines, or policies. Spend the spec body on slice user stories, cross-ADR wiring, slice-local deltas, concrete test seams, and explicit out-of-scope handoffs to later specs.
- **Vet Step 2 seams.** Present proposed seams as a `Seam | Catches | Misses` table and include only targets with a live caller in this spec (defer future-spec targets to their owning spec).
- **Keep slices bounded.** Target 5 to 15 vertical-slice tickets that fit inside one smart-zone window (~150k tokens) and one reviewable PR or short stack. If a draft grows past ~15 tickets, split it into two sequential specs before publishing.
- **Embed cross-cutting invariants in every domain spec.** Attach the project's non-negotiable cross-cutting acceptance checks (auth, privacy, telemetry, isolation) directly to the specs and slices that touch those boundaries.
- **Wire the tracker and gate tags.** Attach the published spec issue as a native sub-issue of its Delivery Index (if present) with native `blocked_by` edges per [issue tracker](issue-tracker.md) and cite `docs/VISION.md` when present. Stamp any active gate tags (`security-critical`, `milestone`, `verify-skill`) near the top of the spec body. End the body with the trailing attribution line in [git workflow](git-workflow.md#commit-identity-and-attribution).

## Emit self-contained ticket pointers (`/to-tickets`)

- **Bound each ticket's reading list.** Include a short `References` line in every ticket citing stable canon pointers only (parent spec issue, exact ADR numbers, and matching `docs/standards/*.md` guides) while omitting source-code paths and copied package version pins, so a fresh `/implement` window loads only what that slice needs.
- **Keep parallel waves merge-clean.** Serialize tickets that add migrations to the same database context or schema, and assign one owning ticket per shared contract.
- **Avoid mega-tickets.** Prefer splitting any ticket that spans three or more distinct subsystems into separate vertical slices so per-ticket review churn stays bounded.
- **Confirm assignment in Step 4.** During the Step 4 breakdown quiz, ask whether to assign the published spec and tickets to `@me` on creation.
- **Preserve invariant tests on the frontier.** Attach cross-cutting invariant criteria directly to the vertical-slice tickets that own those tables or endpoints rather than deferring them to a separate cleanup ticket.
- **Keep parent index and spec issues open.** Follow [issue tracker](issue-tracker.md) for native sub-issue and `blocked_by` wiring, and leave the parent spec issue open until its PRs merge.
