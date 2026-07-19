# Agent-API concepts -> this Workflow runtime

This skill was specced in Anthropic Agent-API terms (a `coordinator` agent with a pinned
`multiagent.agents` roster, `sessions`, `session threads`, config snapshotting, archiving). It runs
on the **Claude Code Workflow runtime** instead — no `ant` CLI, no cloud session setup, runs
directly in Claude Code. The concepts map cleanly:

| Agent-API concept | Workflow-runtime equivalent |
|---|---|
| Coordinator agent (`model: Fable 5`) | The workflow's Fable-max `plan` / `verify` / `synthesize` agents in `orchestrate_workflow.js` |
| `multiagent.agents` roster (reviewer, test-writer, security, …) | Per-contract **specialization**: each subtask's `domain` sets an executor persona + a verifier lens (security/documentation/testing/…); the GPT-5.6 Sol executor is a `codex exec` delegate, not a Claude agent |
| Config **snapshotting / version pinning** | The script files ARE the pinned definition; a run uses exactly what is on disk at launch. The run's return payload includes `coordinator.workflowScript` + `coordinator.delegate`; `shasum` those two files for a hard digest of the exact definition that ran |
| **Session** (sandbox + filesystem + shared context) | One `Workflow(...)` run over `cwd`; shared context is `cwd/workbench/` (contracts + summaries + transcripts) that every agent reads/writes |
| **Session threads** (per-agent isolated history) | Each `agent()` call is its own isolated subagent thread with its own context |
| **Primary thread** (condensed cross-thread view) | Your main Claude Code thread + the `/workflows` tree: you see each subagent's start/end and blocking (permission) events, not full transcripts |
| Cross-posted blocking event (`session_thread_id`) | A subagent's permission prompt surfaces in `/workflows`, tagged with its label, for you to approve |
| **Archiving** a session/agent | A run ends when it returns — nothing to tear down. `scripts/archive_workbench.sh <cwd>` timestamps and moves `workbench/` aside; the archive stays for audit |

## Why Workflow, not the Agent API

- **Model reach.** Workflow/Agent subagents are Claude models (incl. `fable`). GPT-5.6 Sol is reachable
  only by shelling out to `codex`. The runtime where Fable agents *and* Bash-delegation to codex
  coexist in one orchestration is the Workflow runtime — so that is the correct home.
- **No extra infra.** The `ant` CLI and Agent-API access are not required or installed. To port to a
  true Agent-API coordinator later (pinned roster, cloud sessions), this table is the spec — but the
  GPT-5.6 executor would still have to be a `codex`-backed delegate, since no Claude agent can *be*
  GPT-5.6.
