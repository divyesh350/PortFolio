#!/usr/bin/env bash
# Unified backend verification & formatting helper for local dev, Husky pre-commit,
# lint-staged, and GitHub Actions CI.
#
# Modes:
#   --check (default)  Run Ruff format check, Ruff lint, and Pytest.
#   --fast             Run Ruff format check and Ruff lint only.
#   --fix [files...]   Auto-fix lint issues and format given files (or all backend Python files).
#   --pre-commit       Always run --fast; run pytest when staged files touch backend/.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
VENV_BIN="$BACKEND_DIR/.venv/bin"

run_ruff() {
  if [[ -x "$VENV_BIN/ruff" ]]; then
    (cd "$BACKEND_DIR" && "$VENV_BIN/ruff" "$@")
  elif command -v uv >/dev/null 2>&1; then
    (cd "$BACKEND_DIR" && uv run --extra dev ruff "$@")
  else
    echo "Error: neither backend/.venv/bin/ruff nor uv was found. Run: cd backend && uv sync --extra dev" >&2
    exit 1
  fi
}

run_pytest() {
  if [[ -x "$VENV_BIN/pytest" ]]; then
    (cd "$BACKEND_DIR" && "$VENV_BIN/pytest" "$@")
  elif command -v uv >/dev/null 2>&1; then
    (cd "$BACKEND_DIR" && uv run --extra dev pytest "$@")
  else
    echo "Error: neither backend/.venv/bin/pytest nor uv was found. Run: cd backend && uv sync --extra dev" >&2
    exit 1
  fi
}

mode="${1:---check}"
if [[ $# -gt 0 ]]; then
  shift
fi

pytest_flags=(-q)
if [[ -n "${CI:-}" ]]; then
  pytest_flags=(-v -rs)
fi

case "$mode" in
  --fix)
    targets=()
    if [[ $# -gt 0 ]]; then
      for p in "$@"; do
        rel="${p#"$BACKEND_DIR/"}"
        rel="${rel#backend/}"
        targets+=("$rel")
      done
    else
      targets=(.)
    fi
    run_ruff check --fix "${targets[@]}"
    run_ruff format "${targets[@]}"
    ;;
  --fast)
    run_ruff format --check .
    run_ruff check .
    ;;
  --check)
    run_ruff format --check .
    run_ruff check .
    run_pytest "${pytest_flags[@]}"
    ;;
  --pre-commit)
    run_ruff format --check .
    run_ruff check .
    if git -C "$ROOT_DIR" diff --cached --name-only | grep -qE '^(backend/|docker-compose)'; then
      run_pytest "${pytest_flags[@]}"
    fi
    ;;
  *)
    echo "Usage: $0 [--check|--fast|--fix [files...]|--pre-commit]" >&2
    exit 2
    ;;
esac
