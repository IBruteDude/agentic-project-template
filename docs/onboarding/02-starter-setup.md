# Starter setup

By the end of this tutorial, you will have this repository cloned, your human Git identity configured, your AI workspace connected to the repo rules, and a safe local practice run completed.

Non-coding contributors only need Part 1 (about 10 minutes). Skip Part 2 unless you plan to run checks or edit scripts locally.

## Part 1: Universal 10-minute setup

### 1. Confirm repository access and your `AUTHORS` handle

Confirm you have collaborator access on GitHub and that your exact GitHub username appears in root [AUTHORS](../../AUTHORS).

Every commit in this repository must be authored by a human listed in [AUTHORS](../../AUTHORS). Agents verify your Git identity before proposing any commit and stop if it does not match.

### 2. Install Git and the GitHub CLI, then sign in

Install `git` and `gh` (the GitHub CLI), then authenticate:

```bash
gh auth login
gh auth status
```

You should see `Logged in to github.com account <your-handle>`.

### 3. Clone the repository

Clone the repo to your machine and enter the folder:

```bash
git clone https://github.com/IBruteDude/art.git
cd art
```

### 4. Configure your human Git identity

Set your repository Git name and GitHub noreply email to match your handle in [AUTHORS](../../AUTHORS):

```bash
git config user.name "<your-handle-from-AUTHORS>"
git config user.email "<your-handle-from-AUTHORS>@users.noreply.github.com"
```

Verify both values:

```bash
git config user.name && git config user.email
```

You should see your exact handle from `AUTHORS` on line 1 and `<handle>@users.noreply.github.com` on line 2.

### 5. Open the repository in an AI workspace

Open the cloned folder in your AI coding client (such as T3 Code, Claude Code, Codex, OpenCode, or Antigravity). How you trigger a skill depends on the client you use:

| Client | How to invoke a skill | Example |
| --- | --- | --- |
| T3 Code | Type `$skill-name` or `/skill-name` (depends on provider) or name it in plain English | `$grill-with-docs` or `"Use the ask-matt skill"` |
| Claude Code | Type `/skill-name` | `/grill-with-docs` |
| Codex | Type `$skill-name` | `$grill-with-docs` |
| Antigravity or OpenCode | Type `/skill-name` or name the skill in plain English | `"Use the grill-with-docs skill"` |

If a slash or dollar shortcut does not autocomplete in your client, naming the skill directly in plain English (`"Follow the grill-with-docs skill"`) works everywhere because every skill lives in `.agents/skills/`.

### 6. Verify your setup with one read-only prompt

Open a fresh chat in your AI workspace against this folder and paste this prompt:

```text
Read AGENTS.md, README.md, GLOSSARY.md, and docs/agents/git-workflow.md.
Do not edit any files. In five short bullet points, tell me what this repository
contains, which branch lanes exist, and what I must check before creating a branch.
```

You should see a reply that summarizes the repository, lists the three lanes (`main`, `NN-<slug>`, and `personal/<user>/<topic>`), and notes that you must check active branches or worktrees and claim an issue first.

## Part 2: Optional engineering toolchain

Skip this section if you are working on planning or documentation only.

1. Install **Node 26 Active LTS** (matching `.nvmrc`; compatible with Node 22+).
2. Install devDependencies from the lockfile:

   ```bash
   npm ci
   ```

3. Run the unified offline check suite from the repo root:

   ```bash
   node scripts/check.mts
   ```

4. For full command details, read [docs/agents/toolchain.md](../agents/toolchain.md).
5. If upstream skills in `.agents/skills/` ever need restoring from pinned hashes, run `npx skills@latest install`. Never run `npx skills update` blindly. Follow the conflict audit in [docs/agents/skills-map.md](../agents/skills-map.md) first.

## Part 3: Optional 5-minute safe practice mission

If this is your first time working with Git branches and AI agents, run this local-only exercise before touching real tickets. Personal branches (`personal/<user>/<topic>`) and `.scratch/personal/` never leave your machine and can never be pushed.

1. Create a local personal branch from `origin/main`:

   ```bash
   git fetch origin
   git switch --no-track -c personal/<your-handle>/first-run origin/main
   ```

   You should see `Switched to a new branch 'personal/<your-handle>/first-run'`.

2. In your AI workspace, paste this prompt:

   ```text
   Run the ask-matt skill. I want to understand what happens if I discover
   a new open question while reading an issue. Do not create any GitHub
   issues or edit tracked files.
   ```

3. After the agent replies, test `/wait-what` by replying:

   ```text
   /wait-what
   ```

   You should see a plainer re-explanation of the previous answer with less jargon.

4. Clean up your practice branch when finished:

   ```bash
   git switch main
   git branch -D personal/<your-handle>/first-run
   ```

You are now ready to find real work in [Focus areas](03-focus-areas.md) and walk through everyday scenarios in [Agent playbooks](04-agent-playbooks.md).
