# Focus areas

Adapt these starting cards to your repository's real areas, issue maps, and active workstreams.

## Fastest way to find where you fit today: ask the agent directly

Instead of guessing which focus area owns your idea, open your AI workspace and paste this prompt:

```text
Read README.md, GLOSSARY.md, and our open GitHub issues (`gh issue list --state open --limit 50`).
My strengths are [describe what you are best at].
Show me the open, unassigned, unblocked tickets where I can help most today, and list the 2 or 3 files I should read first.
Do not assign or edit anything yet.
```

Expect a short list of ready frontier tickets (zero blocked tickets, zero tickets already claimed by another teammate) paired with exact file paths to read before claiming one.

## Starting cards by area

### Engineering and tooling

Use this card when building product code, workflow scripts, or CI checks.

- **Read first:** [CODING_STANDARDS.md](../../CODING_STANDARDS.md), [docs/agents/toolchain.md](../agents/toolchain.md), and only the ADRs cited by your ticket.
- **Everyday skills:** `/implement`, `/implement-spec`, `/land-ready`, `/tdd`, `/diagnosing-bugs`, `/code-review`, `/pr`, `/how`, `/blast-radius`, `/correct`, and `code-simplification`.
- **First real contribution:** Run Part 2 of [Starter setup](02-starter-setup.md) so `node scripts/check.mts` passes, claim an unassigned unblocked `ready-for-agent` or `ready-for-human` ticket, and build it in a scoped branch `NN-<slug>`.

### Product, design, and domain modeling

Use this card when shaping product scope, domain vocabulary, user flows, or architecture decisions.

- **Read first:** `docs/VISION.md` (when present), [GLOSSARY.md](../../GLOSSARY.md), [docs/adr/README.md](../adr/README.md), and [docs/agents/domain.md](../agents/domain.md).
- **Everyday skills:** `/wayfinder`, `/grill-with-docs`, `/prototype`, `/research`, `/triage`, `domain-modeling`, `taxonomy-carving`, `/technical-writing`, and `/unslop`.
- **Knowledge inbox rule:** [docs/knowledge/inbox/INDEX.md](../knowledge/inbox/INDEX.md) holds at most 10 active concept notes. Notes either graduate into [GLOSSARY.md](../../GLOSSARY.md) or [docs/adr/](../adr/README.md) or expire. Nothing is silently dropped when full.

### Workflow curation and cross-repo sync

Use this card when improving agent instructions, auditing upstream skill updates, or sharing workflow improvements between repositories.

- **Read first:** [docs/agents/skills-map.md](../agents/skills-map.md), [docs/agents/environment-review.md](../agents/environment-review.md), and [docs/agents/retro.md](../agents/retro.md).
- **Everyday skills:** `/retro`, `/art-sync`, `/art-upstream`, `/human-review`, and `/writing-for-agents`.

## Next step

Open [Agent playbooks](04-agent-playbooks.md) to see copy-paste prompts and exact step-by-step sessions for working tickets, capturing discoveries, grilling, and shipping PRs.
