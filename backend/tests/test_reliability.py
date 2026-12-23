from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.api.audio_input import valid_audio
from app.browser.application import submit_application
from app.db.models.life_os import JarvisTask, TaskSubtask, WorkspaceProject
from app.services import assistant_requests as actions
from app.services.candidate_profile import resolve_deterministic_field_answer
from app.services.task_context import read_tasks, task_move, task_query


def test_container():
    data = b"\x1aE\xdf\xa3" + bytes(100)
    assert valid_audio(data, "audio/webm;codecs=opus")
    assert not valid_audio(data, "audio/wav")
    assert not valid_audio(b"", "audio/webm")
    assert not valid_audio(b"not audio" * 10, "audio/webm")


async def test_ordered_task_context():
    engine = create_engine("sqlite://")
    WorkspaceProject.__table__.create(engine)
    JarvisTask.__table__.create(engine)
    TaskSubtask.__table__.create(engine)
    with Session(engine) as session:
        now = datetime(2026, 1, 1, 18, 30, tzinfo=UTC)
        session.add_all(
            [
                JarvisTask(
                    tenantId="default",
                    ownerId="default",
                    id=str(i),
                    title=f"Task {i}",
                    dueDate=now + timedelta(hours=i - 1),
                )
                for i in range(40)
            ]
        )
        session.add(JarvisTask(tenantId="default", ownerId="other", title="Other", dueDate=now))
        session.flush()
        assert session.execute(task_query("overdue", now)).one()[0].id == "0"
        assert session.execute(task_query("today", now)).first()[2] == 24
        db = SimpleNamespace(execute=AsyncMock(side_effect=session.execute))
        text, ctx = await read_tasks(db, "List tasks", None, detail=False, listing=True)
        assert "40 total" in text and ctx["ids"][1] == "1"
        session.add(JarvisTask(title="New", dueDate=now - timedelta(days=2)))
        selected = session.get(JarvisTask, "1")
        selected.description = "Changed since listing"
        prev = SimpleNamespace(metadataJson={"taskContext": ctx})
        for phrase in [
            "Tell me more about the second one",
            "Second wale ki details batao",
            "Which project is it in?",
        ]:
            text, ctx = await read_tasks(db, phrase, prev, detail=False, listing=False)
            assert "Changed since listing" in text and "New" not in text
            prev.metadataJson["taskContext"] = ctx
        db.get = AsyncMock(side_effect=session.get)
        move = await task_move(db, prev)
        assert move["tool"] == "propose_crud" and move["args"]["targetId"] == "1"
        assert not session.dirty
        _, more = await read_tasks(db, "show more", prev, detail=False, listing=False)
        assert more["offset"] == 5 and len(more["ids"]) == 5
        session.delete(selected)
        text, _ = await read_tasks(db, "Which project is it in?", prev, detail=False, listing=False)
        assert "no longer available" in text
        ctx["expires"] = 0
        text, _ = await read_tasks(db, "Which project is it in?", prev, detail=False, listing=False)
        assert "list your tasks" in text


async def test_changed_review_blocks_click():
    page = Mock(url="https://jobs.lever.co/example/123/apply")
    buttons = page.get_by_role.return_value
    buttons.count = AsyncMock(return_value=1)
    buttons.first.is_enabled = AsyncMock(return_value=True)
    buttons.first.click = AsyncMock()
    page.locator.return_value.count = AsyncMock(return_value=0)
    page.get_by_text.return_value.first.is_visible = AsyncMock(return_value=False)
    page.evaluate = AsyncMock(return_value="changed")
    assert await submit_application(page, page.url, reviewed=b"original") == "page_changed"
    buttons.first.click.assert_not_called()


async def test_location_and_privacy(monkeypatch):
    profile = SimpleNamespace(
        fullName="Example Person",
        email="user@example.org",
        phone="5555555555",
        location="Pune",
        currentTitle="Engineer",
        customAnswersJson={},
        yearsExperience=4,
    )
    for question in [
        "Manager email",
        "Years of experience with Kubernetes",
        "Expected salary",
        "Work authorization",
    ]:
        assert resolve_deterministic_field_answer(profile, question) is None
    monkeypatch.setattr(actions, "get_or_create_candidate_profile", AsyncMock(return_value=profile))
    search = AsyncMock(
        return_value={
            "results": [
                {"url": "https://jobs.lever.co/team/123", "title": "A"},
                {"url": "https://jobs.lever.co/team/123/apply", "title": "B"},
            ]
        }
    )
    monkeypatch.setattr(actions, "web_search", search)
    assert await actions.browser_request(None, "play my reminders") is None
    assert (await actions.browser_request(None, "Find jobs for user@example.org"))["needsInput"]
    search.assert_not_awaited()
    reply = await actions.browser_request(None, "Find Node.js jobs in Bengaluru")
    query = search.await_args.args[1]
    assert "Node.js Bengaluru" in query and "Pune" not in query
    assert reply["reply"].count("https://") == 1


async def test_browser_decision_is_bound_and_single_use():
    import pytest
    from fastapi import HTTPException

    from app.browser.session_manager import decide_submission, review_payload
    from app.db.models.jarvis import BrowserSession, JarvisProposal
    from tests.fakes import FakeResult

    session = BrowserSession(
        id="s",
        status="review",
        stage="awaiting_submit_approval",
        submitProposalId="p",
        site="example.org",
        provider="test",
        targetUrl="https://example.org/form",
    )
    prop = JarvisProposal(
        id="p",
        kind="browser_apply_submit",
        payload=review_payload(session),
        status="pending",
        expiresAt=datetime.now(UTC) - timedelta(minutes=5),
    )
    db = SimpleNamespace(
        execute=AsyncMock(
            side_effect=lambda stmt: FakeResult(
                scalar=prop if stmt.column_descriptions[0]["entity"] == JarvisProposal else session
            )
        ),
        commit=AsyncMock(),
    )
    redis = SimpleNamespace(publish=AsyncMock(return_value=1))
    with pytest.raises(HTTPException):
        await decide_submission(db, redis, "p", "approve")
    prop.expiresAt = datetime.now(UTC) + timedelta(minutes=5)
    session.fieldSummaryJson = {"changed": True}
    with pytest.raises(HTTPException):
        await decide_submission(db, redis, "p", "approve")
    redis.publish.assert_not_called()
    session.fieldSummaryJson = None
    result = await decide_submission(db, redis, "p", "approve")
    assert result["status"] == "approved" and not result["execution"]["submitted"]
    with pytest.raises(HTTPException):
        await decide_submission(db, redis, "p", "approve")
    redis.publish.assert_awaited_once()


async def test_worker_claim_once():
    from sqlalchemy import text

    from app.browser.session_manager import claim_submission

    engine = create_engine("sqlite://")
    with Session(engine) as session:
        session.execute(
            text(
                'CREATE TABLE "BrowserSession" (id TEXT,status TEXT,stage TEXT,"submitProposalId" TEXT,"updatedAt" TEXT,"tenantId" TEXT,"ownerId" TEXT,"quarantineReason" TEXT)'
            )
        )
        session.execute(
            text(
                'CREATE TABLE "JarvisProposal" (id TEXT,status TEXT,"expiresAt" TEXT,"tenantId" TEXT,"ownerId" TEXT)'
            )
        )
        session.execute(
            text(
                """INSERT INTO "BrowserSession" VALUES ('s','review','dispatching','p',NULL,'default','default',NULL)"""
            )
        )
        session.execute(
            text(
                """INSERT INTO "JarvisProposal" VALUES ('p','approved','2999-01-01','default','default')"""
            )
        )
        db = SimpleNamespace(
            execute=AsyncMock(side_effect=session.execute),
            commit=AsyncMock(side_effect=session.commit),
        )
        assert await claim_submission(db, "s", "p")
        assert not await claim_submission(db, "s", "p")
