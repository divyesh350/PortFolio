"""Shared pytest setup. Never load live secrets from the repo `.env`."""

from __future__ import annotations

import os

# Isolated ephemeral secret for tests only. Production AUTH_SECRET stays in the host env.
os.environ.setdefault("AUTH_SECRET", "jarvis-pytest-ephemeral-secret-32ch")
os.environ.setdefault("NODE_ENV", "test")
