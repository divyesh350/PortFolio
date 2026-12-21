"""JARVIS API integration against disposable PostgreSQL schemas."""

from __future__ import annotations

import asyncio
import os
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.browser import router as browser_router
from app.api.jarvis import router as jarvis_router
from app.core.auth import get_current_admin
from app.db.models.jarvis import CandidateApplyProfile, JarvisExecutionRun, JarvisToolCallEvent
from app.db.session import get_db_session
from app.services.telemetry_bus import request_run_cancel, start_run

PROFILE = "/api/browser/candidate-profile"
FIXTURE = {
    "fullName": "Synthetic Test User",
    "phone": "+91 test phone string",
    "yearsExperience": "0",
    "targetSalaryMin": "5,00,000",
    "targetRoles": "Node.js Developer, AI Full-Stack Developer",
    "preferredLocations": "Bengaluru, Ahmedabad",
    "workModes": "Remote, Hybrid, On-site",
    "customAnswersJson": {"Hidden question": "Synthetic hidden answer"},
}


@pytest.fixture
async def postgres_app():
    url = os.environ.get("JARVIS_TEST_POSTGRES_URL")
    if not url:
        pytest.skip("Set JARVIS_TEST_POSTGRES_URL to a disposable PostgreSQL instance")
    schema = f"profile_test_{uuid4().hex}"
    engine = create_async_engine(url)
    async with engine.begin() as conn:
        await conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    await engine.dispose()

    def make_app():
        scoped = create_async_engine(url, connect_args={"server_settings": {"search_path": schema}})
        sessions = async_sessionmaker(scoped, expire_on_commit=False)

        async def session():
            async with sessions() as db:
                yield db

        app = FastAPI()
        app.include_router(browser_router)
        app.include_router(jarvis_router)
        app.dependency_overrides[get_db_session] = session
        app.dependency_overrides[get_current_admin] = lambda: None
        return app, scoped

    try:
        yield make_app
    finally:
        try:
            async with engine.begin() as conn:
                await conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        finally:
            await engine.dispose()


async def test_profile_restart_and_concurrent_saves(postgres_app) -> None:
    app, scoped = postgres_app()
    try:
        async with scoped.begin() as conn:
            await conn.run_sync(CandidateApplyProfile.__table__.create)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as tab:
            assert (await tab.get(PROFILE)).status_code == 401
            assert (await tab.put(PROFILE, json=FIXTURE)).status_code == 401
            app.dependency_overrides[get_current_admin] = object
            version = (await tab.get(PROFILE)).json()["version"]
            saved = await tab.put(PROFILE, json={**FIXTURE, "version": version})
            assert saved.status_code == 200
            persisted = saved.json()
            assert persisted == (await tab.get(PROFILE)).json()
            assert persisted["targetSalaryMin"] == 500000
            assert persisted["yearsExperience"] == 0
            assert persisted["targetRoles"] == ["Node.js Developer", "AI Full-Stack Developer"]
            assert persisted["preferredLocations"] == ["Bengaluru", "Ahmedabad"]
            assert persisted["workModes"] == ["Remote", "Hybrid", "On-site"]
            invalid = await tab.put(
                PROFILE, json={"version": persisted["version"], "targetSalaryMin": "5,0,000"}
            )
            assert invalid.status_code == 422
            assert (await tab.get(PROFILE)).json() == persisted

        await scoped.dispose()
        app, scoped = postgres_app()
        app.dependency_overrides[get_current_admin] = object
        transport = ASGITransport(app=app)
        async with (
            AsyncClient(transport=transport, base_url="http://test") as first,
            AsyncClient(transport=transport, base_url="http://test") as second,
        ):
            assert (await first.get(PROFILE)).json() == persisted
            assert (await second.get(PROFILE)).json() == persisted
            saves = await asyncio.gather(
                first.put(PROFILE, json={"version": persisted["version"], "location": "Bengaluru"}),
                second.put(
                    PROFILE, json={"version": persisted["version"], "location": "Ahmedabad"}
                ),
            )
            assert sorted(response.status_code for response in saves) == [200, 409]
            winner = next(response.json() for response in saves if response.status_code == 200)
            assert (await first.get(PROFILE)).json() == winner
            assert winner["version"] == persisted["version"] + 1
            assert winner["customAnswersJson"] == FIXTURE["customAnswersJson"]
    finally:
        await scoped.dispose()


async def test_replay_events_recovers_only_requested_run(postgres_app) -> None:
    app, scoped = postgres_app()
    app.dependency_overrides[get_current_admin] = object
    try:
        async with scoped.begin() as conn:
            await conn.run_sync(JarvisExecutionRun.__table__.create)
            await conn.run_sync(JarvisToolCallEvent.__table__.create)
        sessions = async_sessionmaker(scoped)
        async with sessions.begin() as db:
            db.add_all(
                [
                    JarvisExecutionRun(id=run_id, triggerType="chat", title=run_id)
                    for run_id in ("first", "other")
                ]
            )
            await db.flush()
            for run_id, sequence in (("first", 1), ("first", 2), ("other", 2), ("first", 3)):
                db.add(
                    JarvisToolCallEvent(
                        runId=run_id,
                        sequence=sequence,
                        eventType="tool_done",
                        regionId="ops",
                        summary="Test progress",
                    )
                )

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            url = "/api/jarvis/runs/first/events"
            first = (await client.get(url, params={"afterSequence": 1, "limit": 1})).json()
            assert first["hasMore"]
            assert first["nextSequence"] == 2
            page = (await client.get(url, params={"afterSequence": first["nextSequence"]})).json()
            assert not page["hasMore"]
            assert [(event["runId"], event["sequence"]) for event in page["events"]] == [
                ("first", 3)
            ]
            assert (await client.get("/api/jarvis/runs/missing/events")).status_code == 404
    finally:
        await scoped.dispose()


async def test_cancelled_execution_survives_new_session_and_isolates_other_runs(
    postgres_app,
) -> None:
    _, scoped = postgres_app()
    try:
        async with scoped.begin() as conn:
            await conn.run_sync(JarvisExecutionRun.__table__.create)
        sessions = async_sessionmaker(scoped, expire_on_commit=False)
        async with sessions() as worker, sessions() as sibling, sessions() as controller:
            cancelled = await start_run(worker, None, trigger_type="chat", title="Cancel this")
            unaffected = await start_run(sibling, None, trigger_type="chat", title="Preserve this")
            cancelled_id = cancelled.run.id
            unaffected_id = unaffected.run.id

            assert not await cancelled.cancellation_requested()
            result = await request_run_cancel(controller, None, run_id=cancelled_id)
            assert [run["id"] for run in result] == [cancelled_id]
            assert await cancelled.cancellation_requested()
            assert not await unaffected.cancellation_requested()

            # A late completion must preserve the cancellation already committed by another client.
            assert (await cancelled.finish("completed")).status == "cancelled"
            assert (await unaffected.finish("completed")).status == "completed"
            assert await request_run_cancel(controller, None, run_id=unaffected_id) == []

        async with sessions() as independent:
            row = await independent.get(JarvisExecutionRun, cancelled_id)
            assert row is not None and row.status == "cancelled"
            assert row.endedAt is not None
    finally:
        await scoped.dispose()


async def test_career_concurrent_first_load(postgres_app):
    from pathlib import Path

    from app.db.models.cms import ResumeDocument
    from app.db.models.jarvis import JobApplication

    app, engine = postgres_app()
    app.dependency_overrides[get_current_admin] = object
    migrations = Path(__file__).parents[2] / "prisma" / "migrations"
    try:
        async with engine.begin() as conn:
            for prefix, statement in [
                ("20261215150000", 'CREATE TABLE IF NOT EXISTS "CandidateApplyProfile"'),
                ("20261217000000", 'ALTER TABLE "CandidateApplyProfile"'),
                ("20261218000000", 'ALTER TABLE "CandidateApplyProfile"'),
            ]:
                sql = next(migrations.glob(f"{prefix}*/migration.sql")).read_text()
                await conn.execute(text(statement + sql.split(statement, 1)[1].split(";")[0]))
            # Apply the candidate columns introduced by the Wave 1 migration.
            sql = next(migrations.glob("20261221120000*/migration.sql")).read_text()
            for prefix in [
                'ALTER TABLE "CandidateApplyProfile"',
                'CREATE UNIQUE INDEX IF NOT EXISTS "CandidateApplyProfile_tenant_owner_key"',
            ]:
                await conn.execute(text(prefix + sql.split(prefix, 1)[1].split(";")[0]))
            for model in (ResumeDocument, JobApplication):
                await conn.run_sync(model.__table__.create)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            profile, jobs = await asyncio.gather(
                client.get(PROFILE), client.get("/api/browser/jobs")
            )
            assert profile.json()["version"] == 1
            assert jobs.json()["jobs"] == []
            assert jobs.json()["readiness"]["readyForDrafting"] is False
            async with engine.begin() as conn:
                await conn.execute(text('ALTER TABLE "CandidateApplyProfile" DROP COLUMN version'))
                await conn.execute(
                    JobApplication.__table__.insert().values(
                        company="Example",
                        role="Developer",
                        dedupeHash="test",
                        tenantId="default",
                        ownerId="default",
                    )
                )
            assert (await client.get(PROFILE)).status_code == 503
            degraded = (await client.get("/api/browser/jobs")).json()
            assert degraded["readiness"] is None
            assert degraded["jobs"][0]["company"] == "Example"
            repair = next(migrations.glob("20261219000000*/migration.sql")).read_text()
            async with engine.begin() as conn:
                await conn.execute(
                    text('ALTER TABLE "CandidateApplyProfile" DROP COLUMN "targetRoles"')
                )
                await conn.execute(
                    text("""UPDATE "CandidateApplyProfile" SET "fullName"='Existing'""")
                )
                await conn.execute(text(repair))
            restored = (await client.get(PROFILE)).json()
            assert restored["fullName"] == "Existing" and restored["version"] == 1
            saved = await client.put(PROFILE, json={**FIXTURE, "version": 1})
            assert saved.status_code == 200 and saved.json()["version"] == 2
            async with engine.begin() as conn:
                await conn.execute(text(repair))
            assert (await client.get(PROFILE)).json() == saved.json()
            assert (await client.get("/api/browser/jobs")).json()["readiness"] is not None
            assert (await client.put(PROFILE, json={"version": 1})).status_code == 409
            async with engine.begin() as conn:
                await conn.execute(text('DROP TABLE "CandidateApplyProfile"'))
            assert (await client.get(PROFILE)).status_code == 503
            async with engine.begin() as conn:
                await conn.execute(text(repair))
                for prefix in [
                    'ALTER TABLE "CandidateApplyProfile"',
                    'CREATE UNIQUE INDEX IF NOT EXISTS "CandidateApplyProfile_tenant_owner_key"',
                ]:
                    await conn.execute(text(prefix + sql.split(prefix, 1)[1].split(";")[0]))
            assert (await client.get(PROFILE)).json()["version"] == 1
    finally:
        await engine.dispose()


async def test_separate_workspace_credentials_and_profiles(postgres_app, monkeypatch):
    from app.core.utils import account_context
    from app.db.models.jarvis import GmailTriageItem, GoogleOAuthCredential, JarvisSettings
    from app.services import gmail_monitor as gm
    from app.services.candidate_profile import get_or_create_candidate_profile

    _, engine = postgres_app()
    monkeypatch.setattr(gm, "_auth_secret", lambda: "test" * 12)
    try:
        async with engine.begin() as conn:
            for model in (
                CandidateApplyProfile,
                JarvisSettings,
                GoogleOAuthCredential,
                GmailTriageItem,
            ):
                await conn.run_sync(model.__table__.create)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            for user in ("a", "b"):
                with account_context("tenant", user):
                    profile = await get_or_create_candidate_profile(db)
                    assert not profile.fullName
                    profile.fullName = user
                    cred = await gm.save_google_tokens(
                        db,
                        email="shared@example.org",
                        provider_id="id",
                        access_token=user,
                        refresh_token=None,
                        expires_in=3600,
                        scopes=["gmail.readonly"],
                    )
                    db.add(
                        GmailTriageItem(
                            tenantId="tenant",
                            ownerId=user,
                            googleCredentialId=cred.id,
                            gmailMessageId="same",
                            sender=user,
                            subject="Hi",
                            receivedAt=cred.expiresAt,
                        )
                    )
                    await db.commit()
            for user in ("a", "b"):
                with account_context("tenant", user):
                    assert (await get_or_create_candidate_profile(db)).fullName == user
                    assert (await gm.get_valid_google_access_token(db))[0] == user
                    assert [row.sender for row in await db.scalars(gm.inbox_query())] == [user]
            with account_context("other", "a"):
                assert (await gm.get_valid_google_access_token(db)) == (None, None)
    finally:
        await engine.dispose()


async def test_telegram_round_trip_replay_and_unlink(postgres_app, monkeypatch):
    from unittest.mock import AsyncMock

    from app.api import telegram as tg
    from app.core.security import AdminSessionPayload
    from app.db.models.platform import TelegramLink, TelegramLinkCode, TelegramUpdateReceipt
    from app.services import background_agents

    app, engine = postgres_app()
    app.include_router(tg.router)
    app.dependency_overrides[get_current_admin] = lambda: AdminSessionPayload(
        sub="tester", email="demo@example.org", name="Test", role="owner"
    )
    monkeypatch.setattr(tg, "credentials", AsyncMock(return_value=("42:test", "123", "secret")))
    send = AsyncMock(return_value={"message_id": 4})
    monkeypatch.setattr(tg, "telegram", send)
    tasks = AsyncMock(return_value=[{"title": "Research", "state": "Ready"}])
    monkeypatch.setattr(background_agents, "recent_tasks", tasks)
    try:
        async with engine.begin() as conn:
            for model in (TelegramLink, TelegramLinkCode, TelegramUpdateReceipt):
                await conn.run_sync(model.__table__.create)
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test/api/telegram/"
        ) as client:

            async def inbound(uid, command):
                return (
                    await client.post(
                        "webhook",
                        headers={"X-Telegram-Bot-Api-Secret-Token": "secret"},
                        json={
                            "update_id": uid,
                            "message": {
                                "chat": {"id": 123, "type": "private"},
                                "from": {"id": 123},
                                "text": command,
                            },
                        },
                    )
                ).json()

            assert (await client.post("test")).status_code == 200
            cmd = send.await_args.kwargs["text"].splitlines()[-1]
            assert "Verified" in (await inbound(1, cmd))["text"]
            assert (await inbound(1, cmd))["status"] == "duplicate"
            assert (await inbound(2, cmd))["status"] == "ignored"
            assert "Ready" in (await inbound(3, "/tasks"))["text"]
            assert tasks.await_args.kwargs["scope"].owner_id == "tester"
            assert (await client.post("unlink")).status_code == 200
            assert "Verify" in (await inbound(4, "/tasks"))["text"]
            tasks.assert_awaited_once()
            assert (
                await client.post("send", json={"text": "Should be blocked"})
            ).status_code == 409
            send.assert_awaited_once()
    finally:
        await engine.dispose()


async def test_active_browser_session_is_account_scoped(postgres_app):
    from app.browser.session_manager import get_active_browser_session
    from app.core.utils import account_context
    from app.db.models.jarvis import BrowserSession

    _, engine = postgres_app()
    try:
        async with engine.begin() as conn:
            await conn.run_sync(BrowserSession.__table__.create)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            for owner in ("a", "b"):
                db.add(
                    BrowserSession(
                        id=owner,
                        provider="test",
                        site="example.org",
                        status="running",
                        tenantId="t",
                        ownerId=owner,
                    )
                )
            await db.commit()
            for owner in ("a", "b"):
                with account_context("t", owner):
                    assert (await get_active_browser_session(db)).id == owner
            with account_context("other", "a"):
                assert await get_active_browser_session(db) is None
    finally:
        await engine.dispose()
