"""Skill required reads count only successful, fresh, scoped receipts."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.core.utils import AccountScope
from app.services.execution_receipt import RECEIPT_TTL, build_tool_receipt
from app.services.skill_run_guards import missing_skill_reads, successful_reads


def test_tool_name_alone_does_not_satisfy_required_reads() -> None:
    missing = missing_skill_reads(
        ("workspace_read", "gmail_check_attention"),
        [
            {"tool": "workspace_read", "result": {"ok": False, "error": "calendar down"}},
            {"tool": "gmail_check_attention", "result": {"ok": False, "error": "timeout"}},
        ],
        run_id="run-1",
        scope="default:default",
    )
    assert missing == ["workspace_read", "gmail_check_attention"]


def test_successful_reads_require_fresh_scoped_validated_receipts() -> None:
    now = datetime(2026, 12, 25, 15, 0, tzinfo=UTC)
    scope = AccountScope("t1", "o1")
    calendar = build_tool_receipt(
        tool="workspace_read",
        result={"ok": True, "events": []},
        scope=scope,
        run_id="run-1",
        now=now,
    )
    gmail_failed = build_tool_receipt(
        tool="gmail_check_attention",
        result={"ok": False, "error": "timeout", "items": []},
        scope=scope,
        run_id="run-1",
        now=now,
    )
    stale = build_tool_receipt(
        tool="life_os_read",
        result={"ok": True, "tasks": []},
        scope=scope,
        run_id="run-1",
        now=now - RECEIPT_TTL - timedelta(minutes=1),
    )
    names = successful_reads(
        [calendar, gmail_failed, stale],
        run_id="run-1",
        scope="t1:o1",
        now=now,
    )
    assert names == {"workspace_read"}
    missing = missing_skill_reads(
        ("workspace_read", "gmail_check_attention", "life_os_read"),
        [
            {"tool": "workspace_read", "result": calendar.output, "receipt": calendar.to_dict()},
            {
                "tool": "gmail_check_attention",
                "result": gmail_failed.output,
                "receipt": gmail_failed.to_dict(),
            },
            {"tool": "life_os_read", "result": stale.output, "receipt": stale.to_dict()},
        ],
        run_id="run-1",
        scope="t1:o1",
        now=now,
    )
    assert missing == ["gmail_check_attention", "life_os_read"]
