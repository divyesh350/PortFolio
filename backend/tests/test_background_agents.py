from app.services.background_agents import route_task
from tests.test_jarvis_postgres import postgres_app  # noqa: F401


def test_delegate_research_and_scout():
    assert route_task("Research Bengaluru startups in the background") == (
        "Research",
        "Bengaluru startups",
    )
    assert route_task("Please run job scout") == ("Job Scout", "Search saved job preferences")


def test_do_not_dispatch_regular_chat_or_external_actions():
    assert route_task("What is research?") is None
    assert route_task("Research companies and email them") is None
    assert route_task("Submit this application") is None


def test_multi_request_guards():
    from app.services.background_agents import route_tasks

    assert route_tasks("Research React and also run job scout") == [
        ("Research", "React"),
        ("Job Scout", "Search saved job preferences"),
    ]
    assert route_tasks("Draft a weekly plan in the background") == [
        ("Assistant", "Draft a weekly plan")
    ]
    assert route_tasks("Research a company; submit an application") == []
    assert route_tasks("Research a; research b; research c; research d; research e") == []
    assert route_tasks("Can we talk about work?") == []


async def test_parallel_tasks_and_voice_result(postgres_app, monkeypatch):  # noqa: F811
    import asyncio
    from types import SimpleNamespace

    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.db.models.skills_artifacts import JarvisArtifact
    from app.services import background_agents as agents
    from app.services import llm_router

    _, engine = postgres_app()
    maker = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(
        agents, "get_db_manager", lambda: SimpleNamespace(get_active_session_maker=lambda: maker)
    )
    queued = []
    started = asyncio.Event()
    release = asyncio.Event()
    calls = []

    async def enqueue(name, key):
        assert name == "run_specialist"
        queued.append(key)
        return True

    async def model(*args, **kwargs):
        calls.append(kwargs["user_prompt"])
        if len(calls) == 2:
            started.set()
        await release.wait()
        return {"text": "Final response to " + kwargs["user_prompt"]}

    monkeypatch.setattr(agents, "enqueue_arq_job", enqueue)
    monkeypatch.setattr(llm_router, "call_llm", model)
    workers = []
    try:
        async with engine.begin() as conn:
            await conn.run_sync(JarvisArtifact.__table__.create)
        async with maker() as db:
            reply = await agents.dispatch_tasks(
                db, [("Assistant", "one"), ("Assistant", "two")], None
            )
            assert "queued" in reply and not calls
        workers = [asyncio.create_task(agents.run_specialist({}, key)) for key in queued]
        await asyncio.wait_for(started.wait(), 5)
        async with maker() as db:
            assert "Running" in await agents.task_update(db, None)
            assert "no background" in await agents.task_update(db, "other")
            item = await db.get(JarvisArtifact, queued[0], with_for_update=True)
            item.summary = "Cancelled"
            await db.commit()
        release.set()
        await asyncio.gather(*workers)
        async with maker() as db:
            reply = await agents.task_update(db, None)
            assert "Final response to two" in reply and "Cancelled" in reply
            assert "Final response to one" not in reply
    finally:
        release.set()
        await asyncio.gather(*workers, return_exceptions=True)
        await engine.dispose()


async def test_voice_acknowledges_before_workers_finish(postgres_app, monkeypatch):  # noqa: F811
    from unittest.mock import AsyncMock

    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.db.models.jarvis import (
        JarvisChatSession,
        JarvisExecutionRun,
        JarvisMessage,
        JarvisToolCallEvent,
    )
    from app.db.models.skills_artifacts import JarvisArtifact
    from app.db.models.workflow import DurableTaskRun
    from app.services import background_agents as agents
    from app.services.orchestrator import run_neural_turn

    _, engine = postgres_app()
    maker = async_sessionmaker(engine, expire_on_commit=False)
    queue = AsyncMock(side_effect=[True, False])
    speech = AsyncMock()
    monkeypatch.setattr(agents, "enqueue_arq_job", queue)
    try:
        async with engine.begin() as conn:
            for model in (
                DurableTaskRun,
                JarvisArtifact,
                JarvisChatSession,
                JarvisMessage,
                JarvisExecutionRun,
                JarvisToolCallEvent,
            ):
                await conn.run_sync(model.__table__.create)
        async with maker() as db:
            db.add(JarvisChatSession(id="voice"))
            await db.commit()
            first = await run_neural_turn(
                db,
                None,
                prompt="Research TypeScript and run job scout",
                session_id="voice",
                voice_mode=True,
                on_reply_ready=speech,
            )
            speech.assert_awaited_once_with(first["reply"])
            assert (
                "Research queued" in first["reply"]
                and "Queue unavailable for Job Scout" in first["reply"]
            )
            second = await run_neural_turn(
                db,
                None,
                prompt="Show my task results",
                session_id="voice",
                voice_mode=True,
                on_reply_ready=speech,
            )
            assert "Queued" in second["reply"] and speech.await_count == 2
            assert queue.await_count == 2
    finally:
        await engine.dispose()


def test_spoken_result_previews():
    from app.db.models.skills_artifacts import JarvisArtifact
    from app.services.background_agents import result_preview

    row = JarvisArtifact(
        kind="json",
        sourceType="chat_research",
        contentText='[{"data":{"results":[{"title":"First result","url":"private"}]}}]',
    )
    assert result_preview(row) == "First result"
    row.sourceType = "agent_task"
    row.contentText = '[{"company":"Example","role":"Developer"}]'
    assert result_preview(row) == "Developer at Example"
    row.contentText = "broken"
    assert result_preview(row) == ""
