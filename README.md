# claude-codex-orchestrate

A Claude Code **skill** that turns Claude into a disciplined *orchestrator* and delegates every unit of real work — code edits, web searches, computer‑use — to the **OpenAI Codex CLI** running GPT‑5.6, while Claude plans, adversarially verifies, and synthesizes.

Three brains, two phases, one hard gate:

- **Coordinator — Claude (Fable‑5):** plans, merges the two architects' designs, writes task contracts, verifies results, synthesizes the answer. **Never edits code, browses, or drives the computer itself.**
- **Consulting architect — GPT‑5.6 Sol @ Ultra:** a second, independent architect that critiques the plan in a **read‑only** sandbox.
- **Executor — GPT‑5.6 Sol @ Extra‑High (Fast tier):** the hands. Every code change, search, and computer task runs here via `codex exec`.

Nothing with side effects happens until **you approve the plan**.

> This is a personal tooling project, published as‑is. The model names (“Fable‑5”, “GPT‑5.6 Sol”) reflect the author's local Claude Code + Codex setup; adapt the slugs in `scripts/` to your own environment.

---

## Hard rules (non‑negotiable, enforced in code)

These are invariants, not preferences. They are enforced by the workflow scripts and `scripts/codex_delegate.sh`, not just documented here.

### 1. Codex runs on your **subscription** — it never falls back to an API key

- Delegations run through the **Codex CLI using your ChatGPT / Codex subscription** (`codex login`), **not** metered API calls.
- `codex_delegate.sh` **actively unsets `OPENAI_API_KEY`** from Codex's environment for every run. So even if a key is present in your shell, **it is never used** and you are **never silently billed for API tokens**.
- API billing is **opt‑in only**: it happens **exclusively** when you explicitly set `CODEX_USE_API_KEY=1`. There is no automatic fallback path to the API key — ever.
- `preflight.sh` surfaces a clear `PREFLIGHT NOTE` when a key is present but being dropped, so the billing mode is never a surprise.

### 2. Claude coordinates; Codex executes — no exceptions

- Claude (the coordinator) **never** edits code, runs a web search, or uses the computer directly.
- Every code / search / computer / analysis task is delegated to Codex via `codex exec`. This holds **even when delegation fails** (see rule 3).

### 3. Fail closed — never a silent Claude fallback

- If `codex_delegate.sh` exits non‑zero, the task is marked `error` and the run stops for that task. Claude does **not** “helpfully” do the work itself.
- If the executor lacks a capability a task needs (e.g. headless computer‑use can't reach the desktop), that surfaces to you as `unresolved` / `error` — again, no Claude fallback.
- The **only** loud degradation: a failed *consult* (Phase A) drops to single‑architect planning (`status: awaiting-approval-degraded-no-consult`), because the consult is advisory and you still gate the plan.

### 4. The approval gate is always on and is cryptographically bound

- Every run **starts** with the consult phase and **stops** at a dual‑architect report. No file is modified until you explicitly approve **in the same session** — approval never carries over from a prior run, session, or file on disk.
- Approval is bound to the plan by a token: Phase B recomputes a hash over the plan's subtask ids + goals + your original request and **refuses to run** unless the supplied `approval.token` matches. A stale or edited plan cannot ride an old approval.

### 5. The consult is hard‑pinned read‑only

- The Phase‑A architect runs `--role consult --type analysis` in a **read‑only** sandbox. The delegate ignores any `CODEX_SANDBOX` override for a consult — Phase A **cannot** write, whatever the environment says.

---

## How it works

```
/orchestrate  ──►  Phase A: CONSULT  (scripts/consult_workflow.js)
                     ├─ Claude (Fable‑max) drafts a plan  ─┐
                     └─ Codex (Sol @ Ultra, read‑only)  ───┤  blind, in parallel
                                                           ▼
                            Claude MERGES → dual‑architect report + recommended plan
                                                           ▼
                              ⏸  HARD STOP — you approve / revise / reject
                                                           ▼
              Phase B: EXECUTE  (scripts/orchestrate_workflow.js)  — only after approval
                 Intake ──► Execute ──► Verify ──► Synthesize
                   │           │           │           │
                   │           │           │           └─ Claude integrates verified results
                   │           │           └─ Claude adversarially checks each result
                   │           │              (accept / revise / split), re‑delegating with guidance
                   │           └─ Codex (Sol @ xhigh, Fast) does the work; self‑iterates do→observe→fix
                   └─ load approved plan; apply your revisions via Claude
```

### Phase A — Consult (always first; changes nothing)

Two architects work **in parallel, blind to each other**. Claude drafts a plan of task‑contracts; a runner sends the *same* request to Codex (GPT‑5.6 Sol @ Ultra) in a read‑only sandbox. Claude then **merges** them into an agreement / disagreement table, adopts the best ideas from each, and produces **one recommended plan** plus an `approval_token`. Then it stops and asks you.

### Phase B — Execute (only after your explicit approval)

- **Intake** — loads the approved plan; if you approved *with revisions*, Claude applies them first, then sanitizes / de‑dupes subtask ids.
- **Execute** — builds dependency **waves**: independent tasks fan out in parallel; a task whose prerequisite didn't pass is **blocked, not run**. Each task runs a bounded **do → verify loop** (default 3 rounds): Codex executes, Claude verifies, returning **accept / revise / split**. An oversized task is recursively **split** into 2–4 children.
- **Verify** — the verifier is deliberately distrustful: it re‑runs the acceptance test commands itself and requires evidence in the transcript. Tasks marked `complex` are verified at maximum effort every round.
- **Synthesize** — Claude integrates the verified results and never claims success for `unresolved` / `blocked` / `errored` work.

### Routing

| Work type | Model | Sandbox / how |
|---|---|---|
| Consulting architecture (Phase A) | GPT‑5.6 Sol @ **Ultra** | read‑only (`--role consult --type analysis`) |
| Any code change | GPT‑5.6 Sol @ **xhigh**, Fast tier | workspace‑write + network (`--type code`) |
| Web / search | GPT‑5.6 Sol @ **xhigh**, Fast tier | network on (`--type search`, browser plugin) |
| Computer use | GPT‑5.6 Sol @ **xhigh**, Fast tier | full‑access (`--type computer`, computer‑use plugin) |
| Read‑only investigation | GPT‑5.6 Sol @ **xhigh**, Fast tier | read‑only (`--type analysis`) |
| Plan · merge · verify · synthesize | Claude (Fable‑5, effort `max`) | the Workflow runtime |

The executor pins the **Fast** service tier (`service_tier=priority`, ~1.5× speed) explicitly, so the skill's speed doesn't depend on your global `config.toml`.

---

## Repository layout

```
SKILL.md                        The spec Claude loads on /orchestrate (the source of truth)
scripts/
  consult_workflow.js           Phase A — dual‑architect consult (produces the report + token)
  orchestrate_workflow.js       Phase B — executes a user‑approved plan (Intake→Execute→Verify→Synthesize)
  codex_delegate.sh             The bridge: hands one task contract to `codex exec`; enforces billing + sandbox
  preflight.sh                  Verifies the Codex side (binary, code‑mode host, login, model, plugins)
  computer_check.sh             Readiness gate for computer‑use delegations
  archive_workbench.sh          Rotates the per‑run audit trail
references/
  routing.md                    Full routing matrix, escalation, iterate spec, codex flags, caveats
  task-contract.md              The task‑contract format (type + domain + Output) + worked example
  architecture-mapping.md       How Agent‑API concepts map onto the Workflow runtime
```

---

## Requirements

- **Claude Code** with the **Workflow tool** and access to the **`fable` model** (with credits). The coordinator, merge, verification, and synthesis steps are pinned to Fable regardless of your main‑loop model.
- **OpenAI Codex CLI**, logged in via a **ChatGPT / Codex subscription** that includes GPT‑5.6.
  - GPT‑5.6 models are `code_mode_only` and require the sibling **`codex-code-mode-host`** binary next to `codex`. The Homebrew cask omits it; install the full CLI:
    ```
    curl -fsSL https://chatgpt.com/codex/install.sh | sh
    ```
  - Log in:  `codex login`
  - For `--type search` / `--type computer`, enable the Codex **browser** and **computer‑use** plugins in `~/.codex/config.toml`.
- macOS (developed against stock `bash 3.2`; the shell scripts avoid bash‑4 features). Computer‑use requires a live, unlocked GUI session.

---

## Setup

1. **Clone into your Claude skills directory** so Claude can discover it:
   ```
   git clone https://github.com/RajeshMaapu/claude-codex-orchestrate.git ~/.claude/skills/orchestrate
   chmod +x ~/.claude/skills/orchestrate/scripts/*.sh
   ```
   > `SKILL.md` and the two workflow scripts reference an **absolute** skill path. If you install somewhere other than `~/.claude/skills/orchestrate`, update the `SKILL_DIR` / `skillDir` references in `SKILL.md`, `scripts/orchestrate_workflow.js`, and `scripts/consult_workflow.js` to match.

2. **Run preflight** to verify the Codex side:
   ```
   bash ~/.claude/skills/orchestrate/scripts/preflight.sh
   ```
   It checks that `codex` is on PATH, the `codex-code-mode-host` binary is present, you're logged in, the model slugs resolve, the Fast (`priority`) tier exists, and warns if the browser / computer‑use plugins are missing. Fix anything it reports as `PREFLIGHT FAIL` before continuing.

3. **Run Claude Code on Fable** (`/model`) so the coordinating thread itself is Fable.

---

## Usage

Invoke it from Claude Code:

```
/orchestrate <your request>
```

or ask Claude to “orchestrate this”, “route this to Codex”, “delegate the coding to Codex”, etc.

What happens:

1. **Consult** runs. Claude relays the **dual‑architect report** and stops.
2. **You approve** — as‑is, with revisions (Claude captures your exact words), or reject.
3. **Execute** runs only on approval. Codex does the work; Claude verifies and synthesizes. You see condensed start / end / blocking events via `/workflows`.
4. Claude relays the final synthesis and calls out anything `unresolved` / `blocked` / `errored`.

### Audit trail

Each run writes to `<cwd>/workbench/`:

```
workbench/plan/plan.json, consult-report.md     the plan + dual‑architect report
workbench/tasks/<id>.md                          each task contract, verbatim
workbench/results/<id>-summary.md, <id>-summary.log   Codex's summary + full transcript
```

Leave it — it's the audit trail. To start the next run clean while preserving history:
```
bash ~/.claude/skills/orchestrate/scripts/archive_workbench.sh <cwd>
```

---

## Configuration (environment overrides)

Defaults match the spec; override only for experiments (the delegate warns loudly when you deviate).

| Variable | Default | Effect |
|---|---|---|
| `CODEX_USE_API_KEY` | `0` | `1` = bill via `OPENAI_API_KEY` (metered API) instead of the subscription. **The only way to use the API key.** |
| `CODEX_MODEL` / `CODEX_CONSULT_MODEL` | `gpt-5.6-sol` | Executor / consult model slug |
| `CODEX_EFFORT` / `CODEX_CONSULT_EFFORT` | `xhigh` / `ultra` | Reasoning effort |
| `CODEX_SERVICE_TIER` | `priority` | Executor service tier (`priority` = Fast) |
| `CODEX_BIN` | auto‑resolved | Path to the `codex` binary (prefers a complete `~/.local/bin` install) |
| `CODEX_CODE_NETWORK` | `1` | Network access for `--type code` tasks |
| `CODEX_SANDBOX` | per‑type default | Override the sandbox (ignored for consult, which is pinned read‑only) |

---

## Safety model in one line

**Claude is the judgment layer that plans and checks; Codex is the muscle that acts; you are the gate between thinking and doing.** Every failure path routes to *surface it to the user* — never to *quietly let Claude do it instead* — and every delegation runs on your subscription, never a hidden API bill.

---

## License

MIT — see [LICENSE](LICENSE). Provided as‑is; not affiliated with Anthropic or OpenAI. “Claude” and “Codex” are the respective companies' products; this project only orchestrates their CLIs.
