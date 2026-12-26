"""PostgreSQL coverage for competing approval requests and durable receipts."""

from __future__ import annotations

import asyncio
import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.auth import get_current_admin
from app.db.models.jarvis import JarvisExecutionRun, JarvisProposal, JarvisToolCallEvent
from app.db.models.life_os import FinanceEntry
from app.db.models.workflow import ActionOperation
from app.services import gmail_delivery
from tests.test_jarvis_postgres import postgres_app  # noqa: F401


async def test_approval_reserves_once_and_persists_receipts(
    postgres_app: Any,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    app, engine = postgres_app()
    app.dependency_overrides[get_current_admin] = object
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    now = datetime.now(UTC)
    payload = {"amount": 10, "amountPaise": 1000}
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:24]
    send = AsyncMock(side_effect=TimeoutError)
    monkeypatch.setattr(gmail_delivery, "execute_gmail_send_proposal", send)
    try:
        async with engine.begin() as conn:
            for model in (
                JarvisProposal,
                JarvisExecutionRun,
                JarvisToolCallEvent,
                FinanceEntry,
                ActionOperation,
            ):
                await conn.run_sync(model.__table__.create)
            # Match the Prisma column type instead of ORM create_all.
            await conn.execute(
                text(
                    'ALTER TABLE "JarvisProposal" ALTER COLUMN "expiresAt" TYPE TIMESTAMP(3) '
                    "USING \"expiresAt\" AT TIME ZONE 'UTC'"
                )
            )
        async with sessions.begin() as db:
            for name, expiry, fingerprint in (
                ("current", now + timedelta(hours=1), digest),
                ("expired", now - timedelta(seconds=1), digest),
                ("changed", now + timedelta(hours=1), "stale fingerprint"),
            ):
                db.add(
                    JarvisProposal(
                        id=name,
                        source="test",
                        kind="finance_expense",
                        summary="Test expense",
                        expiresAt=expiry,
                        payload=payload,
                        payloadHash=fingerprint,
                    )
                )

            db.add(
                JarvisProposal(
                    id="mail",
                    source="test",
                    kind="gmail_send",
                    summary="Test ambiguous delivery",
                    expiresAt=now + timedelta(hours=1),
                    payload=payload,
                    payloadHash=digest,
                )
            )

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:

            async def approve(proposal_id: str):
                detail = await client.get(f"/api/jarvis/proposals/{proposal_id}")
                body = detail.json() if detail.status_code == 200 else {}
                return await client.post(
                    f"/api/jarvis/proposals/{proposal_id}/decide",
                    json={
                        "action": "approve",
                        "revision": body.get("revision") or 1,
                        "payloadHash": body.get("payloadHash") or digest,
                        "idempotencyKey": f"approve-{proposal_id}",
                    },
                )

            responses = await asyncio.gather(approve("current"), approve("current"))
            assert len([response for response in responses if response.status_code == 200]) == 1
            assert all(response.status_code in (200, 409) for response in responses)
            assert (await approve("expired")).status_code == 410
            assert (await approve("changed")).status_code == 409
            response = await approve("mail")
            assert response.json()["status"] == "queued"
            assert response.json()["success"] is True
            assert (await approve("mail")).status_code == 409
            assert send.await_count == 0
        async with sessions() as db:
            assert await gmail_delivery.dispatch_queued_gmail(db, None)
            assert not await gmail_delivery.dispatch_queued_gmail(db, None)
        assert send.await_count == 1
        async with sessions() as db:
            current = await db.get(JarvisProposal, "current")
            assert current is not None and current.status == "approved"
            assert current.executionReceipt is not None
            assert current.executionReceipt["result"]["id"]
            assert await db.scalar(select(func.count()).select_from(FinanceEntry)) == 1
            assert (await db.get(JarvisProposal, "expired")).status == "expired"
            assert (await db.get(JarvisProposal, "changed")).status == "invalidated"
            mail = await db.get(JarvisProposal, "mail")
            assert mail is not None and mail.executionReceipt["status"] == "unknown"
    finally:
        await engine.dispose()


async def test_concurrent_patch_keeps_one_winning_revision(
    postgres_app: Any,  # noqa: F811
) -> None:
    app, engine = postgres_app()
    app.dependency_overrides[get_current_admin] = object
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    now = datetime.now(UTC)
    payload = {
        "entity": "task",
        "operation": "create",
        "after": {"title": "Jarvis Test", "priority": "medium", "status": "pending"},
    }
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:24]
    try:
        async with engine.begin() as conn:
            await conn.run_sync(JarvisProposal.__table__.create)
            await conn.execute(
                text(
                    'ALTER TABLE "JarvisProposal" ALTER COLUMN "expiresAt" TYPE TIMESTAMP(3) '
                    "USING \"expiresAt\" AT TIME ZONE 'UTC'"
                )
            )
        async with sessions.begin() as db:
            db.add(
                JarvisProposal(
                    id="draft-1",
                    source="test",
                    kind="life_os_crud",
                    summary="Create task",
                    expiresAt=now + timedelta(hours=1),
                    payload=payload,
                    payloadHash=digest,
                    status="pending",
                    revision=1,
                )
            )
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:

            async def patch_title(title: str, edit_id: str):
                return await client.patch(
                    "/api/jarvis/proposals/draft-1",
                    json={
                        "baseRevision": 1,
                        "editId": edit_id,
                        "set": {"title": title},
                        "clear": [],
                    },
                )

            responses = await asyncio.gather(
                patch_title("Tab A", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
                patch_title("Tab B", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
            )
            codes = sorted(response.status_code for response in responses)
            assert codes == [200, 409]
        async with sessions() as db:
            row = await db.get(JarvisProposal, "draft-1")
            assert row is not None
            assert row.revision in {2, 3}
            title = (row.payload or {}).get("after", {}).get("title")
            assert title in {"Tab A", "Tab B"}
    finally:
        await engine.dispose()


async def test_delivery_backoff_and_abandoned_claim(
    postgres_app: Any,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, engine = postgres_app()
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    now = datetime.now(UTC)
    send = AsyncMock(return_value={"ok": False, "retryable": True})
    monkeypatch.setattr(gmail_delivery, "execute_gmail_send_proposal", send)
    try:
        async with engine.begin() as conn:
            for model in (
                JarvisProposal,
                JarvisExecutionRun,
                JarvisToolCallEvent,
                ActionOperation,
            ):
                await conn.run_sync(model.__table__.create)
        async with sessions.begin() as db:
            for proposal_id, status, age in (
                ("retry", "queued", timedelta(seconds=45)),
                ("crashed", "executing", timedelta(minutes=20)),
            ):
                db.add(
                    JarvisProposal(
                        id=proposal_id,
                        source="test",
                        kind="gmail_send",
                        summary=proposal_id,
                        expiresAt=now + timedelta(hours=1),
                        payload={},
                        payloadHash="test",
                        status=status,
                        updatedAt=now - age,
                        executionReceipt={"attempts": 2},
                    )
                )
        async with sessions() as db:
            await gmail_delivery.recover_abandoned_gmail(db)
            assert not await gmail_delivery.dispatch_queued_gmail(db, None)
            assert (await db.get(JarvisProposal, "crashed")).status == "unknown"
            retry = await db.get(JarvisProposal, "retry")
            retry.updatedAt = now - timedelta(seconds=75)
            await db.commit()
            assert await gmail_delivery.dispatch_queued_gmail(db, None)
            assert not await gmail_delivery.dispatch_queued_gmail(db, None)
            await db.refresh(retry)
            assert retry.status == "failed"
            assert retry.executionReceipt["attempts"] == 3
            assert send.await_count == 1
    finally:
        await engine.dispose()
