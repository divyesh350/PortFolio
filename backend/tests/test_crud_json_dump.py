"""CRUD turns must queue approvals instead of dumping tool JSON."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

from app.db.models.jarvis import JarvisSettings, PersonaConfig
from app.services import orchestrator
from app.services.agent_registry import route_prompt_to_agents
from app.services.calendar_mutations import (
    infer_mutation_agents,
    is_calendar_delete_prompt,
    parse_tool_shaped_reply,
    select_calendar_delete_targets,
)
from app.services.life_os_crud import queue_crud_proposal
from app.services.neural.intent import _match_high_confidence_intent
from app.services.neural.turn_decision import analyze_turn_request
from app.services.orchestrator import run_neural_turn
from tests.fakes import FakeRedis
from tests.test_fast_tool_calling import _InMemOrchSession, _patch_enqueue, _patch_no_rag


def _event(
    event_id: str,
    title: str,
    *,
    recurring: bool = False,
    all_day: bool = False,
) -> dict[str, Any]:
    start = {"date": "2026-12-24"} if all_day else {"dateTime": "2026-12-24T09:00:00+05:30"}
    payload: dict[str, Any] = {
        "id": event_id,
        "etag": f"etag-{event_id}",
        "summary": title,
        "start": start,
        "end": {"dateTime": "2026-12-24T10:00:00+05:30"},
        "organizer": {"self": True},
    }
    if recurring:
        payload["recurringEventId"] = "series-1"
    return payload


def test_calendar_mutation_is_not_a_read_preroute() -> None:
    hit = _match_high_confidence_intent(
        "delete today's calendar events except ProInfra Sunrise Dailies",
        requested_agent="auto",
        active_agents=["workspace"],
    )
    assert hit is None
    read = _match_high_confidence_intent(
        "What events are on 24 Dec 2026?",
        requested_agent="auto",
        active_agents=["workspace"],
    )
    assert read is not None
    assert read["tool"] == "workspace_read"


def test_event_keywords_route_workspace_but_not_current_events() -> None:
    assert "workspace" in route_prompt_to_agents("Delete today's events except Dinner")
    assert "workspace" not in route_prompt_to_agents("What are the current events in India?")


def test_follow_up_delete_after_calendar_listing_routes_workspace() -> None:
    previous = "Calendar has **3** event(s):\n- **Dinner**\n- **Standup**"
    assert is_calendar_delete_prompt("delete the rest except Dinner", previous)
    assert infer_mutation_agents("delete the rest except Dinner", previous) == ["workspace"]
    decision = analyze_turn_request("delete the rest except Dinner")
    assert decision.selected_agents == ("life_os",)


def test_exclude_title_bulk_delete_selects_eligible_events() -> None:
    events = [
        _event("1", "Morning Inbox Review", recurring=True),
        _event("2", "ProInfra Sunrise Dailies"),
        _event("3", "Dinner"),
        _event("4", "ProInfra X PROXe"),
        _event("5", "Holiday", all_day=True),
    ]
    eligible, skipped = select_calendar_delete_targets(
        events,
        "delete today's calendar events except ProInfra Sunrise Dailies and ProInfra X PROXe",
    )
    assert [event["summary"] for event in eligible] == ["Dinner"]
    skipped_titles = {event["summary"] for event, _reason in skipped}
    assert skipped_titles == {"Morning Inbox Review", "Holiday"}


def test_tool_shaped_calendar_json_is_recovered() -> None:
    text = """propose_crud
```json
{
  "type": "calendar_event",
  "action": "delete",
  "filter": {
    "exclude_title_contains": [
      "ProInfra Sunrise Dailies",
      "ProInfra X PROXe"
    ]
  },
  "permanent": true,
  "confirm": false
}
```"""
    recovered = parse_tool_shaped_reply(text)
    assert recovered is not None
    assert recovered["kind"] == "calendar"
    assert recovered["payload"]["filter"]["exclude_title_contains"][0] == "ProInfra Sunrise Dailies"


@pytest.mark.asyncio
async def test_unknown_crud_entity_is_rejected() -> None:
    db = _InMemOrchSession()
    result = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="calendar_event",
        operation="delete",
        data={"title": "Dinner"},
    )
    assert result["ok"] is False
    assert "calendar_event" in result["error"]


def _orch_db() -> _InMemOrchSession:
    return _InMemOrchSession(
        {
            JarvisSettings: [JarvisSettings(id="singleton")],
            PersonaConfig: [
                PersonaConfig(version=1, systemPrompt="You are JARVIS.", changeSummary="init")
            ],
        }
    )


@pytest.mark.asyncio
async def test_calendar_delete_queues_workspace_proposals(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _patch_no_rag(monkeypatch)
    _patch_enqueue(monkeypatch)

    async def _no_llm(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        raise AssertionError("Calendar delete should not need a planner hop")

    async def _fake_read(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        return {
            "ok": True,
            "account": "owner@example.com",
            "events": [
                _event("keep-1", "ProInfra Sunrise Dailies"),
                _event("del-1", "Dinner"),
                _event("series-1", "Standup", recurring=True),
            ],
        }

    async def _fake_propose(db: Any, change: Any) -> dict[str, Any]:
        del db
        return {
            "proposalId": f"prop-{change.eventId}",
            "kind": "workspace_write",
            "summary": f"Delete calendar event · {change.eventId}",
            "status": "pending",
        }

    monkeypatch.setattr(orchestrator, "call_llm", _no_llm)
    monkeypatch.setattr("app.services.workspace_actions.google_read", _fake_read)
    monkeypatch.setattr("app.services.workspace_actions.propose", _fake_propose)

    res = await run_neural_turn(
        _orch_db(),  # type: ignore[arg-type]
        FakeRedis(),  # type: ignore[arg-type]
        prompt="delete today's calendar events except ProInfra Sunrise Dailies",
        save_messages=True,
        session_id="sess-cal",
    )
    assert res["proposals"]
    assert res["proposals"][0]["proposalId"] == "prop-del-1"
    assert "propose_crud" not in res["reply"]
    assert "{" not in res["reply"]
    assert "Google Calendar" in res["reply"]
    assert datetime.now(UTC).year == 2026


@pytest.mark.asyncio
async def test_tool_json_reply_recovers_life_os_proposal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _patch_no_rag(monkeypatch)
    _patch_enqueue(monkeypatch)

    async def _dump_json(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        return {
            "text": (
                "propose_crud\n```json\n"
                '{"entity":"task","operation":"create","data":{"title":"Buy milk"}}\n'
                "```"
            ),
            "tool_calls": [],
            "model": "openai/gpt-oss-120b",
        }

    monkeypatch.setattr(orchestrator, "call_llm", _dump_json)
    res = await run_neural_turn(
        _orch_db(),  # type: ignore[arg-type]
        FakeRedis(),  # type: ignore[arg-type]
        prompt="please create that grocery item as a task",
        save_messages=True,
        session_id="sess-crud",
    )
    assert res["proposals"]
    assert res["proposals"][0]["entity"] == "task"
    assert "propose_crud" not in res["reply"]
    assert "Buy milk" in res["reply"] or "awaiting approval" in res["reply"].lower()
