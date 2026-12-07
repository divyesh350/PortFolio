#!/usr/bin/env bash
set -euo pipefail

VAULT_ROOT="${1:-./data/obsidian-vault}"

mkdir -p \
  "${VAULT_ROOT}/00-Inbox/Thoughts" \
  "${VAULT_ROOT}/01-Ideas" \
  "${VAULT_ROOT}/02-Research" \
  "${VAULT_ROOT}/03-Study" \
  "${VAULT_ROOT}/04-Decisions" \
  "${VAULT_ROOT}/05-Journals" \
  "${VAULT_ROOT}/06-Projects" \
  "${VAULT_ROOT}/99-JARVIS/Dossier" \
  "${VAULT_ROOT}/99-JARVIS/Archives"

echo "Initialized JARVIS v11 Obsidian vault taxonomy at ${VAULT_ROOT}"
