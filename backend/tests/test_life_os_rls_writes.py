"""Life OS writes against disposable PostgreSQL with tenant RLS."""

from __future__ import annotations

import os
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.life_os import router as life_os_router
from app.core.auth import get_current_admin
from app.core.security import AdminSessionPayload
from app.core.utils import owned_or_legacy_owner, set_current_owner_id, set_current_tenant_id
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    HabitDefinition,
    HabitLog,
    JarvisNotification,
    JarvisTask,
    LifeArea,
    LifeGoal,
    RecurringCommitment,
    Reminder,
    ScheduleWindow,
    TaskDependency,
    TaskSubtask,
    WorkspaceProject,
)
from app.db.session import get_db_session

LIFE_OS_MODELS = (
    LifeArea,
    LifeGoal,
    WorkspaceProject,
    HabitDefinition,
    HabitLog,
    FinanceBudget,
    FinanceEntry,
    RecurringCommitment,
    ScheduleWindow,
    Reminder,
    JarvisNotification,
    JarvisTask,
    TaskSubtask,
    TaskDependency,
)

LIFE_OS_TABLES = (
    "LifeArea",
    "LifeGoal",
    "WorkspaceProject",
    "HabitDefinition",
    "HabitLog",
    "FinanceBudget",
    "FinanceEntry",
    "RecurringCommitment",
    "ScheduleWindow",
    "Reminder",
    "JarvisNotification",
    "JarvisTask",
)


def _owner_admin() -> AdminSessionPayload:
    set_current_tenant_id("default")
    set_current_owner_id("default")
    return AdminSessionPayload(
        sub="admin",
        email="admin@example.com",
        name="Admin",
        role="owner",
        sid="life-os-rls",
        tenant_id="default",
    )


@pytest.fixture
async def life_os_pg():
    url = os.environ.get("JARVIS_TEST_POSTGRES_URL")
    if not url:
        pytest.skip("Set JARVIS_TEST_POSTGRES_URL to a disposable PostgreSQL instance")
    schema = f"life_os_rls_{uuid4().hex[:10]}"
    role = f"lifeos_rls_{uuid4().hex[:8]}"
    password = uuid4().hex
    admin_engine = create_async_engine(url)
    async with admin_engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        await conn.execute(text(f'CREATE SCHEMA "{schema}"'))
        await conn.execute(
            text(f"CREATE ROLE {role} LOGIN PASSWORD '{password}' NOSUPERUSER NOBYPASSRLS")
        )
        await conn.execute(text(f'GRANT ALL ON SCHEMA "{schema}" TO {role}'))
        await conn.execute(text(f'ALTER ROLE {role} SET search_path TO "{schema}"'))

    scoped_admin = create_async_engine(
        url, connect_args={"server_settings": {"search_path": schema}}
    )
    async with scoped_admin.begin() as conn:
        await conn.run_sync(
            lambda sync_conn: LifeArea.metadata.create_all(
                sync_conn, tables=[model.__table__ for model in LIFE_OS_MODELS]
            )
        )
        for table in LIFE_OS_TABLES:
            await conn.execute(text(f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY'))
            await conn.execute(text(f'ALTER TABLE "{table}" FORCE ROW LEVEL SECURITY'))
            await conn.execute(
                text(
                    f"""
                    CREATE POLICY tenant_isolation_policy ON "{table}"
                    USING (
                        "tenantId" = COALESCE(
                            NULLIF(current_setting('app.current_tenant_id', true), ''),
                            'default'
                        )
                    )
                    WITH CHECK (
                        "tenantId" = COALESCE(
                            NULLIF(current_setting('app.current_tenant_id', true), ''),
                            'default'
                        )
                    )
                    """
                )
            )
            await conn.execute(text(f'GRANT ALL ON TABLE "{table}" TO {role}'))
        await conn.execute(text(f'GRANT ALL ON ALL TABLES IN SCHEMA "{schema}" TO {role}'))
        await conn.execute(text(f'GRANT ALL ON ALL SEQUENCES IN SCHEMA "{schema}" TO {role}'))

    app_url = url
    if "://" in url:
        prefix, rest = url.split("://", 1)
        if "@" in rest:
            rest = rest.split("@", 1)[1]
        app_url = f"{prefix}://{role}:{password}@{rest}"

    app_engine = create_async_engine(
        app_url, connect_args={"server_settings": {"search_path": schema}}
    )
    sessions = async_sessionmaker(app_engine, expire_on_commit=False)

    async def session():
        async with sessions() as db:
            await db.execute(text("SELECT set_config('app.current_tenant_id', 'default', true)"))
            yield db

    app = FastAPI()
    app.include_router(life_os_router)
    app.dependency_overrides[get_db_session] = session
    app.dependency_overrides[get_current_admin] = _owner_admin

    try:
        yield app, sessions, scoped_admin
    finally:
        await app_engine.dispose()
        await scoped_admin.dispose()
        async with admin_engine.begin() as conn:
            await conn.execute(text(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE'))
            await conn.execute(text(f"DROP ROLE IF EXISTS {role}"))
        await admin_engine.dispose()


async def test_life_os_creates_stamp_scope_and_hide_leftovers(life_os_pg) -> None:
    app, sessions, admin_engine = life_os_pg
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        area = await client.post(
            "/api/life-os/areas", json={"slug": "e2e-area", "name": "E2E area"}
        )
        assert area.status_code == 201, area.text
        goal = await client.post(
            "/api/life-os/goals", json={"title": "E2E goal", "kind": "personal"}
        )
        assert goal.status_code == 201, goal.text
        project = await client.post("/api/life-os/projects", json={"title": "E2E project"})
        assert project.status_code == 201, project.text
        habit = await client.post("/api/life-os/habits", json={"name": "E2E habit"})
        assert habit.status_code == 201, habit.text
        log = await client.post(
            f"/api/life-os/habits/{habit.json()['id']}/log",
            json={"completed": True},
        )
        assert log.status_code == 201, log.text
        entry = await client.post(
            "/api/life-os/finance/entries",
            json={
                "amount": 1,
                "amountPaise": 100,
                "type": "expense",
                "category": "e2e",
                "description": "synthetic",
            },
        )
        assert entry.status_code == 201, entry.text
        schedule = await client.post(
            "/api/life-os/schedules",
            json={
                "name": "E2E schedule",
                "kind": "briefing",
                "weekdays": ["mon"],
                "startTime": "08:30",
            },
        )
        assert schedule.status_code == 201, schedule.text
        reminder = await client.post(
            "/api/life-os/reminders",
            json={"title": "E2E reminder", "dueAt": "2026-12-24T10:00:00+05:30"},
        )
        assert reminder.status_code == 201, reminder.text
        task = await client.post("/api/life-os/tasks", json={"title": "E2E task"})
        assert task.status_code == 201, task.text

        paused = await client.patch(
            f"/api/life-os/habits/{habit.json()['id']}", json={"isActive": False}
        )
        assert paused.status_code == 200
        hidden = await client.get("/api/life-os/habits")
        assert hidden.status_code == 200
        assert hidden.json() == []
        visible = await client.get("/api/life-os/habits?active_only=false")
        assert any(row["id"] == habit.json()["id"] for row in visible.json())

    async with sessions() as db:
        for table in (
            "LifeArea",
            "LifeGoal",
            "WorkspaceProject",
            "HabitDefinition",
            "HabitLog",
            "FinanceEntry",
            "ScheduleWindow",
            "Reminder",
            "JarvisTask",
        ):
            row = (
                await db.execute(text(f'SELECT "tenantId", "ownerId" FROM "{table}" LIMIT 1'))
            ).one()
            assert tuple(row) == ("default", "default")

    leftover_id = f"leftover-{uuid4().hex[:8]}"
    async with admin_engine.begin() as conn:
        await conn.execute(
            text(
                """
                INSERT INTO "LifeGoal"
                    ("id", "tenantId", "ownerId", "quarantineReason", "title", "kind",
                     "horizon", "goalType", "status", "createdAt", "updatedAt")
                VALUES
                    (:id, 'default', NULL, NULL, 'Leftover goal', 'personal',
                     'short', 'numeric', 'active', NOW(), NOW())
                """
            ),
            {"id": leftover_id},
        )

    async with AsyncClient(transport=transport, base_url="http://test") as client:
        goals = await client.get("/api/life-os/goals")
        assert leftover_id not in {row["id"] for row in goals.json()}

    async with sessions() as db:
        leftover_count = await db.scalar(
            select(func.count()).select_from(LifeGoal).where(*owned_or_legacy_owner(LifeGoal))
        )
        assert int(leftover_count or 0) >= 2
