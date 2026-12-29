#!/usr/bin/env bash
# Consolidated app update + model pointer rollout; app remains independent of sidecar.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "$(git branch --show-current)" != "main" ]]; then
  echo "Deploy from main only" >&2; exit 1
fi
git pull --ff-only origin main
mkdir -p data/models/runtime
docker compose up -d --build
# The Python deployer imports Pydantic only for an active pointer; use a host venv.
# A missing/unqualified model will not prevent the main application from starting.
PYTHON="${JARVIS_ML_PYTHON:-python3}"
if ! "$PYTHON" scripts/deploy-jarvis-core.py apply; then
  echo "App deployment completed; local model rollout failed or was blocked. Existing cloud routing remains available." >&2
  exit 1
fi
