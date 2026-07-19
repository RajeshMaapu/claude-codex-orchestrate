#!/usr/bin/env bash
# Preflight for the /orchestrate skill: verify the codex side before delegating.
# Codex roles: gpt-5.6-sol @ ultra (Phase-A consulting architect) and gpt-5.6-sol @ xhigh, service
# tier `priority` / Fast (Phase-B execution subagents). Checks the codex side only. The Workflow
# tool + `fable` model are Claude-side and cannot be probed from a shell — SKILL.md instructs the
# caller to STOP (never Claude-execute) if they are unavailable.
# Prints "PREFLIGHT OK ..." on success; "PREFLIGHT FAIL ..." + nonzero on failure.
set -uo pipefail

EXEC_MODEL="${CODEX_MODEL:-gpt-5.6-sol}"
EXEC_EFFORT="${CODEX_EFFORT:-xhigh}"
EXEC_TIER="${CODEX_SERVICE_TIER:-priority}"
CONSULT_MODEL="${CODEX_CONSULT_MODEL:-gpt-5.6-sol}"
CONSULT_EFFORT="${CODEX_CONSULT_EFFORT:-ultra}"
CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"

fail() { echo "PREFLIGHT FAIL: $*" >&2; exit 1; }
warn() { echo "PREFLIGHT WARN: $*" >&2; }

# Resolve the same codex binary the delegate uses (prefer a COMPLETE standalone install that
# ships codex-code-mode-host, which the gpt-5.6 code_mode_only models require and the brew cask
# omits). Keep this in sync with codex_delegate.sh.
if [[ -z "${CODEX_BIN:-}" ]]; then
  if [[ -x "$HOME/.local/bin/codex" && -x "$HOME/.local/bin/codex-code-mode-host" ]]; then
    CODEX_BIN="$HOME/.local/bin/codex"
  else
    CODEX_BIN="$(command -v codex 2>/dev/null || echo codex)"
  fi
fi
[[ -x "$CODEX_BIN" || -n "$(command -v "$CODEX_BIN" 2>/dev/null)" ]] || fail "codex not found ($CODEX_BIN) — install via https://chatgpt.com/codex/install.sh or brew install codex"

# gpt-5.6 models are code_mode_only: the sibling code-mode-host MUST exist next to the codex binary,
# or `codex exec` dies "failed to spawn code-mode host" the moment it runs a command.
CODEX_DIR="$(cd "$(dirname "$CODEX_BIN")" 2>/dev/null && pwd || echo "")"
if [[ -n "$CODEX_DIR" && ! -x "$CODEX_DIR/codex-code-mode-host" ]]; then
  fail "codex-code-mode-host missing next to $CODEX_BIN — gpt-5.6 (code_mode_only) exec will fail. Install the full codex: curl -fsSL https://chatgpt.com/codex/install.sh | sh"
fi

# Logged in? Capture first, then match (avoids SIGPIPE/pipefail false-negative from grep -q).
login_out="$("$CODEX_BIN" login status 2>&1 || true)"
grep -qi "logged in" <<<"$login_out" || fail "codex is not logged in — run: codex login"

# Billing mode the delegate will use (it drops OPENAI_API_KEY by default so codex bills the plan).
if [[ "${CODEX_USE_API_KEY:-0}" == "1" ]]; then
  warn "delegations will bill via OPENAI_API_KEY (metered API), per CODEX_USE_API_KEY=1"
elif [[ -n "${OPENAI_API_KEY:-}" ]]; then
  echo "PREFLIGHT NOTE: OPENAI_API_KEY is set in the environment, but delegations drop it so codex bills your ChatGPT subscription (set CODEX_USE_API_KEY=1 to bill the API key)." >&2
fi

# Efforts must be known values for this build.
for e in "$EXEC_EFFORT" "$CONSULT_EFFORT"; do
  case "$e" in
    low|medium|high|xhigh|ultra|max) : ;;
    *) fail "unsupported effort '$e' (expected one of: low medium high xhigh ultra max)";;
  esac
done
[[ "$EXEC_EFFORT" == "xhigh" ]]    || warn "executor effort=$EXEC_EFFORT — spec requires Extra-High (xhigh)"
[[ "$CONSULT_EFFORT" == "ultra" ]] || warn "consult effort=$CONSULT_EFFORT — spec requires Ultra"

# Best-effort model resolution: confirm BOTH model slugs are known to this codex build, and that the
# executor model actually offers the Fast (priority) service tier we pin.
MODELS_CACHE="$CODEX_HOME/models_cache.json"
if [[ -f "$MODELS_CACHE" ]]; then
  for m in "$EXEC_MODEL" "$CONSULT_MODEL"; do
    grep_ci="$(grep -iF "\"$m\"" "$MODELS_CACHE" || true)"
    [[ -n "$grep_ci" ]] || fail "model '$m' not found in $MODELS_CACHE (set CODEX_MODEL / CODEX_CONSULT_MODEL to available models)"
  done
  # The models cache lists the Fast tier as service tier id `priority`; warn if absent for exec.
  grep -qiF '"priority"' "$MODELS_CACHE" || warn "service tier 'priority' (Fast) not found in models cache — executor speed pin may be ignored"
else
  warn "models cache not found ($MODELS_CACHE) — skipping model-resolution check"
fi

# Strict routing needs the browser + computer-use plugins for search/computer tasks.
CONFIG="$CODEX_HOME/config.toml"
if [[ -f "$CONFIG" ]]; then
  grep -q 'plugins."browser@openai-bundled"' "$CONFIG" \
    || warn "codex 'browser' plugin not configured — --type search may fail"
  grep -q 'plugins."computer-use@openai-bundled"' "$CONFIG" \
    || warn "codex 'computer-use' plugin not configured — --type computer may fail"
fi

echo "PREFLIGHT OK: $("$CODEX_BIN" --version 2>/dev/null) ($CODEX_BIN, code-mode-host present) — logged in — consult=$CONSULT_MODEL@$CONSULT_EFFORT exec=$EXEC_MODEL@$EXEC_EFFORT tier=$EXEC_TIER(Fast)"
