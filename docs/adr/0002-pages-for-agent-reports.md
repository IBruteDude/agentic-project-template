# ADR-0002: Publish agent HTML reports via GitHub Pages

Status: accepted

## Context

Agent sessions often produce static HTML folders that reviewers need to inspect without downloading zip files or setting up extra hosting accounts. Ephemeral Actions artifact uploads lose history and need custom indexing, deploy-from-branch lacks a build step to regenerate an index cleanly, and external hosts require separate accounts and tokens per repository.

## Decision

Publish static `index.html` report folders to an orphan `gh-pages` branch under `reports/<yyyy-mm-dd>-<slug>/`, deployed through stock GitHub Actions Pages workflows (`pages-reports.yml`) and indexed by `scripts/build-reports-index.mts` via the `publish-report` skill. Reports must stay public-safe, static, and at most 10 MB with no server code or secrets. Unpublishing deletes the folder and regenerates the index without tombstones.

## Consequences

Every repository gets zero-cost permanent report URLs with zero new hosting accounts, at the trade-off of public-only visibility, a one to two minute Pages deploy delay, and `gh-pages` branch growth. Revisit external hosting only if a downstream project requires private authenticated reports or payloads larger than 10 MB.
