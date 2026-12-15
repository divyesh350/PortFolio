"""
File: neon_sync.py
Description: Automated Backblaze B2 nightly pg_dump backups, Neon Singapore warm-mirror sync,
             and one-time Neon -> Local PostgreSQL 17 data import for JARVIS v11.

Responsibilities:
    - Compress custom-format pg_dump snapshots with zstd and upload to private B2 (`db-backups/`).
    - Enforce B2 backup retention (keep last 14 daily + 4 weekly snapshots).
    - Sync core operational tables (excluding bulky logs/vectors) to Neon Singapore DR.
    - Never write binary fields (`fileBytes`, `proofScreenshotBase64`) during sync.
    - Provide CLI commands: `import-neon`, `backup-b2`, `sync-neon`.

Dependencies:
    - boto3
    - psycopg
    - zstandard

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import argparse
import json
import logging
import subprocess
import tempfile
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import boto3
import psycopg
import zstandard as zstd
from botocore.config import Config as BotoConfig
from cryptography.exceptions import InvalidTag

from app.core.config import Settings, get_settings
from app.core.redaction import redact_secrets
from app.core.security import decrypt_secret

logger = logging.getLogger(__name__)

# Ordered parent-before-child so FK constraints stay satisfied during copy/upsert.
CORE_SYNC_TABLES: tuple[str, ...] = (
    "AdminUser",
    "Project",
    "Experience",
    "SkillGroup",
    "SkillMarqueeRow",
    "PersonaConfig",
    "PersonaRule",
    "ProviderSecret",
    "JarvisSettings",
    "LifeArea",
    "LifeGoal",
    "WorkspaceProject",
    "JarvisTask",
    "TaskSubtask",
    "HabitDefinition",
    "HabitLog",
    "FinanceBudget",
    "RecurringCommitment",
    "FinanceEntry",
    "ScheduleWindow",
    "Reminder",
    "ResumeDocument",
    "JobApplication",
    "CandidateApplyProfile",
)

# Bulky transient tables excluded from Neon 0.5 GB warm mirror (covered by B2 pg_dump).
EXCLUDED_FROM_NEON_MIRROR: frozenset[str] = frozenset(
    {
        "KnowledgeEmbedding",
        "JarvisMessage",
        "JarvisProposal",
        "LlmUsageLog",
        "CronRunLog",
        "TurnFailure",
        "AgentFeedback",
        "TrainingArtifact",
        "BrowserSession",
        "JarvisNotification",
        "BriefingDispatch",
    }
)

# Columns that must remain NULL during Neon sync to avoid bloating Neon/Postgres.
NULLED_BINARY_COLUMNS: dict[str, frozenset[str]] = {
    "ResumeDocument": frozenset({"fileBytes"}),
    "JobApplication": frozenset({"proofScreenshotBase64"}),
}

B2_DAILY_RETENTION = 14
B2_WEEKLY_RETENTION = 4
B2_BACKUP_PREFIX = "db-backups/"


@dataclass(frozen=True, slots=True)
class B2Credentials:
    """Resolved Backblaze B2 S3 credentials."""

    endpoint: str
    region: str
    bucket: str
    key_id: str
    app_key: str


def build_b2_backup_key(when: datetime | None = None) -> str:
    """Return deterministic B2 object key `db-backups/jarvis-YYYY-MM-DD.dump.zst`."""
    ist = timezone(timedelta(hours=5, minutes=30))
    now_ist = (when or datetime.now(UTC)).astimezone(ist)
    return f"{B2_BACKUP_PREFIX}jarvis-{now_ist.strftime('%Y-%m-%d')}.dump.zst"


def select_backup_keys_to_delete(
    keys: list[str],
    *,
    keep_daily: int = B2_DAILY_RETENTION,
    keep_weekly: int = B2_WEEKLY_RETENTION,
) -> list[str]:
    """Compute expired B2 backup keys while preserving last 14 daily + 4 Sunday snapshots."""
    dated: list[tuple[datetime, str]] = []
    for key in keys:
        if not key.startswith(B2_BACKUP_PREFIX) or not key.endswith(".dump.zst"):
            continue
        stem = key[len(B2_BACKUP_PREFIX) : -len(".dump.zst")]
        if not stem.startswith("jarvis-"):
            continue
        date_part = stem[len("jarvis-") :]
        try:
            dt = datetime.strptime(date_part, "%Y-%m-%d")
        except ValueError:
            continue
        dated.append((dt, key))

    dated.sort(key=lambda item: item[0], reverse=True)
    preserved: set[str] = {key for _, key in dated[:keep_daily]}

    weekly_kept = 0
    for dt, key in dated[keep_daily:]:
        if dt.weekday() == 6 and weekly_kept < keep_weekly:
            preserved.add(key)
            weekly_kept += 1

    return [key for _, key in dated if key not in preserved]


def resolve_b2_credentials(
    conn: psycopg.Connection[Any] | None = None,
    settings: Settings | None = None,
) -> B2Credentials | None:
    """Resolve B2 credentials from encrypted ProviderSecret rows first, then env fallback."""
    cfg = settings or get_settings()
    resolved: dict[str, str] = {
        "b2_endpoint": cfg.b2_endpoint.strip(),
        "b2_region": cfg.b2_region.strip(),
        "b2_bucket": cfg.b2_bucket.strip(),
        "b2_key_id": cfg.b2_key_id.strip(),
        "b2_app_key": cfg.b2_app_key.strip(),
    }

    if conn is not None and cfg.auth_secret and len(cfg.auth_secret.strip()) >= 32:
        try:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT "keyName", "encryptedValue", iv, "authTag"
                    FROM "ProviderSecret"
                    WHERE "keyName" = ANY(%s)
                      AND "isActive" IS DISTINCT FROM false
                    """,
                    (list(resolved.keys()),),
                )
                for key_name, encrypted_value, iv, auth_tag in cur.fetchall():
                    try:
                        resolved[key_name] = decrypt_secret(
                            encrypted_value, iv, auth_tag, secret_override=cfg.auth_secret
                        )
                    except (InvalidTag, ValueError) as exc:
                        logger.warning(
                            "Failed to decrypt %s from ProviderSecret: %s", key_name, exc
                        )
        except psycopg.Error as exc:
            logger.warning("ProviderSecret lookup skipped: %s", exc)

    if not all(resolved.values()):
        return None
    return B2Credentials(
        endpoint=resolved["b2_endpoint"],
        region=resolved["b2_region"],
        bucket=resolved["b2_bucket"],
        key_id=resolved["b2_key_id"],
        app_key=resolved["b2_app_key"],
    )


def _create_b2_client(creds: B2Credentials) -> Any:
    return boto3.client(
        "s3",
        endpoint_url=creds.endpoint,
        region_name=creds.region,
        aws_access_key_id=creds.key_id,
        aws_secret_access_key=creds.app_key,
        config=BotoConfig(signature_version="s3v4"),
    )


def run_nightly_b2_backup(settings: Settings | None = None) -> dict[str, object]:
    """Export compressed `pg_dump --format=custom` snapshot to Backblaze B2 and prune old keys."""
    cfg = settings or get_settings()
    sync_url = cfg.normalized_sync_database_url()

    with psycopg.connect(sync_url) as conn:
        creds = resolve_b2_credentials(conn, cfg)
    if creds is None:
        return {"status": "skipped", "reason": "Backblaze B2 credentials are not configured"}

    object_key = build_b2_backup_key()
    with tempfile.TemporaryDirectory(prefix="jarvis-pg-backup-") as tmpdir:
        raw_dump = Path(tmpdir) / "jarvis.dump"
        zst_dump = Path(tmpdir) / "jarvis.dump.zst"

        proc = subprocess.run(
            [
                "pg_dump",
                "--format=custom",
                "--no-owner",
                "--no-acl",
                f"--file={raw_dump}",
                sync_url,
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"pg_dump failed: {redact_secrets(proc.stderr)}")

        compressor = zstd.ZstdCompressor(level=6)
        with raw_dump.open("rb") as src, zst_dump.open("wb") as dst:
            compressor.copy_stream(src, dst)

        compressed_bytes = zst_dump.stat().st_size
        s3 = _create_b2_client(creds)
        # Never attach x-amz-acl headers (Backblaze B2 rejects ACL headers on PutObject).
        with zst_dump.open("rb") as payload:
            s3.put_object(
                Bucket=creds.bucket,
                Key=object_key,
                Body=payload,
                ContentType="application/zstd",
            )

        listed = s3.list_objects_v2(Bucket=creds.bucket, Prefix=B2_BACKUP_PREFIX)
        existing_keys = [obj["Key"] for obj in listed.get("Contents", []) if "Key" in obj]
        expired_keys = select_backup_keys_to_delete(existing_keys)
        for key in expired_keys:
            s3.delete_object(Bucket=creds.bucket, Key=key)

    return {
        "status": "ok",
        "object_key": object_key,
        "compressed_bytes": compressed_bytes,
        "pruned_keys": expired_keys,
    }


def _existing_tables(conn: psycopg.Connection[Any]) -> set[str]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT table_name FROM information_schema.tables
            WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
            """
        )
        return {row[0] for row in cur.fetchall()}


def _table_columns(conn: psycopg.Connection[Any], table: str) -> list[tuple[str, str]]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT column_name, data_type
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = %s
            ORDER BY ordinal_position
            """,
            (table,),
        )
        return [(row[0], row[1]) for row in cur.fetchall()]


def _primary_key_columns(conn: psycopg.Connection[Any], table: str) -> list[str]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT kcu.column_name
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
              ON tc.constraint_name = kcu.constraint_name
             AND tc.table_schema = kcu.table_schema
            WHERE tc.table_schema = 'public'
              AND tc.table_name = %s
              AND tc.constraint_type = 'PRIMARY KEY'
            ORDER BY kcu.ordinal_position
            """,
            (table,),
        )
        return [row[0] for row in cur.fetchall()]


def _adapt_cell(value: Any, data_type: str, is_nulled_binary: bool) -> Any:
    if is_nulled_binary:
        return None
    if value is None:
        return None
    if data_type in ("json", "jsonb") and isinstance(value, (dict, list)):
        return json.dumps(value)
    return value


def sync_tables_between_databases(
    source_url: str,
    target_url: str,
    tables: tuple[str, ...],
    *,
    null_binary_columns: bool = True,
) -> dict[str, int]:
    """Upsert rows for existing tables from source Postgres into target Postgres."""
    counts: dict[str, int] = {}
    with psycopg.connect(source_url) as src, psycopg.connect(target_url) as dst:
        src_tables = _existing_tables(src)
        dst_tables = _existing_tables(dst)

        for table in tables:
            if table not in src_tables or table not in dst_tables:
                continue

            src_cols = _table_columns(src, table)
            dst_col_names = {name for name, _ in _table_columns(dst, table)}
            shared_cols = [(name, dtype) for name, dtype in src_cols if name in dst_col_names]
            pk_cols = [c for c in _primary_key_columns(dst, table) if c in dst_col_names]
            if not shared_cols or not pk_cols:
                continue

            col_names = [name for name, _ in shared_cols]
            quoted_cols = ", ".join(f'"{c}"' for c in col_names)
            placeholders = ", ".join(["%s"] * len(col_names))
            pk_sql = ", ".join(f'"{c}"' for c in pk_cols)
            non_pk = [c for c in col_names if c not in pk_cols]
            if non_pk:
                update_sql = ", ".join(f'"{c}" = EXCLUDED."{c}"' for c in non_pk)
                conflict_sql = f"ON CONFLICT ({pk_sql}) DO UPDATE SET {update_sql}"
            else:
                conflict_sql = f"ON CONFLICT ({pk_sql}) DO NOTHING"

            upsert_sql = (
                f'INSERT INTO "{table}" ({quoted_cols}) VALUES ({placeholders}) {conflict_sql}'
            )
            nulled_set = (
                NULLED_BINARY_COLUMNS.get(table, frozenset())
                if null_binary_columns
                else frozenset()
            )

            with src.cursor() as scur:
                scur.execute(f'SELECT {quoted_cols} FROM "{table}"')
                rows = scur.fetchall()

            if not rows:
                counts[table] = 0
                continue

            adapted = [
                tuple(
                    _adapt_cell(val, dtype, col_name in nulled_set)
                    for val, (col_name, dtype) in zip(row, shared_cols, strict=True)
                )
                for row in rows
            ]
            with dst.cursor() as dcur:
                dcur.executemany(upsert_sql, adapted)
            dst.commit()
            counts[table] = len(adapted)

    return counts


def sync_core_tables_to_neon(settings: Settings | None = None) -> dict[str, object]:
    """Mirror core operational tables (excluding bulky logs/vectors) to Neon Singapore DR."""
    cfg = settings or get_settings()
    neon_url = cfg.normalized_neon_sync_url()
    if not neon_url:
        return {"status": "skipped", "reason": "NEON_BACKUP_URL is not configured"}

    counts = sync_tables_between_databases(
        cfg.normalized_sync_database_url(),
        neon_url,
        CORE_SYNC_TABLES,
        null_binary_columns=True,
    )
    return {"status": "ok", "tables_synced": counts}


def import_from_neon(settings: Settings | None = None) -> dict[str, object]:
    """One-time M1 bootstrap: ensure extensions + schema parity and import Neon data into local PG17."""
    cfg = settings or get_settings()
    neon_url = cfg.normalized_neon_sync_url()
    local_url = cfg.normalized_sync_database_url()
    if not neon_url:
        raise RuntimeError("NEON_BACKUP_URL must be set to import data from Neon.")

    with psycopg.connect(local_url) as local_conn:
        with local_conn.cursor() as cur:
            cur.execute("CREATE EXTENSION IF NOT EXISTS vector")
            cur.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
        local_conn.commit()

    # Copy schema cleanly using pg_dump --schema-only | pg_restore if local has no tables yet
    with psycopg.connect(local_url) as local_conn:
        existing = _existing_tables(local_conn)

    if not existing:
        with tempfile.TemporaryDirectory(prefix="jarvis-neon-schema-") as tmpdir:
            schema_file = Path(tmpdir) / "schema.sql"
            dump_proc = subprocess.run(
                [
                    "pg_dump",
                    "--schema-only",
                    "--no-owner",
                    "--no-acl",
                    f"--file={schema_file}",
                    neon_url,
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            if dump_proc.returncode != 0:
                raise RuntimeError(f"Neon schema dump failed: {redact_secrets(dump_proc.stderr)}")

            restore_proc = subprocess.run(
                ["psql", local_url, "-v", "ON_ERROR_STOP=0", "-f", str(schema_file)],
                capture_output=True,
                text=True,
                check=False,
            )
            if restore_proc.returncode != 0:
                logger.warning(
                    "psql schema import warnings: %s", redact_secrets(restore_proc.stderr)
                )

    all_tables = CORE_SYNC_TABLES + tuple(sorted(EXCLUDED_FROM_NEON_MIRROR))
    counts = sync_tables_between_databases(
        neon_url,
        local_url,
        all_tables,
        null_binary_columns=True,
    )
    return {"status": "ok", "imported_rows": counts}


def _cli() -> None:
    parser = argparse.ArgumentParser(description="JARVIS v11 Neon DR & B2 Backup Utility")
    parser.add_argument("action", choices=["import-neon", "sync-neon", "backup-b2"])
    args = parser.parse_args()

    if args.action == "import-neon":
        res = import_from_neon()
    elif args.action == "sync-neon":
        res = sync_core_tables_to_neon()
    else:
        res = run_nightly_b2_backup()
    print(json.dumps(res, indent=2, default=str))


if __name__ == "__main__":
    _cli()
