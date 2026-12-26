"""PostgreSQL integration tests for JARVIS v4: atomic batch rollback, duplicates, and durable resume."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from langgraph.checkpoint.memory import InMemorySaver
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.auth import get_current_admin
from app.core.utils import AccountScope
from app.db.models.jarvis import (
    JarvisExecutionRun,
    JarvisProposal,
    JarvisToolCallEvent,
    JarvisWorkflowThread,
)
from app.db.models.life_os import (
    JarvisTask,
    LifeArea,
    LifeGoal,
    TaskDependency,
    TaskSubtask,
    WorkspaceProject,
)
from app.db.models.workflow import ActionOperation
from app.services.approvals import decision as decision_service
from app.services.approvals import task_review_graph as trg
from tests.test_jarvis_postgres import postgres_app  # noqa: F401


def _task_payload(title: str) -> tuple[dict[str, Any], str]:
    payload = {
        "entity": "task",
        "operation": "create",
        "after": {"title": title, "priority": "medium", "status": "pending"},
    }
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:24]
    return payload, digest


async def _create_tables(engine: Any) -> None:
    async with engine.begin() as conn:
        for model in (
            LifeArea,
            LifeGoal,
            WorkspaceProject,
            JarvisProposal,
            JarvisExecutionRun,
            JarvisToolCallEvent,
            JarvisWorkflowThread,
            JarvisTask,
            TaskSubtask,
            TaskDependency,
            ActionOperation,
        ):
            await conn.run_sync(model.__table__.create)
        await conn.execute(
            text(
                'ALTER TABLE "JarvisProposal" ALTER COLUMN "expiresAt" TYPE TIMESTAMP(3) '
                "USING \"expiresAt\" AT TIME ZONE 'UTC'"
            )
        )


async def test_batch_item_two_failure_rolls_back_all_local_writes(
    postgres_app: Any,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, engine = postgres_app()
    app.dependency_overrides[get_current_admin] = object
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    now = datetime.now(UTC)
    real_execute = decision_service.execute_crud_proposal

    async def _fail_second(db: Any, proposal: JarvisProposal) -> dict[str, Any]:
        if proposal.id == "b-2":
            raise RuntimeError("injected item-two failure")
        return await real_execute(db, proposal)

    monkeypatch.setattr(decision_service, "execute_crud_proposal", _fail_second)

    try:
        await _create_tables(engine)
        items_payload = []
        async with sessions.begin() as db:
            for pid in ("b-1", "b-2", "b-3"):
                payload, digest = _task_payload(f"Batch {pid}")
                db.add(
                    JarvisProposal(
                        id=pid,
                        source="test",
                        kind="life_os_crud",
                        summary=f"Create {pid}",
                        expiresAt=now + timedelta(hours=1),
                        payload=payload,
                        payloadHash=digest,
                        status="pending",
                        revision=1,
                    )
                )
                items_payload.append(
                    {
                        "proposalId": pid,
                        "revision": 1,
                        "payloadHash": digest,
                        "idempotencyKey": f"idem-{pid}",
                    }
                )

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            # Duplicate proposal ID rejected before any write.
            dup = await client.post(
                "/api/jarvis/proposals/batch-decide",
                json={
                    "action": "approve",
                    "items": [items_payload[0], items_payload[0]],
                },
            )
            assert dup.status_code == 422

            # Duplicate idempotency key across distinct proposals rejected.
            dup_key = await client.post(
                "/api/jarvis/proposals/batch-decide",
                json={
                    "action": "approve",
                    "items": [
                        items_payload[0],
                        {**items_payload[1], "idempotencyKey": items_payload[0]["idempotencyKey"]},
                    ],
                },
            )
            assert dup_key.status_code == 422

            # Real failure on item 2 must abort with zero tasks and all proposals pending.
            with pytest.raises(RuntimeError, match="injected item-two failure"):
                await client.post(
                    "/api/jarvis/proposals/batch-decide",
                    json={"action": "approve", "items": items_payload},
                )

        async with sessions() as db:
            assert await db.scalar(select(func.count()).select_from(JarvisTask)) == 0
            assert await db.scalar(select(func.count()).select_from(ActionOperation)) == 0
            for pid in ("b-1", "b-2", "b-3"):
                row = await db.get(JarvisProposal, pid)
                assert row is not None and row.status == "pending"
                assert row.executionReceipt is None
    finally:
        await engine.dispose()


async def test_conflicting_idempotency_header_rejected(
    postgres_app: Any,  # noqa: F811
) -> None:
    app, engine = postgres_app()
    app.dependency_overrides[get_current_admin] = object
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    now = datetime.now(UTC)
    payload, digest = _task_payload("Header conflict task")
    try:
        await _create_tables(engine)
        async with sessions.begin() as db:
            db.add(
                JarvisProposal(
                    id="hdr-1",
                    source="test",
                    kind="life_os_crud",
                    summary="Create header task",
                    expiresAt=now + timedelta(hours=1),
                    payload=payload,
                    payloadHash=digest,
                    status="pending",
                    revision=1,
                )
            )
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.post(
                "/api/jarvis/proposals/hdr-1/decide",
                headers={"X-Idempotency-Key": "header-key"},
                json={
                    "action": "approve",
                    "revision": 1,
                    "payloadHash": digest,
                    "idempotencyKey": "body-key",
                },
            )
            assert resp.status_code == 409
        async with sessions() as db:
            assert await db.scalar(select(func.count()).select_from(JarvisTask)) == 0
    finally:
        await engine.dispose()


async def test_durable_resume_pending_recovers_verified_and_mismatch(
    postgres_app: Any,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, engine = postgres_app()
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    now = datetime.now(UTC)
    monkeypatch.setenv("LANGGRAPH_TASK_REVIEW", "true")
    monkeypatch.setattr(trg, "DURABLE_REVIEW_UNAVAILABLE", False)
    saver = InMemorySaver()
    monkeypatch.setattr(trg, "CHECKPOINTER", saver)
    monkeypatch.setattr(trg, "GRAPH", trg.compile_task_review_graph(saver))

    try:
        await _create_tables(engine)
        scope = AccountScope("default", "default")
        async with sessions.begin() as db:
            for pid, task_id, saved_priority in (
                ("p-match", "task-match", "high"),
                ("p-diff", "task-diff", "low"),
            ):
                payload = {
                    "entity": "task",
                    "operation": "create",
                    "after": {"title": f"Task {pid}", "priority": "high", "status": "pending"},
                }
                digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[
                    :24
                ]
                db.add(
                    JarvisTask(
                        id=task_id,
                        tenantId=scope.tenant_id,
                        ownerId=scope.owner_id,
                        title=f"Task {pid}",
                        priority=saved_priority,
                        status="pending",
                    )
                )
                db.add(
                    JarvisProposal(
                        id=pid,
                        tenantId=scope.tenant_id,
                        ownerId=scope.owner_id,
                        source="test",
                        kind="life_os_crud",
                        summary=f"Create {pid}",
                        expiresAt=now + timedelta(hours=1),
                        payload=payload,
                        payloadHash=digest,
                        status="approved",
                        revision=1,
                        executionReceipt={
                            "action": "approve",
                            "status": "approved",
                            "result": {"ok": True, "id": task_id},
                        },
                    )
                )
                thread = JarvisWorkflowThread(
                    threadId=f"thread-{pid}",
                    tenantId=scope.tenant_id,
                    ownerId=scope.owner_id,
                    proposalId=pid,
                    workflowVersion=trg.WORKFLOW_VERSION,
                    status="readback_pending" if pid == "p-match" else "resume_pending",
                    decisionId=f"dec-{pid}",
                )
                db.add(thread)
                await trg.get_compiled_graph().ainvoke(
                    {"proposal_id": pid, "revision": 1, "executed": False, "verified": False},
                    config={"configurable": {"thread_id": f"thread-{pid}"}},
                )

        async with sessions() as db:
            recovered = await trg.recover_pending_task_reviews(db)
            by_thread = {row["threadId"]: row for row in recovered}
            assert by_thread["thread-p-match"]["status"] == "verified"
            assert by_thread["thread-p-match"]["verified"] is True
            assert by_thread["thread-p-diff"]["status"] == "mismatch"
            assert by_thread["thread-p-diff"]["verified"] is False
            assert by_thread["thread-p-diff"]["diffs"][0]["field"] == "priority"

        # Second sweep finds nothing left to recover (idempotent).
        async with sessions() as db:
            assert await trg.recover_pending_task_reviews(db) == []
    finally:
        await engine.dispose()
