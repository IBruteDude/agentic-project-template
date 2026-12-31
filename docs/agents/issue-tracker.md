# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Attach ad-hoc planning issues**: before filing a standalone planning or decision issue, check open `wayfinder:map` issues. If the issue belongs to an active map, propose attaching it as a sub-issue. Leave repo-maintenance and cross-map tickets standalone.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments` (omit `comments` when skimming secondary issues; batch multi-issue reads into one `gh api graphql` query instead of looping).
- **List issues**: `gh issue list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --parent <parent> ...`, or `gh issue edit <parent> --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/<owner>/<repo>/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Comment on an issue**: `gh issue comment <number> --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: post the explanation with `gh issue comment <number> --body "..."`, then `gh issue close <number>` (`gh issue close --comment` silently drops comments on already-closed issues).
- **Timeout handling**: Start multi-step `gh` write blocks with `set -euo pipefail`. On `api.github.com/graphql` dial timeouts, fall back to REST `gh api repos/<owner>/<repo>/issues/<n>`, or run `node scripts/gh-retry.mts <gh args...>` for bounded pre-connect and idempotent retries. Retry reads and full-body `PATCH` edits freely; verify remote state before retrying `POST` creates (`issue create`, `issue comment`, `pr create`). For `/to-tickets` bulk publishing, use `node scripts/publish-tickets.mts`.

Infer the repo from `git remote -v`; `gh` does this automatically when run inside a clone.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number>`, then `gh pr view <number> --comments` (off a TTY, `--comments` prints only comments and omits the PR body), and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/{owner}/{repo}/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view 42` and fall back to `gh issue view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Cross-author issue review

Before closing an issue or merging a PR that closes it, compare `issue.author` against the resolver or PR author.

- **Same author:** Proceed normally.
- **Different authors (PR-closed issue):** Keep the PR as a Draft until CI passes. Once the PR is marked Ready for Human Review, `.github/workflows/review-gates.yml` requests review from each distinct non-PR-author issue author (found from closing keywords or the scoped branch prefix `NN-<slug>`) and posts one reminder comment. Wait for each listed issue author's approving review, or an explicit `@IBruteDude` PR comment `/override-author-review <reason>` when an author is unavailable, before merging.
- **Different authors (non-PR grilling or decision issue):** Post the resolution comment, `@mention` the issue author for review (for example via `/human-review`), and keep the issue open until the issue author signs off. Close the issue and append the context pointer to the parent map's `## Decisions so far` after sign-off or explicit maintainer waiver.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh api --method POST repos/<owner>/<repo>/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/<owner>/<repo>/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). GitHub reports `issue_dependencies_summary.blocked_by` (open blockers only, the live gate). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Frontier query**: fetch open child issues, assignees, labels, native open blockers, and pagination cursors in one filtered GraphQL call (`gh api graphql -f query='{ repository(owner: "<owner>", name: "<repo>") { issue(number: <map>) { subIssues(first: 50) { pageInfo { hasNextPage endCursor } nodes { number title state assignees(first: 5) { nodes { login } } labels(first: 5) { nodes { name } } blockedBy(first: 10) { pageInfo { hasNextPage endCursor } nodes { number title state } } } } } } }' --jq '.data.repository.issue.subIssues | {pageInfo, open: [.nodes[] | select(.state == "OPEN") | {number, title, assignees: [.assignees.nodes[].login], labels: [.labels.nodes[].name], blockedByMore: .blockedBy.pageInfo.hasNextPage, openBlockers: [.blockedBy.nodes[] | select(.state == "OPEN") | .number]}]}'`), then pick the first open issue in map order with zero `openBlockers` and no assignee; paginate if `pageInfo.hasNextPage` or `blockedByMore` is true. Where sub-issues or native dependencies are unavailable, fall back to the map's task list and `Blocked by` lines.
- **Claim**: `gh issue edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: Check [Cross-author issue review](#cross-author-issue-review) first. Once eligible to close, run `gh issue comment <n> --body "<answer>"` (if not already posted), then `gh issue close <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far.
