"""Offline regression coverage for voice, task details and browser requests."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

from app.browser.application import submit_application, wait_for_decision
from app.services import assistant_requests as actions
from app.services.voice import stt
from app.services.voice.types import STTRequest, VoiceProviderError


def test_task_followup():
    snapshot = {
        "tasks": [
            {"title": "Old", "status": "completed"},
            {
                "title": "Deploy",
                "description": "Check Redis",
                "priority": "high",
                "dueDate": "Monday",
                "workspaceProjectId": "abc",
            },
            {"title": "Write docs"},
        ],
        "projects": [{"id": "abc", "title": "Portfolio"}],
    }
    first = actions.task_reply(snapshot, "List tasks")
    history = [{"role": "assistant", "content": first}]
    assert "Old" not in first
    for phrase in ["more details", "Tell me more", "details for the first one", "Explain task 1"]:
        assert actions.detail_request(phrase, history)
    reply = actions.task_reply(snapshot, "details for the first one", detailed=True)
    assert all(s in reply for s in ("Deploy", "Monday", "Check Redis", "Portfolio", "high"))
    assert "Write docs" not in reply
    assert not actions.detail_request("more details", [])
    assert not actions.detail_request("delete the first task", history)
    assert "outside" in actions.task_reply(snapshot, "task 9", detailed=True)


async def test_only_application_requires_profile(monkeypatch):
    profile = SimpleNamespace(
        fullName="Example",
        phone="",
        email="user@example.org",
        location="Pune",
        currentTitle="Developer",
    )
    monkeypatch.setattr(actions, "get_or_create_candidate_profile", AsyncMock(return_value=profile))
    search = AsyncMock(
        return_value={
            "results": [
                {"title": "Engineer", "url": "https://jobs.lever.co/team/123?tracking=1"},
                {"url": "https://example.org/fake"},
            ]
        }
    )
    monkeypatch.setattr(actions, "web_search", search)
    for query in ["Apply for jobs for me", "apply for jobs"]:
        result = await actions.browser_request(None, query)
        assert result["missingFields"] == ["Phone"]
    search.assert_not_awaited()
    assert "jobs.lever.co" in (await actions.browser_request(None, "find jobs"))["reply"]
    profile.phone = "5555555555"
    result = await actions.browser_request(None, "Find jobs")
    assert "Developer Pune" in search.await_args.args[1]
    assert profile.phone not in search.await_args.args[1]
    assert "https://jobs.lever.co/team/123/apply" in result["reply"]
    selection = await actions.browser_request(
        None, "apply for the first one", [{"role": "assistant", "content": result["reply"]}]
    )
    assert selection == {"applicationUrl": "https://jobs.lever.co/team/123/apply"}
    assert "tracking" not in result["reply"] and "fake" not in result["reply"]
    assert (
        await actions.browser_request(
            None, "Apply for this job https://jobs.lever.co/team/123/apply"
        )
        is None
    )


async def test_song(monkeypatch):
    search = AsyncMock(
        return_value={"results": [{"url": "https://www.youtube.com/watch?v=abcdefghijk&list=x"}]}
    )
    monkeypatch.setattr(actions, "web_search", search)
    assert (await actions.browser_request(None, "play some song"))["needsInput"]
    search.assert_not_awaited()
    history = [{"role": "assistant", "content": "Which song or artist should I play?"}]
    assert await actions.browser_request(None, "cancel", history) is None
    assert (await actions.browser_request(None, "Arijit Singh", history))["reply"].startswith(
        "Music match"
    )
    assert (await actions.browser_request(None, "Play Example on YouTube"))["reply"].endswith(
        "watch?v=abcdefghijk"
    )
    assert await actions.browser_request(None, "open spotify and play example") is None


async def test_stop_wins():
    approved, stop = asyncio.Event(), asyncio.Event()
    assert not await wait_for_decision(approved, stop, 0.001)
    approved.set()
    assert await wait_for_decision(approved, stop, 1)
    stop.set()
    assert not await wait_for_decision(approved, stop, 1)


async def test_receipt_required():
    page = Mock(url="https://jobs.lever.co/team/123/apply")
    buttons = page.get_by_role.return_value
    buttons.count = AsyncMock(return_value=0)
    assert await submit_application(page, page.url) == "manual_only"
    assert await submit_application(page, "https://example.org") == "page_changed"
    buttons.count.return_value = 1
    buttons.first.is_enabled = AsyncMock(return_value=True)
    buttons.first.click = AsyncMock()
    page.locator.return_value.count = AsyncMock(return_value=0)
    receipt = page.get_by_text.return_value.first
    receipt.is_visible = AsyncMock(return_value=False)
    receipt.wait_for = AsyncMock(side_effect=TimeoutError())
    assert await submit_application(page, page.url) == "unconfirmed"
    receipt.wait_for.side_effect = None
    assert await submit_application(page, page.url) == "confirmed"


async def test_uncertain_audio_rejected(monkeypatch):
    response = httpx.Response(
        200, json={"text": "invented words", "segments": [{"avg_logprob": -1.5}]}
    )
    monkeypatch.setattr(
        stt, "get_http_client", lambda: SimpleNamespace(post=AsyncMock(return_value=response))
    )
    with pytest.raises(VoiceProviderError, match="Unclear speech"):
        await stt.STTService(None, None)._transcribe_groq("test", STTRequest(audio_bytes=b"mock"))
