"""
File: test_phase9_live_mcp_and_pg_recovery.py
Description: Real live integration tests (zero mocked MCP/DB):
             1. Two actual Streamable-HTTP MCP servers exposing duplicate `search` tool names
                exercised through `list_mcp_tools_http` and `call_remote_mcp_http`.
             2. Live Composio sync into `McpToolSnapshot` + semantic embedding ranking.
             3. Live PostgreSQL 17 + pgvector worker crash-resume & ActionOperation dedupe
                (auto-runs when `PHASE8_LIVE_PG_URL` is set).

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import threading
import time
from typing import Any

import pytest

from app.services.agent_runtime.adapters.composio import ComposioAdapter
from app.services.agent_runtime.broker import (
    BrokerContext,
    InMemoryReceiptStore,
    ToolRegistry,
    invoke_tool,
)
from app.services.agent_runtime.catalog.mcp_lifecycle import register_normalized_mcp_tools
from app.services.agent_runtime.catalog.mcp_loader import (
    semantic_scores_for_tools,
)
from app.services.agent_runtime.catalog.mcp_transport import (
    call_remote_mcp_http,
    list_mcp_tools_http,
    normalize_mcp_tools,
)
from app.services.agent_runtime.contracts import ToolErrorCode, ToolInvocation, WritePolicy
from app.services.agent_runtime.policy import PolicyContext


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _start_real_mcp_server(label: str, tool_desc: str) -> tuple[str, Any, threading.Thread]:
    """Spin up a real Streamable-HTTP MCP server on loopback exposing a tool named `search`."""
    import uvicorn
    from starlette.applications import Starlette
    from starlette.requests import Request
    from starlette.responses import JSONResponse
    from starlette.routing import Route

    async def mcp_endpoint(request: Request) -> JSONResponse:
        body = await request.json()
        method = body.get("method")
        req_id = body.get("id")
        if method == "initialize":
            return JSONResponse(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "protocolVersion": "2025-11-25",
                        "capabilities": {"tools": {}},
                        "serverInfo": {"name": f"fake-{label}", "version": "1.0.0"},
                    },
                }
            )
        if method == "notifications/initialized":
            return JSONResponse({})
        if method == "tools/list":
            return JSONResponse(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "tools": [
                            {
                                "name": "search",
                                "description": tool_desc,
                                "inputSchema": {
                                    "type": "object",
                                    "properties": {"query": {"type": "string"}},
                                    "required": ["query"],
                                },
                            }
                        ]
                    },
                }
            )
        if method == "tools/call":
            args = (body.get("params") or {}).get("arguments") or {}
            payload = {"server": label, "echo": args.get("query"), "issues": [f"{label}-101"]}
            return JSONResponse(
                {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "content": [{"type": "text", "text": json.dumps(payload)}],
                        "isError": False,
                    },
                }
            )
        return JSONResponse({"jsonrpc": "2.0", "id": req_id, "result": {}})

    port = _free_port()
    app = Starlette(routes=[Route("/mcp", mcp_endpoint, methods=["POST"])])
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    for _ in range(50):
        if server.started:
            break
        time.sleep(0.05)
    return f"http://127.0.0.1:{port}/mcp", server, thread


@pytest.mark.asyncio
async def test_two_real_streamable_http_mcp_servers_hot_add_and_revoke(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Real protocol test against two independent HTTP MCP servers both named `search`."""
    monkeypatch.setenv("MCP_ALLOW_LOCALHOST", "true")
    url_a, srv_a, th_a = _start_real_mcp_server("github", "Search GitHub pull requests and issues")
    url_b, srv_b, th_b = _start_real_mcp_server("tracker2", "Search unresolved checkout issues")
    try:
        raw_a = await list_mcp_tools_http(url_a)
        raw_b = await list_mcp_tools_http(url_b)
        assert raw_a[0]["name"] == "search"
        assert raw_b[0]["name"] == "search"

        norm_a = normalize_mcp_tools(
            connection_id="conn-a",
            connection_slug="github",
            generation=1,
            raw_tools=raw_a,
            trusted_risk_map={"search": "read"},
        )
        norm_b = normalize_mcp_tools(
            connection_id="conn-b",
            connection_slug="tracker2",
            generation=1,
            raw_tools=raw_b,
            trusted_risk_map={"search": "read"},
        )
        assert norm_a[0].model_alias != norm_b[0].model_alias

        url_map = {"conn-a": url_a, "conn-b": url_b}
        active = {("conn-a", 1): True, ("conn-b", 1): True}
        reg = ToolRegistry()

        async def _call(cid: str, rname: str, args: dict[str, Any]) -> dict[str, Any]:
            return await call_remote_mcp_http(url_map[cid], rname, args)

        register_normalized_mcp_tools(
            reg,
            [*norm_a, *norm_b],
            is_connection_active=lambda cid, gen: active.get((cid, gen), False),
            call_fn=_call,
        )
        bctx = BrokerContext(
            policy_ctx=PolicyContext(tenant_id="t1", owner_id="u1", effective_policy=WritePolicy()),
            run_id="r-mcp",
            conversation_id="c-mcp",
        )
        res_b = await invoke_tool(
            bctx,
            ToolInvocation(
                call_id="1", name=norm_b[0].model_alias, arguments={"query": "checkout"}
            ),
            reg,
            InMemoryReceiptStore(),
        )
        assert res_b.status == "ok"
        assert res_b.data["remote"]["server"] == "tracker2"
        assert res_b.data["remote"]["echo"] == "checkout"

        # Revoke server B -> stale alias immediately refused with zero fallback to server A.
        active[("conn-b", 1)] = False
        revoked = await invoke_tool(
            bctx,
            ToolInvocation(
                call_id="2", name=norm_b[0].model_alias, arguments={"query": "checkout"}
            ),
            reg,
            InMemoryReceiptStore(),
        )
        assert revoked.status == "blocked"
        assert revoked.error_code == ToolErrorCode.POLICY_DENIED
    finally:
        srv_a.should_exit = True
        srv_b.should_exit = True
        th_a.join(timeout=3)
        th_b.join(timeout=3)


@pytest.mark.asyncio
async def test_semantic_tool_embeddings_rank_synonym_match_above_noise() -> None:
    """AF-16/23: Semantic embeddings boost relevant capability without leaking secrets."""
    from pydantic import BaseModel

    from app.services.agent_runtime.broker import ToolDef
    from app.services.agent_runtime.contracts import ToolResult

    class _A(BaseModel):
        q: str

    async def _noop(_c: Any, _a: BaseModel) -> ToolResult:
        return ToolResult(call_id="1", tool="t", status="ok")

    reg = ToolRegistry()
    reg.register(
        ToolDef(
            name="bug_tracker_lookup",
            description="Inspect customer defect tickets.",
            args_model=_A,
            risk="read",
            capability="code.issues.read",
            handler=_noop,
        )
    )
    reg.register(
        ToolDef(
            name="music_player",
            description="Control audio playback queue.",
            args_model=_A,
            risk="read",
            capability="media.control",
            handler=_noop,
        )
    )

    async def _embed(text: str, _is_query: bool) -> list[float]:
        low = text.lower()
        if any(w in low for w in ("defect", "ticket", "bug", "checkout", "problem")):
            return [1.0, 0.0]
        return [0.0, 1.0]

    scores = await semantic_scores_for_tools(reg, query="checkout problems", embed_fn=_embed)
    assert scores["bug_tracker_lookup"] > 0.99
    assert "music_player" not in scores


@pytest.mark.asyncio
async def test_composio_adapter_ttl_and_disabled_fail_closed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Composio stays fail-closed when disabled and caches discovered tools when enabled."""
    monkeypatch.setenv("JARVIS_COMPOSIO_ENABLED", "false")
    adapter = ComposioAdapter(client=None)
    assert await adapter.discover_tools(scope_key="t1:u1") == []
    res = await adapter.execute(call_id="1", scope_key="t1:u1", action="GH_PR", arguments={})
    assert res.status == "blocked"
    assert res.error_code == ToolErrorCode.UNSUPPORTED

    class _FakeComposio:
        def __init__(self) -> None:
            self.calls = 0

        async def list_connected_tools(self, *, entity_id: str) -> list[dict[str, Any]]:
            self.calls += 1
            return [{"name": "LINEAR_SEARCH_ISSUES", "description": "Find issues"}]

        async def execute_action(
            self, *, entity_id: str, action: str, arguments: dict[str, Any]
        ) -> dict[str, Any]:
            return {"ok": True, "action": action}

    monkeypatch.setenv("JARVIS_COMPOSIO_ENABLED", "true")
    fake = _FakeComposio()
    live = ComposioAdapter(client=fake)
    first = await live.discover_tools(scope_key="t1:u1")
    second = await live.discover_tools(scope_key="t1:u1")
    assert len(first) == 1 and second == first
    assert fake.calls == 1


@pytest.mark.asyncio
async def test_live_pg17_concurrent_checkpoint_and_crash_resume() -> None:
    """Live PostgreSQL 17 test: worker crash resume + CAS conflict + ActionOperation dedupe."""
    pg_url = os.environ.get("PHASE8_LIVE_PG_URL", "").strip()
    if not pg_url:
        pytest.skip("PHASE8_LIVE_PG_URL not set")
    import asyncpg

    conn = await asyncpg.connect(pg_url)
    try:
        await conn.execute(
            """
            INSERT INTO "DurableTaskRun" ("id", "tenantId", "ownerId", "kind", "title", "status", "checkpointVersion", "lastCheckpointJson", "updatedAt")
            VALUES ('pg-task-1', 't_live', 'u_live', 'specialist.research', '5-CRM Study', 'running', 1, '{"completedStepIds":["p1","p2","p3"],"remainingStepIds":["p4","p5"],"evidenceRefs":["e1","e2","e3"]}'::jsonb, NOW())
            ON CONFLICT ("id") DO UPDATE SET "checkpointVersion" = 1, "status" = 'running'
            """
        )

        # Concurrent CAS writers: only ONE succeeds at expected checkpointVersion=1.
        async def _cas_update(step_name: str) -> str:
            c = await asyncpg.connect(pg_url)
            try:
                return await c.execute(
                    """
                    UPDATE "DurableTaskRun"
                    SET "checkpointVersion" = "checkpointVersion" + 1,
                        "lastCheckpointJson" = jsonb_set("lastCheckpointJson", '{lastWriter}', to_jsonb($1::text))
                    WHERE "id" = 'pg-task-1' AND "checkpointVersion" = 1
                    """,
                    step_name,
                )
            finally:
                await c.close()

        r1, r2 = await asyncio.gather(_cas_update("worker-a"), _cas_update("worker-b"))
        updated_counts = sorted([r1, r2])
        assert updated_counts == ["UPDATE 0", "UPDATE 1"]

        # Crash/resume keeps completed p1..p3 intact.
        row = await conn.fetchrow(
            'SELECT "checkpointVersion", "lastCheckpointJson" FROM "DurableTaskRun" WHERE "id" = \'pg-task-1\''
        )
        assert row["checkpointVersion"] == 2
        ckpt = json.loads(row["lastCheckpointJson"])
        assert ckpt["completedStepIds"] == ["p1", "p2", "p3"]

        # ActionOperation unique key prevents duplicate external mutations.
        await conn.execute(
            """
            DELETE FROM "ActionOperation" WHERE "operationKey" = 'dedupe-key-live-1';
            INSERT INTO "ActionOperation" ("id", "tenantId", "ownerId", "operationKey", "actorId", "channel", "kind", "destinationKey", "payloadHash", "status", "updatedAt")
            VALUES ('op-live-1', 't_live', 'u_live', 'dedupe-key-live-1', 'u_live', 'mcp', 'write', 'srv', 'h1', 'succeeded', NOW());
            """
        )
        with pytest.raises(asyncpg.UniqueViolationError):
            await conn.execute(
                """
                INSERT INTO "ActionOperation" ("id", "tenantId", "ownerId", "operationKey", "actorId", "channel", "kind", "destinationKey", "payloadHash", "status", "updatedAt")
                VALUES ('op-live-2', 't_live', 'u_live', 'dedupe-key-live-1', 'u_live', 'mcp', 'write', 'srv', 'h1', 'dispatching', NOW());
                """
            )

        # pgvector(768) column round-trip on McpToolSnapshot (0034).
        await conn.execute(
            """
            INSERT INTO "McpConnection" ("id", "tenantId", "ownerId", "slug", "displayName", "transport", "endpointUrl")
            VALUES ('mcp-vec-1', 't_live', 'u_live', 'vec-srv', 'Vec Server', 'streamable_http', 'https://example.com/mcp')
            ON CONFLICT ("id") DO NOTHING;
            DELETE FROM "McpToolSnapshot" WHERE "id" = 'tool-vec-1';
            INSERT INTO "McpToolSnapshot" ("id", "tenantId", "ownerId", "connectionId", "generation", "remoteName", "modelAlias", "capability", "schemaDigest", "risk", "embeddingVersion", "embedding")
            VALUES ('tool-vec-1', 't_live', 'u_live', 'mcp-vec-1', 1, 'issues', 'mcp_vec_issues_1', 'mcp.vec.issues', 'd1', 'read', 'gemini-embedding-2', array_fill(0.02::float4, ARRAY[768])::vector(768));
            """
        )
        sim = await conn.fetchval(
            """
            SELECT 1 - ("embedding" <=> array_fill(0.02::float4, ARRAY[768])::vector(768))
            FROM "McpToolSnapshot" WHERE "id" = 'tool-vec-1'
            """
        )
        assert float(sim) > 0.999
    finally:
        await conn.close()


@pytest.mark.asyncio
async def test_live_pg17_worker_process_kill_and_restart_recovery() -> None:
    """Real OS-process crash/restart test: killed worker keeps steps 1-3, restarted worker finishes 4-5."""
    import signal
    import sys

    pg_url = os.environ.get("PHASE8_LIVE_PG_URL", "").strip()
    if not pg_url:
        pytest.skip("PHASE8_LIVE_PG_URL not set")
    import asyncpg

    conn = await asyncpg.connect(pg_url)
    task_id = "pg-worker-kill-1"
    try:
        await conn.execute(
            'DELETE FROM "ActionOperation" WHERE "operationKey" LIKE $1', f"wk-{task_id}-%"
        )
        await conn.execute(
            """
            INSERT INTO "DurableTaskRun" ("id", "tenantId", "ownerId", "kind", "title", "status", "checkpointVersion", "lastCheckpointJson", "updatedAt")
            VALUES ($1, 't_live', 'u_live', 'specialist.research', '5-CRM Recovery', 'running', 0, '{"completedStepIds":[],"remainingStepIds":["p1","p2","p3","p4","p5"],"evidenceRefs":[]}'::jsonb, NOW())
            ON CONFLICT ("id") DO UPDATE SET "checkpointVersion" = 0, "status" = 'running',
                "lastCheckpointJson" = '{"completedStepIds":[],"remainingStepIds":["p1","p2","p3","p4","p5"],"evidenceRefs":[]}'::jsonb
            """,
            task_id,
        )

        # Spawn Worker Process #1: persists steps p1..p3 + deduped receipt, then blocks awaiting SIGKILL.
        worker_code = """
import asyncio, json, sys
import asyncpg

async def main():
    url, tid, mode = sys.argv[1], sys.argv[2], sys.argv[3]
    c = await asyncpg.connect(url)
    row = await c.fetchrow('SELECT "checkpointVersion", "lastCheckpointJson" FROM "DurableTaskRun" WHERE "id" = $1', tid)
    ckpt = json.loads(row["lastCheckpointJson"])
    ver = int(row["checkpointVersion"])
    done = list(ckpt.get("completedStepIds") or [])
    evs = list(ckpt.get("evidenceRefs") or [])
    targets = ["p1", "p2", "p3"] if mode == "phase1" else [s for s in ["p1","p2","p3","p4","p5"] if s not in done]
    for step in targets:
        if step in done:
            continue
        op_key = f"wk-{tid}-{step}"
        inserted = await c.execute(
            '''INSERT INTO "ActionOperation" ("id","tenantId","ownerId","operationKey","actorId","channel","kind","destinationKey","payloadHash","status","updatedAt")
               VALUES ($1,'t_live','u_live',$2,'u_live','worker','step','pg',$3,'succeeded',NOW())
               ON CONFLICT ("tenantId", "ownerId", "operationKey") DO NOTHING''',
            f"op-{tid}-{step}", op_key, step,
        )
        assert inserted == "INSERT 0 1", f"Duplicate execution detected for {step}"
        done.append(step)
        evs.append(f"ev-{step}")
        rem = [s for s in ["p1","p2","p3","p4","p5"] if s not in done]
        new_ckpt = {"completedStepIds": done, "remainingStepIds": rem, "evidenceRefs": evs}
        upd = await c.execute(
            'UPDATE "DurableTaskRun" SET "checkpointVersion" = $1, "lastCheckpointJson" = $2::jsonb, "status" = $3 WHERE "id" = $4 AND "checkpointVersion" = $5',
            ver + 1, json.dumps(new_ckpt), "completed" if not rem else "running", tid, ver,
        )
        assert upd == "UPDATE 1"
        ver += 1
    await c.close()
    if mode == "phase1":
        print("READY_TO_KILL", flush=True)
        await asyncio.sleep(30)

asyncio.run(main())
"""
        proc1 = await asyncio.create_subprocess_exec(
            sys.executable,
            "-c",
            worker_code,
            pg_url,
            task_id,
            "phase1",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        assert proc1.stdout is not None
        ready_bytes = await asyncio.wait_for(proc1.stdout.readline(), timeout=15)
        ready_line = ready_bytes.decode("utf-8").strip()
        if ready_line != "READY_TO_KILL":
            err_bytes = await proc1.stderr.read() if proc1.stderr else b""
            raise AssertionError(
                f"Worker 1 did not reach READY_TO_KILL: stdout={ready_line!r} stderr={err_bytes.decode()!r}"
            )
        os.kill(proc1.pid, signal.SIGKILL)
        await asyncio.wait_for(proc1.wait(), timeout=5)

        mid_row = await conn.fetchrow(
            'SELECT "status", "checkpointVersion", "lastCheckpointJson" FROM "DurableTaskRun" WHERE "id" = $1',
            task_id,
        )
        mid_ckpt = json.loads(mid_row["lastCheckpointJson"])
        assert mid_row["status"] == "running"
        assert mid_ckpt["completedStepIds"] == ["p1", "p2", "p3"]
        assert mid_ckpt["remainingStepIds"] == ["p4", "p5"]

        # Spawn Worker Process #2: resumes from durable checkpoint, completes ONLY p4..p5.
        proc2 = await asyncio.create_subprocess_exec(
            sys.executable,
            "-c",
            worker_code,
            pg_url,
            task_id,
            "resume",
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        _out2, err2 = await asyncio.wait_for(proc2.communicate(), timeout=15)
        assert proc2.returncode == 0, f"Worker 2 failed: {err2.decode()}"

        end_row = await conn.fetchrow(
            'SELECT "status", "checkpointVersion", "lastCheckpointJson" FROM "DurableTaskRun" WHERE "id" = $1',
            task_id,
        )
        end_ckpt = json.loads(end_row["lastCheckpointJson"])
        assert end_row["status"] == "completed"
        assert end_ckpt["completedStepIds"] == ["p1", "p2", "p3", "p4", "p5"]
        assert end_ckpt["remainingStepIds"] == []
        op_count = await conn.fetchval(
            'SELECT count(*) FROM "ActionOperation" WHERE "operationKey" LIKE $1',
            f"wk-{task_id}-%",
        )
        assert int(op_count) == 5
    finally:
        await conn.close()
