#!/usr/bin/env bash
# Delegate one task contract to a Codex GPT-5.6 model via `codex exec`.
# Opus writes the contract; this wrapper hands it to codex and captures the final summary
# (-o) plus the full transcript (.log). codex runs its own do->observe->fix loop; this does not.
#
# Roles (model/effort/service-tier defaults per the orchestrate spec):
#   executor  (default) : gpt-5.6-sol @ xhigh, service_tier=priority (Fast)  — Phase-B execution
#   consult             : gpt-5.6-sol @ ultra, service_tier=priority (Fast)  — Phase-A consult (read-only)
# "Fast" speed = codex service tier `priority` (models_cache: name "Fast", "1.5x speed, increased
# usage"). Pinned explicitly so the skill does not silently depend on the global config.toml tier.
#
# Usage:
#   codex_delegate.sh --id ID --type code|browser|search|computer|analysis \
#       --contract PATH --cwd DIR --out SUMMARY_PATH \
#       [--role executor|consult] [--model MODEL] [--effort EFFORT] [--tier TIER] [--schema SCHEMA_JSON]
#
# Env: CODEX_MODEL / CODEX_EFFORT / CODEX_SERVICE_TIER (override the EXECUTOR role defaults),
#      CODEX_CONSULT_MODEL / CODEX_CONSULT_EFFORT / CODEX_CONSULT_SERVICE_TIER (override CONSULT),
#      CODEX_SANDBOX (override per-type default), CODEX_CODE_NETWORK (default 1 = net for code tasks),
#      CODEX_USE_API_KEY (default 0; 1 = bill via OPENAI_API_KEY instead of the ChatGPT subscription).
# Compatible with macOS stock bash 3.2 (no bash-4 features).
set -uo pipefail

ROLE="executor"
MODEL="" EFFORT="" TIER=""
CODE_NETWORK="${CODEX_CODE_NETWORK:-1}"
ID="" TYPE="" CONTRACT="" CWD="" OUT="" SCHEMA=""

# Billing: codex prefers an env OPENAI_API_KEY (metered pay-per-token API) over the stored ChatGPT
# login. Default to the ChatGPT/Codex subscription by dropping the key from codex's environment for
# this run. Set CODEX_USE_API_KEY=1 to bill via the API key instead. (unset is safe under set -u.)
[[ "${CODEX_USE_API_KEY:-0}" == "1" ]] || unset OPENAI_API_KEY

# Resolve the codex binary deterministically. GPT-5.6 models are code_mode_only and REQUIRE the
# sibling `codex-code-mode-host` binary; the Homebrew cask omits it (exec dies "failed to spawn
# code-mode host"), but the official standalone install ships both. Prefer a COMPLETE install
# (codex + its host binary in the same dir) over whatever PATH resolves first. Override via CODEX_BIN.
if [[ -z "${CODEX_BIN:-}" ]]; then
  if [[ -x "$HOME/.local/bin/codex" && -x "$HOME/.local/bin/codex-code-mode-host" ]]; then
    CODEX_BIN="$HOME/.local/bin/codex"
  else
    CODEX_BIN="$(command -v codex 2>/dev/null || echo codex)"
  fi
fi

need_val() { [[ -n "${2:-}" ]] || { echo "flag $1 needs a value" >&2; exit 2; }; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --id)       need_val "$1" "${2:-}"; ID="$2"; shift 2;;
    --type)     need_val "$1" "${2:-}"; TYPE="$2"; shift 2;;
    --contract) need_val "$1" "${2:-}"; CONTRACT="$2"; shift 2;;
    --cwd)      need_val "$1" "${2:-}"; CWD="$2"; shift 2;;
    --out)      need_val "$1" "${2:-}"; OUT="$2"; shift 2;;
    --role)     need_val "$1" "${2:-}"; ROLE="$2"; shift 2;;
    --model)    need_val "$1" "${2:-}"; MODEL="$2"; shift 2;;
    --effort)   need_val "$1" "${2:-}"; EFFORT="$2"; shift 2;;
    --tier)     need_val "$1" "${2:-}"; TIER="$2"; shift 2;;
    --schema)   need_val "$1" "${2:-}"; SCHEMA="$2"; shift 2;;
    *) echo "unknown arg: $1" >&2; exit 2;;
  esac
done

[[ -n "$ID" && -n "$TYPE" && -n "$CONTRACT" && -n "$CWD" && -n "$OUT" ]] \
  || { echo "usage: codex_delegate.sh --id --type --contract --cwd --out [--role] [--model] [--effort] [--schema]" >&2; exit 2; }
[[ -f "$CONTRACT" ]] || { echo "contract not found: $CONTRACT" >&2; exit 2; }

# Role defaults; precedence: explicit flag > ROLE-SCOPED env > role default.
# Env scoping matters: executor reads CODEX_MODEL/CODEX_EFFORT, consult reads
# CODEX_CONSULT_MODEL/CODEX_CONSULT_EFFORT — a lingering executor override must
# never silently retarget the Phase-A consult (and vice versa).
case "$ROLE" in
  executor) DEF_MODEL="gpt-5.6-sol"; DEF_EFFORT="xhigh"; DEF_TIER="priority"
            [[ -n "$MODEL"  ]] || MODEL="${CODEX_MODEL:-$DEF_MODEL}"
            [[ -n "$EFFORT" ]] || EFFORT="${CODEX_EFFORT:-$DEF_EFFORT}"
            [[ -n "$TIER"   ]] || TIER="${CODEX_SERVICE_TIER:-$DEF_TIER}";;
  consult)  DEF_MODEL="gpt-5.6-sol"; DEF_EFFORT="ultra"; DEF_TIER="priority"
            [[ -n "$MODEL"  ]] || MODEL="${CODEX_CONSULT_MODEL:-$DEF_MODEL}"
            [[ -n "$EFFORT" ]] || EFFORT="${CODEX_CONSULT_EFFORT:-$DEF_EFFORT}"
            [[ -n "$TIER"   ]] || TIER="${CODEX_CONSULT_SERVICE_TIER:-$DEF_TIER}";;
  *) echo "unknown --role: $ROLE (expected: executor|consult)" >&2; exit 2;;
esac

case "$EFFORT" in
  low|medium|high|xhigh|ultra|max) : ;;
  *) echo "codex_delegate: unsupported effort '$EFFORT' (expected: low|medium|high|xhigh|ultra|max)" >&2; exit 2;;
esac
# Enforce the spec pairing loudly (warn, not fail — overrides are legitimate for experiments).
[[ "$MODEL" == "$DEF_MODEL" ]]  || echo "codex_delegate WARNING: $ROLE model=$MODEL — spec requires $DEF_MODEL" >&2
[[ "$EFFORT" == "$DEF_EFFORT" ]] || echo "codex_delegate WARNING: $ROLE effort=$EFFORT — spec requires $DEF_EFFORT" >&2
[[ "$TIER" == "$DEF_TIER" ]]    || echo "codex_delegate WARNING: $ROLE service_tier=$TIER — spec requires $DEF_TIER (Fast)" >&2

# Consult is analysis-only by definition: never let a consult write or escalate sandbox.
if [[ "$ROLE" == "consult" ]]; then
  [[ "$TYPE" == "analysis" ]] || { echo "codex_delegate: --role consult requires --type analysis (read-only)" >&2; exit 2; }
  # Hard-pin the sandbox: a consult ignores CODEX_SANDBOX entirely (Phase A must
  # not be able to write, whatever the environment says).
  if [[ -n "${CODEX_SANDBOX:-}" && "${CODEX_SANDBOX}" != "read-only" ]]; then
    echo "codex_delegate WARNING: ignoring CODEX_SANDBOX='$CODEX_SANDBOX' for consult — pinned read-only" >&2
  fi
  CODEX_SANDBOX="read-only"
fi

# Per-type sandbox / capability wiring. Strict routing: EVERY type runs on codex.
EXTRA=()
case "$TYPE" in
  code)     SANDBOX="${CODEX_SANDBOX:-workspace-write}"
            [[ "$CODE_NETWORK" == "1" ]] && EXTRA+=(-c 'sandbox_workspace_write.network_access=true');;
  analysis) SANDBOX="${CODEX_SANDBOX:-read-only}";;
  search)   SANDBOX="${CODEX_SANDBOX:-workspace-write}"
            EXTRA+=(-c 'sandbox_workspace_write.network_access=true');;
  browser)  # Code task that must drive a REAL headless browser (Playwright/Puppeteer).
            # macOS seatbelt (workspace-write) denies Chromium's Mach ports, so a
            # browser launch dies with "Target page, context or browser has been
            # closed" / "Permission denied (1100)". Full access is required for the
            # executor to launch Chromium AND inspect live DOM/elements itself,
            # instead of fixing UI blind and handing verification back to the
            # orchestrator. Explicit opt-in: `code` stays sandboxed by default.
            SANDBOX="${CODEX_SANDBOX:-danger-full-access}"
            [[ "$CODE_NETWORK" == "1" ]] && EXTRA+=(-c 'sandbox_workspace_write.network_access=true');;
  computer) SANDBOX="${CODEX_SANDBOX:-danger-full-access}"
            EXTRA+=(--dangerously-bypass-hook-trust)
            "$(dirname "$0")/computer_check.sh" || exit 3 ;;
  *) echo "unknown --type: $TYPE (expected: code|browser|search|computer|analysis)" >&2; exit 2;;
esac

[[ -n "$SCHEMA" ]] && EXTRA+=(--output-schema "$SCHEMA")

# Service tier ("Fast" = priority). Set explicitly so the skill's speed does not depend on the
# global config.toml. Empty TIER (e.g. --tier "" ) means "inherit codex default", so skip it.
[[ -n "$TIER" ]] && EXTRA+=(-c "service_tier=$TIER")

# Keep the display awake for computer-use (screen sleep/lock breaks capture + input injection).
PREFIX=()
[[ "$TYPE" == "computer" ]] && PREFIX=(caffeinate -di)

if [[ "$ROLE" == "consult" ]]; then
  read -r -d '' ITERATE <<'EOF' || true

--- CONSULTING-ARCHITECT CONTRACT ---
You are a consulting architect working under an Opus-5 orchestrator, in a READ-ONLY sandbox.
Explore the codebase as deeply as you need, but do NOT modify anything. Produce your OWN
independent architecture analysis and implementation plan for the request above: your reasoning,
your proposed task breakdown (concrete files, ordering, risks), innovations or simpler approaches
the requester may not have considered, and anything you would push back on. Be opinionated —
you are the second architect, and disagreement is valuable. End with a clearly-structured plan
(sections: Analysis, Proposed Plan, Risks, Innovations, Open Questions).
EOF
else
  read -r -d '' ITERATE <<'EOF' || true

--- EXECUTION CONTRACT ---
You are the executor working under an Opus-5 orchestrator. Work autonomously; never ask for
confirmation. Iterate: make a change, run the acceptance Test Commands above, read the output,
fix, and rerun -- repeat until every Acceptance Criterion passes (green). Stay strictly inside the
Scope; touch nothing marked out of scope. If a required capability is unavailable to you, say so
explicitly rather than substituting a different approach. When green (or genuinely blocked), end
with a concise summary: what changed (files), the exact commands you ran, their results, and any
unresolved issues.
EOF
fi

mkdir -p "$(dirname "$OUT")"
LOG="${OUT%.md}.log"

# '-' makes stdin the prompt. Final message -> $OUT (-o); full transcript -> $LOG.
# ${EXTRA[@]+"${EXTRA[@]}"} expands to nothing when EXTRA is empty (bash-3.2-safe under set -u).
{ cat "$CONTRACT"; printf '%s' "$ITERATE"; } | ${PREFIX[@]+"${PREFIX[@]}"} "$CODEX_BIN" exec \
  -m "$MODEL" \
  -c model_reasoning_effort="$EFFORT" \
  -s "$SANDBOX" \
  --skip-git-repo-check \
  -C "$CWD" \
  -o "$OUT" \
  ${EXTRA[@]+"${EXTRA[@]}"} \
  - >"$LOG" 2>&1
STATUS=$?

echo "codex_delegate: id=$ID role=$ROLE type=$TYPE model=$MODEL effort=$EFFORT tier=${TIER:-default} sandbox=$SANDBOX bin=$CODEX_BIN exit=$STATUS out=$OUT log=$LOG" >&2
exit $STATUS
