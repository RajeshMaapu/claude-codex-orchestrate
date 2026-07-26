---
name: orchestrate
description: >-
  Opus 5 at max effort acts as orchestrator / planner / advisor with a GPT-5.6 Sol (Ultra) consulting
  architect, and delegates ALL execution to GPT-5.6 Sol (OpenAI Codex CLI) at Extra-High
  reasoning — but ONLY after the user approves the plan. Use when the user invokes /orchestrate, or
  asks to "orchestrate", "route this to codex / GPT-5.6", "delegate the coding to codex", fan work
  out to subagents, or wants an Opus-coordinated, codex-executed multi-agent build. Phase A:
  Opus-max and GPT-5.6 Sol independently architect plans; Opus merges them into one dual-architect
  report + recommended plan; NOTHING is changed. Phase B (after explicit user approval only): Opus
  decomposes/verifies/synthesizes while every code change, web search, and computer-use task is
  executed by GPT-5.6 Sol via `codex exec`, never by Claude.
---

# Orchestrate — Opus-5 coordinator, GPT-5.6 Sol consultant, GPT-5.6 Sol executor

Opus is the brain; GPT-5.6 Sol (Ultra) is the second architect; GPT-5.6 Sol (Extra-High, **Fast**
service tier) is the hands. Opus NEVER edits code, browses the web, or drives the computer directly
— it plans, merges the two architects' designs, writes precise task contracts, delegates every
execution unit to the Sol executor via `codex exec`, adversarially verifies the results, and
synthesizes the answer. Hard rule, no exceptions (see Routing).

**THE APPROVAL GATE (always on, no fast path):** every `/orchestrate` run starts with the consult
phase and STOPS with a dual-architect report. No file is modified, no command with side effects
runs, until the user explicitly approves the plan. Approval is per-run and per-plan — a new run
needs a new approval.

`SKILL_DIR` below is `/Users/mappu/.claude/skills/orchestrate`.

## Preconditions

1. **codex side** — run `bash SKILL_DIR/scripts/preflight.sh`. It checks `codex` is on PATH, is
   logged in, the model slug resolves (`gpt-5.6-sol` for both consult and exec), the efforts are
   valid (consult `ultra` / exec `xhigh`), the executor's Fast (`priority`) service tier exists, and
   warns if the browser/computer-use plugins are missing. If it FAILS, tell the user what to fix and stop.
2. **Claude side** — this skill needs the **Workflow tool** and the **`opus` model** (with enough
   remaining usage). These cannot be probed from a shell. If the Workflow tool is unavailable, or an
   `opus` agent errors with an availability/limit message, **STOP and tell the user** (point them
   to `/model` and `/usage-credits`). Do **not** fall back to running the work inline with Claude —
   that would violate the routing rule. Both workflows fail closed and return a clear
   `error`/`status:'error'` when Opus is unavailable; surface it, don't work around it.

## The two moves

### Move 1 — Consult (always first; changes nothing)

    Workflow({
      scriptPath: "/Users/mappu/.claude/skills/orchestrate/scripts/consult_workflow.js",
      args: {
        request:  "<the user's full request, verbatim>",
        cwd:      "<absolute repo / working root>",
        skillDir: "/Users/mappu/.claude/skills/orchestrate"
      }
    })

Two architects work **in parallel, blind to each other**: **Opus-max** designs a plan (rationale +
task contracts), while a runner delegates the same request to **GPT-5.6 Sol @ ultra** in a
**read-only sandbox** (`codex_delegate.sh --role consult --type analysis`). Then **Opus-max
merges** them: agreement/disagreement table, innovations adopted from each side, and ONE
recommended plan. If Sol fails, the run degrades loudly to single-architect
(`status: 'awaiting-approval-degraded-no-consult'`) — tell the user.

When it returns:
1. Write `plan` (JSON) to `<cwd>/workbench/plan/plan.json` and `report` to
   `<cwd>/workbench/plan/consult-report.md` (bookkeeping/audit artifacts, not execution inputs).
2. Relay the full `report` to the user. Keep `plan` and `approval_token` at hand.
3. **STOP.** Ask for approval: approve as-is / approve with revisions (capture their exact words) /
   reject. Do not start Move 2 without an explicit yes **in this session** — approval never
   carries over from a previous run, a previous session, or a file on disk.

### Move 2 — Execute (only after explicit user approval)

    Workflow({
      scriptPath: "/Users/mappu/.claude/skills/orchestrate/scripts/orchestrate_workflow.js",
      args: {
        request:   "<the user's full request, verbatim>",
        cwd:       "<same working root>",
        skillDir:  "/Users/mappu/.claude/skills/orchestrate",
        plan:      <the exact plan object Move 1 returned>,
        approval:  { token: "<approval_token from Move 1>", words: "<the user's verbatim approval>" },
        revisions: "<the user's revision words, verbatim — omit if approved as-is>"
      }
    })

The script refuses to run without `args.plan` AND `args.approval` whose `token` matches a hash it
recomputes from the plan+request (so a stale or edited plan cannot ride an old approval) and whose
`words` are non-empty. That code gate binds execution to the consulted plan; **obtaining the
user's actual yes is YOUR hard procedural rule** — the script cannot verify a human spoke. If
`revisions` is present, **Opus-max** applies them to the plan first. Then: **runner agents**
delegate each contract to **GPT-5.6 Sol @ xhigh** (`codex exec`), which self-iterates
do→observe→fix until the tests are green; **Opus-max** verifies each result against its
acceptance criteria and returns **accept / revise / split** (re-delegating with strategic
guidance, splitting oversized tasks, up to `MAX_ROUNDS`); **Opus-max** synthesizes the final
answer. Independent tasks fan out in parallel; `depends_on` runs in waves and a dependent is
**blocked** (not run) if its prerequisite did not pass.

You (the main thread) are the **primary thread**: you see only each subagent's start/end and
blocking events (permission prompts) via `/workflows`. That condensed view is by design.

After it returns, relay the `synthesis` field and call out anything in `unresolved` / `blocked` /
`errored`. Per-task detail is in `<cwd>/workbench/results/<id>-summary.md` (+ `<id>-summary.log`
transcript). The consult artifacts live in `<cwd>/workbench/plan/` and
`<cwd>/workbench/results/consult-sol-summary.{md,log}`.

> Run Claude Code on Opus (`/model`) so the coordinating thread is also Opus. The workflows
> enforce Opus for planning/merge/verification/synthesis regardless of the main-loop model.

## Routing (non-negotiable)

Two axes: **type** (execution modality → sandbox) and **domain** (specialization → executor
persona + verifier checklist, e.g. an auth change is `type:code, domain:security`).

| Work type | Model | How |
|---|---|---|
| Consulting architecture (Phase A) | GPT-5.6 Sol @ **ultra** | `codex_delegate.sh --role consult --type analysis` (read-only) |
| Any code change | GPT-5.6 Sol @ **xhigh**, Fast tier | `codex_delegate.sh --role executor --type code` (workspace-write, network on) |
| Code that must drive a real browser (Playwright/Puppeteer UI QA) | GPT-5.6 Sol @ **xhigh**, Fast tier | `--type browser` (full-access, network on) |
| Web / search | GPT-5.6 Sol @ **xhigh**, Fast tier (browser plugin) | `--type search` (network on) |
| Computer use | GPT-5.6 Sol @ **xhigh**, Fast tier (computer-use plugin) | `--type computer` (full-access) |
| Read-only investigation | GPT-5.6 Sol @ **xhigh**, Fast tier | `--type analysis` (read-only) |
| Plan · merge · advise · verify · synthesize | Opus-5 (effort `max`) | workflow `agent({model:'opus', effort:'max'})` |

Both consult and executor are `gpt-5.6-sol`; they differ by effort (consult `ultra` vs executor
`xhigh`), sandbox (consult read-only), and speed (executor pins the **Fast** `service_tier=priority`
— 1.5× speed — via `--tier`; consult inherits the default).

**Browser QA.** Use `--type browser` whenever the task's acceptance test launches a headless
browser. macOS seatbelt (`workspace-write`) denies Chromium's Mach ports, so under plain
`--type code` a Playwright launch dies with "Target page, context or browser has been closed"
(`Permission denied (1100)`) and the executor is forced to fix UI blind while only the
orchestrator can observe failures. `--type browser` runs full-access so the executor launches
Chromium and inspects live DOM itself. `code` stays sandboxed by default — this is an explicit
opt-in, not a global relaxation.

**Fail closed.** If `codex_delegate.sh` exits non-zero, the runner marks the task `error` and stops
— it never "helpfully" does the work with Claude. If the executor lacks a capability a task needs (e.g.
headless computer-use can't reach the desktop), that surfaces as `unresolved`/`error` to the user,
not a Claude fallback. Exception: a failed **Sol consult** degrades loudly to single-architect
(the consult is advisory; the user still gates).

**Escalation.** Tasks the planner marks `complex` are verified at `effort:'max'` every round, so
hard work gets Opus's strategic guidance between codex rounds.

**Iterate.** Every contract carries an instruction, not a script — *do → observe → fix.* codex runs
the loop itself from the test output. Details, the codex flag reference, and capability caveats are
in `references/routing.md`.

## References (load as needed)

- `references/routing.md` — full routing matrix, escalation, iterate spec, verified codex flags, capability caveats.
- `references/task-contract.md` — the task-contract format (type + domain + Output) and a worked example.
- `references/architecture-mapping.md` — how the Agent-API concepts (coordinator, sessions, threads, config snapshotting, archiving) map onto this Workflow runtime.

## Cleanup

Contracts and summaries live in `<cwd>/workbench/{tasks,results,plan}/` — that is the audit trail;
leave it. To start the next run clean while preserving history, run
`bash SKILL_DIR/scripts/archive_workbench.sh <cwd>` (timestamps and moves it aside). Nothing else
needs teardown: a workflow run ends when it returns.
