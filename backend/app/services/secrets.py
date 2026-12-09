"""
File: secrets.py
Description: AES-256-GCM ProviderSecret resolution, encrypted upsert, deletion, and masked status.

Responsibilities:
    - Resolve provider/integration secrets with strict DB-over-env precedence.
    - Encrypt and upsert secrets into `ProviderSecret` using `security.py` parity.
    - Return non-sensitive status metadata (`configured`, `source`, `lastFour`, `updatedAt`).

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import logging
import os
from typing import Any

from cryptography.exceptions import InvalidTag
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import decrypt_secret, encrypt_secret
from app.core.utils import get_current_tenant_id
from app.db.models.jarvis import ProviderSecret

logger = logging.getLogger(__name__)

_SYSTEM_SHARED_ENV_KEYS = frozenset(
    {
        "b2_endpoint",
        "b2_region",
        "b2_bucket",
        "b2_key_id",
        "b2_app_key",
        "google_client_id",
        "google_client_secret",
        "job_runner_token",
        "telegram_webhook",
        "neon_backup_url",
    }
)

SECRET_ENV_MAP: dict[str, str] = {
    # Core LLM providers
    "groq": "GROQ_API_KEY",
    "gemini": "GEMINI_API_KEY",
    "mistral": "MISTRAL_API_KEY",
    "openrouter": "OPENROUTER_API_KEY",
    # v11 expanded LLM providers
    "nvidia_api_key": "NVIDIA_API_KEY",
    "cloudflare_account_id": "CLOUDFLARE_ACCOUNT_ID",
    "cloudflare_api_token": "CLOUDFLARE_API_TOKEN",
    "kilo_gateway_enabled": "KILO_GATEWAY_ENABLED",
    "local_llm_url": "LOCAL_LLM_URL",
    "neon_backup_url": "NEON_BACKUP_URL",
    # Voice & Search
    "murf": "MURF_API_KEY",
    "firecrawl": "FIRECRAWL_API_KEY",
    # Telegram
    "telegram_bot": "TELEGRAM_BOT_TOKEN",
    "telegram_chat": "MY_TELEGRAM_CHAT_ID",
    "telegram_webhook": "TELEGRAM_WEBHOOK_SECRET",
    # Backblaze B2
    "b2_endpoint": "B2_ENDPOINT",
    "b2_region": "B2_REGION",
    "b2_bucket": "B2_BUCKET",
    "b2_key_id": "B2_KEY_ID",
    "b2_app_key": "B2_APP_KEY",
    # Google Workspace & Places
    "google_client_id": "GOOGLE_CLIENT_ID",
    "google_client_secret": "GOOGLE_CLIENT_SECRET",
    "google_refresh_token": "GOOGLE_REFRESH_TOKEN",
    "google_places_api_key": "GOOGLE_PLACES_API_KEY",
    # Browser providers & runner
    "kernel_api_key": "KERNEL_API_KEY",
    "anchor_api_key": "ANCHOR_API_KEY",
    "browserless_token": "BROWSERLESS_TOKEN",
    "browserless_proxy": "BROWSERLESS_PROXY_URL",
    "job_runner_token": "JOB_RUNNER_TOKEN",
    # Legacy optional Upstash/QStash/Inngest
    "upstash_redis_url": "UPSTASH_REDIS_REST_URL",
    "upstash_redis_token": "UPSTASH_REDIS_REST_TOKEN",
    "qstash_url": "QSTASH_URL",
    "qstash_token": "QSTASH_TOKEN",
    "qstash_current_signing_key": "QSTASH_CURRENT_SIGNING_KEY",
    "qstash_next_signing_key": "QSTASH_NEXT_SIGNING_KEY",
    "inngest_event_key": "INNGEST_EVENT_KEY",
    "inngest_signing_key": "INNGEST_SIGNING_KEY",
    "inngest_signing_key_fallback": "INNGEST_SIGNING_KEY_FALLBACK",
}


async def resolve_secret(
    db: AsyncSession | None,
    key_name: str,
    *,
    tenant_id: str | None = None,
) -> str | None:
    """Resolve a secret by key_name (`ProviderSecret` DB row first, then env fallback)."""
    settings = get_settings()
    auth_secret = settings.auth_secret or None
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    if db is not None:
        row = (
            await db.execute(
                select(ProviderSecret).where(
                    ProviderSecret.tenantId == tid,
                    ProviderSecret.provider == key_name,
                )
            )
        ).scalar_one_or_none()
        if row is not None:
            try:
                return decrypt_secret(
                    row.ciphertext,
                    row.iv,
                    row.authTag,
                    secret_override=auth_secret,
                    tenant_id=tid,
                )
            except (InvalidTag, ValueError) as exc:
                logger.warning("Failed to decrypt ProviderSecret %s: %s", key_name, exc)

    allow_env = (not settings.saas_mode) or tid == "default" or key_name in _SYSTEM_SHARED_ENV_KEYS
    env_name = SECRET_ENV_MAP.get(key_name)
    if allow_env and env_name:
        env_val = os.getenv(env_name, "").strip()
        if env_val:
            return env_val
    return None


async def resolve_many_secrets(
    db: AsyncSession | None,
    key_names: list[str],
    *,
    tenant_id: str | None = None,
) -> dict[str, str | None]:
    """Batch-resolve multiple secrets in a single ProviderSecret query."""
    settings = get_settings()
    auth_secret = settings.auth_secret or None
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    resolved: dict[str, str | None] = {name: None for name in key_names}

    if db is not None and key_names:
        rows = (
            (
                await db.execute(
                    select(ProviderSecret).where(
                        ProviderSecret.tenantId == tid,
                        ProviderSecret.provider.in_(key_names),
                    )
                )
            )
            .scalars()
            .all()
        )
        for row in rows:
            try:
                resolved[row.provider] = decrypt_secret(
                    row.ciphertext,
                    row.iv,
                    row.authTag,
                    secret_override=auth_secret,
                    tenant_id=tid,
                )
            except (InvalidTag, ValueError) as exc:
                logger.warning("Failed to decrypt %s: %s", row.provider, exc)

    for name in key_names:
        if not resolved[name]:
            allow_env = (
                (not settings.saas_mode) or tid == "default" or name in _SYSTEM_SHARED_ENV_KEYS
            )
            env_name = SECRET_ENV_MAP.get(name)
            if allow_env and env_name:
                val = os.getenv(env_name, "").strip()
                if val:
                    resolved[name] = val
    return resolved


async def upsert_secret(
    db: AsyncSession,
    key_name: str,
    plaintext: str,
    *,
    tenant_id: str | None = None,
) -> dict[str, Any]:
    """Encrypt and upsert a secret row in `ProviderSecret`."""
    auth_secret = get_settings().auth_secret or None
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    encrypted = encrypt_secret(plaintext, secret_override=auth_secret, tenant_id=tid)

    existing = (
        await db.execute(
            select(ProviderSecret).where(
                ProviderSecret.tenantId == tid,
                ProviderSecret.provider == key_name,
            )
        )
    ).scalar_one_or_none()
    if existing is None:
        existing = ProviderSecret(
            tenantId=tid,
            provider=key_name,
            ciphertext=encrypted.ciphertext,
            iv=encrypted.iv,
            authTag=encrypted.auth_tag,
            lastFour=encrypted.last_four,
        )
        db.add(existing)
    else:
        existing.ciphertext = encrypted.ciphertext
        existing.iv = encrypted.iv
        existing.authTag = encrypted.auth_tag
        existing.lastFour = encrypted.last_four

    await db.commit()
    await db.refresh(existing)
    return {
        "provider": existing.provider,
        "lastFour": existing.lastFour,
        "updatedAt": existing.updatedAt.isoformat(),
    }


async def delete_secret(
    db: AsyncSession,
    key_name: str,
    *,
    tenant_id: str | None = None,
) -> bool:
    """Remove stored secret from `ProviderSecret` to restore environment fallback."""
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    res = await db.execute(
        delete(ProviderSecret).where(
            ProviderSecret.tenantId == tid,
            ProviderSecret.provider == key_name,
        )
    )
    await db.commit()
    return (res.rowcount or 0) > 0


async def get_secret_status_map(
    db: AsyncSession,
    key_names: list[str],
    *,
    tenant_id: str | None = None,
) -> dict[str, dict[str, Any]]:
    """Return masked configuration status for admin settings UI (never returns secrets)."""
    settings = get_settings()
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    rows = (
        (
            await db.execute(
                select(ProviderSecret).where(
                    ProviderSecret.tenantId == tid,
                    ProviderSecret.provider.in_(key_names),
                )
            )
        )
        .scalars()
        .all()
    )
    by_name = {row.provider: row for row in rows}
    statuses: dict[str, dict[str, Any]] = {}

    for name in key_names:
        row = by_name.get(name)
        env_name = SECRET_ENV_MAP.get(name)
        allow_env = (not settings.saas_mode) or tid == "default" or name in _SYSTEM_SHARED_ENV_KEYS
        env_set = bool(allow_env and env_name and os.getenv(env_name, "").strip())
        if row is not None:
            statuses[name] = {
                "configured": True,
                "source": "database",
                "lastFour": row.lastFour,
                "updatedAt": row.updatedAt.isoformat() if row.updatedAt else None,
            }
        elif env_set:
            env_val = os.getenv(env_name or "", "").strip()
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
