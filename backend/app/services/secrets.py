"""
File: secrets.py
Description: Encrypted DB-backed + .env fallback secret resolution for JARVIS.
             Allows all platform API keys to be managed from the Settings page
             while preserving .env defaults and zero plaintext leakage.

Dependencies:
    - sqlalchemy
    - app.core.security (AES-256-GCM encrypt_secret / decrypt_secret)

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import contextlib
import logging
import os
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx
from cryptography.exceptions import InvalidTag
from sqlalchemy import and_, or_, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import decrypt_secret, encrypt_secret
from app.core.utils import AccountScope, owned, resolve_account_scope
from app.db.models.jarvis import ProviderSecret

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class SecretSpec:
    """Catalog metadata for a managed platform API key or integration secret."""

    key_name: str
    env_name: str
    category: str
    label: str
    hint: str
    testable: bool = False


SECRET_CATALOG: tuple[SecretSpec, ...] = (
    # AI / LLM Providers
    SecretSpec(
        "gemini",
        "GEMINI_API_KEY",
        "llm",
        "Google Gemini",
        "LLM, Live Voice & 768d embeddings",
        True,
    ),
    SecretSpec(
        "groq", "GROQ_API_KEY", "llm", "Groq Cloud", "Fast free-tier LLMs & Whisper STT", True
    ),
    SecretSpec(
        "openrouter",
        "OPENROUTER_API_KEY",
        "llm",
        "OpenRouter",
        "Free & flagship multi-model router",
        True,
    ),
    SecretSpec(
        "mistral", "MISTRAL_API_KEY", "llm", "Mistral AI", "Mistral & Codestral models", True
    ),
    SecretSpec("openai", "OPENAI_API_KEY", "llm", "OpenAI", "GPT-4o / o4-mini models", True),
    SecretSpec(
        "anthropic", "ANTHROPIC_API_KEY", "llm", "Anthropic", "Claude Sonnet / Haiku models", True
    ),
    SecretSpec("deepseek", "DEEPSEEK_API_KEY", "llm", "DeepSeek", "DeepSeek Chat & Reasoner", True),
    SecretSpec(
        "nvidia",
        "NVIDIA_API_KEY",
        "llm",
        "NVIDIA NIM (Free)",
        "Free-tier Nemotron, Qwen4, Kimi & GLM models (build.nvidia.com)",
        True,
    ),
    # Voice & Audio
    SecretSpec("cartesia", "CARTESIA_API_KEY", "voice", "Cartesia", "Sonic streaming TTS", True),
    SecretSpec(
        "fish_audio_tts",
        "FISH_API_KEY_TTS",
        "voice",
        "Fish Audio TTS",
        "Primary studio TTS, streaming & voice cloning",
        True,
    ),
    SecretSpec(
        "fish_audio_agents",
        "FISH_API_KEY_AGENTS",
        "voice",
        "Fish Audio Agents",
        "Duplex voice agents & Recruiter AI sessions",
        True,
    ),
    SecretSpec(
        "fish_audio_agent_id",
        "FISH_AGENT_ID",
        "voice",
        "Fish Audio Agent ID",
        "Auto-discovered or created from Fish Audio API key",
        False,
    ),
    SecretSpec(
        "murf", "MURF_API_KEY", "voice", "Murf AI TTS", "Optional studio voice synthesis", True
    ),
    SecretSpec(
        "elevenlabs",
        "ELEVENLABS_API_KEY",
        "voice",
        "ElevenLabs TTS",
        "Fallback neural voices, Scribe STT & ElevenAgents",
        True,
    ),
    SecretSpec(
        "elevenlabs_agent_id",
        "ELEVENLABS_AGENT_ID",
        "voice",
        "ElevenLabs Agent ID",
        "Optional ElevenAgents ID for browser live calls",
        False,
    ),
    SecretSpec(
        "azure_speech",
        "AZURE_SPEECH_KEY",
        "voice",
        "Azure Speech TTS",
        "Enterprise neural voices API key",
        True,
    ),
    SecretSpec(
        "azure_speech_region",
        "AZURE_SPEECH_REGION",
        "voice",
        "Azure Speech Region",
        "Azure region (e.g. eastus, westeurope)",
        False,
    ),
    SecretSpec(
        "google_tts",
        "GOOGLE_TTS_API_KEY",
        "voice",
        "Google Cloud TTS",
        "WaveNet & Studio voices API key",
        True,
    ),
    # Research & Search
    SecretSpec(
        "firecrawl",
        "FIRECRAWL_API_KEY",
        "research",
        "Firecrawl",
        "Web search & structured scraping",
        True,
    ),
    SecretSpec(
        "tavily", "TAVILY_API_KEY", "research", "Tavily Search", "AI web research fallback", True
    ),
    SecretSpec(
        "google_places",
        "GOOGLE_PLACES_API_KEY",
        "research",
        "Google Places API",
        "Business & local lead discovery (no-website finder)",
        True,
    ),
    # Browser Cloud Engines
    SecretSpec(
        "browserless_token",
        "BROWSERLESS_TOKEN",
        "browser",
        "Browserless Token",
        "Cloud CDP headless Chromium",
        True,
    ),
    SecretSpec(
        "browserless_proxy",
        "BROWSERLESS_PROXY_URL",
        "browser",
        "Browserless CDP URL",
        "Optional custom Browserless endpoint",
        False,
    ),
    SecretSpec(
        "anchor_api_key",
        "ANCHOR_API_KEY",
        "browser",
        "Anchor Browser",
        "Stealth cloud browser & persistent profiles",
        True,
    ),
    SecretSpec(
        "kernel_api_key",
        "KERNEL_API_KEY",
        "browser",
        "Kernel Browser",
        "Ephemeral cloud browser sessions",
        True,
    ),
    # Workspace & Channels
    SecretSpec(
        "google_client_id",
        "GOOGLE_CLIENT_ID",
        "workspace",
        "Google OAuth Client ID",
        "SSO, Gmail monitor & Calendar sync",
        False,
    ),
    SecretSpec(
        "google_client_secret",
        "GOOGLE_CLIENT_SECRET",
        "workspace",
        "Google OAuth Secret",
        "OAuth token exchange",
        False,
    ),
    SecretSpec(
        "google_redirect_uri",
        "GOOGLE_REDIRECT_URI",
        "workspace",
        "Google Redirect URI",
        "Callback URL",
        False,
    ),
    SecretSpec(
        "telegram_bot",
        "TELEGRAM_BOT_TOKEN",
        "channels",
        "Telegram Bot Token",
        "Alerts, briefings & approvals",
        True,
    ),
    SecretSpec(
        "telegram_chat",
        "TELEGRAM_CHAT_ID",
        "channels",
        "Telegram Chat ID",
        "Target owner chat ID",
        False,
    ),
    SecretSpec(
        "telegram_webhook",
        "TELEGRAM_WEBHOOK_SECRET",
        "channels",
        "Telegram Webhook Secret",
        "Webhook verification",
        False,
    ),
    # Storage & Backup
    SecretSpec(
        "b2_endpoint",
        "B2_ENDPOINT",
        "storage",
        "Backblaze B2 Endpoint",
        "S3-compatible endpoint",
        False,
    ),
    SecretSpec("b2_region", "B2_REGION", "storage", "Backblaze B2 Region", "Bucket region", False),
    SecretSpec(
        "b2_bucket",
        "B2_BUCKET",
        "storage",
        "Backblaze B2 Bucket",
        "Proofs, resumes & backups",
        False,
    ),
    SecretSpec(
        "b2_key_id", "B2_KEY_ID", "storage", "Backblaze B2 Key ID", "S3 access key ID", False
    ),
    SecretSpec(
        "b2_app_key", "B2_APP_KEY", "storage", "Backblaze B2 App Key", "S3 secret key", False
    ),
)

_SPEC_BY_KEY: dict[str, SecretSpec] = {spec.key_name: spec for spec in SECRET_CATALOG}
_KEY_ALIASES: dict[str, str] = {
    "telegram_bot_token": "telegram_bot",
    "telegram_chat_id": "telegram_chat",
    "telegram_webhook_secret": "telegram_webhook",
    "fish_api_key_tts": "fish_audio_tts",
    "fish_api_key_agents": "fish_audio_agents",
    "elevenlabs_api_key": "elevenlabs",
    "azure_speech_key": "azure_speech",
    "google_tts_api_key": "google_tts",
}
_DIRECT_ENV_ONLY: dict[str, str] = {
    "admin_email": "ADMIN_EMAIL",
    "admin_password": "ADMIN_PASSWORD",
    "auth_secret": "AUTH_SECRET",
    "job_runner_token": "JOB_RUNNER_TOKEN",
}


def _normalize_key(key_name: str) -> str:
    cleaned = (key_name or "").strip().lower()
    return _KEY_ALIASES.get(cleaned, cleaned)


def get_secret_catalog() -> list[dict[str, Any]]:
    """Return UI-safe catalog definitions for all configurable platform keys."""
    return [
        {
            "keyName": spec.key_name,
            "envName": spec.env_name,
            "category": spec.category,
            "label": spec.label,
            "hint": spec.hint,
            "testable": spec.testable,
        }
        for spec in SECRET_CATALOG
    ]


def _get_auth_secret() -> str | None:
    secret = (get_settings().auth_secret or os.getenv("AUTH_SECRET", "")).strip()
    return secret if len(secret) >= 32 else None


def _global_fallback_clause(key_name: str):
    return (
        ProviderSecret.keyName == key_name,
        ProviderSecret.isActive.is_(True),
        ProviderSecret.isGlobalFallback.is_(True),
        ProviderSecret.ownerId.is_(None),
        ProviderSecret.quarantineReason.is_(None),
    )


async def _load_db_secret_row(
    db: AsyncSession | None,
    key_name: str,
    *,
    scope: AccountScope | None = None,
) -> ProviderSecret | None:
    if db is None:
        return None
    resolved = scope or resolve_account_scope()
    try:
        res = await db.execute(
            select(ProviderSecret).where(
                ProviderSecret.keyName == key_name,
                ProviderSecret.isActive.is_(True),
                ProviderSecret.quarantineReason.is_(None),
                *owned(ProviderSecret, resolved),
            )
        )
        row = res.scalar_one_or_none()
        if isinstance(row, ProviderSecret):
            return row
        fallback = await db.execute(
            select(ProviderSecret).where(*_global_fallback_clause(key_name))
        )
        fb_row = fallback.scalar_one_or_none()
        if isinstance(fb_row, ProviderSecret):
            return fb_row
    except (SQLAlchemyError, AttributeError, TypeError):
        return None
    return None


def _row_tenant_for_crypto(row: ProviderSecret | None) -> str | None:
    if row is None or row.tenantId is None:
        return None
    tid = str(row.tenantId).strip()
    return tid or None


async def resolve_secret(
    db: AsyncSession | None = None,
    key_name: str = "",
    *,
    tenant_id: str | None = None,
) -> str | None:
    """Resolve a secret by key_name from encrypted DB vault first, falling back to .env."""
    scope = resolve_account_scope()
    if tenant_id and tenant_id.strip() and tenant_id != scope.tenant_id:
        raise ValueError("Tenant mismatch")
    norm = _normalize_key(key_name)
    if norm in _DIRECT_ENV_ONLY:
        return os.getenv(_DIRECT_ENV_ONLY[norm], "").strip() or None

    row = await _load_db_secret_row(db, norm, scope=scope)
    if row is not None:
        auth_secret = _get_auth_secret()
        if auth_secret:
            try:
                val = decrypt_secret(
                    row.encryptedValue,
                    row.iv,
                    row.authTag,
                    secret_override=auth_secret,
                    tenant_id=_row_tenant_for_crypto(row),
                ).strip()
                if val:
                    return val
            except (InvalidTag, ValueError) as exc:
                logger.warning(
                    "Failed to decrypt ProviderSecret '%s': %s",
                    norm,
                    str(exc) or exc.__class__.__name__,
                )

    spec = _SPEC_BY_KEY.get(norm)
    if spec:
        return os.getenv(spec.env_name, "").strip() or None
    return None


async def resolve_many_secrets(
    db: AsyncSession | None = None,
    key_names: list[str] | None = None,
    *,
    tenant_id: str | None = None,
) -> dict[str, str | None]:
    """Batch-resolve multiple secrets from DB vault + .env fallback."""
    if not key_names:
        return {}
    return {name: await resolve_secret(db, name, tenant_id=tenant_id) for name in key_names}


async def upsert_secret(
    db: AsyncSession,
    key_name: str,
    raw_value: str,
) -> dict[str, Any]:
    """Encrypt and store a platform secret in `ProviderSecret`."""
    norm = _normalize_key(key_name)
    spec = _SPEC_BY_KEY.get(norm)
    if spec is None:
        raise ValueError(f"Unsupported secret key '{key_name}'.")

    trimmed = (raw_value or "").strip().strip("\"'")
    if not trimmed:
        raise ValueError("Secret value cannot be empty.")

    auth_secret = _get_auth_secret()
    if not auth_secret:
        raise ValueError("AUTH_SECRET (>= 32 chars) is required in .env to encrypt API keys.")

    scope = resolve_account_scope()
    encrypted = encrypt_secret(
        trimmed,
        secret_override=auth_secret,
        tenant_id=scope.tenant_id,
    )
    existing = (
        await db.execute(
            select(ProviderSecret).where(
                ProviderSecret.keyName == norm,
                *owned(ProviderSecret, scope),
            )
        )
    ).scalar_one_or_none()

    if existing is not None:
        existing.encryptedValue = encrypted.ciphertext
        existing.iv = encrypted.iv
        existing.authTag = encrypted.auth_tag
        existing.lastFour = encrypted.last_four
        existing.isActive = True
        existing.isGlobalFallback = False
        existing.lastTestStatus = None
        existing.lastTestedAt = None
        row = existing
    else:
        row = ProviderSecret(
            tenantId=scope.tenant_id,
            ownerId=scope.owner_id,
            isGlobalFallback=False,
            keyName=norm,
            category=spec.category,
            label=spec.label,
            encryptedValue=encrypted.ciphertext,
            iv=encrypted.iv,
            authTag=encrypted.auth_tag,
            lastFour=encrypted.last_four,
            isActive=True,
        )
        db.add(row)

    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise ValueError("Could not store secret for this account (database constraint).") from exc
    await db.refresh(row)
    return {
        "keyName": row.keyName,
        "configured": True,
        "source": "db",
        "lastFour": row.lastFour,
        "updatedAt": row.updatedAt.isoformat() if row.updatedAt else None,
    }


async def delete_secret(db: AsyncSession, key_name: str) -> dict[str, Any]:
    """Delete a DB-stored secret override (reverts to .env if set there)."""
    norm = _normalize_key(key_name)
    scope = resolve_account_scope()
    row = (
        await db.execute(
            select(ProviderSecret).where(
                ProviderSecret.keyName == norm,
                *owned(ProviderSecret, scope),
            )
        )
    ).scalar_one_or_none()
    if row is not None:
        await db.delete(row)
        await db.commit()
    status_map = await get_secret_status_map(db, [norm])
    return status_map.get(norm, {"configured": False, "source": "none", "lastFour": None})


async def get_secret_status_map(
    db: AsyncSession | None = None,
    key_names: list[str] | None = None,
    *,
    tenant_id: str | None = None,
) -> dict[str, dict[str, Any]]:
    """Return masked configuration status for admin settings UI."""
    scope = resolve_account_scope()
    if tenant_id and tenant_id.strip() and tenant_id != scope.tenant_id:
        raise ValueError("Tenant mismatch")
    names = key_names or [s.key_name for s in SECRET_CATALOG]
    db_rows: dict[str, ProviderSecret] = {}
    if db is not None:
        try:
            rows = (
                (
                    await db.execute(
                        select(ProviderSecret).where(
                            ProviderSecret.isActive.is_(True),
                            ProviderSecret.quarantineReason.is_(None),
                            or_(
                                and_(*owned(ProviderSecret, scope)),
                                and_(
                                    ProviderSecret.isGlobalFallback.is_(True),
                                    ProviderSecret.ownerId.is_(None),
                                ),
                            ),
                        )
                    )
                )
                .scalars()
                .all()
            )
            for r in rows:
                if isinstance(r, ProviderSecret):
                    prior = db_rows.get(r.keyName)
                    if prior is None or (prior.isGlobalFallback and not r.isGlobalFallback):
                        db_rows[r.keyName] = r
        except (SQLAlchemyError, AttributeError, TypeError):
            db_rows = {}

    statuses: dict[str, dict[str, Any]] = {}
    for raw_name in names:
        norm = _normalize_key(raw_name)
        db_row = db_rows.get(norm)
        if db_row is not None:
            statuses[raw_name] = {
                "configured": True,
                "source": "db",
                "lastFour": db_row.lastFour,
                "lastTestedAt": db_row.lastTestedAt.isoformat() if db_row.lastTestedAt else None,
                "lastTestStatus": db_row.lastTestStatus,
                "updatedAt": db_row.updatedAt.isoformat() if db_row.updatedAt else None,
            }
            continue

        spec = _SPEC_BY_KEY.get(norm)
        env_name = spec.env_name if spec else _DIRECT_ENV_ONLY.get(norm)
        env_val = os.getenv(env_name, "").strip() if env_name else ""
        if env_val:
            statuses[raw_name] = {
                "configured": True,
                "source": "env",
                "lastFour": env_val[-4:] if len(env_val) > 4 else env_val,
                "lastTestedAt": None,
                "lastTestStatus": None,
                "updatedAt": None,
            }
        else:
            statuses[raw_name] = {
                "configured": False,
                "source": "none",
                "lastFour": None,
                "lastTestedAt": None,
                "lastTestStatus": None,
                "updatedAt": None,
            }
    return statuses


async def test_secret(db: AsyncSession, key_name: str) -> dict[str, Any]:
    """Perform a lightweight live health check against the provider API for `key_name`."""
    norm = _normalize_key(key_name)
    value = await resolve_secret(db, norm)
    if not value:
        return {"ok": False, "keyName": norm, "detail": "Key is not configured."}

    ok = False
    detail = "Unsupported test"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            if norm == "gemini":
                r = await client.get(
                    "https://generativelanguage.googleapis.com/v1beta/models",
                    headers={"x-goog-api-key": value},
                )
                ok = r.is_success
                detail = "Gemini models API reachable" if ok else f"HTTP {r.status_code}"
            elif norm == "groq":
                r = await client.get(
                    "https://api.groq.com/openai/v1/models",
                    headers={"Authorization": f"Bearer {value}"},
                )
                ok = r.is_success
                detail = "Groq models API reachable" if ok else f"HTTP {r.status_code}"
            elif norm == "openrouter":
                r = await client.get(
                    "https://openrouter.ai/api/v1/auth/key",
                    headers={"Authorization": f"Bearer {value}"},
                )
                ok = r.is_success
                detail = "OpenRouter key verified" if ok else f"HTTP {r.status_code}"
            elif norm == "mistral":
                r = await client.get(
                    "https://api.mistral.ai/v1/models",
                    headers={"Authorization": f"Bearer {value}"},
                )
                ok = r.is_success
                detail = "Mistral API reachable" if ok else f"HTTP {r.status_code}"
            elif norm == "openai":
                r = await client.get(
                    "https://api.openai.com/v1/models",
                    headers={"Authorization": f"Bearer {value}"},
                )
                ok = r.is_success
                detail = "OpenAI API reachable" if ok else f"HTTP {r.status_code}"
            elif norm == "anthropic":
                r = await client.get(
                    "https://api.anthropic.com/v1/models",
                    headers={
                        "x-api-key": value,
                        "anthropic-version": "2023-06-01",
                    },
                )
                ok = r.is_success
                detail = "Anthropic API reachable" if ok else f"HTTP {r.status_code}"
            elif norm == "deepseek":
                r = await client.get(
                    "https://api.deepseek.com/models",
                    headers={"Authorization": f"Bearer {value}"},
                )
                ok = r.is_success
                detail = "DeepSeek API reachable" if ok else f"HTTP {r.status_code}"
            elif norm == "nvidia":
                r = await client.get(
                    "https://integrate.api.nvidia.com/v1/models",
                    headers={"Authorization": f"Bearer {value}"},
                )
                if r.status_code in (404, 405):
                    r = await client.post(
                        "https://integrate.api.nvidia.com/v1/chat/completions",
                        headers={"Authorization": f"Bearer {value}"},
                        json={
                            "model": "google/gemma-3-12b-it",
                            "messages": [{"role": "user", "content": "hi"}],
                            "max_tokens": 8,
                        },
                    )
                ok = r.is_success
                detail = "NVIDIA NIM API reachable" if ok else f"HTTP {r.status_code}"
            elif norm == "firecrawl":
                r = await client.post(
                    "https://api.firecrawl.dev/v2/search",
                    headers={
                        "Authorization": f"Bearer {value}",
                        "Content-Type": "application/json",
                    },
                    json={"query": "test", "limit": 1, "sources": ["web"]},
                )
                if r.status_code in (404, 410):
                    r = await client.post(
                        "https://api.firecrawl.dev/v1/search",
                        headers={"Authorization": f"Bearer {value}"},
                        json={"query": "test", "limit": 1},
                    )
                ok = r.is_success
                detail = "Firecrawl v2 search verified" if ok else f"HTTP {r.status_code}"
            elif norm == "tavily":
                r = await client.post(
                    "https://api.tavily.com/search",
                    json={"api_key": value, "query": "test", "max_results": 1},
                )
                ok = r.is_success
                detail = "Tavily search verified" if ok else f"HTTP {r.status_code}"
            elif norm == "google_places":
                r = await client.post(
                    "https://places.googleapis.com/v1/places:searchText",
                    headers={
                        "X-Goog-Api-Key": value,
                        "X-Goog-FieldMask": "places.displayName",
                    },
                    json={"textQuery": "coffee", "maxResultCount": 1},
                )
                ok = r.is_success
                detail = "Google Places API verified" if ok else f"HTTP {r.status_code}"
            elif norm == "browserless_token":
                r = await client.get(
                    f"https://production-sfo.browserless.io/pressure?token={value}"
                )
                ok = r.status_code in (200, 204)
                detail = "Browserless token verified" if ok else f"HTTP {r.status_code}"
            elif norm == "anchor_api_key":
                r = await client.get(
                    "https://api.anchorbrowser.io/v1/sessions",
                    headers={"anchor-api-key": value},
                )
                ok = r.is_success
                detail = "Anchor Browser API verified" if ok else f"HTTP {r.status_code}"
            elif norm == "kernel_api_key":
                r = await client.get(
                    "https://api.onkernel.com/browsers",
                    headers={"Authorization": f"Bearer {value}"},
                )
                ok = r.is_success
                detail = "Kernel Browser API verified" if ok else f"HTTP {r.status_code}"
            elif norm == "telegram_bot":
                r = await client.get(f"https://api.telegram.org/bot{value}/getMe")
                ok = r.is_success and bool(r.json().get("ok"))
                detail = "Telegram bot verified" if ok else f"HTTP {r.status_code}"
            elif norm == "murf":
                murf_key = value.strip()
                r = await client.get(
                    "https://api.murf.ai/v1/speech/voices",
                    headers={"api-key": murf_key},
                )
                ok = r.is_success
                if ok:
                    detail = "Murf AI voices verified"
                else:
                    err_snip = ""
                    with contextlib.suppress(ValueError, TypeError, KeyError):
                        body = r.json()
                        if isinstance(body, dict):
                            err_snip = str(
                                body.get("message") or body.get("error") or body.get("detail") or ""
                            ).strip()
                    detail = f"Murf API error (HTTP {r.status_code})" + (
                        f": {err_snip[:180]}" if err_snip else ""
                    )
            elif norm == "fish_audio_agents":
                r = await client.get(
                    "https://api.fish.audio/v1/agent/agents",
                    headers={"Authorization": f"Bearer {value}"},
                )
                if r.status_code in (404, 405):
                    r = await client.get(
                        "https://api.fish.audio/wallet/self/api-credit",
                        headers={"Authorization": f"Bearer {value}"},
                    )
                ok = r.is_success
                detail = "Fish Audio Agents key verified" if ok else f"HTTP {r.status_code}"
            elif norm == "fish_audio_tts":
                r = await client.get(
                    "https://api.fish.audio/wallet/self/api-credit",
                    headers={"Authorization": f"Bearer {value}"},
                )
                if r.status_code in (404, 405):
                    r = await client.get(
                        "https://api.fish.audio/model",
                        headers={"Authorization": f"Bearer {value}"},
                        params={"page_size": 1},
                    )
                ok = r.is_success
                detail = "Fish Audio key verified" if ok else f"HTTP {r.status_code}"
            elif norm == "elevenlabs":
                from app.services.voice.providers.elevenlabs import (
                    probe_elevenlabs_key,
                    probe_elevenlabs_synthesis,
                )

                ok, detail = await probe_elevenlabs_key(client, value)
                if ok:
                    syn_ok, syn_detail = await probe_elevenlabs_synthesis(client, value)
                    if not syn_ok:
                        ok = False
                        detail = f"Credential OK; synthesis failed: {syn_detail}"
                    else:
                        detail = syn_detail
            elif norm == "azure_speech":
                region = (await resolve_secret(db, "azure_speech_region")) or "eastus"
                r = await client.get(
                    f"https://{region}.tts.speech.microsoft.com/cognitiveservices/voices/list",
                    headers={"Ocp-Apim-Subscription-Key": value},
                )
                ok = r.is_success
                detail = f"Azure Speech ({region}) verified" if ok else f"HTTP {r.status_code}"
            elif norm == "google_tts":
                r = await client.get(
                    "https://texttospeech.googleapis.com/v1/voices",
                    params={"key": value},
                )
                ok = r.is_success
                detail = "Google Cloud TTS verified" if ok else f"HTTP {r.status_code}"
            elif norm == "cartesia":
                api_key = value.strip()
                auth = api_key if api_key.lower().startswith("bearer ") else f"Bearer {api_key}"
                r = await client.post(
                    "https://api.cartesia.ai/tts/bytes",
                    headers={
                        "Authorization": auth,
                        "Cartesia-Version": "2026-08-14",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model_id": "sonic-3.6",
                        "transcript": "ok",
                        "voice": "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4",
                        "output_format": {
                            "container": "mp3",
                            "sample_rate": 44100,
                            "bit_rate": 128000,
                        },
                    },
                )
                ok = r.status_code in (200, 400)
                detail = "Cartesia API authenticated" if ok else f"Cartesia HTTP {r.status_code}"
            else:
                ok = True
                detail = "Key present (no ping endpoint)"
    except httpx.HTTPError as exc:
        ok = False
        detail = f"Network error: {exc}"

    row = await _load_db_secret_row(db, norm, scope=resolve_account_scope())
    if row is not None and not row.isGlobalFallback:
        row.lastTestedAt = datetime.now(UTC)
        row.lastTestStatus = "ok" if ok else f"error:{detail[:80]}"
        await db.commit()

    return {"ok": ok, "keyName": norm, "detail": detail}
