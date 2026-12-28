"""Exercise the migration and specialist lease boundary in an isolated CI schema."""

import asyncio
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock
from uuid import uuid4

from arq import create_pool
from arq.connections import RedisSettings
from arq.worker import Worker, func
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.utils import AccountScope
from app.db.models.workflow import DurableTaskRun, JarvisEventJournal
from app.services.agent_runtime import jobs
from app.services.agent_runtime.task_service import claim_task, heartbeat_task
from tests.test_jarvis_postgres import postgres_app  # noqa: F401

SQL = Path(__file__).resolve().parents[2] / "alembic/sql/0030.sql"


def test_packaged_migration_matches_prisma():
    assert (
        SQL.read_bytes()
        == (
            SQL.parents[3]
            / "prisma/migrations/20261228000000_jarvis_v2_agent_runtime/migration.sql"
        ).read_bytes()
    )


async def test_research_lease_recovery(postgres_app, monkeypatch):  # noqa: F811
    _, engine = postgres_app()
    try:
        async with engine.begin() as conn:
            await conn.run_sync(DurableTaskRun.__table__.create)
            raw = await conn.get_raw_connection()
            await raw.driver_connection.execute("""
                CREATE TABLE "KnowledgeEmbedding" ("tenantId" text,"ownerId" text,"isActive" boolean,status text);
                CREATE TABLE "JarvisMessage" (id text);
                CREATE TABLE "JarvisSkillRun" (id text);
                CREATE TABLE "ResumeDocument" (id text);
                CREATE TABLE checkpoints (thread_id text);
            """)
            for _ in range(2):
                await raw.driver_connection.execute(SQL.read_text())
        maker = async_sessionmaker(engine, expire_on_commit=False)
        scope = AccountScope(tenant_id="tenant", owner_id="owner")
        async with maker() as db:
            batch = await jobs.queue_research(
                db, scope, [("Research", "topic")], "chat", "turn", "research topic"
            )
            task_id = batch.accepted[0][1]
            live_queue = os.environ.get("GITHUB_ACTIONS") == "true" and bool(
                os.environ.get("REDIS_URL")
            )
            queue = f"research-test:{uuid4().hex}"
            pool = (
                await create_pool(
                    RedisSettings.from_dsn(os.environ["REDIS_URL"]), default_queue_name=queue
                )
                if live_queue
                else AsyncMock()
            )
            await jobs.deliver(db, pool, scope)
            if live_queue:
                assert await pool.zcard(queue) == 1
            else:
                pool.enqueue_job.assert_awaited_once()
            await db.commit()
        assert (
            await jobs.execute(
                maker, None, AccountScope(tenant_id="tenant", owner_id="other"), task_id
            )
            == "skipped"
        )
        async with maker() as db:
            task = await claim_task(db, task_id=task_id, scope=scope, lease_owner="old")
            task.leaseExpiresAt = datetime.now(UTC) - timedelta(seconds=1)
            await db.commit()
        monkeypatch.setattr(
            jobs,
            "web_search",
            AsyncMock(
                return_value={
                    "provider": "fixture",
                    "results": [{"url": "https://fastapi.tiangolo.com/info", "snippet": "Study"}],
                }
            ),
        )
        monkeypatch.setattr(jobs, "call_llm", AsyncMock(return_value={"text": "Study [1]"}))
        if live_queue:

            async def consume(ctx, key, tenant, owner):
                return await jobs.execute(
                    maker, ctx["redis"], AccountScope(tenant_id=tenant, owner_id=owner), key
                )

            worker = Worker(
                functions=[func(consume, name="run_specialist_graph_job")],
                redis_pool=pool,
                queue_name=queue,
                handle_signals=False,
                burst=True,
                keep_result=0,
            )
            try:
                await worker.async_run()
                assert worker.jobs_complete == 1 and worker.jobs_failed == 0
            finally:
                await worker.close()
        else:
            assert await jobs.execute(maker, None, scope, task_id) == "completed"
        assert await jobs.execute(maker, None, scope, task_id) == "skipped"
        async with maker() as db:
            await jobs.bind(db, scope)
            assert not await heartbeat_task(db, task_id=task_id, scope=scope, lease_owner="old")
            row = await db.get(DurableTaskRun, task_id)
            assert (
                row.attempt == 2
                and "https://fastapi.tiangolo.com/info" in row.lastCheckpointJson["reply"]
            )
            events = (
                await db.scalars(select(JarvisEventJournal).order_by(JarvisEventJournal.seq))
            ).all()
            assert [e.eventType for e in events] == [
                "task.created",
                "task.updated",
                "task.completed",
            ]
        async with maker() as db:
            batch = await jobs.queue_research(
                db,
                scope,
                [("Research", "one"), ("Research", "two")],
                "parallel",
                "next",
                "research two topics",
            )
        started = asyncio.Event()
        release = asyncio.Event()
        arrived = set()

        async def blocked_search(db, query, **kwargs):
            arrived.add(query)
            if len(arrived) == 2:
                started.set()
            await release.wait()
            return {
                "provider": "fixture",
                "results": [{"url": "https://docs.python.org/" + query, "snippet": "Study"}],
            }

        monkeypatch.setattr(jobs, "web_search", blocked_search)
        ids = [key for _, key in batch.accepted]
        async with asyncio.TaskGroup() as group:
            runs = [group.create_task(jobs.execute(maker, None, scope, key)) for key in ids]
            try:
                await asyncio.wait_for(started.wait(), timeout=10)
                async with maker() as db:
                    from app.services.agent_runtime.task_service import cancel_task

                    assert (await jobs.research_status(db, scope, "parallel")).count("running") == 2
                    assert await jobs.stop_research(db, scope, "parallel", None) == ([], True)
                    await cancel_task(db, None, scope=scope, task_id=ids[0])
                    await db.commit()
            finally:
                release.set()
        assert [run.result() for run in runs] == ["superseded", "completed"]
        async with maker() as db:
            assert (await db.get(DurableTaskRun, ids[0])).status == "cancelled"
            assert "/two" in (await db.get(DurableTaskRun, ids[1])).lastCheckpointJson["reply"]
    finally:
        await engine.dispose()
