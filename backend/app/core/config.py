"""
File: config.py
Description: Pydantic Settings configuration for single-user Portfolio + JARVIS Platform.

Dependencies:
    - pydantic-settings
    - python-dotenv

Author: Divyesh
Created: 2026-12-14
"""

import os
import sys
from functools import lru_cache
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from dotenv import load_dotenv
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

_DOTENV_LOADED = False
_CONFIG_PATH = Path(__file__).resolve()
_REPO_ROOT = _CONFIG_PATH.parents[3]
_TRUSTED_DOTENV_ROOTS = (_REPO_ROOT, _CONFIG_PATH.parents[2])


def _is_trusted_dotenv(path: Path) -> bool:
    """Allow only `.env` files inside the repository or backend tree."""
    resolved = path.resolve()
    return resolved.name == ".env" and any(
        resolved == root / ".env" or root in resolved.parents for root in _TRUSTED_DOTENV_ROOTS
    )


def load_repo_dotenv() -> None:
    """Copy repo `.env` values into `os.environ` without overriding the process env."""
    global _DOTENV_LOADED
    if _DOTENV_LOADED:
        return
    _DOTENV_LOADED = True
    if "pytest" in sys.modules or os.environ.get("PYTEST_VERSION"):
        return
    cwd = Path.cwd()
    seen: set[Path] = set()
    for candidate in (
        cwd / ".env",
        cwd.parent / ".env",
        _CONFIG_PATH.parents[2] / ".env",
        _REPO_ROOT / ".env",
    ):
        resolved = candidate.resolve()
        if resolved in seen or not resolved.is_file() or not _is_trusted_dotenv(resolved):
            continue
        seen.add(resolved)
        load_dotenv(resolved, override=False)


class Settings(BaseSettings):
    """Runtime settings for single-user JARVIS API."""

    model_config = SettingsConfigDict(
        env_file=(str(_REPO_ROOT / ".env"), str(_CONFIG_PATH.parents[2] / ".env")),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Environment & Auth
    node_env: str = Field(default="development", alias="NODE_ENV")
    auth_secret: str = Field(default="", alias="AUTH_SECRET")

    trusted_private_providers: str | None = Field(
        default=None, alias="JARVIS_TRUSTED_PRIVATE_PROVIDERS"
    )
    gemini_billing_confirmed: bool = Field(default=False, alias="GEMINI_BILLING_CONFIRMED")

    def allows_private(self, provider: str) -> bool:
        allowed = {p.strip().lower() for p in (self.trusted_private_providers or "").split(",")}
        return provider in allowed and (provider != "gemini" or self.gemini_billing_confirmed)

    # Database (Local PG17 + optional Neon Singapore DR)
    database_url: str = Field(
        default="postgresql+asyncpg://jarvis:jarvis@postgres:5432/jarvis",
        alias="DATABASE_URL",
    )
    database_url_sync: str = Field(
        default="postgresql://jarvis:jarvis@postgres:5432/jarvis",
        alias="DATABASE_URL_SYNC",
    )
    neon_backup_url: str = Field(default="", alias="NEON_BACKUP_URL")
    db_failover_mode: bool = Field(default=False, alias="DB_FAILOVER_MODE")
    db_hard_cap_bytes: int = Field(default=1_073_741_824, alias="DB_HARD_CAP_BYTES")
    saas_mode: bool = Field(default=False, alias="SAAS_MODE")

    # Local Redis 7
    redis_url: str = Field(default="redis://redis:6379/0", alias="REDIS_URL")

    # Obsidian Second Brain Shared Volume
    obsidian_vault_path: str = Field(default="/vault", alias="OBSIDIAN_VAULT_PATH")

    # Backblaze B2 Private S3
    b2_endpoint: str = Field(default="", alias="B2_ENDPOINT")
    b2_region: str = Field(default="", alias="B2_REGION")
    b2_bucket: str = Field(default="", alias="B2_BUCKET")
    b2_key_id: str = Field(default="", alias="B2_KEY_ID")
    b2_app_key: str = Field(default="", alias="B2_APP_KEY")

    # Telegram fallbacks. Runtime callers prefer the Settings vault, then these env values.
    telegram_bot_token: str = Field(default="", alias="TELEGRAM_BOT_TOKEN")
    telegram_chat_id: str = Field(default="", alias="TELEGRAM_CHAT_ID")
    my_telegram_chat_id: str = Field(default="", alias="MY_TELEGRAM_CHAT_ID")
    telegram_webhook_secret: str = Field(default="", alias="TELEGRAM_WEBHOOK_SECRET")

    # Session signing. Empty values fall back to AUTH_SECRET where callers allow it.
    tenant_jwt_key: str = Field(default="", alias="TENANT_JWT_KEY")
    owner_jwt_key: str = Field(default="", alias="OWNER_JWT_KEY")
    cf_access_aud: str = Field(default="", alias="CF_ACCESS_AUD")

    # Google OAuth fallbacks. Runtime callers prefer the Settings vault, then these env values.
    google_client_id: str = Field(default="", alias="GOOGLE_CLIENT_ID")
    google_client_secret: str = Field(default="", alias="GOOGLE_CLIENT_SECRET")
    google_redirect_uri: str = Field(default="", alias="GOOGLE_REDIRECT_URI")

    # Admin credentials (for portfolio email/password login)
    isolated_qa_stack: bool = Field(default=False, alias="ISOLATED_QA_STACK")
    qa_login_email: str = Field(default="", alias="QA_LOGIN_EMAIL")
    qa_login_password: str = Field(default="", alias="QA_LOGIN_PASSWORD", repr=False)
    admin_email: str = Field(default="", alias="ADMIN_EMAIL")
    admin_password: str = Field(default="", alias="ADMIN_PASSWORD")

    # Hosts & Shared Cookie Domain
    public_host: str = Field(default="divyesh.mezudion.com", alias="PUBLIC_HOST")
    jarvis_host: str = Field(default="jarvis.mezudion.com", alias="JARVIS_HOST")
    cookie_domain: str = Field(default="", alias="COOKIE_DOMAIN")

    # JARVIS 2.0 Agent-First Runtime settings (v2 default; explicit JARVIS_AGENT_RUNTIME=v1 rollback)
    jarvis_agent_runtime: str = Field(default="v2", alias="JARVIS_AGENT_RUNTIME")
    jarvis_agent_v2_shadow: bool = Field(default=False, alias="JARVIS_AGENT_V2_SHADOW")
    jarvis_agent_max_foreground_seconds: int = Field(
        default=30, ge=5, le=120, alias="JARVIS_AGENT_MAX_FOREGROUND_SECONDS"
    )
    jarvis_agent_max_background_seconds: int = Field(
        default=600, ge=30, le=3600, alias="JARVIS_AGENT_MAX_BACKGROUND_SECONDS"
    )
    jarvis_agent_max_steps: int = Field(default=32, ge=4, le=128, alias="JARVIS_AGENT_MAX_STEPS")
    jarvis_agent_max_tool_calls: int = Field(
        default=24, ge=2, le=100, alias="JARVIS_AGENT_MAX_TOOL_CALLS"
    )
    jarvis_agent_max_background_concurrency: int = Field(
        default=2, ge=1, le=8, alias="JARVIS_AGENT_MAX_BACKGROUND_CONCURRENCY"
    )
    jarvis_agent_max_attempts: int = Field(
        default=3, ge=1, le=10, alias="JARVIS_AGENT_MAX_ATTEMPTS"
    )
    jarvis_task_heartbeat_seconds: int = Field(
        default=15, ge=5, le=120, alias="JARVIS_TASK_HEARTBEAT_SECONDS"
    )
    jarvis_event_retention_days: int = Field(
        default=14, ge=1, le=90, alias="JARVIS_EVENT_RETENTION_DAYS"
    )
    jarvis_composio_enabled: bool = Field(default=False, alias="JARVIS_COMPOSIO_ENABLED")
    jarvis_context_manager_v2: bool = Field(default=True, alias="JARVIS_CONTEXT_MANAGER_V2")
    jarvis_interpretation_repair: bool = Field(default=False, alias="JARVIS_INTERPRETATION_REPAIR")
    jarvis_dynamic_catalog_mode: str = Field(default="on", alias="JARVIS_DYNAMIC_CATALOG_MODE")
    jarvis_dynamic_mcp_enabled: bool = Field(default=True, alias="JARVIS_DYNAMIC_MCP_ENABLED")
    mcp_allow_localhost: bool = Field(default=False, alias="MCP_ALLOW_LOCALHOST")
    jarvis_agent_max_replans: int = Field(default=2, ge=0, le=5, alias="JARVIS_AGENT_MAX_REPLANS")
    jarvis_agent_max_specialist_depth: int = Field(
        default=1, ge=1, le=2, alias="JARVIS_AGENT_MAX_SPECIALIST_DEPTH"
    )
    jarvis_catalog_summary_limit: int = Field(
        default=12, ge=4, le=32, alias="JARVIS_CATALOG_SUMMARY_LIMIT"
    )
    jarvis_catalog_schema_limit: int = Field(
        default=4, ge=1, le=12, alias="JARVIS_CATALOG_SCHEMA_LIMIT"
    )

    # Optional local JARVIS Core (llama.cpp AVX) settings — STRICTLY OFF by default.
    jarvis_local_inference: bool = Field(default=False, alias="JARVIS_LOCAL_INFERENCE")
    jarvis_local_mode: str = Field(default="off", alias="JARVIS_LOCAL_MODE")
    jarvis_local_base_url: str = Field(
        default="http://jarvis-core:8080/v1", alias="JARVIS_LOCAL_BASE_URL"
    )
    jarvis_local_model_id: str = Field(default="jarvis-core-v1", alias="JARVIS_LOCAL_MODEL_ID")
    jarvis_local_manifest_path: str = Field(
        default="/run/jarvis-models/active-manifest.json", alias="JARVIS_LOCAL_MANIFEST_PATH"
    )
    jarvis_local_max_concurrent: int = Field(
        default=1, ge=1, le=4, alias="JARVIS_LOCAL_MAX_CONCURRENT"
    )
    jarvis_local_timeout_s: float = Field(
        default=15.0, ge=1.0, le=60.0, alias="JARVIS_LOCAL_TIMEOUT_S"
    )
    jarvis_local_queue_timeout_s: float = Field(
        default=0.25, ge=0.05, le=5.0, alias="JARVIS_LOCAL_QUEUE_TIMEOUT_S"
    )
    jarvis_local_health_interval_s: int = Field(
        default=30, ge=5, le=300, alias="JARVIS_LOCAL_HEALTH_INTERVAL_S"
    )
    jarvis_local_health_ttl_s: int = Field(
        default=90, ge=15, le=600, alias="JARVIS_LOCAL_HEALTH_TTL_S"
    )
    jarvis_local_canary_percent: int = Field(
        default=0, ge=0, le=100, alias="JARVIS_LOCAL_CANARY_PERCENT"
    )

    def normalized_async_database_url(self) -> str:
        """Convert standard postgresql:// URLs to postgresql+asyncpg:// when needed."""
        return to_asyncpg_url(self.database_url)

    def normalized_sync_database_url(self) -> str:
        """Return a libpq/psycopg-compatible synchronous Postgres DSN."""
        if self.database_url_sync:
            return to_sync_pg_url(self.database_url_sync)
        return to_sync_pg_url(self.database_url)

    def normalized_neon_async_url(self) -> str:
        """Return an asyncpg DSN for Neon DR, or an empty string when unset."""
        raw = self.neon_backup_url.strip()
        if not raw:
            return ""
        return to_asyncpg_url(raw)

    def normalized_neon_sync_url(self) -> str:
        """Return a sync DSN for Neon DR, or an empty string when unset."""
        raw = self.neon_backup_url.strip()
        if not raw:
            return ""
        return to_sync_pg_url(raw)


def to_asyncpg_url(url: str) -> str:
    """Ensure Postgres DSN uses asyncpg dialect and asyncpg-compatible TLS query params."""
    cleaned = url.strip()
    if cleaned.startswith("postgres://"):
        cleaned = "postgresql://" + cleaned[len("postgres://") :]
    if cleaned.startswith("postgresql://"):
        cleaned = "postgresql+asyncpg://" + cleaned[len("postgresql://") :]

    parsed = urlsplit(cleaned)
    if not parsed.query:
        return cleaned

    new_params: list[tuple[str, str]] = []
    for k, v in parse_qsl(parsed.query, keep_blank_values=True):
        if k == "sslmode":
            if v in ("require", "verify-ca", "verify-full"):
                new_params.append(("ssl", "require"))
            elif v == "disable":
                new_params.append(("ssl", "disable"))
        elif k in ("channel_binding", "schema"):
            continue
        else:
            new_params.append((k, v))

    return urlunsplit(
        (parsed.scheme, parsed.netloc, parsed.path, urlencode(new_params), parsed.fragment)
    )


def to_sync_pg_url(url: str) -> str:
    """Strip +asyncpg / +psycopg driver suffixes for pg_dump / psycopg."""
    cleaned = url.strip()
    if cleaned.startswith("postgres://"):
        cleaned = "postgresql://" + cleaned[len("postgres://") :]
    for prefix in ("postgresql+asyncpg://", "postgresql+psycopg://"):
        if cleaned.startswith(prefix):
            return "postgresql://" + cleaned[len(prefix) :]
    return cleaned


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached Settings singleton."""
    load_repo_dotenv()
    return Settings()
