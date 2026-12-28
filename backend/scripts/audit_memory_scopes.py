"""
File: audit_memory_scopes.py
Description: Read-only scope and index reconciliation audit CLI (PRD §7.1, T02).

Responsibilities:
    - Report counts grouped by (tenantId, ownerId) across canonical memory, vault,
      chat, skill, artifact, proposal, profile, and task tables.
    - Detect orphan/pending/failed embeddings, duplicate canonical keys, and rows
      outside `backfill.py` eligibility without printing any PII or row content.
    - Output structured JSON or Markdown suitable for owner review before any migration.

Dependencies:
    - sqlalchemy
    - app.db.session

Author: Divyesh
Created: 2026-12-28
"""

from __future__ import annotations

import argparse
import asyncio
import json
from typing import Any

from sqlalchemy import text

from app.db.session import get_db_manager

_SCOPED_TABLES: tuple[tuple[str, str], ...] = (
    (
        "KnowledgeEmbedding",
        '"tenantId", "ownerId", "isActive", "isPublic", "status", "ingestStatus", "sourceType"',
    ),
    ("ObsidianNoteIndex", '"tenantId", "ownerId", "isPublic"'),
    ("JarvisChatSession", '"tenantId", "ownerId", "archived", "isTemporary"'),
    ("JarvisSkill", '"tenantId", "ownerId", "isSystemTemplate"'),
    ("JarvisArtifact", '"tenantId", "ownerId", "sourceType"'),
    ("JarvisProposal", '"tenantId", "ownerId", "status"'),
    ("CandidateApplyProfile", '"tenantId", "ownerId"'),
    ("DurableTaskRun", '"tenantId", "ownerId", "status"'),
)


async def collect_scope_report(*, emit_review_template: bool = False) -> dict[str, Any]:
    """Run strictly read-only aggregate SQL queries across scoped JARVIS tables (zero PII)."""
    maker = get_db_manager().get_active_session_maker()
    report: dict[str, Any] = {"tables": {}, "anomalies": {}}
    async with maker() as db:
        for table, group_cols in _SCOPED_TABLES:
            sql = text(
                f"SELECT {group_cols}, COUNT(*)::bigint AS count "
                f'FROM "{table}" GROUP BY {group_cols} ORDER BY count DESC LIMIT 200'
            )
            rows = (await db.execute(sql)).mappings().all()
            report["tables"][table] = [dict(row) for row in rows]

        stuck_sql = text(
            'SELECT "tenantId", "ownerId", "status", "ingestStatus", COUNT(*)::bigint AS count '
            'FROM "KnowledgeEmbedding" '
            'WHERE "isActive" = TRUE '
            "AND \"status\" IN ('confirmed', 'saved', 'ready') "
            "AND \"ingestStatus\" != 'forgotten' "
            'AND ("expiresAt" IS NULL OR "expiresAt" > NOW()) '
            'AND ("embedding" IS NULL OR "embeddingVersion" < 2 OR "embeddingError" IS NOT NULL) '
            'GROUP BY "tenantId", "ownerId", "status", "ingestStatus"'
        )
        report["anomalies"]["eligible_pending_or_failed_embeddings"] = [
            dict(r) for r in (await db.execute(stuck_sql)).mappings().all()
        ]

        outside_sql = text(
            'SELECT "tenantId", "ownerId", "status", "ingestStatus", COUNT(*)::bigint AS count '
            'FROM "KnowledgeEmbedding" '
            'WHERE "isActive" = TRUE '
            "AND NOT (\"status\" IN ('confirmed', 'saved', 'ready') "
            "  AND \"ingestStatus\" != 'forgotten' "
            '  AND ("expiresAt" IS NULL OR "expiresAt" > NOW())) '
            'GROUP BY "tenantId", "ownerId", "status", "ingestStatus"'
        )
        report["anomalies"]["outside_backfill_eligibility"] = [
            dict(r) for r in (await db.execute(outside_sql)).mappings().all()
        ]

        unscoped_msgs = await db.execute(
            text('SELECT COUNT(*)::bigint AS count FROM "JarvisMessage" WHERE "sessionId" IS NULL')
        )
        report["anomalies"]["orphan_messages_without_session"] = int(
            unscoped_msgs.scalar_one() or 0
        )

        # Never emit raw relative_path (may contain private note titles/PII); hash only.
        dup_notes_sql = text(
            'SELECT "tenantId", "ownerId", encode(sha256(convert_to("relative_path", \'UTF8\')), \'hex\') AS path_sha256, '
            "COUNT(*)::bigint AS count "
            'FROM "ObsidianNoteIndex" '
            'GROUP BY "tenantId", "ownerId", "relative_path" HAVING COUNT(*) > 1'
        )
        report["anomalies"]["duplicate_obsidian_path_hashes"] = [
            dict(r) for r in (await db.execute(dup_notes_sql)).mappings().all()
        ]

        if emit_review_template:
            default_counts: dict[str, int] = {}
            for table, rows in report["tables"].items():
                total = sum(
                    int(r["count"])
                    for r in rows
                    if r.get("tenantId") == "default" or r.get("ownerId") == "default"
                )
                if total:
                    default_counts[table] = total
            report["owner_review_mapping"] = {
                "requires_explicit_owner_approval": True,
                "auto_reassign_allowed": False,
                "legacy_default_row_counts": default_counts,
                "proposed_mappings": [],
            }

    return report


def _render_markdown(report: dict[str, Any]) -> str:
    lines = ["# JARVIS Memory & Scope Audit (Read-Only)", ""]
    for table, rows in report["tables"].items():
        lines.append(f"## `{table}`")
        if not rows:
            lines.append("_No rows._\n")
            continue
        cols = list(rows[0].keys())
        lines.append("| " + " | ".join(cols) + " |")
        lines.append("| " + " | ".join("---" for _ in cols) + " |")
        for row in rows:
            lines.append("| " + " | ".join(str(row[c]) for c in cols) + " |")
        lines.append("")
    lines.append("## Anomalies")
    lines.append(f"```json\n{json.dumps(report['anomalies'], indent=2, default=str)}\n```")
    if "owner_review_mapping" in report:
        lines.extend(
            [
                "",
                "## Owner Review Mapping (Stub — No Auto-Assignment)",
                f"```json\n{json.dumps(report['owner_review_mapping'], indent=2)}\n```",
            ]
        )
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description="Read-only JARVIS scope & index count audit")
    parser.add_argument("--format", choices=("json", "markdown"), default="markdown")
    parser.add_argument("--emit-review-template", action="store_true")
    args = parser.parse_args()
    report = asyncio.run(collect_scope_report(emit_review_template=args.emit_review_template))
    if args.format == "json":
        print(json.dumps(report, indent=2, default=str))
    else:
        print(_render_markdown(report))


if __name__ == "__main__":
    main()
