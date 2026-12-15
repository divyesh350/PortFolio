"""
File: secrets.py
Description: Simplified secret resolution for single-user JARVIS (all secrets from .env only).

Dependencies:
    - os

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

import os
from typing import Any


async def resolve_secret(
    db: Any = None,  # kept for API compatibility
    key_name: str = "",
    *,
    tenant_id: str | None = None,
) -> str | None:
    """Resolve a secret by key_name from environment variables only."""
    env_name = {
        "groq": "GROQ_API_KEY",
        "gemini": "GEMINI_API_KEY",
        "mistral": "MISTRAL_API_KEY",
        "openrouter": "OPENROUTER_API_KEY",
        "murf": "MURF_API_KEY",
        "firecrawl": "FIRECRAWL_API_KEY",
        "telegram_bot": "TELEGRAM_BOT_TOKEN",
        "telegram_chat": "TELEGRAM_CHAT_ID",
        "telegram_webhook": "TELEGRAM_WEBHOOK_SECRET",
        "b2_endpoint": "B2_ENDPOINT",
        "b2_region": "B2_REGION",
        "b2_bucket": "B2_BUCKET",
        "b2_key_id": "B2_KEY_ID",
        "b2_app_key": "B2_APP_KEY",
        "google_client_id": "GOOGLE_CLIENT_ID",
        "google_client_secret": "GOOGLE_CLIENT_SECRET",
        "google_redirect_uri": "GOOGLE_REDIRECT_URI",
        "kernel_api_key": "KERNEL_API_KEY",
        "anchor_api_key": "ANCHOR_API_KEY",
        "browserless_token": "BROWSERLESS_TOKEN",
        "browserless_proxy": "BROWSERLESS_PROXY_URL",
        "admin_email": "ADMIN_EMAIL",
        "admin_password": "ADMIN_PASSWORD",
        "auth_secret": "AUTH_SECRET",
        "job_runner_token": "JOB_RUNNER_TOKEN",
        "telegram_bot_token": "TELEGRAM_BOT_TOKEN",
        "telegram_chat_id": "TELEGRAM_CHAT_ID",
        "telegram_webhook_secret": "TELEGRAM_WEBHOOK_SECRET",
    }.get(key_name)

    if env_name:
        return os.getenv(env_name, "").strip() or None
    return None


async def resolve_many_secrets(
    db: Any = None,
    key_names: list[str] | None = None,
    *,
    tenant_id: str | None = None,
) -> dict[str, str | None]:
    """Batch-resolve multiple secrets from environment."""
    if not key_names:
        return {}
    return {name: await resolve_secret(None, name) for name in key_names}


async def get_secret_status_map(
    db: Any = None,
    key_names: list[str] | None = None,
    *,
    tenant_id: str | None = None,
) -> dict[str, dict[str, Any]]:
    """Return masked configuration status for admin settings UI."""
    if not key_names:
        return {}
    statuses: dict[str, dict[str, Any]] = {}
    for name in key_names:
        env_val = await resolve_secret(None, name)
        if env_val:
            statuses[name] = {
                "configured": True,
                "source": "env",
                "lastFour": env_val[-4:] if len(env_val) > 4 else env_val,
                "updatedAt": None,
            }
        else:
            statuses[name] = {
                "configured": False,
                "source": "none",
                "lastFour": None,
                "updatedAt": None,
            }
    return statuses
