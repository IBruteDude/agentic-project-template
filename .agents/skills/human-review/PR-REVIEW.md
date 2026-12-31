# Reviewing a Ready PR in layers

Disclosed guide for `/human-review` when walking through any Ready PR (a teammate's PR or your own agent-built PR) from highest stakes to targeted code.

## Five-layer walkthrough

Work layers in order. Skip or compress a layer only when it does not apply (for example, skip UI visuals on a backend-only PR) and state why.

### Layer 1: Intent and linked decisions

Fetch the linked issue(s), spec, and cross-author review status (`docs/agents/issue-tracker.md#cross-author-issue-review`). When the PR links to a grilling or decision resolution, run [GRILLING-REVIEW.md](GRILLING-REVIEW.md) here first so later layers verify that the diff matches the settled decisions.

### Layer 2: PR framing, CI, and model provenance

Inspect the PR `/pr` sections (`Summary`, `Evidence`, `Merge Danger`: one-way or two-way door and blast radius), live GitHub CI check status (including `review-gates`), commit `Assisted-by:` and `Reviewed-by:` footers, and the PR trailing `_Written with ...; reviewed by ..._` line.

- **Frontier `/code-review` escalation:** Whenever independent review is absent, used the same model family, used a noticeably lighter model, or the PR crosses a one-way door or high-risk boundary, state the exact provenance and ask whether to dispatch a fresh read-only `/code-review` on a distinct frontier model family (asking the human which model or provider per `docs/agents/code-review.md`, never hardcoding vendor names) before entering Layer 3.

### Layer 3: High-stakes seams and contracts

Inspect hard-to-reverse changes first: database migrations and schemas, auth and permissions, privacy and external-data boundaries, public API and OpenAPI contracts, `GLOSSARY.md`, `docs/adr/`, and steering or CI policy files. Walk non-obvious choices decision by decision (`yes`, `probe`, `add`, or `pushback`).

### Layer 4: Behavior and proof

Apply the test-strength mutation check in `docs/agents/code-review.md` (mentally invert key guards or branches and confirm added tests would fail). When user-facing UI changed, inspect visual evidence or offer a screenshot or trimmed clip (`scripts/make-clip.mts`) per `docs/agents/implement-spec.md`.

### Layer 5: Targeted code inspection and contextual skill lenses

Skip boilerplate files. Focus only on complex logic, risky boundaries, or unfamiliar modules, then offer **2 to 4 PR-specific skill lenses** drawn from the full repo catalog in `.agents/skills/ask-matt/SKILL.md` and `docs/agents/skills-map.md` (all four groups: Matt, `pstack`, Addy Osmani, and project-owned; never duplicate that catalog here). For each option, name the skill, why it fits this PR, and the exact question it will explore.

## Hybrid execution for chosen skill lenses

- **Inline guided mini-round** (interactive understanding and domain lenses such as `/how`, `security-and-hardening`, `api-and-interface-design`, `frontend-ui-engineering`, `accessibility-engineering`, `codebase-design`, `/technical-writing`, `/unslop`, `/wait-what`, `taxonomy-carving`): read that skill's `SKILL.md` directly and run one focused exploratory round inside this session.
- **Bounded read-only subagent** (heavy or fresh-context checks such as `/code-review`, `doubt-driven-development`, `/blast-radius`, deep `performance-optimization`): dispatch one read-only subagent scoped to `<base-sha>...<tip-sha>` and bring distilled findings back into the walkthrough.
- Warn before starting another inline lens if session context approaches ~130k tokens (`.agents/skills/ask-matt/PHASE-BOUNDARIES.md`).

## Author-respecting PR review draft

Draft the exact GitHub PR review action (`Approve`, `Comment`, or `Request Changes`) and body using the severity levels in `docs/agents/code-review.md` (`Critical:`, Required, `Optional:`, `Nit:`, `FYI`). Lead with what holds up and keep the author in ownership of fixes. On self-authored agent PRs, summarize readiness and ask separately before any merge action. Wait for explicit human confirmation before posting per `SKILL.md` Step 4.
