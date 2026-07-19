#!/usr/bin/env bash
# Readiness gate for codex (GPT-5.6 Sol) computer-use delegation (--type computer). Confirms the desktop is
# reachable and best-effort warms the runtime. Prints "COMPUTER READY ..." + exit 0 when good;
# "COMPUTER NOT READY: ..." + nonzero when not. TCC permissions (Screen Recording + Accessibility)
# are SIP-gated and cannot be verified from a shell — if a task reports it cannot see the screen or
# click, grant them (see the closing NOTE) and retry.
set -uo pipefail
CODEX_HOME="${CODEX_HOME:-$HOME/.codex}"
CONFIG="$CODEX_HOME/config.toml"
CODEX_APP="${CODEX_APP:-/Applications/Codex.app}"
fail() { echo "COMPUTER NOT READY: $*" >&2; exit 1; }
warn() { echo "COMPUTER WARN: $*" >&2; }

# 1. A live, non-root GUI (Aqua) session must own the console.
owner="$(stat -f '%Su' /dev/console 2>/dev/null || true)"
[[ -n "$owner" && "$owner" != "root" ]] \
  || fail "no GUI session (console owner='$owner'). Log in at the physical display and unlock the screen — computer-use cannot drive a headless or locked session."

# 2. The computer-use plugin must be enabled. Read the config file directly — do NOT shell out to
#    `codex mcp list`, which touches the state DB and can transiently fail (empty output) while the
#    Codex desktop app holds the DB, producing a false "not enabled".
awk '
  /^\[plugins\."computer-use@openai-bundled"\]/ { inblk=1; next }
  /^\[/                                         { inblk=0 }
  inblk && /enabled[[:space:]]*=[[:space:]]*true/ { found=1 }
  END { exit(found?0:1) }
' "$CONFIG" 2>/dev/null \
  || fail "computer-use plugin not enabled in $CONFIG ([plugins.\"computer-use@openai-bundled\"] enabled=true)"

# 3. The Codex desktop app must be RUNNING: computer-use's get_app_state/screenshot dispatch Apple
#    Events to the Codex runtime, which times out (errAETimeout -1712) if the app is not up. Launch
#    it if needed (it comes up in the background; -j keeps it unfocused).
if ! pgrep -f "$CODEX_APP/Contents/MacOS/Codex" >/dev/null 2>&1; then
  warn "Codex desktop app not running — launching it (needed to service computer-use Apple Events)"
  open -g -a "$CODEX_APP" 2>/dev/null || open -a "$CODEX_APP" 2>/dev/null || warn "could not launch $CODEX_APP"
fi

echo "COMPUTER READY: console=$owner · computer-use plugin enabled · Codex app $(pgrep -f "$CODEX_APP/Contents/MacOS/Codex" >/dev/null 2>&1 && echo running || echo 'launch-attempted')"
echo "NOTE: if the task still can't see/click the screen, grant Screen Recording + Accessibility to 'Codex' and 'Codex Computer Use' in System Settings > Privacy & Security, then retry." >&2
