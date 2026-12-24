from unittest.mock import AsyncMock, Mock

import pytest

from app.browser import copilot
from app.services.neural.intent import _match_high_confidence_intent
from app.services.neural.replies import _build_deterministic_reply
from app.services.neural.turn_decision import analyze_turn_request
from app.services.orchestrator import skill_query_args


def route(text):
    return _match_high_confidence_intent(text, requested_agent="auto", active_agents=["life_os"])


def test_dated_calendar_events_preroute() -> None:
    for prompt in (
        "What events are on 24 Dec 2026?",
        "What events on 24 Dec 2026?",
    ):
        hit = route(prompt)
        assert hit is not None
        assert hit["tool"] == "workspace_read"
    assert route("delete today's calendar events except ProInfra Sunrise Dailies") is None


def test_calendar_deterministic_reply_lists_titles() -> None:
    reply = _build_deterministic_reply(
        "Jarvis",
        "What events are on 24 Dec 2026?",
        ["planner"],
        {
            "workspace": {
                "ok": True,
                "events": [
                    {
                        "summary": "Standup",
                        "start": {"dateTime": "2026-12-24T09:00:00+05:30"},
                        "end": {"dateTime": "2026-12-24T10:00:00+05:30"},
                    }
                ],
            }
        },
    )
    assert "Standup" in reply
    assert "Calendar was not retrieved" not in reply


def test_parse_calendar_day_from_prompt() -> None:
    from datetime import UTC, datetime

    from app.services.datetime_parser import parse_calendar_day_from_prompt

    parsed = parse_calendar_day_from_prompt(
        "What events are on 24 Dec 2026?",
        now_utc=datetime(2026, 12, 24, 6, 0, tzinfo=UTC),
        tz_name="Asia/Kolkata",
    )
    assert parsed is not None
    assert parsed.date().isoformat() == "2026-12-24"


@pytest.mark.parametrize("suffix", [", no reminder", "; no reminders.", " (without a reminder)"])
def test_task_not_reminder(suffix):
    result = route("Create task update portfolio" + suffix)
    assert result["args"]["entity"] == "task"
    assert result["args"]["data"]["title"] == "update portfolio"


def test_puzzle_and_review():
    q = "Suppose three tasks take 20, 30 and 45 minutes. Which tasks fit in an hour?"
    d = analyze_turn_request(q)
    assert not d.selected_tools and not d.selected_agents and route(q) is None
    q = "Review my goals and projects by name and suggest a plan"
    assert route(q)["tool"] == "life_os_read"
    result = _build_deterministic_reply(
        "Jarvis",
        q,
        [],
        {
            "life_os": {
                "projects": [{"title": "Apollo", "id": "p"}],
                "goals": [{"title": "Save"}],
                "tasks": [{"title": "Ship", "workspaceProjectId": "p"}],
                "habits": [{"name": "Distractor"}],
            }
        },
    )
    assert all(x in result for x in ("Apollo", "Save", "Suggested plan", "Ship"))
    assert "Distractor" not in result


def test_skill_date():
    args = {"query": "Special events June 18, 2026"}
    assert (
        skill_query_args("web_search", args, "2026-12-23", True)["query"]
        == "Special events 2026-12-23"
    )
    assert skill_query_args("web_search", args, "2026-12-23", False) == args


@pytest.mark.asyncio
async def test_link_then_title(monkeypatch):
    db = Mock()
    db.execute = AsyncMock(
        return_value=Mock(
            scalar_one_or_none=Mock(
                return_value=Mock(
                    id="session", status="running", targetUrl="https://example.com/", sourceUrl=""
                )
            )
        )
    )
    monkeypatch.setattr(copilot, "_is_session_responsive", AsyncMock(return_value=True))
    snap = {
        "ok": True,
        "title": "Example Domain",
        "currentUrl": "https://example.com/",
        "interactiveElements": ['[e1] link "Learn more" href="https://example.org/"'],
    }
    send = AsyncMock(
        side_effect=[
            snap,
            {"ok": True, "urlChanged": True, "title": "Example Domains"},
            snap,
            snap,
            {},
        ]
    )
    monkeypatch.setattr(copilot, "send_session_command", send)
    result = await copilot.run_browser_copilot_turn(
        db, None, message="click Learn more and report title", session_id="session"
    )
    assert result["reply"] == "Example Domains"
    assert send.await_args.args[4]["target"] == "e1"
    current = await copilot.run_browser_copilot_turn(
        db, None, message="What is the current page title?", session_id="session"
    )
    assert current["reply"] == "Example Domain"
    monkeypatch.setattr(
        copilot,
        "plan_page_instruction",
        AsyncMock(return_value={"action": "click", "steps": [{"action": "takeover"}]}),
    )
    result = await copilot.run_browser_copilot_turn(
        db, None, message="click the button", session_id="session"
    )
    assert result["needsInput"] and send.await_args.args[3] == "takeover"
