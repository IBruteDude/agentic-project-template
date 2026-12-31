# Weekly agent environment review

Standing checklist for the local review session that curates this repository's agent environment: upstream skills, agent-facing docs, retro coverage, and skill lifecycle. The CI side is the read-only Skills Upstream Check workflow (`.github/workflows/skills-drift.yml`), which reports to its run summary and never opens issues.

## Decision record

The weekly review replaced issue-per-finding drift workflows. Four decisions are deliberate:

- **No issues, no pings.** Routine environment maintenance stays out of the issue tracker. The sensor publishes to its run summary only; discovery rides the weekly cadence and this local review.
- **Committed snapshot, refreshed only by this review.** `skills-upstream-snapshot.json` is the committed baseline that makes upstream additions, removals, renames, mergers, and deprecations visible. CI diffs it read-only; this session refreshes it inside its normal approval-gated commit.
- **Full deep sweep every week.** The audit surface is small enough for a full sweep with per-area verdicts rather than a rotating partial sweep.
- **Upstream as default recommendation.** Adopting an upstream change is an explicit, reasoned call in the record, never a silent replacement of local policy overlays.

Revisit triggers: a cadence repeatedly skipped or rubber-stamped, or upstream growth that makes the weekly deep sweep too expensive, reopens the rotation question.

## Cadence

- CI sensor: Saturdays 03:00 UTC, plus `workflow_dispatch` on demand. Run summary only, no issues, fully read-only.
- Local review session: weekly scheduled or manual kickoff.
- Quiet week: the sensor reports zero findings AND the week's local activity shows nothing worth review. Sensor tip movement alone is informational, not a finding. Report one line ("quiet week, skipping") and stop.
- The review always re-runs the check locally (`node scripts/skills-upstream-snapshot.mts diff`). CI findings are pointers, not ground truth.

## Session prep (kickoff + prep)

1. Re-run the drift check locally (`node scripts/skills-upstream-snapshot.mts diff`; add `--json` for machine-readable prep output) and load this morning's sensor run summary.
2. Inventory the week: merged PRs, closed issues, new or updated ADRs, edits to `docs/standards/*` and `docs/agents/*`, and local sessions that touched the agent environment.
3. Check for any pending `IBruteDude/art` updates via `/art-sync` (or generic local improvements worth sending back via `/art-upstream`).

## Full deep sweep (every week, per-area verdicts)

Emit a verdict per area: current, drifted, or stale, each with evidence. Never a blanket "all good".

1. Pinned skills: the lock drift table, plus usefulness and lifecycle (propose add, remove, refine, or create) against `docs/agents/skills-map.md`.
2. Upstream inventory: added skills filtered against the exclusion section of `docs/agents/skills-map.md`; removed, renamed, merged, and deprecated skills adjudicated one by one.
3. Agent docs: `AGENTS.md` pointers, `docs/agents/*`, and `docs/standards/*` freshness against the enforcement surface (`scripts/check.mts`, `.github/workflows/ci.yml`, `suppressions.json`).
4. ADRs: conflicts between ADRs, stale statuses, decisions contradicted by current docs.
5. `README.md` and `docs/onboarding/`: still consistent with the above.
6. Retro coverage: (a) merged PRs and closed issues with no retro record, (b) accepted retro findings whose chosen exit never landed. Evidence is GitHub activity (including issue comments) plus the reviewer's local sessions, disclosed explicitly per `docs/agents/retro.md`.

## Reconciliation ladder (per local delta on a drifted skill)

Repo-wide investigation first: grep `AGENTS.md`, `docs/agents/*`, `docs/standards/*`, `README.md`, `docs/onboarding/*`, and the vendored skill itself for anything affecting or affected by the upstream change. Then, per delta:

- **Adopt and drop.** Upstream now covers it. Drop the local overlay after the hash bump.
- **Keep and trim.** Upstream partially covers it. Trim the overlay to the remaining delta and say why.
- **Contribute and defer.** The local fix is better. Draft the upstream PR text and hand it to the human to file. Drop the overlay only after the upstream merge.

Upstream adoption is the default recommendation, never a silent replacement. Every call is explicit and reasoned in the record. Project-local policy overlays (approval gates, git-workflow overrides, compliance boundaries) always stay local. Pins move first (`npx skills update` per the Skill integration and update audit in `docs/agents/skills-map.md`). Overlay decisions happen after the hash bump.

## Record

Write the latest non-quiet week's findings into the rolling committed record at `docs/agents/environment-review-record.md`, updating it in place (`git log -p` holds the week-by-week archive). Skip updates on quiet weeks. Each swept area appears with its own verdict, never merged into one summary line. Vendored skills stay immutable. Every `AGENTS.md`, `docs/agents/*`, and repo-skill diff waits for explicit human approval before editing.

## Snapshot maintenance

Once findings are adjudicated, the review session refreshes `skills-upstream-snapshot.json` (`node scripts/skills-upstream-snapshot.mts refresh`) and commits it in its normal approval-gated commit. CI diffs the committed snapshot and never refreshes it.

## Scheduled kickoff prompt

```text
Weekly agent environment review kickoff.
1. If the Saturday Skills Upstream Check run summary reports zero findings
   and this week's local activity (merged PRs, closed issues, doc edits,
   new ADRs, sessions touching agent-environment files) shows nothing worth
   review, report "quiet week, skipping" and stop.
2. Otherwise prep: run `node scripts/skills-upstream-snapshot.mts diff`
   locally, collect the week's GitHub activity pointers and local session
   inventory, and load the standing checklist at
   docs/agents/environment-review.md.
3. Run the full deep sweep with per-area verdicts, apply the reconciliation
   ladder to any drifted skill, check retro coverage, and end in
   approval-gated proposals for me.
Vendored skills stay immutable. All AGENTS.md and docs/agents diffs wait for
my explicit approval before editing.
```
