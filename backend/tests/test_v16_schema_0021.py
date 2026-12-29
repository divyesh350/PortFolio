"""
File: test_v16_schema_0021.py
Description: Static parity tests and live PostgreSQL rehearsal coverage for
             migration `0021_v16_w1_isolation_tasks` and its ORM/Prisma models.

Responsibilities:
    - Verify single linear Alembic head at `0021_v16_w1_isolation_tasks` (<= 32 chars).
    - Verify SQLAlchemy, Alembic SQL, and Prisma schema parity for Wave 1 tables/columns.
    - Enforce prompt-free invariant on `LlmUsageEvent`.
    - When `JARVIS_TEST_POSTGRES_URL` is set, verify partial unique isolation,
      ambiguous-owner quarantine, CHECK constraints, and upgrade/downgrade/re-upgrade.

Dependencies:
    - pytest
    - sqlalchemy

Author: Divyesh
Created: 2026-12-21
"""

from __future__ import annotations

import importlib.util
import os
import re
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import create_async_engine

from app.db import models

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = REPO_ROOT / "backend"
MIGRATION_PATH = (
    BACKEND_DIR / "alembic" / "versions" / "0021_v16_wave1_isolation_approvals_listening_tasks.py"
)
PRISMA_SCHEMA_PATH = REPO_ROOT / "prisma" / "schema.prisma"
PRISMA_MIGRATION_PATH = (
    REPO_ROOT
    / "prisma"
    / "migrations"
    / "20261221120000_v16_wave1_isolation_approvals_listening_tasks"
    / "migration.sql"
)


def _load_0021_module():
    spec = importlib.util.spec_from_file_location("mig_0021", MIGRATION_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_alembic_single_linear_head_and_revision_length() -> None:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    script = ScriptDirectory.from_config(cfg)
    heads = script.get_heads()
    assert heads == ["0033_mcp_plugin_catalog"]
    assert len(heads[0]) <= 32
    rev = script.get_revision(heads[0])
    assert rev is not None
    assert rev.down_revision == "0032_task_recall_checkpoints"
    assert script.get_revision(rev.down_revision).down_revision == "0031_conversation_summary"


def test_models_export_all_v16_wave1_tables() -> None:
    required = {
        "Tenant",
        "TelegramLink",
        "TelegramLinkCode",
        "TelegramUpdateReceipt",
        "LlmUsageDailySummary",
        "LlmUsageEvent",
        "ActionOperation",
        "DurableTaskRun",
        "DurableTaskStep",
    }
    assert required.issubset(set(models.__all__))
    for name in required:
        cls = getattr(models, name)
        assert cls.__tablename__ == name


def test_llm_usage_event_is_strictly_prompt_free() -> None:
    col_names = {col.name for col in models.LlmUsageEvent.__table__.columns}
    forbidden_substrings = ("prompttext", "message", "completiontext", "content", "body", "raw")
    for col in col_names:
        low = col.lower()
        assert not any(tok in low for tok in forbidden_substrings), f"Unexpected column {col}"
    assert "prompt" not in {c.lower() for c in col_names}
    assert "completion" not in {c.lower() for c in col_names}
    assert {
        "tenantId",
        "ownerId",
        "taskRunId",
        "provider",
        "model",
        "promptTokensEst",
        "promptTokensActual",
        "completionTokensActual",
        "droppedHistoryCount",
        "droppedToolCount",
        "latencyMs",
        "rateLimitReason",
        "costUsdEstimate",
    }.issubset(col_names)


def test_prisma_and_alembic_0021_parity() -> None:
    prisma_text = PRISMA_SCHEMA_PATH.read_text()
    for model_name in (
        "Tenant",
        "TelegramLink",
        "TelegramLinkCode",
        "TelegramUpdateReceipt",
        "LlmUsageDailySummary",
        "LlmUsageEvent",
        "ActionOperation",
        "DurableTaskRun",
        "DurableTaskStep",
    ):
        assert f"model {model_name} {{" in prisma_text, f"Missing Prisma model {model_name}"

    mig = _load_0021_module()
    prisma_sql = PRISMA_MIGRATION_PATH.read_text()

    def _normalize(sql: str) -> str:
        lines = [ln for ln in sql.splitlines() if not ln.strip().startswith("--")]
        return re.sub(r"\s+", " ", " ".join(lines)).strip()

    assert _normalize(mig.UPGRADE_SQL) == _normalize(prisma_sql)
    assert "lock_timeout" in mig.UPGRADE_SQL
    assert "lock_timeout" in mig.DOWNGRADE_SQL
    assert "ambiguous_legacy_owner" in mig.UPGRADE_SQL
    mig_source = MIGRATION_PATH.read_text()
    for tbl in ("ActionOperation", "DurableTaskRun", "DurableTaskStep", "LlmUsageEvent"):
        assert f'ALTER TABLE "{tbl}" FORCE ROW LEVEL SECURITY' in mig_source
    assert "ARRAY['ActionOperation', 'DurableTaskRun', 'LlmUsageEvent']" in mig.UPGRADE_SQL
    assert 'ALTER TABLE "DurableTaskStep" FORCE ROW LEVEL SECURITY;' in mig.UPGRADE_SQL

    # Ensure Prisma schema maps every SQLAlchemy column on the new tables.
    for cls in (
        models.ActionOperation,
        models.DurableTaskRun,
        models.DurableTaskStep,
        models.TelegramUpdateReceipt,
        models.LlmUsageEvent,
    ):
        block_match = re.search(rf"model {cls.__name__} \{{(.*?)\n\}}", prisma_text, re.S)
        assert block_match is not None, f"Missing Prisma block for {cls.__name__}"
        block = block_match.group(1)
        for col in cls.__table__.columns:
            assert re.search(rf"\b{re.escape(col.key)}\b", block), (
                f"Prisma {cls.__name__} missing column {col.key}"
            )


def _create_pre_0021_legacy_tables_sql() -> str:
    """Minimal pre-0021 PostgreSQL fixture matching 0001..0020 columns & global uniques."""
    return """
    CREATE TABLE "AdminUser" ("id" TEXT PRIMARY KEY);
    CREATE TABLE "JarvisChatSession" (
      "id" TEXT PRIMARY KEY,
      "ownerId" TEXT NOT NULL DEFAULT 'default',
      "tenantId" TEXT NOT NULL DEFAULT 'default'
    );
    CREATE TABLE "JarvisProposal" (
      "id" TEXT PRIMARY KEY,
      "ownerId" TEXT NOT NULL DEFAULT 'default',
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "source" TEXT NOT NULL,
      "kind" TEXT NOT NULL,
      "summary" TEXT NOT NULL,
      "payload" JSONB NOT NULL,
      "payloadHash" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'pending',
      "expiresAt" TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE "GoogleOAuthCredential" (
      "id" TEXT PRIMARY KEY,
      "email" TEXT NOT NULL UNIQUE,
      "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
      "encryptedAccessToken" TEXT NOT NULL,
      "accessIv" TEXT NOT NULL,
      "accessTag" TEXT NOT NULL
    );
    CREATE TABLE "GmailTriageItem" (
      "id" TEXT PRIMARY KEY,
      "gmailMessageId" TEXT NOT NULL UNIQUE,
      "sender" TEXT NOT NULL,
      "subject" TEXT NOT NULL,
      "receivedAt" TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE "CandidateApplyProfile" (
      "id" TEXT PRIMARY KEY DEFAULT 'singleton',
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "fullName" TEXT NOT NULL DEFAULT ''
    );
    CREATE UNIQUE INDEX "CandidateApplyProfile_tenantId_key"
      ON "CandidateApplyProfile" ("tenantId");
    CREATE TABLE "JobApplication" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "company" TEXT NOT NULL,
      "role" TEXT NOT NULL,
      "dedupeHash" TEXT NOT NULL UNIQUE,
      "status" TEXT NOT NULL DEFAULT 'discovered',
      "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE "BrowserSession" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "provider" TEXT NOT NULL,
      "site" TEXT NOT NULL,
      "status" TEXT NOT NULL,
      "startedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE "BrowserSiteConfig" (
      "site" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default'
    );
    CREATE UNIQUE INDEX "BrowserSiteConfig_tenantId_site_key"
      ON "BrowserSiteConfig" ("tenantId", "site");
    CREATE TABLE "BrowserProviderConfig" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "provider" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX "BrowserProviderConfig_tenantId_provider_key"
      ON "BrowserProviderConfig" ("tenantId", "provider");
    CREATE TABLE "SiteConnection" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "site" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX "SiteConnection_tenantId_site_key"
      ON "SiteConnection" ("tenantId", "site");
    CREATE TABLE "SessionVaultEntry" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "site" TEXT NOT NULL,
      "revokedAt" TIMESTAMPTZ,
      "expiresAt" TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE "JarvisTask" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "title" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'pending',
      "priority" TEXT NOT NULL DEFAULT 'medium',
      "google_task_id" TEXT UNIQUE
    );
    CREATE TABLE "LifeArea" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "slug" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX "LifeArea_tenantId_slug_key" ON "LifeArea" ("tenantId", "slug");
    CREATE TABLE "LifeGoal" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "status" TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE "WorkspaceProject" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "status" TEXT NOT NULL DEFAULT 'active'
    );
    CREATE TABLE "HabitDefinition" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "name" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX "HabitDefinition_tenantId_name_key"
      ON "HabitDefinition" ("tenantId", "name");
    CREATE TABLE "HabitLog" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "habitName" TEXT NOT NULL,
      "logDate" DATE NOT NULL
    );
    CREATE UNIQUE INDEX "HabitLog_tenantId_habitName_logDate_key"
      ON "HabitLog" ("tenantId", "habitName", "logDate");
    CREATE TABLE "ScheduleWindow" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "name" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX "ScheduleWindow_tenantId_name_key"
      ON "ScheduleWindow" ("tenantId", "name");
    CREATE TABLE "FinanceBudget" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "category" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX "FinanceBudget_tenantId_category_key"
      ON "FinanceBudget" ("tenantId", "category");
    CREATE TABLE "RecurringCommitment" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "dayOfMonth" INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE "FinanceEntry" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "type" TEXT NOT NULL DEFAULT 'expense',
      "date" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE "Reminder" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "dueAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "isCompleted" BOOLEAN NOT NULL DEFAULT false
    );
    CREATE TABLE "JarvisNotification" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "dedupeKey" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX "JarvisNotification_tenantId_dedupeKey_key"
      ON "JarvisNotification" ("tenantId", "dedupeKey");
    CREATE TABLE "JarvisSettings" (
      "id" TEXT PRIMARY KEY DEFAULT 'singleton',
      "tenantId" TEXT NOT NULL DEFAULT 'default'
    );
    CREATE UNIQUE INDEX "JarvisSettings_tenantId_key" ON "JarvisSettings" ("tenantId");
    CREATE TABLE "JarvisSkill" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "slug" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX "JarvisSkill_tenantId_slug_key" ON "JarvisSkill" ("tenantId", "slug");
    CREATE TABLE "ObsidianNoteIndex" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "relative_path" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX "ObsidianNoteIndex_tenantId_relative_path_key"
      ON "ObsidianNoteIndex" ("tenantId", "relative_path");
    CREATE TABLE "ProviderSecret" (
      "id" TEXT PRIMARY KEY,
      "keyName" TEXT NOT NULL UNIQUE
    );
    CREATE TABLE "PersonaConfig" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "version" INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX "PersonaConfig_tenantId_version_key"
      ON "PersonaConfig" ("tenantId", "version");
    CREATE TABLE "TelegramLink" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL UNIQUE,
      "chatId" TEXT NOT NULL UNIQUE,
      "telegramUserId" TEXT NOT NULL,
      "username" TEXT NOT NULL DEFAULT '',
      "status" TEXT NOT NULL DEFAULT 'active',
      "muted" BOOLEAN NOT NULL DEFAULT FALSE,
      "linkedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE "TelegramLinkCode" (
      "id" TEXT PRIMARY KEY,
      "codeHash" TEXT NOT NULL UNIQUE,
      "tenantId" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "sessionId" TEXT NOT NULL,
      "expiresAt" TIMESTAMPTZ NOT NULL,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE "LlmUsageDailySummary" (
      "id" TEXT PRIMARY KEY,
      "tenantId" TEXT NOT NULL DEFAULT 'default',
      "date_ist" TEXT NOT NULL,
      "provider" TEXT NOT NULL,
      "model" TEXT NOT NULL,
      "surface" TEXT NOT NULL
    );
    CREATE UNIQUE INDEX "LlmUsageDailySummary_tenant_date_provider_model_surface_key"
      ON "LlmUsageDailySummary" ("tenantId", "date_ist", "provider", "model", "surface");
    """


async def _exec_script(conn, sql: str) -> None:
    """Execute a multi-statement PostgreSQL script via asyncpg simple query protocol."""
    raw = await conn.get_raw_connection()
    await raw.driver_connection.execute(sql)


@pytest.mark.asyncio
async def test_0021_postgres_quarantine_isolation_and_roundtrip() -> None:
    url = os.environ.get("JARVIS_TEST_POSTGRES_URL")
    if not url:
        pytest.skip("Set JARVIS_TEST_POSTGRES_URL to a disposable PostgreSQL instance")

    mig = _load_0021_module()
    schema = f"v16_0021_{uuid4().hex[:10]}"
    admin_engine = create_async_engine(url)
    async with admin_engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    await admin_engine.dispose()

    engine = create_async_engine(url, connect_args={"server_settings": {"search_path": schema}})
    try:
        # 1. Ambiguous multi-owner legacy data MUST be quarantined, never guessed as 'default'.
        async with engine.begin() as conn:
            # Ensure pg_constraint lookup targets our schema only by replacing public filter in test
            upgrade_sql = mig.UPGRADE_SQL.replace(
                "n.nspname = 'public'", f"n.nspname = '{schema}'"
            ).replace("table_schema = 'public'", f"table_schema = '{schema}'")
            await _exec_script(conn, _create_pre_0021_legacy_tables_sql())
            await _exec_script(
                conn,
                """
                INSERT INTO "JarvisChatSession" ("id", "tenantId", "ownerId") VALUES
                  ('s1', 'default', 'owner-a'),
                  ('s2', 'default', 'owner-b');
                INSERT INTO "GoogleOAuthCredential"
                  ("id", "email", "encryptedAccessToken", "accessIv", "accessTag") VALUES
                  ('g1', 'a@example.com', 'enc', 'iv', 'tag'),
                  ('g2', 'b@example.com', 'enc', 'iv', 'tag');
                INSERT INTO "GmailTriageItem"
                  ("id", "gmailMessageId", "sender", "subject", "receivedAt") VALUES
                  ('m1', 'msg-1', 'x@example.com', 'Hi', NOW());
                INSERT INTO "JobApplication" ("id", "company", "role", "dedupeHash") VALUES
                  ('j1', 'Acme', 'Dev', 'hash-1');
                INSERT INTO "BrowserSiteConfig" ("site") VALUES ('linkedin');
                INSERT INTO "ProviderSecret" ("id", "keyName") VALUES ('ps1', 'OPENAI_API_KEY');
                """,
            )
            await _exec_script(conn, upgrade_sql)

        async with engine.connect() as conn:
            creds = (
                await conn.execute(
                    text(
                        'SELECT "id", "ownerId", "quarantineReason", "accountStatus" '
                        'FROM "GoogleOAuthCredential" ORDER BY "id"'
                    )
                )
            ).all()
            assert [tuple(r) for r in creds] == [
                ("g1", None, "ambiguous_legacy_owner", "quarantined"),
                ("g2", None, "ambiguous_legacy_owner", "quarantined"),
            ]
            msg = (
                await conn.execute(
                    text(
                        'SELECT "ownerId", "googleCredentialId", "quarantineReason" '
                        'FROM "GmailTriageItem" WHERE "id" = \'m1\''
                    )
                )
            ).one()
            assert tuple(msg) == (None, None, "ambiguous_legacy_owner")
            job = (
                await conn.execute(
                    text(
                        'SELECT "ownerId", "quarantineReason" '
                        'FROM "JobApplication" WHERE "id" = \'j1\''
                    )
                )
            ).one()
            assert tuple(job) == (None, "ambiguous_legacy_owner")

        # 2. Scoped partial uniques allow two owners to coexist on the same keys while blocking duplicates.
        async with engine.begin() as conn:
            await _exec_script(
                conn,
                """
                INSERT INTO "JobApplication" ("id", "tenantId", "ownerId", "company", "role", "dedupeHash") VALUES
                  ('ja', 'default', 'owner-a', 'Acme', 'Backend', 'same-hash'),
                  ('jb', 'default', 'owner-b', 'Acme', 'Backend', 'same-hash');
                INSERT INTO "GoogleOAuthCredential"
                  ("id", "tenantId", "ownerId", "providerAccountId", "email",
                   "encryptedAccessToken", "accessIv", "accessTag") VALUES
                  ('ga', 'default', 'owner-a', 'sub-1', 'shared@example.com', 'enc', 'iv', 'tag'),
                  ('gb', 'default', 'owner-b', 'sub-1', 'shared@example.com', 'enc', 'iv', 'tag');
                INSERT INTO "BrowserSiteConfig" ("id", "tenantId", "ownerId", "site") VALUES
                  ('bsa', 'default', 'owner-a', 'greenhouse'),
                  ('bsb', 'default', 'owner-b', 'greenhouse');
                INSERT INTO "CandidateApplyProfile" ("id", "tenantId", "ownerId", "fullName") VALUES
                  ('cpa', 'default', 'owner-a', 'Alice'),
                  ('cpb', 'default', 'owner-b', 'Bob');
                INSERT INTO "JarvisSettings" ("id", "tenantId", "ownerId") VALUES
                  ('jsa', 'default', 'owner-a'),
                  ('jsb', 'default', 'owner-b');
                INSERT INTO "ProviderSecret" ("id", "tenantId", "ownerId", "isGlobalFallback", "keyName") VALUES
                  ('psa', 'default', 'owner-a', false, 'GROQ_API_KEY'),
                  ('psb', 'default', 'owner-b', false, 'GROQ_API_KEY'),
                  ('psg', NULL, NULL, true, 'GROQ_API_KEY');
                INSERT INTO "TelegramLink"
                  ("id", "tenantId", "ownerId", "botId", "chatId", "telegramUserId", "revokedAt") VALUES
                  ('tla-old', 'default', 'owner-a', 'bot-1', '100', '100', NOW()),
                  ('tla-new', 'default', 'owner-a', 'bot-1', '100', '100', NULL),
                  ('tlb', 'default', 'owner-b', 'bot-1', '200', '200', NULL);
                INSERT INTO "ActionOperation"
                  ("id", "tenantId", "ownerId", "operationKey", "actorId", "channel",
                   "kind", "destinationKey", "payloadHash", "status") VALUES
                  ('op1', 'default', 'owner-a', 'k1', 'owner-a', 'gmail', 'send', 'a@x', 'h1', 'dispatching');
                INSERT INTO "DurableTaskRun"
                  ("id", "tenantId", "ownerId", "kind", "title", "status", "fenceToken") VALUES
                  ('r1', 'default', 'owner-a', 'research', 'Dental clinics', 'running', 1);
                INSERT INTO "DurableTaskStep"
                  ("id", "runId", "stepKey", "kind", "status") VALUES
                  ('st1', 'r1', 'verify', 'http', 'running');
                INSERT INTO "TelegramUpdateReceipt"
                  ("id", "botId", "updateId", "chatId", "tenantId", "ownerId") VALUES
                  ('tu1', 'bot-1', 42, '100', 'default', 'owner-a');
                INSERT INTO "LlmUsageEvent"
                  ("id", "tenantId", "ownerId", "taskRunId", "provider", "model", "promptTokensEst") VALUES
                  ('u1', 'default', 'owner-a', 'r1', 'groq', 'llama-test', 120);
                """,
            )

        # Duplicate within same owner MUST fail.
        for label, bad_sql in (
            (
                "dup_job_same_owner",
                """INSERT INTO "JobApplication" ("id", "tenantId", "ownerId", "company", "role", "dedupeHash")
                   VALUES ('jc', 'default', 'owner-a', 'Acme', 'Backend', 'same-hash')""",
            ),
            (
                "dup_global_fallback",
                """INSERT INTO "ProviderSecret" ("id", "tenantId", "ownerId", "isGlobalFallback", "keyName")
                   VALUES ('psg2', NULL, NULL, true, 'GROQ_API_KEY')""",
            ),
            (
                "dup_action_op",
                """INSERT INTO "ActionOperation"
                   ("id", "tenantId", "ownerId", "operationKey", "actorId", "channel",
                    "kind", "destinationKey", "payloadHash", "status")
                   VALUES ('op2', 'default', 'owner-a', 'k1', 'owner-a', 'gmail', 'send', 'a@x', 'h1', 'reserved')""",
            ),
            (
                "bad_action_status",
                """INSERT INTO "ActionOperation"
                   ("id", "tenantId", "ownerId", "operationKey", "actorId", "channel",
                    "kind", "destinationKey", "payloadHash", "status")
                   VALUES ('op3', 'default', 'owner-a', 'k2', 'owner-a', 'gmail', 'send', 'a@x', 'h1', 'executing')""",
            ),
            (
                "dup_tg_receipt",
                """INSERT INTO "TelegramUpdateReceipt" ("id", "botId", "updateId")
                   VALUES ('tu2', 'bot-1', 42)""",
            ),
            (
                "dup_tg_active_owner",
                """INSERT INTO "TelegramLink"
                   ("id", "tenantId", "ownerId", "botId", "chatId", "telegramUserId")
                   VALUES ('tla-dup', 'default', 'owner-a', 'bot-1', '101', '101')""",
            ),
        ):
            with pytest.raises(IntegrityError, match=r"."):
                async with engine.begin() as conn:
                    await conn.execute(text(bad_sql))
            assert label

        # Clean up multi-owner duplicates before testing downgrade -> re-upgrade.
        async with engine.begin() as conn:
            await _exec_script(
                conn,
                """
                DELETE FROM "GoogleOAuthCredential" WHERE "id" IN ('ga', 'gb');
                DELETE FROM "JobApplication" WHERE "id" IN ('ja', 'jb');
                DELETE FROM "BrowserSiteConfig" WHERE "id" IN ('bsa', 'bsb');
                DELETE FROM "CandidateApplyProfile" WHERE "id" IN ('cpa', 'cpb');
                DELETE FROM "JarvisSettings" WHERE "id" IN ('jsa', 'jsb');
                DELETE FROM "ProviderSecret" WHERE "id" IN ('psa', 'psb', 'psg');
                DELETE FROM "TelegramLink" WHERE "id" IN ('tla-old', 'tla-new', 'tlb');
                """,
            )
            await _exec_script(conn, mig.DOWNGRADE_SQL)
            await _exec_script(conn, upgrade_sql)

        # Smoke-check timestamp type compatibility on fresh ActionOperation insert after re-upgrade.
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    """
                    INSERT INTO "ActionOperation"
                      ("id", "tenantId", "ownerId", "operationKey", "actorId", "channel",
                       "kind", "destinationKey", "payloadHash", "status", "expiresAt")
                    VALUES ('op-post', 'default', 'owner-a', 'post-k', 'owner-a', 'calendar',
                            'patch', 'evt-1', 'h', 'reserved', :exp)
                    """
                ),
                {"exp": datetime.now(UTC)},
            )
    finally:
        await engine.dispose()
        cleanup_engine = create_async_engine(url)
        async with cleanup_engine.begin() as conn:
            await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        await cleanup_engine.dispose()


@pytest.mark.asyncio
async def test_0021_postgres_single_owner_proven_backfill() -> None:
    url = os.environ.get("JARVIS_TEST_POSTGRES_URL")
    if not url:
        pytest.skip("Set JARVIS_TEST_POSTGRES_URL to a disposable PostgreSQL instance")

    mig = _load_0021_module()
    schema = f"v16_0021_single_{uuid4().hex[:8]}"
    admin_engine = create_async_engine(url)
    async with admin_engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    await admin_engine.dispose()

    engine = create_async_engine(url, connect_args={"server_settings": {"search_path": schema}})
    try:
        upgrade_sql = mig.UPGRADE_SQL.replace(
            "n.nspname = 'public'", f"n.nspname = '{schema}'"
        ).replace("table_schema = 'public'", f"table_schema = '{schema}'")
        async with engine.begin() as conn:
            await _exec_script(conn, _create_pre_0021_legacy_tables_sql())
            await _exec_script(
                conn,
                """
                INSERT INTO "AdminUser" ("id") VALUES ('only-admin');
                INSERT INTO "JarvisChatSession" ("id", "tenantId", "ownerId")
                  VALUES ('s1', 'default', 'default');
                INSERT INTO "GoogleOAuthCredential"
                  ("id", "email", "encryptedAccessToken", "accessIv", "accessTag")
                  VALUES ('g1', 'solo@example.com', 'enc', 'iv', 'tag');
                INSERT INTO "GmailTriageItem"
                  ("id", "gmailMessageId", "sender", "subject", "receivedAt")
                  VALUES ('m1', 'msg-1', 'x@example.com', 'Hi', NOW());
                INSERT INTO "CandidateApplyProfile" ("id", "fullName")
                  VALUES ('singleton', 'Solo User');
                INSERT INTO "JarvisSettings" ("id") VALUES ('singleton');
                INSERT INTO "JobApplication" ("id", "company", "role", "dedupeHash")
                  VALUES ('j1', 'Acme', 'Dev', 'hash-1');
                INSERT INTO "BrowserSiteConfig" ("site") VALUES ('ashby');
                INSERT INTO "ProviderSecret" ("id", "keyName") VALUES ('ps1', 'GROQ_API_KEY');
                INSERT INTO "TelegramLink" ("id", "tenantId", "chatId", "telegramUserId")
                  VALUES ('tl1', 'default', '999', '999');
                """,
            )
            await _exec_script(conn, upgrade_sql)

        async with engine.connect() as conn:
            cred = (
                await conn.execute(
                    text(
                        'SELECT "tenantId", "ownerId", "quarantineReason", "accountStatus" '
                        'FROM "GoogleOAuthCredential" WHERE "id" = \'g1\''
                    )
                )
            ).one()
            assert tuple(cred) == ("default", "default", None, "active")

            msg = (
                await conn.execute(
                    text(
                        'SELECT "tenantId", "ownerId", "googleCredentialId", "quarantineReason" '
                        'FROM "GmailTriageItem" WHERE "id" = \'m1\''
                    )
                )
            ).one()
            assert tuple(msg) == ("default", "default", "g1", None)

            for tbl, pk_col, pk_val in (
                ("CandidateApplyProfile", "id", "singleton"),
                ("JarvisSettings", "id", "singleton"),
                ("JobApplication", "id", "j1"),
                ("BrowserSiteConfig", "site", "ashby"),
                ("ProviderSecret", "id", "ps1"),
                ("TelegramLink", "id", "tl1"),
            ):
                row = (
                    await conn.execute(
                        text(
                            f'SELECT "tenantId", "ownerId", "quarantineReason" '
                            f'FROM "{tbl}" WHERE "{pk_col}" = :pk'
                        ),
                        {"pk": pk_val},
                    )
                ).one()
                assert tuple(row) == ("default", "default", None), f"Unexpected row for {tbl}"
    finally:
        await engine.dispose()
        cleanup_engine = create_async_engine(url)
        async with cleanup_engine.begin() as conn:
            await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
        await cleanup_engine.dispose()
