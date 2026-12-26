"""Parameterized Life OS approval parity and conversation follow-ups."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from app.db.models.jarvis import JarvisProposal
from app.db.models.life_os import (
    FinanceBudget,
    FinanceEntry,
    HabitDefinition,
    HabitLog,
    JarvisTask,
    LifeArea,
    LifeGoal,
    RecurringCommitment,
    Reminder,
    ScheduleWindow,
    TaskSubtask,
    WorkspaceProject,
)
from app.services.approval_conversation import parse_draft_edit
from app.services.approval_drafts import patch_proposal_draft, resolve_draft_datetimes
from app.services.life_os_crud import execute_crud_proposal, queue_crud_proposal
from tests.test_editable_approvals_finance import _InMemSession

CREATE_CASES = [
    ("task", {"title": "Jarvis Test"}, JarvisTask),
    ("project", {"title": "Launch"}, WorkspaceProject),
    ("area", {"name": "Health"}, LifeArea),
    ("goal", {"title": "Ship", "current": 0, "target": 10}, LifeGoal),
    ("habit", {"name": "Walk"}, HabitDefinition),
    (
        "finance_entry",
        {"amount": 8000, "type": "expense", "category": "rent", "description": "Rent"},
        FinanceEntry,
    ),
    ("finance_budget", {"category": "food", "monthlyLimitRupees": 4000}, FinanceBudget),
    (
        "recurring_commitment",
        {"title": "Internet", "amountPaise": 99900, "dayOfMonth": 5},
        RecurringCommitment,
    ),
    ("reminder", {"title": "Renew passport"}, Reminder),
    ("schedule", {"name": "Deep work", "skillEffort": "high"}, ScheduleWindow),
]


@pytest.mark.parametrize(("entity", "data", "model"), CREATE_CASES)
async def test_create_stays_unwritten_until_approve(entity: str, data: dict, model: type) -> None:
    db = _InMemSession()
    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity=entity,
        operation="create",
        data=data,
    )
    assert queued["status"] == "pending"
    assert db.rows.get(model, []) == []
    prop = db.rows[JarvisProposal][0]
    result = await execute_crud_proposal(db, prop)  # type: ignore[arg-type]
    assert result.get("ok") is not False
    assert len(db.rows.get(model, [])) == 1
    if entity == "schedule":
        assert db.rows[ScheduleWindow][0].skillEffort == "high"


async def test_subtask_requires_accessible_parent() -> None:
    parent = JarvisTask(
        id="task-1",
        tenantId="default",
        ownerId="default",
        title="Parent",
        status="pending",
        priority="medium",
        projectTag="personal",
    )
    db = _InMemSession({JarvisTask: [parent]})
    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="subtask",
        operation="create",
        data={"taskId": "task-1", "title": "Child"},
    )
    assert queued["status"] == "pending"
    assert db.rows.get(TaskSubtask, []) == []
    result = await execute_crud_proposal(db, db.rows[JarvisProposal][0])  # type: ignore[arg-type]
    assert result.get("ok") is not False
    assert db.rows[TaskSubtask][0].title == "Child"


async def test_habit_log_create_requires_existing_habit() -> None:
    habit = HabitDefinition(
        id="h1",
        tenantId="default",
        ownerId="default",
        name="Walk",
        cadence="daily",
        isActive=True,
    )
    db = _InMemSession({HabitDefinition: [habit]})
    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="habit_log",
        operation="create",
        data={"habitName": "Walk", "completed": True},
    )
    assert queued["status"] == "pending"
    result = await execute_crud_proposal(db, db.rows[JarvisProposal][0])  # type: ignore[arg-type]
    assert result.get("ok") is not False
    assert db.rows[HabitLog][0].completed is True


async def test_project_delete_preview_includes_linked_tasks() -> None:
    project = WorkspaceProject(
        id="p1",
        tenantId="default",
        ownerId="default",
        title="Launch",
        status="active",
        priority="medium",
    )
    task = JarvisTask(
        id="t1",
        tenantId="default",
        ownerId="default",
        title="Linked",
        status="pending",
        priority="medium",
        projectTag="personal",
        workspaceProjectId="p1",
    )
    db = _InMemSession({WorkspaceProject: [project], JarvisTask: [task]})
    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="project",
        operation="delete",
        data={},
        target_id="p1",
    )
    prop = db.rows[JarvisProposal][0]
    assert queued["status"] == "pending"
    assert (prop.draftJson or {}).get("impact", {}).get("linkedTaskCount") == 1
    assert db.rows[WorkspaceProject][0].id == "p1"


def test_relative_due_resolves_to_absolute_utc() -> None:
    resolved = resolve_draft_datetimes(
        "task",
        {"dueDate": "tomorrow at 6 PM"},
        tz_name="Asia/Kolkata",
    )
    assert resolved["dueDate"].endswith("Z")
    parsed = datetime.fromisoformat(resolved["dueDate"].replace("Z", "+00:00"))
    local = parsed.astimezone(UTC)
    assert local.tzinfo is not None


def test_conversation_edit_parser() -> None:
    parsed = parse_draft_edit("Make this high priority and due tomorrow at 6 PM")
    assert parsed is not None
    assert parsed["set"]["priority"] == "high"
    assert "tomorrow" in parsed["set"]["dueDate"]


async def test_relative_patch_stores_utc() -> None:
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
        edit_id="due-1",
        set_fields={"dueDate": "tomorrow at 6 PM"},
        clear_fields=[],
    )
    due = str(patched["after"]["dueDate"])
    assert due.endswith("Z")
    assert "tomorrow" not in due.lower()
