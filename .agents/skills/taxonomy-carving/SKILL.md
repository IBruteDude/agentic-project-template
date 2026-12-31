---
name: taxonomy-carving
description: Use rival cuts to carve categories, tiers, enums, axes, layers, or partitions when grilling or design invents, splits, or reshapes them.
---

# Taxonomy carving

Carve a classification at its real joints by testing concrete examples and comparing rival structures before proposing a roster.

## Scope and handoff

- **Inside `grilling` or `wayfinder`**: Step in only on branches that invent, split, or reshape categories, tiers, enums, axes, layers, or partitions. Leave binary or bounded trade-offs in `grilling`'s normal yes/no format. Return the surviving rival cuts, the deciding examples, and one opinionated recommendation into the `grilling` round so "yes" accepts a checked structure with its main alternative visible.
- **Standalone**: Run the carving steps below to settle the structure with the user, then hand off to `grilling` for non-taxonomy open decisions and `domain-modeling` to update `GLOSSARY.md` or record an ADR if warranted.

## Process

### 1. Ground and check existing standards

Read `GLOSSARY.md`, `docs/VISION.md`, and relevant `docs/adr/` records if present. Check whether an established external standard (for example, BCP 47 for language) or existing repo terminology already covers the classification.

*Done when*: you name the candidate standard or existing repo terms, or state in one line the exact gap where none fits.

### 2. Build the example set

Collect concrete, real-world examples across four kinds before proposing any list of categories:

1. **Normal**: everyday examples that should fit cleanly.
2. **Borderline**: awkward cases on the edge between two categories.
3. **Two-at-once**: cases that want two categories at the same time.
4. **Outside**: cases that sit beyond the current list or outside the rules.

Pull examples from real available sources first (repo docs, closed research tickets, existing code, schemas, logs, or primary standards) and cite each sourced example's origin; synthesize extra edge cases only to cover gaps across the four kinds.

- Start every run with **6–8 probe examples** covering all four kinds (at least 1 normal, 2 borderline, 1 two-at-once probe, 1 outside probe) to test whether a known standard or small closed set holds cleanly.
- Expand to **12–20 examples** covering all four kinds whenever Full gear fires (Step 3).

*Done when*: all four kinds have concrete examples and sourced cases cite their origin.

### 3. Pick the gear

- **Full gear** is the default and wins whenever any of the following applies:
  - the classification defines a bespoke policy, ranking, reporting, or high-blast-radius domain model;
  - the Step 2 probe examples produce any unresolved two-at-once collision, any unplaced outside example, or any bucket holding more than half the examples; or
  - the user challenged an earlier list.
- **Light gear (in-context, zero subagents)** applies only when no Full-gear trigger above fires and either:
  1. An established external standard cleanly covers all 6–8 probe examples with zero unresolved edge breaks, or
  2. The set is a small, low-blast-radius closed enum (4 or fewer values on one clear dimension) whose 6–8 probe examples produce zero unresolved two-at-once collisions, zero unplaced outside examples, and zero buckets holding more than half the examples.

In **Light gear**, run Step 4 directly on the candidate structure and proceed to Step 5.
In **Full gear**, expand the example set per Step 2, then read [`RIVAL-CUTS.md`](RIVAL-CUTS.md) to run the bounded 3-subagent rival-cut pass (Minimalist, Splitter, Orthogonalizer) before Step 4.

*Done when*: the chosen gear is stated with its reason, and Full gear has completed [`RIVAL-CUTS.md`](RIVAL-CUTS.md).

### 4. Run the 6 checks

Audit every surviving candidate structure against the full example set:

1. **Action test**: Deleting or merging each category or axis must change a concrete downstream behavior (a policy rule, metric, route, retention rule, report view, or control). Cut or merge any bucket that changes nothing.
2. **Home test**: Every borderline and outside example has a clear home or a distinct blocked or out-of-scope reason (keeping separate causes separate, such as policy scope vs. hard prohibition). Unplaced examples signal missing space.
3. **Balance test**: Flag any catch-all bucket taking more than half of realistic examples (candidate to split) and any empty bucket (candidate to cut).
4. **Two-at-once test**: When realistic examples legitimately want two buckets at once, either factor into separate independent axes or declare explicit multi-label semantics with a clear precedence rule. Check whether combining values across axes creates forbidden pairs or escalation rules. Verify every sentinel value (such as `None`, `Unavailable`, `Unknown`, or `Not applicable`) across combination rules and guards. Confirm that exclusion lists cover every disallowed value in the roster.
5. **Reuse-or-challenge test**: Reuse an existing standard or `GLOSSARY.md` term when it fits; diverge only by naming the exact gap. When concrete examples break an existing `GLOSSARY.md` term or ADR, challenge it explicitly. Cite the breaking example and flag it for `domain-modeling` instead of silently working around it.
6. **Model-vs-screen test**: Decide whether strict canonical internal names and axes should stay decoupled from simpler operator-facing labels or presets.

*Done when*: all six checks have an explicit pass, fix, or open-trade-off verdict across the example set.

### 5. Hand back surviving cuts and deciding examples

Lead in plain English before cut details, acronyms, or schema labels:
- Start with one short sentence naming what the taxonomy classifies (for example, "This classifies post-finding mitigation actions.").
- Follow with the 2–4 concrete bugs or disagreements the examples exposed, told as short everyday cases.
- Expand any shorthand example ID (such as `E10` or `S13`) inline with its case on first use.
- State the plain-English reason behind each non-obvious guard or ban before asking the user to confirm it.

Present:
- The **surviving rival cuts** (usually 2, or 1 when Light gear settles cleanly). Give each cut a short heading and bullet list: categories or axes, 6-check verdicts, and challenged `GLOSSARY.md` terms or ADRs.
- The **deciding examples** (3–6 Step 2 cases where cuts disagree, or 2–3 borderline and outside probes for Light gear). Write each as a short bulleted case with each cut's placement.
- **One opinionated recommendation** (or hybrid) with the concrete reason it wins.

Deliver this output following the mode rules in `Scope and handoff`.

*Done when*: the user has a one-line statement of what the taxonomy classifies, plain-English cases for the deciding bugs, inline expansions for every shorthand ID, plain-English reasons for non-obvious guards or bans, each surviving cut under a short heading and bullet list, bulleted deciding examples, and one clear recommendation ready to settle.
