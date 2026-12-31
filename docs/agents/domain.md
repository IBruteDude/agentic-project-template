# Domain Docs

Use this guidance when exploring code, settling domain terms or design decisions, pacing grilling sessions, checking new classifications, reconciling advisory or collaborator drafts, and reviewing a grilling session before closure.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root, or
- **`GLOSSARY-MAP.md`** at the repo root if it exists: it points at one `GLOSSARY.md` per context. Read each one relevant to the topic.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in, and grep `docs/adr/` before claiming to cover "all" instances of a cross-cutting concern. Before writing any cross-ADR catalog or standards roster — especially after `/compact` turns primary context into a summary — re-read each cited ADR's `## Decision` and rejected alternatives rather than relying on summary notes, or mark the list explicitly partial. In multi-context repos, also check `src/<context>/docs/adr/` for context-scoped decisions.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

Single-context repo (most repos):

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

Multi-context repo (presence of `GLOSSARY-MAP.md` at the root):

```
/
├── GLOSSARY-MAP.md
├── docs/adr/                          ← system-wide decisions
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/                  ← context-specific decisions
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## Use the glossary's vocabulary

Use `GLOSSARY.md` for the project's core domain concepts. Use plain engineering English everywhere else, and keep single-feature or provisional terms in their owning draft, issue, or ADR.

Avoid synonyms listed under `_Avoid_:` in `GLOSSARY.md`.

When an existing glossary term clashes with concrete evidence or standard domain meaning, challenge it explicitly instead of working around it:

> _Challenge glossary term (<Term>): ..._

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0007 (event-sourced orders), but worth reopening because…_

## Record settled terms and decisions

During design discussions, apply [domain-modeling](../../.agents/skills/domain-modeling/SKILL.md) as terms and decisions settle: update `GLOSSARY.md` inline for domain terms, surface choices that meet its ADR criteria promptly, and draft agreed ADRs using [the repository's ADR conventions](../adr/README.md) with the trade-offs and reasons behind the choice. Write ADR and glossary prose to the [technical-writing](../../.agents/skills/technical-writing/SKILL.md) standard, and distinguish accepted architecture targets from implemented behavior.

Add a term to `GLOSSARY.md` only when it passes all four tests:

- **Cross-cutting domain concept.** The term names a problem-space concept shared across features or stages, written per [GLOSSARY-FORMAT.md](../../.agents/skills/domain-modeling/GLOSSARY-FORMAT.md). Keep storage seams, metric formulas, and single-feature mechanics in their owning ADR or spec.
- **Real prior gap.** An experienced engineer using standard English vocabulary would break a project rule without this definition.
- **Clear name.** The name aligns with standard domain meaning rather than inverting an established word. Rename false friends instead of guarding them with `_Avoid_:`.
- **Human approval.** Add, rename, or remove glossary entries only with human approval. Add an `_Avoid_:` line only for genuine confusion traps between nearby concepts.

When a rename or removal is approved, update `GLOSSARY.md` and sync live canonical docs. Supersede an accepted ADR only when an actual technical, legal, or product decision changes, following the three-phase dependency-gated lifecycle in [docs/adr/README.md](../adr/README.md) (collapse superseded ADRs to a tombstone stub once zero live code, migrations, or open specs depend on them, rather than deleting the file as in upstream `ADR-FORMAT.md`).

For major naming passes, ground proposals in raw evidence and `GLOSSARY.md` rather than prior draft prose. Run a fresh-context review before locking a major rename.

When a decision has a tracker issue, link its record from the resolution and link the issue from the record. Reference existing records rather than duplicating them.

## Documentation check

Before resolving a decision ticket, test every major settled decision explicitly against the three ADR criteria in [ADR-FORMAT.md](../../.agents/skills/domain-modeling/ADR-FORMAT.md) (hard to reverse, surprising without context, real trade-off). List all newly resolved domain terms, and link existing or newly drafted records. When skipping an ADR for a settled decision, name which criterion failed rather than citing older closed tickets that lacked ADRs.

Resolve missing records before closure. When a ticket drafts or updates ADRs or `GLOSSARY.md`, run `node scripts/check.mts` and pre-PR `/code-review` and fix blocking findings before posting the final resolution comment, closing the decision ticket, or updating the planning map. Any deferral needs explicit human agreement and a reason. Include this disposition in the resolution. When the resolver differs from `issue.author`, follow [Cross-author issue review](issue-tracker.md#cross-author-issue-review) before closing the ticket or updating the planning map.

## Pace wide grilling sessions

- **Split oversized frontiers gently.** Follow `grilling`'s native dependency frontier by default. Only when an unblocked frontier would dump more than 4 to 5 unrelated questions at once, group by topic across turns and finish every open or revised item in the current group before starting the next.
- **Keep one decision per question.** Split multi-layer topics (for example, runtime seam, packaging, and binary hardening) into separate questions or AFK research.
- **Separate settled baseline from the live trade-off.** State already-settled ADR or ticket rules briefly as fixed baseline, then put only the live trade-off on the table. Re-ratify constants inherited from replaced machinery (schedules, names, paths) explicitly rather than carrying them forward as settled decisions.
- **Lead with concrete stakes and candid downsides.** Open each question with a concrete plain-English example grounded in real operational or workflow stakes before abstract rules, protocol jargon, or cross-ADR identifiers. Before proposing changes to any skill-owned artifact format (`GLOSSARY.md`, `docs/adr/`, `CODING_STANDARDS.md`), read every owning and consuming skill under `.agents/skills/` first. Give a clear recommendation while stating each option's concrete downsides candidly, including the pick's, and tag unmeasured performance expectations `not measured` (matching [code-review.md](code-review.md)).
- **Start from built-in features on architecture tracks.** Propose built-in framework or database features first and name the concrete gap before proposing custom tables, registries, or abstractions.
- **Keep sketches and Mermaid blocks readable and verified.** Show a compact plain-English ASCII sketch beside each option when comparing screen layouts, card anatomy, or browse filters. Keep Mermaid labels short, split tall flowcharts, set `%%{init: {'sequence': {'mirrorActors': false}}}%%` on long sequences, and pre-check drafted blocks with `node scripts/domain-docs-check.mts --mermaid`.

## Check new classifications

Before you propose or lock a new or reshaped classification, map it against `GLOSSARY.md` and accepted ADRs. This covers categories, states, tiers, enums, axes, layers, module partitions, and reason codes. When a classification sets policy, has borderline or multi-axis tension, or reshapes an existing model, use [taxonomy-carving](../../.agents/skills/taxonomy-carving/SKILL.md) or ask the human. Keep trivial binary or settled standard choices in normal grilling.

## Reconcile advisory or collaborator drafts

When reconciling against an advisory or collaborator draft, separate each underlying concern from the draft's proposed solution. Drop items that `docs/VISION.md`, `GLOSSARY.md`, accepted ADRs, or settled tickets already cover. Reject and name any conflict with `docs/VISION.md` or accepted ADRs. Route valid out-of-scope concerns to their owning ticket rather than importing draft fields or workflows. Restate any remaining in-scope concern in this repository's terms. Apply [Check new classifications](#check-new-classifications) when the concern proposes or reshapes a classification. Grill the concern before adoption.

## Final review

Before confirming shared understanding or closing a grilling session:

1. Run `git fetch origin` and check `origin/main`'s latest `docs/adr/`, `GLOSSARY.md`, and referenced GitHub issues so multi-day or parallel sessions do not collide on ADR numbers or stale tickets. Then reread the whole discussion for missed points, reasoning gaps, contradictions, and unclear interpretations from either participant. When drafting contract ADRs that embed DDL, role grants, state machines, or Mermaid flows, verify three semantic invariants before drafting: role grants match every write and middleware path, cited ADR state/enum sets match verbatim, and Mermaid decision branches match the prose.
2. Investigate gaps in understanding that would benefit from further grilling. Identify open questions, including decisions left implicit. Ask those needed to settle this discussion, with recommended answers. Record questions belonging to another decision in its ticket, with a dependency when they block closure.
3. Resolve findings before requesting final confirmation. Preserve settled decisions unless a concrete conflict emerges. Material unanswered questions leave the discussion open.
4. Complete the [documentation check](#documentation-check).
5. Present the findings and documentation disposition with the final proposal. Give a brief all-clear when the review finds no gaps.
