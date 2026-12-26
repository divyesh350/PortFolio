"""Revisioned drafts, task materialization, and planning pin helpers."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi import HTTPException

from app.db.models.jarvis import JarvisProposal
from app.db.models.life_os import HabitDefinition, HabitLog, JarvisTask
from app.services import approval_conversation
from app.services.approval_drafts import patch_proposal_draft, serialize_proposal_detail
from app.services.finance_planning import handle_planning_turn
from app.services.life_os_crud import execute_crud_proposal, queue_crud_proposal
from app.services.neural.intent import _match_high_confidence_intent
from tests.fakes import FakeResult
from tests.test_editable_approvals_finance import PLAN_PROMPT, _InMemSession


async def test_task_create_materializes_defaults_and_stays_unwritten() -> None:
    db = _InMemSession()
    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="task",
        operation="create",
        data={"title": "Jarvis Test"},
        session_id="chat-1",
    )
    assert queued["status"] == "pending"
    after = queued["after"]
    assert after["status"] == "pending"
    assert after["priority"] == "medium"
    assert after["projectTag"] == "personal"
    assert db.rows.get(JarvisTask, []) == []
    prop = db.rows[JarvisProposal][0]
    assert prop.sessionId == "chat-1"
    assert prop.revision == 1
    detail = serialize_proposal_detail(prop)
    assert detail["canApprove"] is True
    assert detail["fieldDefs"]["title"]["required"] is True


async def test_serialize_proposal_detail_accepts_naive_expiry() -> None:
    db = _InMemSession()
    await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="task",
        operation="create",
        data={"title": "Jarvis Test"},
    )
    prop = db.rows[JarvisProposal][0]
    prop.expiresAt = prop.expiresAt.replace(tzinfo=None)
    detail = serialize_proposal_detail(prop)
    assert detail["canApprove"] is True
    assert detail["status"] == "pending"


def test_named_task_prompt_strips_named_prefix() -> None:
    matched = _match_high_confidence_intent(
        "Create a task named Jarvis Test",
        requested_agent="auto",
        active_agents=["life_os"],
    )
    assert matched is not None
    assert matched["args"]["data"]["title"] == "Jarvis Test"


async def test_patch_increments_revision_and_stale_approve_conflicts() -> None:
    db = _InMemSession()
    await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="task",
        operation="create",
        data={"title": "Jarvis Test"},
    )
    prop = db.rows[JarvisProposal][0]
    patched = await patch_proposal_draft(
        db,  # type: ignore[arg-type]
        prop,
        base_revision=1,
        edit_id="edit-1",
        set_fields={"priority": "high", "dueDate": "2026-12-27T12:30:00Z"},
        clear_fields=[],
    )
    assert patched["revision"] == 2
    assert patched["after"]["priority"] == "high"
    try:
        await patch_proposal_draft(
            db,  # type: ignore[arg-type]
            prop,
            base_revision=1,
            edit_id="edit-late",
            set_fields={"title": "Nope"},
            clear_fields=[],
        )
        raise AssertionError("stale patch should conflict")
    except HTTPException as exc:
        assert exc.status_code == 409


async def test_clear_description_and_due_date() -> None:
    db = _InMemSession()
    await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="task",
        operation="create",
        data={
            "title": "Jarvis Test",
            "description": "Keep estimate",
            "dueDate": "2026-12-28T12:30:00Z",
            "estimatedMinutes": 30,
        },
    )
    prop = db.rows[JarvisProposal][0]
    patched = await patch_proposal_draft(
        db,  # type: ignore[arg-type]
        prop,
        base_revision=1,
        edit_id="clear-1",
        set_fields={},
        clear_fields=["description", "dueDate"],
    )
    assert patched["after"]["description"] is None
    assert patched["after"]["dueDate"] is None
    assert patched["after"]["estimatedMinutes"] == 30


def test_planning_bare_one_does_not_set_amount() -> None:
    ctx: dict[str, Any] = {}
    opened = handle_planning_turn(PLAN_PROMPT, ctx)
    assert opened is not None
    assert "Planning only" in opened["reply"]
    follow = handle_planning_turn("1", ctx)
    assert follow is not None
    assert "take-home" in follow["reply"].lower()
    assert "financePlan" not in ctx or not ctx.get("financePlan")


async def test_habit_log_repeat_does_not_toggle_off() -> None:
    habit = HabitDefinition(
        id="h1",
        tenantId="default",
        ownerId="default",
        name="Walk",
        cadence="daily",
        isActive=True,
    )
    log = HabitLog(
        id="l1",
        tenantId="default",
        ownerId="default",
        habitName="Walk",
        logDate=datetime.now(UTC).date(),
        completed=True,
    )
    db = _InMemSession({HabitDefinition: [habit], HabitLog: [log]})
    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="habit_log",
        operation="create",
        data={"habitName": "Walk", "completed": True},
    )
    prop = db.rows[JarvisProposal][0]
    result = await execute_crud_proposal(db, prop)  # type: ignore[arg-type]
    assert result["operation"] == "noop"
    assert log.completed is True
    assert queued["status"] == "pending"


def test_inmem_fake_result_present() -> None:
    assert FakeResult(scalar=None, scalars_list=[]).scalar_one_or_none() is None


async def test_chat_generation_uses_shared_service_and_persists_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db = _InMemSession()
    await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="task",
        operation="create",
        data={"title": "Jarvis Test"},
        session_id="chat-1",
    )
    prop = db.rows[JarvisProposal][0]

    async def drafts(*_args: Any) -> list[JarvisProposal]:
        return [prop]

    async def suggest(proposal: JarvisProposal, **kwargs: Any) -> dict[str, Any]:
        assert proposal.id == prop.id
        assert kwargs["base_revision"] == 1
        assert kwargs["fields"] == ["description"]
        return {
            "suggestions": {"description": "Verify persistence after refresh."},
            "origins": {"description": "generated"},
            "sources": {"description": "generated"},
        }

    monkeypatch.setattr(approval_conversation, "list_session_drafts", drafts)
    monkeypatch.setattr(approval_conversation, "suggest_proposal_fields", suggest)
    monkeypatch.setenv("LANGCHAIN_DRAFT_EDITS", "false")
    result = await approval_conversation.handle_draft_conversation(
        db,  # type: ignore[arg-type]
        session_id="chat-1",
        prompt="Add a description",
    )
    assert result is not None
    detail = result["proposals"][0]
    assert detail["revision"] == 2
    assert detail["fieldOrigins"]["description"] == "generated"
    assert detail["after"]["description"] == "Verify persistence after refresh."
    assert db.rows.get(JarvisTask, []) == []
