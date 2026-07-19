# Routing, specialization, escalation, and the iterate loop

## Table of contents
- Routing matrix (type = modality)
- Specialization (domain)
- Escalation to Fable-max
- The iterate loop
- Verification evidence
- codex invocation reference (verified flags)
- Capability caveats

## Routing matrix (type = modality)

The rule is absolute: **Fable coordinates, GPT-5.6 Sol consults (Phase A), GPT-5.6 Sol executes
(Phase B, only after user approval).** Fable never edits code, browses, or drives the computer.
Every unit of *doing* is delegated through `scripts/codex_delegate.sh` (`codex exec`). The `--role`
selects the model/effort pairing; the task `type` selects the sandbox:

| Role | Model @ effort @ tier | Purpose |
|---|---|---|
| `consult` (Phase A) | `gpt-5.6-sol` @ `ultra` (default tier) | second-architect plan; `--type analysis` enforced (read-only) |
| `executor` (Phase B, default) | `gpt-5.6-sol` @ `xhigh` @ `priority` (Fast, 1.5× speed) | all execution subagents |

| Task type | Sandbox (default) | Extra codex wiring | Notes |
|---|---|---|---|
| `code` | `workspace-write` | `-c sandbox_workspace_write.network_access=true` (env `CODEX_CODE_NETWORK=1`) | edit + run tests; network on so `uv`/`npm` installs work mid-iterate |
| `search` | `workspace-write` | `-c sandbox_workspace_write.network_access=true` | uses codex `browser` plugin |
| `computer` | `danger-full-access` | — | uses codex `computer-use` plugin |
| `analysis` | `read-only` | — | read-only investigation / the consult, no writes |

Fable roles (run as `agent({model:'fable', effort:'max'})` inside the workflows):
plan / decompose, merge the two architects' plans, advise, verify, synthesize. These are the ONLY
things Fable does. The approval gate sits between Phase A (consult) and Phase B (execute): nothing
runs with side effects until the user approves the merged plan.

## Specialization (domain)

Orthogonal to `type`, each contract carries a `domain` that turns a generic executor into a
specialist and gives the verifier domain-specific criteria:

| domain | executor persona | verifier checklist (excerpt) |
|---|---|---|
| `security` | security engineer | authz/authn, injection defense, secret handling, safe defaults |
| `documentation` | technical writer | accuracy vs code, completeness, runnable examples |
| `testing` | test engineer | edge-case coverage, determinism, mocked externals |
| `performance` | performance engineer | complexity, allocation avoidance, measured speedups |
| `data` | data engineer | correct dtypes/schema, no full-frame loads, reproducibility |
| `refactor` | refactoring specialist | behavior preserved (tests green), structure improved |
| `devops` | devops engineer | idempotency, reproducible envs, rollback safety |
| `general` | (no extra persona) | correctness, completeness, in-scope |

The planner assigns `type` and `domain` together (e.g. an auth endpoint = `type:code,
domain:security`). This is the "route to a security agent / documentation agent" specialization —
implemented as a per-contract persona + verifier lens rather than a fixed agent roster.

## Escalation to Fable-max

- The planner tags each subtask `simple` or `complex`.
- `complex` subtasks verify at `effort:'max'` every round (full Fable strategic review); `simple`
  at `effort:'high'`.
- The advisor loop is the escalation mechanism: a `revise` verdict injects precise `guidance` into
  the next codex round's contract; an oversized task gets a `split` verdict and is re-planned into
  smaller contracts (bounded by `MAX_DEPTH`). codex handles fine-grained do→observe→fix internally;
  Fable steers between rounds. Bounded by `MAX_ROUNDS` (default 3).

## The iterate loop

Delegated tasks receive an *instruction*, not a script. The contract states goal, scope, acceptance
criteria, and the exact test commands; the executor is told: *make a change, run the test commands,
read the output, fix, rerun — until every acceptance criterion passes.* codex runs this loop
autonomously. If the executor lacks a needed capability it must say so rather than substitute an
approach — the runner surfaces that as `error`/`unresolved`, never a Claude fallback.

## Verification evidence

`codex_delegate.sh` writes two artifacts per task: the final summary (`-o <id>-summary.md`) and the
FULL transcript (`<id>-summary.log`). The Fable verifier distrusts the summary's prose and reads the
`.log` for the actual test-command output; it may also re-run the test commands read-only. A
summary that claims success without transcript evidence is failed and re-delegated.

## codex invocation reference (verified, codex-cli 0.143.0)

```
codex exec \
  -m gpt-5.6-sol \                      # model (both roles are gpt-5.6-sol)
  -c model_reasoning_effort=xhigh \     # executor Extra-High; consult ultra (efforts: low|medium|high|xhigh|ultra|max)
  -c service_tier=priority \            # executor speed = Fast (priority; 1.5x). consult omits this
  -s workspace-write \                  # read-only | workspace-write | danger-full-access
  --skip-git-repo-check \               # cwd need not be a git repo
  -C <cwd> \                            # working root
  -o <summary.md> \                     # final message -> file
  [--output-schema <schema.json>] \     # constrain final message shape
  - >  <summary.log> 2>&1               # prompt from stdin; full transcript -> log
```

Override defaults via env: `CODEX_MODEL` / `CODEX_EFFORT` / `CODEX_SERVICE_TIER` (executor),
`CODEX_CONSULT_MODEL` / `CODEX_CONSULT_EFFORT` / `CODEX_CONSULT_SERVICE_TIER` (consult, preflight
reads exec+consult; the delegate takes `--model`/`--effort`/`--tier` flags), `CODEX_SANDBOX`,
`CODEX_CODE_NETWORK`, `CODEX_USE_API_KEY`. Deviating from the spec pairing (executor
`gpt-5.6-sol`@`xhigh`@`priority`, consult `gpt-5.6-sol`@`ultra`) prints a warning.

**Billing.** codex prefers an environment `OPENAI_API_KEY` (metered pay-per-token API) over the
stored ChatGPT login. On this machine a session-level `OPENAI_API_KEY` is exported by an unrelated
LaunchAgent, so the delegate **drops it by default** and codex bills your ChatGPT/Codex
subscription. Set `CODEX_USE_API_KEY=1` to bill via the API key instead (e.g. to avoid subscription
rate caps for a heavy run). preflight reports which mode is active.

## Capability caveats

- **computer-use**: a `--type computer` task runs `codex exec` with `-s danger-full-access`
  `--dangerously-bypass-hook-trust`; the `computer-use` MCP client (`SkyComputerUseClient`) is loaded
  automatically. For it to actually see the screen and inject input, these must hold — the `computer`
  route enforces 1-2 via `scripts/computer_check.sh` (fail-closed) and keeps the display awake with
  `caffeinate -di`:
  1. a live, unlocked, non-root GUI session owns the console (`stat -f%Su /dev/console`);
  2. the `computer-use` MCP is enabled in `~/.codex/config.toml`;
  3. **macOS TCC (the usual blocker)**: `Codex` and `Codex Computer Use` have **Screen Recording** +
     **Accessibility** granted in *System Settings > Privacy & Security*. GUI-only, cannot be scripted
     (SIP); grant once (fastest: open Codex.app, do one computer action, approve the prompts). If
     missing, the task can't see/click and returns `error` — never a Claude fallback.
  The `exec` path spawns the computer-use MCP itself, so the app-server daemon is NOT required for
  local use. The daemon (a warm-keeper for SSH-driven/unattended use) needs the standalone Codex
  install — `curl -fsSL https://chatgpt.com/codex/install.sh | sh`, then `codex app-server daemon
  bootstrap`; the Homebrew build can't start it (the readiness gate warns and continues).
- **search**: the `browser` plugin needs `network_access=true` (wired automatically). Proxies/
  offline surface as codex-reported failures. preflight warns if the plugin is absent.
- Both plugins are enabled in `~/.codex/config.toml`; if a user disables them, `search`/`computer`
  tasks fail at runtime — preflight surfaces this as a warning up front.
