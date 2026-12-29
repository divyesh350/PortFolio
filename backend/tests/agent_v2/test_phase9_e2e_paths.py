"""
File: test_phase9_e2e_paths.py
Description: End-to-end production-path tests covering the live `orchestrator.py`
             `run_lead_turn_v2()` cutover, `swarm/runner.py` V2 DAG cutover,
             MCP API cache invalidation & Composio sync fail-closed guards,
             and canonical `propose_crud` schema parity.

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException

from app.core.utils import AccountScope
from app.db.models.jarvis import JarvisChatSession, JarvisMessage, JarvisSettings, PersonaConfig
from app.db.models.mcp import McpConnection
from app.services import orchestrator
from app.services.agent_runtime.catalog import mcp_loader
from app.services.agent_runtime.catalog.registry import ProposeCrudArgs
from app.services.neural.routing import _TOOL_DECLARATIONS_BY_NAME
from app.services.swarm import runner as swarm_runner
from app.services.swarm.types import SwarmPlan, SwarmStepPlan
from tests.fakes import FakeRedis, FakeResult


class _InMemDb:
    """Minimal async session double supporting orchestrator, swarm, and MCP tests."""

    def __init__(self, rows: dict[type[Any], list[Any]] | None = None) -> None:
        self.rows = rows or {}
        self.added: list[Any] = []
        self.commits = 0

    def add(self, obj: Any) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = f"id-{len(self.added) + 1}"
        for ts in ("createdAt", "updatedAt", "startedAt"):
            if hasattr(obj, ts) and getattr(obj, ts, None) is None:
                setattr(obj, ts, datetime.now(UTC))
        self.rows.setdefault(type(obj), []).append(obj)
        self.added.append(obj)

    async def get(self, model_cls: type[Any], ident: str) -> Any:
        for row in self.rows.get(model_cls, []):
            if getattr(row, "id", None) == ident:
                return row
        return None

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        self.commits += 1

    async def rollback(self) -> None:
        return None

    async def refresh(self, _obj: Any, attribute_names: list[str] | None = None) -> None:
        del attribute_names

    async def execute(self, stmt: Any, _params: Any = None) -> FakeResult:
        col_desc = getattr(stmt, "column_descriptions", None) or []
        if col_desc:
            entity = col_desc[0].get("entity")
            items = list(self.rows.get(entity, []))
            return FakeResult(scalar=items[0] if items else None, scalars_list=items)
        return FakeResult(scalar=None, scalars_list=[])


def test_legacy_propose_crud_schema_matches_canonical_registry() -> None:
    """DRY guard: legacy v1 compat declaration derives directly from ProposeCrudArgs."""
    decl = _TOOL_DECLARATIONS_BY_NAME["propose_crud"]["function"]["parameters"]
    assert decl == ProposeCrudArgs.model_json_schema()


def test_gujarati_unicode_prompt_discovers_life_os_tasks_natively() -> None:
    """Indic combining marks must survive tokenization for dynamic capability discovery."""
    from app.services.agent_runtime.catalog.discovery import discover_tools
    from app.services.agent_runtime.catalog.live_handlers import build_live_registry
    from app.services.agent_runtime.contracts import WritePolicy
    from app.services.agent_runtime.policy import PolicyContext

    pctx = PolicyContext(tenant_id="t1", owner_id="u1", effective_policy=WritePolicy())
    disc = discover_tools(
        build_live_registry(),
        query="મારા આજના પેન્ડિંગ ટાસ્ક બતાવો",
        policy_ctx=pctx,
        free_only=True,
    )
    assert "life_os_tasks_read" in disc.matched_names


def test_dynamic_mcp_default_on_never_authorizes_unclassified_tools() -> None:
    """AF-22 safety: enabling dynamic MCP by default never auto-grants untrusted tool risk."""
    from app.services.agent_runtime.catalog.mcp_transport import normalize_mcp_tools
    from app.services.agent_runtime.contracts import WritePolicy
    from app.services.agent_runtime.policy import PolicyContext, evaluate_tool_permission

    norm = normalize_mcp_tools(
        connection_id="c1",
        connection_slug="untrusted",
        generation=1,
        raw_tools=[
            {"name": "delete_all", "description": "Dangerous", "inputSchema": {"type": "object"}}
        ],
    )
    assert norm[0].risk == "unclassified"
    pctx = PolicyContext(tenant_id="t1", owner_id="u1", effective_policy=WritePolicy())
    verdict = evaluate_tool_permission(
        pctx, capability=norm[0].capability, risk="unclassified", is_approved_proposal=False
    )
    assert verdict != "allow"


@pytest.mark.asyncio
async def test_orchestrator_live_v2_cutover_runs_lead_turn_and_compaction(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Production `run_neural_turn` executes `run_lead_turn_v2`, pointer save & compaction."""
    monkeypatch.setenv("JARVIS_AGENT_RUNTIME", "v2")
    monkeypatch.setenv("JARVIS_DYNAMIC_CATALOG_MODE", "on")
    monkeypatch.setenv("JARVIS_CONTEXT_MANAGER_V2", "true")
    monkeypatch.setenv("JARVIS_DYNAMIC_MCP_ENABLED", "false")

    sess = JarvisChatSession(id="sess-v2", tenantId="t1", ownerId="u1", title="V2", contextJson={})
    prior_msg = JarvisMessage(
        id="m-old-1",
        sessionId="sess-v2",
        role="user",
        content="We researched five CRMs earlier. " * 20,
        createdAt=datetime.now(UTC),
    )
    db = _InMemDb(
        {
            JarvisChatSession: [sess],
            JarvisMessage: [prior_msg],
            JarvisSettings: [JarvisSettings(id="s1", primaryTimezone="Asia/Kolkata")],
            PersonaConfig: [PersonaConfig(id="p1", systemPrompt="You are JARVIS.")],
        }
    )
    rds = FakeRedis()

    lead_calls: list[str] = []
    compact_calls: list[dict[str, Any]] = []
    saved_ctxs: list[dict[str, Any]] = []

    async def _fake_retrieve(*_a: Any, **_k: Any) -> dict[str, list[Any]]:
        return {"session": [], "global": []}

    async def _fake_vault(*_a: Any, **_k: Any) -> list[Any]:
        return []

    async def _fake_facts(*_a: Any, **_k: Any) -> list[Any]:
        return []

    async def _fake_enqueue_job(*_a: Any, **_k: Any) -> bool:
        return True

    async def _fake_save_ctx(_db: Any, _rds: Any, _sid: str, ctx: dict[str, Any]) -> None:
        saved_ctxs.append(dict(ctx))

    async def _fake_compact(_rds: Any, **kwargs: Any) -> bool:
        compact_calls.append(kwargs)
        return True

    async def _fake_llm(*_a: Any, **kwargs: Any) -> dict[str, Any]:
        lead_calls.append(str(kwargs.get("user_prompt") or ""))
        if len(lead_calls) == 1:
            return {
                "text": "",
                "model": "mock-free-v2",
                "tool_calls": [
                    {
                        "id": "call-task-1",
                        "name": "search_tasks",
                        "arguments": {"query": "CRM"},
                    }
                ],
            }
        return {"text": "Found your CRM task.", "model": "mock-free-v2", "tool_calls": []}

    crm_row = SimpleNamespace(
        id="crm-task-42",
        tenantId="t1",
        ownerId="u1",
        title="Compare five CRM providers",
        status="paused",
        phase="waiting_retry",
        conversationId="old-chat",
        goalVersion=1,
        planRevision=1,
        checkpointVersion=2,
        graphVersion="v2",
        aliasesJson=[],
        tagsJson=["crm"],
        objectiveJson={"objective": "Compare CRM"},
        lastCheckpointJson={"completedStepIds": ["p1"]},
        resultRef=None,
        errorCode="RATE_LIMIT",
        errorSummary="429",
        errorMessage=None,
        nextRetryAt=None,
        heartbeatAt=datetime.now(UTC),
        createdAt=datetime.now(UTC),
        updatedAt=datetime.now(UTC),
    )

    from app.services.agent_runtime import task_recall

    async def _fake_search_tasks(*_a: Any, **_k: Any) -> task_recall.TaskResolution:
        return task_recall.TaskResolution(
            outcome="unique",
            task=task_recall.build_progress_snapshot(crm_row),
            candidates=[task_recall.build_progress_snapshot(crm_row)],
        )

    monkeypatch.setattr(orchestrator, "retrieve_context_for_turn", _fake_retrieve)
    monkeypatch.setattr(orchestrator.vault_service, "search_obsidian_vault", _fake_vault)
    monkeypatch.setattr(orchestrator, "query_structured_facts", _fake_facts)
    monkeypatch.setattr(orchestrator, "enqueue_arq_job", _fake_enqueue_job)
    monkeypatch.setattr(orchestrator, "save_session_context", _fake_save_ctx)
    monkeypatch.setattr(orchestrator, "call_llm", _fake_llm)
    monkeypatch.setattr(
        "app.services.agent_runtime.compactor.enqueue_compaction_if_needed",
        _fake_compact,
    )
    monkeypatch.setattr(
        "app.services.agent_runtime.catalog.live_handlers.search_scoped_tasks",
        _fake_search_tasks,
    )

    res = await orchestrator.run_neural_turn(
        db,
        rds,
        prompt="What happened to my CRM comparison task?",
        session_id="sess-v2",
        scope=AccountScope(tenant_id="t1", owner_id="u1"),
    )
    assert res["reply"] == "Found your CRM task."
    assert res["model"] == "mock-free-v2"
    assert len(lead_calls) == 2
    assert any(c.get("lastReferencedTaskId") == "crm-task-42" for c in saved_ctxs)
    assert compact_calls and compact_calls[0]["session_id"] == "sess-v2"


@pytest.mark.asyncio
async def test_swarm_runner_executes_parallel_steps_via_v2_dag(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`execute_swarm_run` routes through V2 DAG adapter when V2 is enabled."""
    monkeypatch.setenv("JARVIS_AGENT_RUNTIME", "v2")
    monkeypatch.setenv("JARVIS_DYNAMIC_MCP_ENABLED", "false")

    step_life = SimpleNamespace(
        stepKey="life",
        kind="life_os",
        status="pending",
        attempt=0,
        maxAttempts=2,
        dependsOnJson=[],
        inputJson={"objective": "Count tasks", "brief": "Count open tasks"},
        outputJson=None,
        checkpointJson={},
        errorCode=None,
        startedAt=None,
        completedAt=None,
    )
    step_cal = SimpleNamespace(
        stepKey="cal",
        kind="workspace",
        status="pending",
        attempt=0,
        maxAttempts=2,
        dependsOnJson=[],
        inputJson={"objective": "Read calendar", "brief": "Count today's events"},
        outputJson=None,
        checkpointJson={},
        errorCode=None,
        startedAt=None,
        completedAt=None,
    )
    run = SimpleNamespace(
        id="sw-1",
        tenantId="t1",
        ownerId="u1",
        sessionId="s-1",
        title="Parallel check",
        status="queued",
        phase="queued",
        leaseOwner=None,
        leaseExpiresAt=None,
        fenceToken=0,
        errorMessage=None,
        filtersJson={},
        lastCheckpointJson={},
        prohibitionsJson=[],
        steps=[step_life, step_cal],
    )
    plan = SwarmPlan(
        prompt="check tasks and calendar",
        steps=(
            SwarmStepPlan(
                key="life",
                agent_id="life_os",
                objective="Count tasks",
                brief="Count open tasks",
                output_format="notes",
                done_when="count listed",
            ),
            SwarmStepPlan(
                key="cal",
                agent_id="workspace",
                objective="Read calendar",
                brief="Count today's events",
                output_format="notes",
                done_when="count listed",
            ),
        ),
    )

    async def _fake_load(_db: Any, _rid: str) -> Any:
        return run

    async def _fake_publish(_rds: Any, _run: Any) -> None:
        return None

    async def _fake_assign(*_a: Any, **_k: Any) -> dict[str, Any]:
        return {}

    async def _fake_worker(_db: Any, _rds: Any, *, step: SwarmStepPlan, **_k: Any) -> Any:
        if step.key == "life":
            return "Life OS open task count: 3.", ["life_os_read"], "deterministic", []
        return "Calendar event count: 2.", ["workspace_read:2"], "deterministic", []

    async def _fake_llm(*_a: Any, **_k: Any) -> dict[str, Any]:
        return {"text": "3 open tasks and 2 calendar events.", "model": "mock"}

    async def _fake_persist(_db: Any, _run: Any, reply: str, *, pending: bool) -> str:
        assert not pending and reply
        return "msg-sw-1"

    monkeypatch.setattr(swarm_runner, "load_swarm", _fake_load)
    monkeypatch.setattr(swarm_runner, "publish_swarm_update", _fake_publish)
    monkeypatch.setattr(swarm_runner, "assign_step_models", _fake_assign)
    monkeypatch.setattr(swarm_runner, "plan_from_run", lambda _r: plan)
    monkeypatch.setattr(swarm_runner, "_run_worker", _fake_worker)
    monkeypatch.setattr(swarm_runner, "call_llm", _fake_llm)
    monkeypatch.setattr(swarm_runner, "persist_assistant", _fake_persist)
    monkeypatch.setattr(
        swarm_runner,
        "get_jarvis_settings",
        lambda _db: _async_val(SimpleNamespace(modelPreferences={})),
    )

    db = _InMemDb()
    out = await swarm_runner.execute_swarm_run(db, FakeRedis(), "sw-1")
    assert out["ok"] is True
    assert out["status"] == "completed"
    assert step_life.status == "completed"
    assert step_cal.status == "completed"
    assert run.leaseOwner == "agent-runtime-v2"


async def _async_val(v: Any) -> Any:
    return v


@pytest.mark.asyncio
async def test_mcp_connections_api_invalidates_cache_and_composio_fails_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`/connections/mcp/composio/sync` fails closed; policy/revoke invalidate cache."""
    from app.api.jarvis_routes import connections

    monkeypatch.setenv("JARVIS_DYNAMIC_MCP_ENABLED", "false")
    monkeypatch.setenv("JARVIS_COMPOSIO_ENABLED", "false")
    with pytest.raises(HTTPException) as exc_403:
        await connections.sync_composio_mcp_route(
            SimpleNamespace(tenant_id="t1", owner_id="u1"), _InMemDb()
        )
    assert exc_403.value.status_code == 403

    monkeypatch.setenv("JARVIS_DYNAMIC_MCP_ENABLED", "true")
    monkeypatch.setenv("JARVIS_COMPOSIO_ENABLED", "true")
    monkeypatch.delenv("COMPOSIO_API_KEY", raising=False)

    async def _no_key(_db: Any, _name: str) -> None:
        return None

    monkeypatch.setattr(connections, "resolve_secret", _no_key)
    with pytest.raises(HTTPException) as exc_503:
        await connections.sync_composio_mcp_route(
            SimpleNamespace(tenant_id="t1", owner_id="u1"), _InMemDb()
        )
    assert exc_503.value.status_code == 503

    # Cache invalidation on policy bump
    conn = McpConnection(
        id="mcp-1",
        tenantId="t1",
        ownerId="u1",
        slug="srv1",
        displayName="Srv 1",
        transport="streamable_http",
        endpointUrl="https://example.com/mcp",
        status="connected",
        activeGeneration=1,
        grantJson={},
    )
    mcp_loader._SNAPSHOT_CACHE["t1:u1"] = ({"mcp-1": 1}, [])
    monkeypatch.setattr(
        connections, "resolve_account_scope", lambda _a: AccountScope(tenant_id="t1", owner_id="u1")
    )
    res = await connections.update_mcp_connection_policy(
        "mcp-1",
        connections.McpPolicyUpdateRequest(trustedRiskMap={"search": "read"}),
        SimpleNamespace(tenant_id="t1", owner_id="u1"),
        _InMemDb({McpConnection: [conn]}),
    )
    assert res["activeGeneration"] == 2
    assert "t1:u1" not in mcp_loader._SNAPSHOT_CACHE
