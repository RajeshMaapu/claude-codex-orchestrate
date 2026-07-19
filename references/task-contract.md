# Task-contract format

Every delegated unit of work is a **narrow, reviewable contract** — never "figure it out." The
Fable-max planner emits one contract per subtask (structured JSON validated by `PLAN_SCHEMA` in
`scripts/orchestrate_workflow.js`); the runner renders it to `workbench/tasks/<id>.md` before
invoking codex. codex writes its result to `workbench/results/<id>-summary.md` and the full
transcript to `workbench/results/<id>-summary.log`.

## Fields

| Field | Meaning |
|---|---|
| `id` | kebab-case unique id (also the filenames) |
| `title` | short human title |
| `type` | `code` \| `search` \| `computer` \| `analysis` (modality → routing/sandbox) |
| `domain` | `general` \| `security` \| `documentation` \| `testing` \| `performance` \| `data` \| `refactor` \| `devops` (specialization → executor persona + verifier lens) |
| `goal` | one concrete outcome the executor must achieve |
| `context` | background the executor needs (from the request + repo) |
| `scope` | allowed files/modules **and** what is explicitly out of scope |
| `constraints` | project rules, files not to touch, compatibility requirements |
| `acceptance_criteria` | observable completion conditions |
| `test_commands` | exact commands that prove completion |
| `complexity` | `simple` \| `complex` (`complex` → Fable-max verify each round) |
| `depends_on` | ids that must **pass** first (a dependent is blocked if a prerequisite fails) |

## Worked example (rendered contract)

```markdown
# add-rate-limit: Rate-limit the /login endpoint

## Role
Act as a security engineer. Prioritize authz/authn, input validation and injection defense,
secret handling, and safe defaults.

## Goal
Reject more than 5 POST /login attempts per IP per minute with HTTP 429.

## Context
Flask app in app/auth.py; no rate limiting exists. flask-limiter is already in requirements.

## Scope
Allowed: app/auth.py, app/__init__.py, tests/test_auth.py.
Out of scope: any other route, the DB layer, dependency changes.

## Constraints
Follow PEP 8; type hints required; do not touch app/models.py.

## Acceptance Criteria
- 6th /login within 60s from one IP returns 429.
- Existing auth tests still pass.

## Test Commands
- `pytest tests/test_auth.py -q`
- `ruff check app/auth.py`

## Output
Produce the change described in Goal, strictly within Scope. End with a summary listing: files
changed, the exact commands you ran, their results, and any unresolved issues.

--- EXECUTION CONTRACT ---   <- appended automatically by codex_delegate.sh
You are the executor working under a Fable-5 orchestrator ... Iterate: make a change, run the acceptance Test Commands above, read the output, fix, and rerun
until every Acceptance Criterion passes ...
```

(The `## Role` block appears only when `domain` is not `general`. If the task `depends_on` upstream
tasks, an `## Upstream results` block is injected pointing the executor at their summary files.)

## Summary output

codex writes a concise report to `<id>-summary.md`: what changed (files), the exact commands run,
their results, and any unresolved issues — and the full run to `<id>-summary.log`. The Fable
verifier reads both adversarially; a summary claiming success without transcript evidence is failed
and re-delegated with guidance (or split if the task is too large).
