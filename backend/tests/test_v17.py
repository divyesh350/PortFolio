from unittest.mock import AsyncMock, Mock

import httpx
import pytest

from app.core.config import Settings
from app.services import resume_service as service
from app.services.gmail_monitor import triage


def test_private_access():
    cfg = Settings(
        NODE_ENV="production",
        JARVIS_TRUSTED_PRIVATE_PROVIDERS="groq,gemini",
        GEMINI_BILLING_CONFIRMED=False,
    )
    assert cfg.allows_private("groq")
    assert not cfg.allows_private("openai")
    assert not cfg.allows_private("gemini")
    cfg.gemini_billing_confirmed = True
    assert cfg.allows_private("gemini")


@pytest.mark.parametrize(
    ("subject", "prediction", "expected"),
    [
        ("Payment received", {"urgency": "urgent_action", "requiresAttention": True}, "fyi"),
        ("Invoice paid", None, "fyi"),
        ("Special offer", None, "fyi"),
        ("Payment failed", None, "needs_reply"),
        (
            "Action required",
            {"urgency": "urgent_action", "reason": "security", "evidence": "invented"},
            "needs_reply",
        ),
        (
            "Action required",
            {"urgency": "urgent_action", "reason": "security", "evidence": "Action required"},
            "urgent_action",
        ),
    ],
)
def test_triage(subject, prediction, expected):
    result = triage({"subject": subject, "snippet": ""}, prediction)
    assert result["urgency"] == expected
    assert result["requiresAttention"] == (expected != "fyi")


@pytest.mark.asyncio
@pytest.mark.parametrize("code", [401, 429, 500])
async def test_embed(monkeypatch, code):
    client = Mock(post=AsyncMock(return_value=httpx.Response(code, text="sensitive")))
    monkeypatch.setattr(service, "get_settings", lambda: Mock(allows_private=lambda _: True))
    monkeypatch.setattr(service, "resolve_secret", AsyncMock(return_value="secret"))
    monkeypatch.setattr(service, "get_http_client", lambda: client)
    with pytest.raises(service.EmbeddingError, match=f"^Gemini HTTP {code}$"):
        await service.embed(None, "test", query=True)
    args = client.post.call_args
    assert "secret" not in args.args[0]
    assert args.kwargs["headers"] == {"x-goog-api-key": "secret"}
    assert args.kwargs["json"]["content"]["parts"][0]["text"] == "task: search result | query: test"


@pytest.mark.asyncio
async def test_gender_filter():
    from app.services.voice.service import select_voice
    from app.services.voice.types import VoiceProviderError, merge_voice_fallback_config

    assert merge_voice_fallback_config({})["gender"] == "female"
    provider = Mock()
    provider.name = "edge-tts"
    assert await select_voice(provider, "en-US-GuyNeural", "female", "hi-IN") == "hi-IN-SwaraNeural"
    assert await select_voice(provider, None, "female", "gu-IN") == "gu-IN-DhwaniNeural"
    provider.name = "openai"
    assert await select_voice(provider, "onyx", "female", "en-IN") == "nova"
    provider.name = "elevenlabs"
    provider.list_voices = AsyncMock(return_value=[])
    with pytest.raises(VoiceProviderError):
        await select_voice(provider, None, "female", "en-IN")


def test_current_questions_and_claims():
    from app.services.neural.verification import needs_live_search, verify_reply

    assert needs_live_search("What's the latest tech news?")
    assert not needs_live_search("What are my tasks today?")
    assert not needs_live_search("Do not search for news")
    assert "awaiting approval" in verify_reply("Done. I sent it.", pending=True)
    assert "no execution receipt" in verify_reply("I've created a task.", pending=False)
    assert verify_reply("I can draft an email.", pending=False) == "I can draft an email."


def test_mail_extracts_text_without_active_content():
    from base64 import urlsafe_b64encode

    from app.services.mailbox import readable_body

    def part(mime, body):
        return {"mimeType": mime, "body": {"data": urlsafe_b64encode(body.encode()).decode()}}

    html = part(
        "text/html",
        '<style>hide</style><script>alert(1)</script><p>Hello</p><img src="https://tracker.invalid">',
    )
    assert readable_body(html) == "Hello"
    assert (
        readable_body(
            {
                "mimeType": "multipart/alternative",
                "parts": [html, part("text/plain", "First choice")],
            }
        )
        == "First choice"
    )


@pytest.mark.asyncio
async def test_stale_mail_action_cannot_write(monkeypatch):
    from app.services import mailbox

    cred = Mock(scopes=["https://www.googleapis.com/auth/gmail.modify"])
    client = Mock(post=AsyncMock())
    monkeypatch.setattr(mailbox, "get_http_client", lambda: client)
    monkeypatch.setattr(mailbox, "thread_snapshot", AsyncMock(return_value={"version": "new"}))
    from fastapi import HTTPException

    with pytest.raises(HTTPException) as error:
        await mailbox.execute_message_action(
            None,
            cred,
            {"Authorization": "Bearer test"},
            {"operation": "trash", "version": "old", "thread": "thread"},
        )
    assert error.value.status_code == 409
    client.post.assert_not_called()


def test_capacity_respects_dependencies_and_blocked_days():
    from datetime import date

    from app.api.life_os_routes.tasks import Capacity, capacity_plan
    from app.db.models.life_os import JarvisTask

    tasks = [
        JarvisTask(id=k, status="pending", estimatedMinutes=m)
        for k, m in [("second", 50), ("first", 90), ("third", 10)]
    ]
    result = capacity_plan(
        tasks,
        {"second": {"first"}, "third": {"second"}},
        Capacity(
            start=date(2027, 1, 1), end=date(2027, 1, 3), daily=60, blocked={date(2027, 1, 2)}
        ),
    )
    assert [r["id"] for r in result["plan"]] == ["first", "first", "second"]
    assert result["capacity"] == 120
    assert result["estimated"] == 150
    assert result["unscheduled"][-1] == {"id": "third", "reason": "Blocked"}


@pytest.mark.asyncio
async def test_sheet_version_and_literal_values(monkeypatch):
    from fastapi import HTTPException

    from app.services import workspace_actions as work

    client = Mock(
        post=AsyncMock(return_value=httpx.Response(200, json={"updates": {"updatedRows": 1}}))
    )
    monkeypatch.setattr(work, "get_http_client", lambda: client)
    monkeypatch.setattr(work, "connection", AsyncMock(return_value=(Mock(id="c", email="e"), {})))
    monkeypatch.setattr(work, "private_sheet", AsyncMock(return_value={"version": "2"}))
    data = dict(
        action="sheet_edit",
        credential="c",
        account="e",
        operation="append",
        spreadsheetId="s",
        destination={"version": "1"},
        rows=[["=1+2"]],
        range="A:P",
    )
    with pytest.raises(HTTPException):
        await work.execute(None, Mock(payload=data))
    client.post.assert_not_called()
    data["destination"] = {"version": "2"}
    assert (await work.execute(None, Mock(payload=data)))["ok"]
    assert client.post.call_args.kwargs["params"]["valueInputOption"] == "RAW"
    assert client.post.call_args.kwargs["json"]["values"] == [["=1+2"]]


def test_parallel_state_waits_for_children():
    from app.services.background_agents import group_state

    assert group_state(["Ready", "Running"]) == "Running"
    assert group_state(["Ready", "Ready"]) == "Ready"
    assert group_state(["Failed", "Ready"]) == "Failed"
    assert group_state(["Cancelled", "Cancelled"]) == "Cancelled"


@pytest.mark.asyncio
async def test_router_never_calls_untrusted_model(monkeypatch):
    from app.core.config import get_settings
    from app.services import llm_router

    monkeypatch.setattr(get_settings(), "trusted_private_providers", "")
    monkeypatch.setattr(
        llm_router, "get_configured_provider_keys", AsyncMock(return_value={"groq": "mock"})
    )
    invoke = AsyncMock()
    monkeypatch.setattr(llm_router, "_invoke_openai_compatible", invoke)
    response = await llm_router.call_llm(None, None, system_prompt="", user_prompt="private")
    assert response["providerUnavailable"]
    invoke.assert_not_awaited()
