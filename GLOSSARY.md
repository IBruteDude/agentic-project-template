# ART (Agentic Repository Template)

Shared vocabulary for the working reference repository of agentic engineering policies, scripts, workflows, and skills.

## Language

**ART**:
This reference repository (`IBruteDude/art`) holding the clean, dogfooded workflow docs, helper scripts, CI workflows, and skills adopted by downstream projects.
_Avoid_: template repo, boilerplate

**Downstream project**:
A repository that adopts workflow files from ART and tracks its synced baseline in `docs/agents/art-sync.md`.
_Avoid_: rendered repo, child repo

**Sync pointer**:
The short `docs/agents/art-sync.md` file in a downstream project recording the last synced ART commit SHA, deferred areas, and local adaptations.
_Avoid_: sync config, manifest

**Repo-owned skill**:
A skill authored and maintained inside `.agents/skills/` rather than installed from `skills-lock.json` (`art-sync`, `art-upstream`, `human-review`, `land-ready`, `taxonomy-carving`, `publish-report`).
_Avoid_: vendored skill, upstream skill

**Upstream set**:
The 52 pinned third-party skills restored from `skills-lock.json` across `mattpocock/skills`, `backnotprop/pstack`, and `addyosmani/agent-skills`.
_Avoid_: local skills, team skills

**Lane**:
One of three Git working modes: primary (`main`), scoped (`NN-<slug>`), or local-only personal (`personal/<user>/<topic>`).
_Avoid_: branch type, track
