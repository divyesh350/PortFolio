"""Optional integration test against a disposable local PostgreSQL socket."""

import os
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.schema import CreateTable

from app.api.life_os_routes.tasks import TaskCreate, create_task
from app.db.models import JarvisProposal, JarvisSettings, JarvisTask
from app.db.models.jarvis import JarvisExecutionRun, JarvisToolCallEvent
from app.db.models.life_os import TaskSubtask
from app.db.models.workflow import ActionOperation
from app.services.life_os_crud import queue_crud_proposal
from app.services.orchestrator import decide_proposal_with_side_effect


@pytest.mark.asyncio
@pytest.mark.skipif(not os.getenv("JARVIS_TEST_SOCKET"), reason="needs disposable Postgres socket")
async def test_task_insert():
    engine = create_async_engine(
        "postgresql+asyncpg://testuser@/postgres",
        connect_args={"host": os.environ["JARVIS_TEST_SOCKET"], "port": 55491},
    )
    try:
        async with engine.connect() as conn:
            for model in (
                JarvisTask,
                TaskSubtask,
                JarvisSettings,
                JarvisExecutionRun,
                JarvisToolCallEvent,
                JarvisProposal,
                ActionOperation,
            ):
                ddl = str(
                    CreateTable(model.__table__, include_foreign_key_constraints=[]).compile(
                        dialect=engine.dialect
                    )
                )
                await conn.exec_driver_sql(ddl.replace("CREATE TABLE", "CREATE TEMP TABLE"))
            await conn.exec_driver_sql(
                'ALTER TABLE "JarvisTask" ALTER COLUMN "dueDate" TYPE TIMESTAMP(3), ALTER COLUMN "createdAt" TYPE TIMESTAMP(3), ALTER COLUMN "updatedAt" TYPE TIMESTAMP(3)'
            )
            await conn.commit()
            async with async_sessionmaker(conn, expire_on_commit=False)() as db:
                request = Mock()
                request.app.state.redis = None
                for due in (None, "2026-12-24"):
                    result = await create_task(
                        TaskCreate(title="Testing", dueDate=due), request, None, db
                    )
                    assert result["id"]

                async def approve():
                    proposal = await queue_crud_proposal(
                        db, entity="task", operation="create", data={"title": "Chat"}
                    )
                    p = await db.get(JarvisProposal, proposal["proposalId"])
                    return await decide_proposal_with_side_effect(
                        db, None, proposal=p, action="approve"
                    )

                outcome = await approve()
                assert outcome["success"], outcome
                receipt = outcome["execution"]
                task = (
                    await db.execute(select(JarvisTask).where(JarvisTask.id == receipt["id"]))
                ).scalar_one()
                assert (task.tenantId, task.ownerId) == ("default", "default")
                await conn.exec_driver_sql('ALTER TABLE "JarvisTask" DROP COLUMN "startAt"')
                await db.commit()
                with pytest.raises(HTTPException) as exc:
                    await create_task(TaskCreate(title="Old schema"), request, None, db)
                assert exc.value.status_code == 503 and "0024" in exc.value.detail
                outcome = await approve()
                assert outcome["status"] == "failed" and "0024" in outcome["execution"]["error"]
    finally:
        await engine.dispose()
