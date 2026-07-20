# claude-codex-orchestrate

**Make Claude the project manager and let OpenAI's Codex do all the typing.**

This is a skill (a plug-in workflow) for [Claude Code](https://claude.com/claude-code).
Once installed, you get a `/orchestrate` command that splits work between two AIs:

- **Claude** plans the work, gets a second opinion from an independent AI
  architect, breaks the job into small task contracts, checks every result,
  and reports back to you.
- **OpenAI Codex CLI** (running on your ChatGPT subscription — not a metered
  API key) does every actual code edit, web search, and computer task.

Claude never touches your code directly. Codex never runs without a plan you
approved. Nothing on your machine changes until you say yes.

## Why you might want this

- **Two independent AI architects review every plan before anything runs.**
  Claude drafts a plan while a second model critiques the same request in a
  read-only sandbox; Claude merges both views into one recommendation and
  shows you where the two disagreed.
- **You approve before anything happens.** The approval is bound to the exact
  plan you saw — an edited or stale plan cannot reuse an old "yes".
- **It runs on the Codex subscription you already pay for.** The scripts
  actively strip `OPENAI_API_KEY` from every Codex run, so you are never
  silently billed for API tokens. API billing is opt-in via one explicit
  environment variable (`CODEX_USE_API_KEY=1`) — there is no fallback path.
- **It fails safely.** If Codex can't do a task, that task is reported as
  failed or unresolved. Claude does not quietly do the work itself — that
  separation of duties is the whole point.

## Quick setup — point your coding agent at this repo

The fastest way: open Claude Code and paste this prompt:

> Clone https://github.com/RajeshMaapu/claude-codex-orchestrate into
> `~/.claude/skills/orchestrate`, make the shell scripts executable, run
> `scripts/preflight.sh`, and tell me what (if anything) still needs to be
> installed. Then confirm the `/orchestrate` command is available.

Your agent will handle the rest, including telling you about the two
prerequisites below if they're missing. Or install by hand:

```sh
git clone https://github.com/RajeshMaapu/claude-codex-orchestrate.git \
  ~/.claude/skills/orchestrate
chmod +x ~/.claude/skills/orchestrate/scripts/*.sh
```

**One-time prerequisites:**

1. [Claude Code](https://claude.com/claude-code) installed.
2. The [OpenAI Codex CLI](https://github.com/openai/codex), installed with its
   full installer (the Homebrew cask omits a required helper binary):
   ```sh
   curl -fsSL https://chatgpt.com/codex/install.sh | sh
   codex login   # log in with your ChatGPT account
   ```
3. Health check — run:
   ```sh
   bash ~/.claude/skills/orchestrate/scripts/preflight.sh
   ```
   It tells you exactly what's missing, if anything.

Two small notes:

- **Install location matters.** The skill references its own absolute path. If
  you install anywhere other than `~/.claude/skills/orchestrate`, ask your
  agent to update the `SKILL_DIR` / `skillDir` references in `SKILL.md` and the
  two workflow scripts.
- **Model names.** The scripts use the author's local model slugs ("Fable-5"
  for Claude, "gpt-5.6-sol" for Codex). If your setup exposes different names,
  ask your agent to adjust the slugs in `scripts/codex_delegate.sh` and
  `scripts/preflight.sh` — a small mechanical change.

## How you use it

1. In any project, type `/orchestrate` followed by what you want built or
   investigated.
2. Claude returns a **dual-architect report**: the plan, an agreement /
   disagreement table between the two AIs, and one recommendation.
   **Nothing has run yet.**
3. Say "approved" — or approve with changes, or reject.
4. Codex executes each task (independent tasks in parallel); Claude
   adversarially verifies every result, re-delegating or splitting tasks that
   come back wrong; then you get a final synthesis.

Every run leaves a full audit trail in a `workbench/` folder inside your
project: the plan, every task contract, and every Codex transcript. To start
the next run clean without losing history:
`bash ~/.claude/skills/orchestrate/scripts/archive_workbench.sh <project-dir>`

## What each file does

| File | What it is |
|---|---|
| **`SKILL.md`** | **The main file.** The instructions Claude loads when you invoke `/orchestrate` — the entire workflow, both phases, and every enforced rule are defined here. Start reading here. |
| `scripts/preflight.sh` | One-shot health check: is Codex installed, logged in, are the right models, tier, and plugins available? Run this first. |
| `scripts/consult_workflow.js` | Phase 1 ("plan"): runs the two architects in parallel, blind to each other, and merges their designs into the report you approve. Changes nothing on disk. |
| `scripts/orchestrate_workflow.js` | Phase 2 ("execute"): runs only after your approval token checks out; farms tasks out to Codex in dependency order and has Claude verify each result before accepting it. |
| `scripts/codex_delegate.sh` | The bridge to Codex. Launches each task with the right model, effort, sandbox (read-only for analysis, write for code), and the billing guard that strips your API key. |
| `scripts/archive_workbench.sh` | Housekeeping: moves a previous run's `workbench/` audit trail aside (timestamped). Nothing is deleted. |
| `scripts/computer_check.sh` | Optional readiness check for tasks that need Codex's browser / computer-use plugins. |
| `references/routing.md` | Detail doc: which kind of task routes to which model and sandbox, and why those rules never bend. |
| `references/task-contract.md` | Detail doc: the format of the small task contracts Claude writes for Codex, with a worked example. |
| `references/architecture-mapping.md` | Detail doc: how the pieces map onto Claude Code's agent and workflow machinery. For the curious. |
| `LICENSE` | MIT. Use it, fork it, adapt it. |
| `.gitignore` | Keeps local backup files out of the repo. |

Power users: the delegate script honors a handful of environment overrides
(model slugs, effort, service tier, sandbox) — they're documented at the top of
`scripts/codex_delegate.sh` and in `SKILL.md`, and the script warns loudly
whenever you deviate from the defaults.

## The safety rules, in one breath

Claude plans but never edits; Codex executes but never self-approves; you gate
every plan in the same session you saw it; failures stop loudly instead of
silently falling back; consults are hard-pinned read-only; and your OpenAI API
key is never used — Codex always runs on your login session. The long-form,
enforced-in-code version of these guarantees lives in `SKILL.md`.

## License

MIT — see [LICENSE](LICENSE). A personal tooling project, provided as-is; not
affiliated with Anthropic or OpenAI. "Claude" and "Codex" are the respective
companies' products; this project only orchestrates their CLIs.
