"""
File: config.py
Description: Pydantic Settings configuration for Project JARVIS v11 FastAPI backend and ARQ worker.

Responsibilities:
    - Load and validate environment settings for local Postgres, Neon DR, Redis, B2, and Telegram.
    - Enforce safe defaults for the <= 1 GB Postgres storage budget (1,073,741,824 bytes).

Dependencies:
    - pydantic-settings

Author: Divyesh
Created: 2026-12-07
"""

from functools import lru_cache
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime settings for JARVIS v11 API and worker processes."""

    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Environment & Auth
    node_env: str = Field(default="development", alias="NODE_ENV")
    auth_secret: str = Field(default="", alias="AUTH_SECRET")
    cron_secret: str = Field(default="", alias="CRON_SECRET")
    job_runner_token: str = Field(default="", alias="JOB_RUNNER_TOKEN")

    # Databases (Primary Local PG17 + Neon Singapore Warm DR)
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

    # Telegram Alerting (DB ProviderSecret overrides env)
    telegram_bot_token: str = Field(default="", alias="TELEGRAM_BOT_TOKEN")
    my_telegram_chat_id: str = Field(default="", alias="MY_TELEGRAM_CHAT_ID")

    # Expanded v11 LLM Providers
    local_llm_url: str = Field(default="", alias="LOCAL_LLM_URL")

    # v12 Multi-Tenant SaaS & Billing (Stripe + Razorpay)
    saas_mode: bool = Field(default=False, alias="SAAS_MODE")
    stripe_secret_key: str = Field(default="", alias="STRIPE_SECRET_KEY")
    stripe_webhook_secret: str = Field(default="", alias="STRIPE_WEBHOOK_SECRET")
    stripe_price_pro: str = Field(default="", alias="STRIPE_PRICE_PRO")
    stripe_price_ultra: str = Field(default="", alias="STRIPE_PRICE_ULTRA")
    stripe_price_overflow: str = Field(default="", alias="STRIPE_PRICE_OVERFLOW")
    razorpay_key_id: str = Field(default="", alias="RAZORPAY_KEY_ID")
    razorpay_key_secret: str = Field(default="", alias="RAZORPAY_KEY_SECRET")
    razorpay_webhook_secret: str = Field(default="", alias="RAZORPAY_WEBHOOK_SECRET")

    # v13 Three-Plane Hostnames, Key Separation & Cloudflare Access
    public_host: str = Field(default="divyesh.mezudion.com", alias="PUBLIC_HOST")
    app_host: str = Field(default="jarvis.mezudion.com", alias="APP_HOST")
    hq_host: str = Field(default="hq.mezudion.com", alias="HQ_HOST")
    tenant_jwt_key: str = Field(default="", alias="TENANT_JWT_KEY")
    owner_jwt_key: str = Field(default="", alias="OWNER_JWT_KEY")
    tenant_hkdf_root: str = Field(default="", alias="TENANT_HKDF_ROOT")
    platform_kek: str = Field(default="", alias="PLATFORM_KEK")
    cf_access_team_domain: str = Field(default="", alias="CF_ACCESS_TEAM_DOMAIN")
    cf_access_aud: str = Field(default="", alias="CF_ACCESS_AUD")

    def normalized_async_database_url(self) -> str:
        """Convert standard postgresql:// URLs to postgresql+asyncpg:// when needed."""
        return to_asyncpg_url(self.database_url)

    def normalized_sync_database_url(self) -> str:
        """Return a libpq/psycopg-compatible synchronous Postgres DSN."""
        if self.database_url_sync:
            return to_sync_pg_url(self.database_url_sync)
        return to_sync_pg_url(self.database_url)

    def normalized_neon_async_url(self) -> str | None:
        """Return asyncpg URL for Neon DR if configured."""
        if not self.neon_backup_url.strip():
            return None
        return to_asyncpg_url(self.neon_backup_url.strip())

    def normalized_neon_sync_url(self) -> str | None:
        """Return libpq/psycopg URL for Neon DR if configured."""
        if not self.neon_backup_url.strip():
            return None
        return to_sync_pg_url(self.neon_backup_url.strip())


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
    return Settings()
