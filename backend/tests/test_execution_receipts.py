"""Typed execution receipts on orchestrator and swarm dispatch paths."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from app.core.utils import AccountScope
from app.services.execution_receipt import (
    RECEIPT_TTL,
    ToolReceipt,
    build_tool_receipt,
    classify_tool_result,
    receipt_is_success,
)
from app.services.orchestrator import _execute_tool_call
from app.services.swarm.runner import _collect_sources
from app.services.swarm.types import SwarmStepPlan
from app.services.telemetry_bus import start_run
from tests.fakes import FakeRedis
from tests.test_fast_tool_calling import _InMemOrchSession


def _gmail_step() -> SwarmStepPlan:
    return SwarmStepPlan(
        key="s1",
        agent_id="gmail",
        objective="Check inbox",
        brief="Read Gmail attention",
        output_format="notes",
        done_when="inbox classified",
        depends_on=(),
    )


def test_receipt_requires_scope_run_operation_and_expiry() -> None:
    now = datetime(2026, 12, 25, 12, 0, tzinfo=UTC)
    receipt = build_tool_receipt(
        tool="gmail_check_attention",
        result={"ok": True, "attentionCount": 0, "items": []},
        scope=AccountScope("tenant-a", "owner-a"),
        run_id="run-1",
        now=now,
    )
    assert isinstance(receipt, ToolReceipt)
    assert receipt.scope == "tenant-a:owner-a"
    assert receipt.run_id == "run-1"
    assert receipt.operation_id
    assert receipt.tool == "gmail_check_attention"
    assert receipt.status == "empty"
    assert receipt.observed_at == now
    assert receipt.expires_at == now + RECEIPT_TTL
    assert receipt.validated is True
    assert receipt.error_class is None
    assert receipt.source_ref == "gmail_check_attention"
    assert receipt.output["attentionCount"] == 0


def test_failed_gmail_is_unavailable_not_empty() -> None:
    status, error_class, validated = classify_tool_result(
        "gmail_check_attention",
        {"ok": False, "connected": False, "error": "Google Workspace not connected", "items": []},
    )
    assert status == "unavailable"
    assert error_class == "unavailable"
    assert validated is False


def test_success_gate_rejects_failed_expired_and_cross_tenant() -> None:
    now = datetime(2026, 12, 25, 12, 0, tzinfo=UTC)
    good = build_tool_receipt(
        tool="workspace_read",
        result={"ok": True, "events": [{"summary": "Standup"}]},
        scope=AccountScope("t1", "o1"),
        run_id="run-1",
        now=now,
    )
    failed = build_tool_receipt(
        tool="workspace_read",
        result={"ok": False, "error": "calendar down"},
        scope=AccountScope("t1", "o1"),
        run_id="run-1",
        now=now,
    )
    stale = build_tool_receipt(
        tool="workspace_read",
        result={"ok": True, "events": []},
        scope=AccountScope("t1", "o1"),
        run_id="run-1",
        now=now - RECEIPT_TTL - timedelta(seconds=1),
    )
    other = build_tool_receipt(
        tool="workspace_read",
        result={"ok": True, "events": []},
        scope=AccountScope("t2", "o2"),
        run_id="run-1",
        now=now,
    )
    assert receipt_is_success(good, run_id="run-1", scope="t1:o1", now=now) is True
    assert receipt_is_success(failed, run_id="run-1", scope="t1:o1", now=now) is False
    assert receipt_is_success(stale, run_id="run-1", scope="t1:o1", now=now) is False
    assert receipt_is_success(other, run_id="run-1", scope="t1:o1", now=now) is False
    invalid = ToolReceipt(
        scope="t1:o1",
        run_id="run-1",
        operation_id="op-invalid",
        tool="workspace_read",
        status="succeeded",
        observed_at=now,
        expires_at=now + RECEIPT_TTL,
        source_ref="workspace_read",
        output={"ok": True},
        validated=False,
        error_class="invalid_schema",
    )
    assert receipt_is_success(invalid, run_id="run-1", scope="t1:o1", now=now) is False


@pytest.mark.asyncio
async def test_orchestrator_dispatch_records_receipt_without_changing_payload(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _fake_gmail(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
        return {"ok": True, "attentionCount": 1, "items": [{"subject": "Invoice"}]}

    monkeypatch.setattr("app.services.orchestrator.sync_and_triage_gmail", _fake_gmail)
    db = _InMemOrchSession()
    redis = FakeRedis()
    handle = await start_run(db, redis, trigger_type="chat", title="receipt test")  # type: ignore[arg-type]
    result = await _execute_tool_call(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        handle,
        name="gmail_check_attention",
        args={},
        prompt="check inbox",
        scope=AccountScope("tenant-a", "owner-a"),
    )
    assert result == {"ok": True, "attentionCount": 1, "items": [{"subject": "Invoice"}]}
    assert handle.receipts
    receipt = handle.receipts[-1]
    assert receipt.tool == "gmail_check_attention"
    assert receipt.run_id == handle.run.id
    assert receipt.scope == "tenant-a:owner-a"
    assert receipt.status == "succeeded"
    assert receipt.validated is True


@pytest.mark.asyncio
async def test_orchestrator_failed_gmail_receipt_is_not_success(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _fake_gmail(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
        return {"ok": False, "error": "Gmail timeout", "items": []}

    monkeypatch.setattr("app.services.orchestrator.sync_and_triage_gmail", _fake_gmail)
    db = _InMemOrchSession()
    redis = FakeRedis()
    handle = await start_run(db, redis, trigger_type="chat", title="gmail fail")  # type: ignore[arg-type]
    await _execute_tool_call(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        handle,
        name="gmail_check_attention",
        args={},
        prompt="check inbox",
        scope=AccountScope(),
    )
    receipt = handle.receipts[-1]
    assert receipt.status in {"failed", "unavailable"}
    assert receipt.validated is False
    assert (
        receipt_is_success(
            receipt, run_id=handle.run.id, scope="default:default", now=datetime.now(UTC)
        )
        is False
    )


@pytest.mark.asyncio
async def test_swarm_collect_sources_emits_receipts(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _fake_gmail(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
        return {"ok": False, "connected": True, "error": "timeout", "items": []}

    monkeypatch.setattr("app.services.swarm.runner.sync_and_triage_gmail", _fake_gmail)
    db = _InMemOrchSession()
    text, sources, receipts = await _collect_sources(
        db,  # type: ignore[arg-type]
        _gmail_step(),
        None,
        run_id="swarm-run-1",
        scope=AccountScope("tenant-a", "owner-a"),
    )
    assert "timeout" in text
    assert receipts
    receipt = receipts[0]
    assert receipt.tool == "gmail_check_attention"
    assert receipt.run_id == "swarm-run-1"
    assert receipt.scope == "tenant-a:owner-a"
    assert receipt.status in {"failed", "unavailable"}
    assert "gmail_check_attention" in sources or any("gmail" in item for item in sources)
