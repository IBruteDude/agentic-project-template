# Full gear: rival cuts

Loaded only when Full gear fires in [`SKILL.md`](SKILL.md). Breaks single-list anchoring by spawning a bounded fan-out of 3 pure-reasoning parallel subagents over the same inline example set.

## Bounded fan-out rules

- Spawn exactly 3 read-only subagents in parallel: **Minimalist**, **Splitter**, and **Orthogonalizer**.
- Pass the full problem statement, downstream consumers, exact short verbatim definitions of relevant `GLOSSARY.md` terms and ADR rules (never bare term names), and the numbered example set from Step 2 inline in each prompt.
- Instruct each subagent to reason strictly from the inline brief: zero shell commands, zero network calls, and zero file reads or writes.
- **Fallback**: if the active harness has no subagent tool, write the three lens cuts sequentially as three clearly separated drafts without reusing the prior draft's category names before synthesizing.

## The three lens briefs

1. **Minimalist**: Produce the smallest structure (fewest buckets or axes) that still drives real downstream behavior. Delete or merge any category whose removal changes no concrete rule, metric, route, or control.
2. **Splitter**: Hunt hidden joints inside broad buckets and outside the obvious list. Carve finer distinctions wherever borderline or outside examples expose missing space, overloaded catch-all buckets, or distinct rejection causes.
3. **Orthogonalizer**: Factor the space into independent axes (or explicit multi-label sets with a precedence rule) instead of one flat hierarchy. Focus on two-at-once examples where one flat list mixes separate questions, and call out any forbidden cross-axis combinations or aggregation risks.

## Required subagent output

Ask each subagent to return these four items, grounded in example numbers:
1. Proposed structure (categories, tiers, or axes, plus distinct blocked or unclassified rules and precedence if multi-label).
2. Placement of every numbered example, flagging any case that breaks, stretches, or stays unplaced.
3. Any existing `GLOSSARY.md` term or ADR challenged by concrete examples (quoting the provided definition).
4. Strongest win and biggest weakness of this cut.

## Synthesize (do not average)

Compare the three returned cuts against the 6 checks in [`SKILL.md`](SKILL.md) Step 4:
- Drop any cut that fails the Action, Home, or Two-at-once tests outright.
- Combine wins into a hybrid when two lenses solve different real joints (for example, Orthogonalizer's axes with Minimalist's pruning and Splitter's distinct block reasons).
- Carry the top 2 genuinely competing cuts (and the 3–6 deciding examples that separate them) into Step 5.

*Done when*: failing cuts are dropped, surviving wins are combined where warranted, and the top 2 competing cuts plus 3–6 deciding examples are ready for Step 5.
