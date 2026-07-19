#!/usr/bin/env bash
# Archive a run's workbench (task contracts + result summaries) so the next /orchestrate run
# starts clean while the audit trail is preserved. Usage: archive_workbench.sh [CWD]
set -uo pipefail

CWD="${1:-$PWD}"
WB="$CWD/workbench"
[[ -d "$WB" ]] || { echo "no workbench at $WB — nothing to archive" >&2; exit 0; }

STAMP="$(date +%Y%m%d-%H%M%S)"
DEST="$CWD/workbench-archive/$STAMP"
mkdir -p "$DEST"
mv "$WB"/* "$DEST"/ 2>/dev/null || true
echo "archived workbench -> $DEST" >&2
