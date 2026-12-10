#!/usr/bin/env bash
# Install the pre-commit boot guard (runs scripts/check-boot.mjs when index.html is staged).
# Run once per clone:  bash scripts/install-hooks.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOOKS="$(git -C "$ROOT" rev-parse --git-path hooks)"
case "$HOOKS" in /*) ;; *) HOOKS="$ROOT/$HOOKS" ;; esac
mkdir -p "$HOOKS"
cat > "$HOOKS/pre-commit" <<'HOOK'
#!/usr/bin/env bash
# Installed by scripts/install-hooks.sh
if git diff --cached --name-only | grep -qx 'index.html'; then
  ROOT="$(git rev-parse --show-toplevel)"
  node "$ROOT/scripts/check-boot.mjs" || { echo "Commit blocked: index.html has a syntax error (bypass: git commit --no-verify)." >&2; exit 1; }
fi
HOOK
chmod +x "$HOOKS/pre-commit"
echo "Installed pre-commit hook at $HOOKS/pre-commit"
