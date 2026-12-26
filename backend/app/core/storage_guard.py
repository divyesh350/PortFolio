"""
File: storage_guard.py
Description: Strict <= 1 GB PostgreSQL storage budget watchdog and automated retention pruner.

Responsibilities:
    - Measure live database size (`pg_database_size(current_database())`) and per-table footprint.
    - Enforce PRD §4.2 threshold tiers:
        * >= 70%: warning badge
        * >= 85%: trigger aggressive log rollup + Telegram alert
        * >= 95%: shed telemetry writes & engage Neon DR failover safety notice
    - Enforce zero binary blobs in Postgres (`ResumeDocument.fileBytes`, `JobApplication.proofScreenshotBase64`).
    - Prune stale superseded embeddings, expired proposals, old CronRunLog/TurnFailure/LlmUsageLog rows,
      and archive >90d chat digests into Obsidian `99-JARVIS/Archives/YYYY-MM.md`.
    - Provide CLI inspection & enforcement (`python -m app.core.storage_guard report|enforce`).

Dependencies:
    - sqlalchemy[asyncio]
    - httpx (for optional Telegram alert dispatch)

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Literal

import httpx
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redaction import redact_secrets

logger = logging.getLogger(__name__)

DEFAULT_HARD_CAP_BYTES = 1_073_741_824  # 1 GiB (1,024 MB)
WARNING_RATIO = 0.70
AGGRESSIVE_RATIO = 0.85
EMERGENCY_RATIO = 0.95

StorageLevel = Literal["ok", "warning", "critical", "emergency"]


@dataclass(frozen=True, slots=True)
class StorageThresholdEvaluation:
    """Deterministic evaluation of current Postgres disk usage against the 1 GB cap."""

    used_bytes: int
    hard_cap_bytes: int
    usage_percent: float
    level: StorageLevel
    should_warn: bool
    should_prune_aggressive: bool
    should_shed_telemetry: bool
    should_engage_failover: bool


@dataclass(slots=True)
class PruneReport:
    """Counts of rows cleaned/rolled up during a storage guard pass."""

    nulled_resume_bytes: int = 0
    nulled_job_proofs: int = 0
    purged_superseded_embeddings: int = 0
    purged_expired_proposals: int = 0
    pruned_cron_logs: int = 0
    pruned_turn_failures: int = 0
    rolled_up_usage_logs: int = 0
    archived_messages: int = 0
    skipped_tables: list[str] = field(default_factory=list)


GRAPH_WARN_RATIO = 0.75
GRAPH_STOP_RATIO = 0.85


def graph_runs_allowed(used_bytes: int, hard_cap_bytes: int = DEFAULT_HARD_CAP_BYTES) -> bool:
    """Stop optional new graph runs at 85 percent pending owner review."""
    safe_cap = max(1, hard_cap_bytes)
    return (max(0, used_bytes) / safe_cap) < GRAPH_STOP_RATIO


def graph_storage_warning(used_bytes: int, hard_cap_bytes: int = DEFAULT_HARD_CAP_BYTES) -> bool:
    safe_cap = max(1, hard_cap_bytes)
    return (max(0, used_bytes) / safe_cap) >= GRAPH_WARN_RATIO


def graph_storage_forecast(
    *,
    avg_checkpoint_bytes: int,
    writes_per_run: int,
    runs_per_day: int,
    used_bytes: int = 0,
    hard_cap_bytes: int = DEFAULT_HARD_CAP_BYTES,
) -> dict[str, int | float]:
    """Project checkpoint growth. Pending approvals are never pruned to free space."""
    bytes_per_run = max(0, avg_checkpoint_bytes) * max(0, writes_per_run)
    bytes_per_day = bytes_per_run * max(0, runs_per_day)
    remaining_to_warn = max(0, int(hard_cap_bytes * GRAPH_WARN_RATIO) - max(0, used_bytes))
    days_to_warn = (remaining_to_warn / bytes_per_day) if bytes_per_day else 0
    return {
        "bytesPerRun": bytes_per_run,
        "bytesPerDay": bytes_per_day,
        "daysToWarnAtEmpty": round(days_to_warn, 2),
        "warnAtBytes": int(hard_cap_bytes * GRAPH_WARN_RATIO),
        "stopAtBytes": int(hard_cap_bytes * GRAPH_STOP_RATIO),
    }


def evaluate_storage_status(
    used_bytes: int,
    hard_cap_bytes: int = DEFAULT_HARD_CAP_BYTES,
) -> StorageThresholdEvaluation:
    """Classify storage utilization into ok / warning / critical / emergency."""
    safe_cap = max(1, hard_cap_bytes)
    safe_used = max(0, used_bytes)
    ratio = safe_used / safe_cap
    percent = round(ratio * 100.0, 2)

    if ratio >= EMERGENCY_RATIO:
        level: StorageLevel = "emergency"
    elif ratio >= AGGRESSIVE_RATIO:
        level = "critical"
    elif ratio >= WARNING_RATIO:
        level = "warning"
    else:
        level = "ok"

    return StorageThresholdEvaluation(
        used_bytes=safe_used,
        hard_cap_bytes=safe_cap,
        usage_percent=percent,
        level=level,
        should_warn=ratio >= WARNING_RATIO,
        should_prune_aggressive=ratio >= AGGRESSIVE_RATIO,
        should_shed_telemetry=ratio >= EMERGENCY_RATIO,
        should_engage_failover=ratio >= EMERGENCY_RATIO,
    )


async def get_database_size_bytes(session: AsyncSession) -> int:
    """Query PostgreSQL for total current database size in bytes."""
    result = await session.execute(text("SELECT pg_database_size(current_database())"))
    size = result.scalar_one()
    return int(size or 0)


async def get_table_breakdown(session: AsyncSession, limit: int = 20) -> list[dict[str, object]]:
    """Return top tables by total relation size (data + indexes + TOAST)."""
    result = await session.execute(
        text(
            """
            SELECT
                relname AS table_name,
                pg_total_relation_size(relid) AS total_bytes,
                pg_relation_size(relid) AS data_bytes,
                pg_indexes_size(relid) AS index_bytes
            FROM pg_catalog.pg_statio_user_tables
            ORDER BY pg_total_relation_size(relid) DESC
            LIMIT :limit
            """
        ),
        {"limit": limit},
    )
    return [
        {
            "table": row.table_name,
            "total_bytes": int(row.total_bytes),
            "data_bytes": int(row.data_bytes),
            "index_bytes": int(row.index_bytes),
        }
        for row in result.fetchall()
    ]


async def _table_exists(session: AsyncSession, table_name: str) -> bool:
    result = await session.execute(
        text(
            """
            SELECT EXISTS (
                SELECT 1 FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = :table_name
            )
            """
        ),
        {"table_name": table_name},
    )
    return bool(result.scalar_one())


async def _column_exists(session: AsyncSession, table_name: str, column_name: str) -> bool:
    result = await session.execute(
        text(
            """
            SELECT EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = :table_name
                  AND column_name = :column_name
            )
            """
        ),
        {"table_name": table_name, "column_name": column_name},
    )
    return bool(result.scalar_one())


async def _archive_old_messages_to_obsidian(
    session: AsyncSession,
    cutoff: datetime,
    vault_path: str,
) -> int:
    """Distill >90d JarvisMessage rows into monthly Obsidian archive notes before pruning."""
    if not await _table_exists(session, "JarvisMessage"):
        return 0

    rows = (
        await session.execute(
            text(
                """
                SELECT id, role, content, "createdAt"
                FROM "JarvisMessage"
                WHERE "createdAt" < :cutoff
                ORDER BY "createdAt" ASC
                LIMIT 2000
                """
            ),
            {"cutoff": cutoff},
        )
    ).fetchall()

    if not rows:
        return 0

    by_month: dict[str, list[str]] = {}
    ids_to_delete: list[str] = []
    for row in rows:
        created = row.createdAt
        month_key = created.strftime("%Y-%m") if hasattr(created, "strftime") else "archive"
        ts = created.isoformat() if hasattr(created, "isoformat") else str(created)
        snippet = redact_secrets(str(row.content or "")).strip().replace("\n", " ")[:400]
        by_month.setdefault(month_key, []).append(f"- **[{ts}] {row.role}:** {snippet}")
        ids_to_delete.append(row.id)

    archive_dir = Path(vault_path) / "99-JARVIS" / "Archives"
    archive_dir.mkdir(parents=True, exist_ok=True)
    for month_key, lines in by_month.items():
        note_path = archive_dir / f"{month_key}.md"
        header = (
            f"---\ntitle: JARVIS Chat Archive {month_key}\ntags: [jarvis, archive]\n"
            f"is_public: false\n---\n\n# JARVIS Chat Archive — {month_key}\n\n"
        )
        prefix = "" if note_path.exists() else header
        with note_path.open("a", encoding="utf-8") as handle:
            if prefix:
                handle.write(prefix)
            handle.write("\n".join(lines) + "\n")

    await session.execute(
        text('DELETE FROM "JarvisMessage" WHERE id = ANY(:ids)'),
        {"ids": ids_to_delete},
    )
    return len(ids_to_delete)


async def run_retention_prune(
    session: AsyncSession,
    *,
    aggressive: bool = False,
    vault_path: str | None = None,
) -> PruneReport:
    """Enforce PRD §4.2 table-group retention & zero-binary policies."""
    report = PruneReport()
    now = datetime.now(UTC)
    resolved_vault = vault_path or get_settings().obsidian_vault_path

    # 1. Zero binaries in Postgres (only clear where B2 key is already recorded)
    if await _table_exists(session, "ResumeDocument") and await _column_exists(
        session, "ResumeDocument", "fileBytes"
    ):
        res = await session.execute(
            text(
                """
                UPDATE "ResumeDocument"
                SET "fileBytes" = NULL
                WHERE "fileBytes" IS NOT NULL AND "b2ObjectKey" IS NOT NULL
                """
            )
        )
        report.nulled_resume_bytes = res.rowcount or 0

    if await _table_exists(session, "JobApplication") and await _column_exists(
        session, "JobApplication", "proofScreenshotBase64"
    ):
        res = await session.execute(
            text(
                """
                UPDATE "JobApplication"
                SET "proofScreenshotBase64" = NULL
                WHERE "proofScreenshotBase64" IS NOT NULL AND "proofB2Key" IS NOT NULL
                """
            )
        )
        report.nulled_job_proofs = res.rowcount or 0

    # 2. Vector Brain: purge superseded (isActive = false) chunks older than 30d (7d if aggressive)
    embed_days = 7 if aggressive else 30
    if await _table_exists(session, "KnowledgeEmbedding"):
        res = await session.execute(
            text(
                """
                DELETE FROM "KnowledgeEmbedding"
                WHERE "isActive" = false AND "updatedAt" < :cutoff
                """
            ),
            {"cutoff": now - timedelta(days=embed_days)},
        )
        report.purged_superseded_embeddings = res.rowcount or 0

    # 3. Expired proposals > 14 days
    proposal_days = 3 if aggressive else 14
    if await _table_exists(session, "JarvisProposal"):
        res = await session.execute(
            text(
                """
                DELETE FROM "JarvisProposal"
                WHERE status <> 'pending' AND "expiresAt" < :cutoff
                """
            ),
            {"cutoff": now - timedelta(days=proposal_days)},
        )
        report.purged_expired_proposals = res.rowcount or 0

    # 4. CronRunLog > 30 days
    cron_days = 7 if aggressive else 30
    if await _table_exists(session, "CronRunLog"):
        res = await session.execute(
            text('DELETE FROM "CronRunLog" WHERE "ranAt" < :cutoff'),
            {"cutoff": now - timedelta(days=cron_days)},
        )
        report.pruned_cron_logs = res.rowcount or 0

    # 5. Resolved TurnFailure > 45 days
    failure_days = 14 if aggressive else 45
    if await _table_exists(session, "TurnFailure"):
        res = await session.execute(
            text(
                """
                DELETE FROM "TurnFailure"
                WHERE status <> 'open' AND "updatedAt" < :cutoff
                """
            ),
            {"cutoff": now - timedelta(days=failure_days)},
        )
        report.pruned_turn_failures = res.rowcount or 0

    # 6. LlmUsageLog > 14 days (roll up into LlmUsageDailySummary once v11 table exists)
    usage_days = 3 if aggressive else 14
    if await _table_exists(session, "LlmUsageLog"):
        usage_cutoff = now - timedelta(days=usage_days)
        if await _table_exists(session, "LlmUsageDailySummary"):
            await session.execute(
                text(
                    """
                    INSERT INTO "LlmUsageDailySummary"
                        (date_ist, provider, model, surface, request_count,
                         input_tokens, output_tokens, error_count, avg_latency_ms)
                    SELECT
                        TO_CHAR(("createdAt" AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS date_ist,
                        provider,
                        model,
                        surface,
                        COUNT(*)::int AS request_count,
                        COALESCE(SUM(COALESCE("inputTokens", "promptTokens")), 0)::int AS input_tokens,
                        COALESCE(SUM(COALESCE("outputTokens", "completionTokens")), 0)::int AS output_tokens,
                        COUNT(*) FILTER (WHERE "errorKind" IS NOT NULL OR "statusCode" >= 400)::int AS error_count,
                        COALESCE(AVG("latencyMs"), 0)::int AS avg_latency_ms
                    FROM "LlmUsageLog"
                    WHERE "createdAt" < :cutoff
                    GROUP BY 1, 2, 3, 4
                    ON CONFLICT (date_ist, provider, model, surface) DO UPDATE SET
                        request_count = "LlmUsageDailySummary".request_count + EXCLUDED.request_count,
                        input_tokens = "LlmUsageDailySummary".input_tokens + EXCLUDED.input_tokens,
                        output_tokens = "LlmUsageDailySummary".output_tokens + EXCLUDED.output_tokens,
                        error_count = "LlmUsageDailySummary".error_count + EXCLUDED.error_count
                    """
                ),
                {"cutoff": usage_cutoff},
            )
            res = await session.execute(
                text('DELETE FROM "LlmUsageLog" WHERE "createdAt" < :cutoff'),
                {"cutoff": usage_cutoff},
            )
            report.rolled_up_usage_logs = res.rowcount or 0
        else:
            report.skipped_tables.append("LlmUsageDailySummary(not_migrated_yet)")

    # 7. Archive > 90 day JarvisMessage rows to Obsidian before pruning
    msg_days = 30 if aggressive else 90
    report.archived_messages = await _archive_old_messages_to_obsidian(
        session,
        now - timedelta(days=msg_days),
        resolved_vault,
    )

    await session.commit()
    return report


async def send_telegram_alert(message: str) -> bool:
    """Send urgent operational alert to Telegram when vault or env credentials exist."""
    from app.db.session import get_db_manager
    from app.services.secrets import resolve_secret

    settings = get_settings()
    token = ""
    chat_id = ""
    try:
        maker = get_db_manager().get_active_session_maker()
        async with maker() as session:
            token = (await resolve_secret(session, "telegram_bot") or "").strip()
            chat_id = (await resolve_secret(session, "telegram_chat") or "").strip()
    except (SQLAlchemyError, OSError, RuntimeError, AttributeError) as exc:
        logger.warning("Telegram vault lookup skipped: %s", type(exc).__name__)
    token = token or settings.telegram_bot_token.strip()
    chat_id = chat_id or settings.telegram_chat_id.strip() or settings.my_telegram_chat_id.strip()
    if not token or not chat_id:
        logger.warning("Telegram alert skipped (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID unset).")
        return False

    safe_text = redact_secrets(message)[:3800]
    url = f"https://api.telegram.org/bot{token}/sendMessage"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(url, json={"chat_id": chat_id, "text": safe_text})
            return resp.is_success
    except httpx.HTTPError as exc:
        logger.warning("Failed to dispatch Telegram storage alert: %s", exc)
        return False


async def check_and_enforce_storage_budget(
    *,
    enforce: bool = True,
) -> dict[str, object]:
    """Run full 1 GB storage check, optional pruning, and Neon failover safety escalation."""
    from app.db.session import get_db_manager

    settings = get_settings()
    db_mgr = get_db_manager()
    local_maker = db_mgr.get_local_session_maker()

    async with local_maker() as session:
        used_bytes = await get_database_size_bytes(session)
        evaluation = evaluate_storage_status(used_bytes, settings.db_hard_cap_bytes)
        tables = await get_table_breakdown(session, limit=15)
        prune_report: PruneReport | None = None

        if enforce and evaluation.should_prune_aggressive:
            prune_report = await run_retention_prune(
                session,
                aggressive=True,
                vault_path=settings.obsidian_vault_path,
            )
            used_bytes = await get_database_size_bytes(session)
            evaluation = evaluate_storage_status(used_bytes, settings.db_hard_cap_bytes)

        if evaluation.should_engage_failover:
            db_mgr.engage_failover(
                f"Local Postgres reached {evaluation.usage_percent}% of 1 GB budget"
            )
            await send_telegram_alert(
                f"🚨 JARVIS Storage Emergency ({evaluation.usage_percent}% of 1 GB cap). "
                "Telemetry writes shed; Neon failover engaged."
            )
        elif evaluation.should_prune_aggressive:
            await send_telegram_alert(
                f"⚠️ JARVIS Storage Critical ({evaluation.usage_percent}% of 1 GB cap). "
                "Aggressive retention rollup executed."
            )

    return {
        "evaluation": asdict(evaluation),
        "prune_report": asdict(prune_report) if prune_report else None,
        "top_tables": tables,
        "failover_mode": db_mgr.failover_mode,
    }


def _cli() -> None:
    parser = argparse.ArgumentParser(description="JARVIS v11 <= 1 GB Postgres Storage Guard")
    parser.add_argument("action", choices=["report", "enforce"], help="Inspect or prune")
    args = parser.parse_args()
    result = asyncio.run(check_and_enforce_storage_budget(enforce=(args.action == "enforce")))
    print(json.dumps(result, indent=2, default=str))


if __name__ == "__main__":
    _cli()
