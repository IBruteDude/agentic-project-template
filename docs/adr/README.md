# Decisions (ADRs)

Accepted and superseded hard-to-reverse decisions live here as one Markdown file per decision (`NNNN-slug.md`, Nygard shape: Title, Status, Context, Decision, Consequences). Start from `0000-template.md` and record only architecturally significant choices (structure, non-functional characteristics, dependencies, interfaces, and boundaries).

## Immutability and clarity syncs

Accepted decisions are immutable once code implements them. Any post-implementation change to a technical, product, or rejected-option contract requires a new numbered ADR that links and supersedes the old one.

In-place edits to accepted ADRs are allowed strictly for:

- Applying pre-implementation reconciliation errata that resolve cross-ADR contradictions or incomplete seams before code lands, with explicit human approval and pre-PR `/code-review`.
- Replacing renamed or retired terms with settled canonical or plain-English equivalents.
- Fixing broken relative links.
- Expanding opaque session shorthand into self-contained plain English with zero semantic change.

Verify every clarity sync for semantic equivalence during pre-PR `/code-review`, and preserve pre-reset wording through git history. Do not add per-file edit-log banners.

## Conciseness

Keep new ADRs concise decision-and-why records per [ADR-FORMAT.md](../../.agents/skills/domain-modeling/ADR-FORMAT.md) (aim for roughly 150 to 600 words). Leave full schemas, endpoint lists, and task mechanics to `/to-spec` and the codebase, and never write opaque session shorthand into new ADRs.

## Supersession and tombstone stubs

When a new numbered ADR supersedes an accepted ADR, update the old ADR's status to `Status: superseded by [ADR-NNNN](NNNN-slug.md)`. Keep its body intact while any live code or open spec still depends on the old rule. Once zero live dependencies remain, collapse the superseded file to a short tombstone stub (title, `Status: superseded by [ADR-NNNN](NNNN-slug.md)`, and a one-sentence pointer summary) so agents never grep obsolete rules while filenames, numbers, and links stay intact and Git preserves the full historical text.
