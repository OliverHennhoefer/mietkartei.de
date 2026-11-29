#!/bin/bash
# SessionStart hook: a fresh cloud container has no app/node_modules, and without them the edit
# and stop checks skip themselves. Installs once per container (about 12 seconds).
set -euo pipefail
[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0
cd "$CLAUDE_PROJECT_DIR/app"
[ -x node_modules/.bin/vitest ] && exit 0
npm ci --no-audit --no-fund --loglevel=error >&2
