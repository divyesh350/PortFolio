"""
File: test_phase0_foundation.py
Description: Phase 0 regression tests for checkpointer lifecycle decoupling,
             fail-closed saver startup, feature flags, and health diagnostics.

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import pytest

from app.api.health import _runtime_diagnostics
from app.services.approvals import task_review_graph as trg
from app.services.feature_flags import (
    context_manager_v2_enabled,
    dynamic_catalog_mode,
    dynamic_mcp_enabled,
    interpretation_repair_enabled,
)


def test_phase0_flags_default_canonical_with_explicit_rollback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Canonical Agent-First V2 flags default ON while preserving explicit rollback values."""
    for name in (
        "JARVIS_CONTEXT_MANAGER_V2",
        "JARVIS_INTERPRETATION_REPAIR",
        "JARVIS_DYNAMIC_CATALOG_MODE",
        "JARVIS_DYNAMIC_MCP_ENABLED",
    ):
        monkeypatch.delenv(name, raising=False)
    assert context_manager_v2_enabled() is True
    assert interpretation_repair_enabled() is False
    assert dynamic_catalog_mode() == "on"
    assert dynamic_mcp_enabled() is True

    # Explicit rollback overrides remain honored.
    monkeypatch.setenv("JARVIS_CONTEXT_MANAGER_V2", "false")
    monkeypatch.setenv("JARVIS_DYNAMIC_CATALOG_MODE", "shadow")
    monkeypatch.setenv("JARVIS_DYNAMIC_MCP_ENABLED", "false")
    assert context_manager_v2_enabled() is False
    assert dynamic_catalog_mode() == "shadow"
    assert dynamic_mcp_enabled() is False

    monkeypatch.setenv("JARVIS_DYNAMIC_CATALOG_MODE", "off")
    assert dynamic_catalog_mode() == "off"
    # Invalid values must never silently fall back to legacy orchestration.
    monkeypatch.setenv("JARVIS_DYNAMIC_CATALOG_MODE", "bogus")
    assert dynamic_catalog_mode() == "on"


@pytest.mark.asyncio
async def test_checkpointer_fails_closed_when_v2_enabled_and_db_unreachable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When V2 is enabled without task review, saver startup must fail closed in prod."""
    monkeypatch.setenv("JARVIS_AGENT_RUNTIME", "v2")
    monkeypatch.delenv("LANGGRAPH_TASK_REVIEW", raising=False)

    await trg.start_graph_runtime(
        "postgresql://invalid:invalid@127.0.0.1:1/nonexistent?connect_timeout=1",
        allow_memory_fallback=False,
    )
    try:
        assert trg.CHECKPOINTER is None
        assert trg.DURABLE_REVIEW_UNAVAILABLE is True
        assert trg.is_checkpointer_ready() is False
    finally:
        await trg.stop_graph_runtime()


def test_health_diagnostics_exposes_only_safe_metadata(monkeypatch: pytest.MonkeyPatch) -> None:
    """Health runtime payload exposes flags and readiness without secrets or DSNs."""
    monkeypatch.setenv("JARVIS_AGENT_RUNTIME", "v2")
    monkeypatch.setenv("JARVIS_DYNAMIC_CATALOG_MODE", "shadow")
    payload = _runtime_diagnostics()
    assert set(payload.keys()) == {
        "agentRuntime",
        "contextManagerV2",
        "dynamicCatalogMode",
        "dynamicMcpEnabled",
        "checkpointerReady",
    }
    assert payload["agentRuntime"] == "v2"
    assert payload["dynamicCatalogMode"] == "shadow"
    assert isinstance(payload["checkpointerReady"], bool)
