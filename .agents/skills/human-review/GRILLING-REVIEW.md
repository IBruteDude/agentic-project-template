# Reviewing a grilling or decision resolution

Disclosed guide for `/human-review` when inspecting a contributor's grilling or decision resolution (open pre-closure, paired with a docs or ADR PR, or already closed for async catch-up).

## 1. Pre-flight Uncovered-Edges and Provenance Audit

Read the issue body, all comments, the resolution comment, any linked PR or ADR diff, `GLOSSARY.md`, `docs/VISION.md`, and `docs/agents/domain.md` before asking the human anything. Audit four concrete facts:

1. **Model provenance:** Read the trailing `_Written with <Model>, in <Harness>._` line (or note its absence). Flag when a lightweight or fast model drafted a high-stakes resolution.
2. **Issue coverage:** Check whether every question and constraint in the issue body was answered.
3. **Uncovered edges and silent assumptions:** List edge cases, failure paths, or cross-ADR tensions the resolution left unaddressed without explicitly marking them intentionally deferred.
4. **Documentation check compliance:** Verify whether major settled decisions were tested against the three ADR criteria in `.agents/skills/domain-modeling/ADR-FORMAT.md`, checked against `GLOSSARY.md`, and audited per `docs/agents/domain.md`.

## 2. Pick adaptive review depth

Present a one-screen Pre-Flight Brief (settled decision count, model provenance, uncovered-edges list, reversibility stakes) and recommend one depth (worded so `yes` accepts the pick; the human may override):

- **`Light` (Trust and Spot-Check):** Thorough resolution, strong provenance, reversible stakes, zero material uncovered edges. Summarize settled decisions in one round and confirm any 1 to 2 notable edges.
- **`Standard` (Author-Owned Decision Tour, default):** Walk settled decisions in grilling rounds (2 to 4 decisions per round, one-way doors and policy trade-offs first, routine details batched at the end).
- **`Deep` (Re-Grill and Stress-Test):** Recommended when a one-way door carries material uncovered edges, contradictions, or premature weak-model closure. Probe the uncovered decision tree from first principles to draft concrete questions and proposed amendments for the author (or propose reopening and co-resolving together).

## 3. Run the Author-Owned Decision Tour

For each decision in a round, present three short blocks:

- **What `@<author>` decided:** The concrete choice.
- **Author's stated rationale and rejected option:** Quote or cite only what `@<author>` wrote in the issue, ADR, or PR. If rationale is missing, write `Rationale not stated; question for @<author>` rather than inventing reasoning.
- **Stress-test or uncovered edge:** One sharp edge case or cross-ADR check (included on `Standard` and `Deep`).

Accept compact numbered replies:

- **`yes`:** Back the author's decision as owned by them.
- **`probe`:** Verify a fact against repo code, ADRs, or issues, or queue a clarifying question for `@<author>`.
- **`add: <note>`:** Non-blocking addition or nuance layered onto the author's thinking.
- **`pushback: <downside>`:** Concrete downside or uncovered ambiguity that needs resolution before sign-off.

## 4. Author-respecting comment draft

Draft a concise comment addressed to `@<author>` without silently rewriting their resolution:

```markdown
### Shared understanding
- <Decisions backed>

### Questions for @<author>
- <Only items where rationale was missing or ambiguous>

### Non-blocking additions
- <Additive ideas the author may fold in>

### Blocking gaps to resolve before closing
- <Omit section when empty; concrete downsides and uncovered edges only>
```

On already-closed issues, note whether this review is a catch-up endorsement or recommends reopening or filing a follow-up issue. Wait for explicit human confirmation before posting per `SKILL.md` Step 4.
