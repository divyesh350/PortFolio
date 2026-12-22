"""Unit tests for dynamic Browser Copilot URL resolution, start/stop commands, frame endpoint, and multi-chat persistence."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

from app.api.browser import (
    BrowserChatCreateRequest,
    BrowserChatUpdateRequest,
    CandidateProfileUpdate,
    CopilotTurnRequest,
    browser_copilot_turn,
    create_browser_chat,
    delete_browser_chat,
    get_browser_session_frame,
    list_browser_chat_messages,
    list_browser_chats,
    router,
    update_browser_chat,
)
from app.browser import copilot as copilot_mod
from app.browser.copilot import (
    _deterministic_plan,
    _extract_explicit_url,
    _extract_followup_instruction,
    run_browser_copilot_turn,
)
from app.browser.local_runner import cookie_belongs_to_site, load_vault_cookies_for_site
from app.browser.providers import list_browser_provider_options
from app.core.auth import get_current_admin
from app.core.security import AdminSessionPayload, encrypt_secret
from app.db.models.jarvis import (
    BrowserSession,
    JarvisChatSession,
    JarvisMessage,
    ProviderSecret,
    SessionVaultEntry,
)
from app.db.session import get_db_session
from app.services.secrets import resolve_secret
from tests.fakes import FakeRedis, FakeResult


class _FakeDb:
    """In-memory async session double supporting multi-table Browser Copilot & Chat tests."""

    def __init__(self, initial: dict[type[Any], list[Any]] | None = None) -> None:
        self.rows: dict[type[Any], list[Any]] = initial or {}
        self.added: list[Any] = []
        self.deleted: list[Any] = []

    def add(self, obj: Any) -> None:
        now = datetime.now(UTC)
        if getattr(obj, "id", None) is None:
            obj.id = f"id-{len(self.added) + 1}"
        for ts_attr in ("createdAt", "updatedAt", "lastMessageAt", "startedAt"):
            if hasattr(obj, ts_attr) and getattr(obj, ts_attr, None) is None:
                setattr(obj, ts_attr, now)
        if isinstance(obj, JarvisChatSession) and obj.pinned is None:
            obj.pinned = False
        if isinstance(obj, JarvisChatSession) and obj.archived is None:
            obj.archived = False
        self.rows.setdefault(type(obj), []).append(obj)
        self.added.append(obj)

    async def delete(self, obj: Any) -> None:
        self.deleted.append(obj)
        bucket = self.rows.get(type(obj), [])
        if obj in bucket:
            bucket.remove(obj)
        if isinstance(obj, JarvisChatSession):
            msgs = self.rows.get(JarvisMessage, [])
            self.rows[JarvisMessage] = [m for m in msgs if m.sessionId != obj.id]

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        return None

    async def refresh(self, obj: Any) -> None:
        del obj
        return None

    async def execute(self, stmt: Any) -> FakeResult:
        stmt_str = str(stmt)
        if 'FROM "BrowserSession"' in stmt_str:
            items = list(self.rows.get(BrowserSession, []))
            if "WHERE" in stmt_str and len(items) == 1:
                return FakeResult(scalar=items[0], scalars_list=items)
            active = [
                b
                for b in items
                if b.status in ("queued", "running", "paused", "takeover", "review")
            ]
            return FakeResult(
                scalar=active[0] if active else (items[0] if items else None),
                scalars_list=items,
            )
        if 'FROM "JarvisChatSession"' in stmt_str:
            items = [
                c
                for c in self.rows.get(JarvisChatSession, [])
                if c.agentId == "browser_copilot" and not c.archived
            ]
            return FakeResult(scalar=items[0] if items else None, scalars_list=items)
        if 'FROM "JarvisMessage"' in stmt_str:
            msgs = list(self.rows.get(JarvisMessage, []))
            if "count(" in stmt_str.lower():
                counts: dict[str, int] = {}
                for m in msgs:
                    if m.sessionId:
                        counts[m.sessionId] = counts.get(m.sessionId, 0) + 1
                return FakeResult(rows=list(counts.items()))
            return FakeResult(scalar=msgs[-1] if msgs else None, scalars_list=msgs)
        if 'FROM "ProviderSecret"' in stmt_str:
            secrets = list(self.rows.get(ProviderSecret, []))
            return FakeResult(scalar=secrets[0] if secrets else None, scalars_list=secrets)
        if 'FROM "SessionVaultEntry"' in stmt_str:
            entries = list(self.rows.get(SessionVaultEntry, []))
            return FakeResult(scalar=entries[0] if entries else None, scalars_list=entries)
        return FakeResult(scalar=None, scalars_list=[])


def _fake_request(redis_client: Any = None) -> Request:
    app = SimpleNamespace(state=SimpleNamespace(redis=redis_client))
    return SimpleNamespace(
        app=app,
        is_disconnected=_always_connected,
    )  # type: ignore[return-value]


async def _always_connected() -> bool:
    return False


_ADMIN = AdminSessionPayload(
    sub="admin", email="admin@test.local", name="Admin", role="admin", sid="sid-1"
)


def test_extract_explicit_url_handles_urls_and_domains() -> None:
    assert _extract_explicit_url("open this https://www.spotify.com/") == "https://www.spotify.com/"
    assert _extract_explicit_url("go to console.neon.tech") == "https://console.neon.tech"
    assert _extract_explicit_url("open any random site") is None


def test_extract_followup_instruction_splits_compound_open_commands() -> None:
    assert (
        _extract_followup_instruction("open the spotify and play lover song") == "play lover song"
    )
    assert _extract_followup_instruction("open perplexity and search fastapi") == "search fastapi"
    assert _extract_followup_instruction("open github") is None


def test_deterministic_plan_handles_play_and_search_with_searchbox() -> None:
    plan = _deterministic_plan(
        "play lover song",
        ['[e1] searchbox "What do you want to play?"'],
        current_url="https://open.spotify.com/",
    )
    assert plan["action"] == "fill"
    assert plan["target"] == "e1"
    assert plan["value"] == "lover song"
    assert plan["submit"] is True


async def test_get_browser_session_frame_without_redis_image_does_not_500() -> None:
    sess = BrowserSession(
        id="sess-1",
        provider="docker_chromium",
        providerUsed="docker_chromium",
        site="spotify.com",
        sourceUrl="https://open.spotify.com/",
        targetUrl="https://open.spotify.com/",
        status="running",
        stage="launching_chromium",
    )
    db = _FakeDb({BrowserSession: [sess]})
    redis = FakeRedis()
    res = await get_browser_session_frame(
        "sess-1",
        _fake_request(redis),
        _ADMIN,
        db,  # type: ignore[arg-type]
    )
    assert res["sessionId"] == "sess-1"
    assert res["status"] == "running"
    assert res["imageBase64"] is None


async def test_copilot_play_in_live_session_avoids_music_match_chat_card(
    monkeypatch: Any,
) -> None:
    """Play / next-song intents must run in Playwright, not return Music match chat UI."""
    sess = BrowserSession(
        id="sess-yt",
        provider="docker_chromium",
        providerUsed="docker_chromium",
        site="youtube.com",
        sourceUrl="https://www.youtube.com/",
        targetUrl="https://www.youtube.com/",
        status="running",
        stage="ready",
    )
    db = _FakeDb({BrowserSession: [sess]})

    async def _fake_yt(_db: Any, _song: str) -> str:
        return "https://www.youtube.com/watch?v=dQw4w9WgXcQ"

    async def _fake_send(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        return {
            "ok": True,
            "currentUrl": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        }

    monkeypatch.setattr(copilot_mod, "_resolve_youtube_watch_url", _fake_yt)
    monkeypatch.setattr(copilot_mod, "send_session_command", _fake_send)

    res = await run_browser_copilot_turn(
        db,  # type: ignore[arg-type]
        None,
        message="play the kalyani song in current session",
        session_id="sess-yt",
    )
    assert "Music match for" not in res["reply"]
    assert res["actionExecuted"] == "navigate"
    assert res["sessionId"] == "sess-yt"


async def test_copilot_bare_start_asks_target_without_static_urls() -> None:
    db = _FakeDb()
    res = await run_browser_copilot_turn(
        db,  # type: ignore[arg-type]
        None,
        message="start session",
    )
    assert res["needsInput"] is True
    assert res["missingFields"] == ["targetUrl"]
    assert "github.com" not in res["reply"].lower()
    assert "linkedin.com" not in res["reply"].lower()


async def test_copilot_dynamic_open_and_stop_session(monkeypatch: Any) -> None:
    async def _fake_call_llm(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        return {"text": '{"url": "https://open.spotify.com/", "followup": "play lover"}'}

    async def _fake_opts(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        return {
            "recommended": "docker_chromium",
            "hasSavedCookies": False,
            "options": [
                {
                    "id": "docker_chromium",
                    "name": "Docker Chromium (Local)",
                    "configured": True,
                    "cost": "Free",
                    "recommended": True,
                }
            ],
        }

    async def _fake_enqueue(*args: Any, **kwargs: Any) -> bool:
        del args, kwargs
        return True

    monkeypatch.setattr(copilot_mod, "call_llm", _fake_call_llm)
    monkeypatch.setattr(copilot_mod, "list_browser_provider_options", _fake_opts)
    monkeypatch.setattr("app.browser.session_manager.enqueue_arq_job", _fake_enqueue)

    db = _FakeDb()
    launched = await run_browser_copilot_turn(
        db,  # type: ignore[arg-type]
        None,
        message="open the spotify and play lover",
    )
    assert launched["launched"] is True
    assert launched["url"] == "https://open.spotify.com/"
    assert launched["actionExecuted"] == "launch"
    created_sess = db.rows[BrowserSession][0]
    assert created_sess.stepLogJson == {"steps": [], "pendingGoal": "play lover"}

    stopped = await run_browser_copilot_turn(
        db,  # type: ignore[arg-type]
        None,
        message="stop",
        session_id=created_sess.id,
    )
    assert stopped["actionExecuted"] == "kill"
    assert stopped["sessionStatus"] == "stopped"
    assert created_sess.status == "stopped"


async def test_multi_chat_create_persist_rename_and_delete(monkeypatch: Any) -> None:
    async def _fake_opts(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        return {
            "recommended": "docker_chromium",
            "hasSavedCookies": False,
            "options": [{"id": "docker_chromium", "name": "Docker Chromium", "configured": True}],
        }

    async def _fake_enqueue(*args: Any, **kwargs: Any) -> bool:
        del args, kwargs
        return True

    monkeypatch.setattr(copilot_mod, "list_browser_provider_options", _fake_opts)
    monkeypatch.setattr("app.browser.session_manager.enqueue_arq_job", _fake_enqueue)

    db = _FakeDb()
    req = _fake_request(None)

    c1 = await create_browser_chat(BrowserChatCreateRequest(title="New Browser Chat"), _ADMIN, db)  # type: ignore[arg-type]
    c2 = await create_browser_chat(BrowserChatCreateRequest(title="Second Chat"), _ADMIN, db)  # type: ignore[arg-type]
    assert len(await list_browser_chats(_ADMIN, db)) == 2  # type: ignore[arg-type]

    turn = await browser_copilot_turn(
        CopilotTurnRequest(message="open https://news.ycombinator.com", chatId=c1["id"]),
        req,
        _ADMIN,
        db,  # type: ignore[arg-type]
    )
    assert turn["chatId"] == c1["id"]
    assert "news.ycombinator.com" in turn["chatTitle"]
    msgs = await list_browser_chat_messages(c1["id"], _ADMIN, db)  # type: ignore[arg-type]
    assert len(msgs) == 2
    assert msgs[0]["role"] == "user"
    assert msgs[1]["role"] == "assistant"

    renamed = await update_browser_chat(
        c2["id"],
        BrowserChatUpdateRequest(title="Neon Research", pinned=True),
        _ADMIN,
        db,  # type: ignore[arg-type]
    )
    assert renamed["title"] == "Neon Research"
    assert renamed["pinned"] is True

    deleted = await delete_browser_chat(c1["id"], req, _ADMIN, db)  # type: ignore[arg-type]
    assert deleted["ok"] is True
    remaining = await list_browser_chats(_ADMIN, db)  # type: ignore[arg-type]
    assert len(remaining) == 1
    assert remaining[0]["id"] == c2["id"]
    # Deleting c1 also stopped its exclusive active browser session
    assert db.rows[BrowserSession][0].status == "stopped"


async def test_copilot_handles_stale_encrypted_provider_secret_without_500(
    monkeypatch: Any,
) -> None:
    """Undecryptable ProviderSecret rows (InvalidTag) must fall back instead of 500ing copilot."""
    old_secret = "old-auth-secret-material-at-least-32-chars"
    new_secret = "new-auth-secret-material-at-least-32-chars"
    enc = encrypt_secret("tok_stale_browserless", secret_override=old_secret)
    stale_row = ProviderSecret(
        keyName="browserless_token",
        category="browser",
        label="Browserless Token",
        encryptedValue=enc.ciphertext,
        iv=enc.iv,
        authTag=enc.auth_tag,
        lastFour=enc.last_four,
        isActive=True,
    )

    monkeypatch.setenv("AUTH_SECRET", new_secret)
    monkeypatch.delenv("BROWSERLESS_TOKEN", raising=False)
    monkeypatch.setattr("app.services.secrets._get_auth_secret", lambda: new_secret)

    async def _fake_enqueue(*args: Any, **kwargs: Any) -> bool:
        del args, kwargs
        return True

    monkeypatch.setattr("app.browser.session_manager.enqueue_arq_job", _fake_enqueue)

    db = _FakeDb({ProviderSecret: [stale_row]})
    # Direct secret resolution returns None (env fallback) instead of raising InvalidTag
    assert await resolve_secret(db, "browserless_token") is None  # type: ignore[arg-type]

    chat = await create_browser_chat(BrowserChatCreateRequest(title="New Browser Chat"), _ADMIN, db)  # type: ignore[arg-type]
    turn = await browser_copilot_turn(
        CopilotTurnRequest(message="https://open.spotify.com/", chatId=chat["id"]),
        _fake_request(None),
        _ADMIN,
        db,  # type: ignore[arg-type]
    )
    assert turn["launched"] is True
    assert turn["url"] == "https://open.spotify.com/"
    assert turn["actionExecuted"] == "launch"


async def test_copilot_error_detail_includes_exception_type_when_message_empty(
    monkeypatch: Any,
) -> None:
    """Exceptions with empty str(exc) (e.g. TimeoutError) must still yield non-empty detail."""

    async def _boom(*args: Any, **kwargs: Any) -> dict[str, Any]:
        del args, kwargs
        raise TimeoutError()

    monkeypatch.setattr("app.api.browser.run_browser_copilot_turn", _boom)

    db = _FakeDb()
    with pytest.raises(HTTPException) as exc_info:
        await browser_copilot_turn(
            CopilotTurnRequest(message="https://open.spotify.com/"),
            _fake_request(None),
            _ADMIN,
            db,  # type: ignore[arg-type]
        )
    assert exc_info.value.status_code == 500
    assert exc_info.value.detail == "Browser copilot failed: TimeoutError"


def test_cookie_capture_scopes_domains_to_the_started_site() -> None:
    assert cookie_belongs_to_site(".naukri.com", "naukri.com")
    assert cookie_belongs_to_site("www.naukri.com", "naukri.com")
    assert not cookie_belongs_to_site("accounts.google.com", "naukri.com")
    assert not cookie_belongs_to_site("notnaukri.com", "naukri.com")
    assert not cookie_belongs_to_site("naukri.com.example.org", "naukri.com")


def test_job_profile_normalizes_form_values_and_preserves_omitted_fields() -> None:
    payload = CandidateProfileUpdate.model_validate(
        {"yearsExperience": " ", "targetSalaryMin": "12,50,000", "skills": "Python, , SQL"}
    )
    assert payload.model_dump(exclude_unset=True) == {
        "yearsExperience": None,
        "targetSalaryMin": 1250000,
        "skills": ["Python", "SQL"],
    }


def test_job_profile_rejects_invalid_numbers_before_persisting() -> None:
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_admin] = lambda: _ADMIN
    app.dependency_overrides[get_db_session] = lambda: None
    with TestClient(app) as client:
        res = client.put(
            "/api/browser/candidate-profile",
            json={"yearsExperience": 2.5, "targetSalaryMin": 2_147_483_648},
        )
    assert res.status_code == 422
    assert {issue["loc"][-1] for issue in res.json()["detail"]} == {
        "yearsExperience",
        "targetSalaryMin",
    }


async def test_vault_cookies_invalid_tag_returns_empty_and_provider_opts_matches_url(
    monkeypatch: Any,
) -> None:
    old_secret = "old-auth-secret-material-at-least-32-chars"
    new_secret = "new-auth-secret-material-at-least-32-chars"
    enc = encrypt_secret('[{"name":"sid","value":"1"}]', secret_override=old_secret)
    vault_row = SessionVaultEntry(
        site="open.spotify.com",
        domainFilter="open.spotify.com",
        encryptedPayload=enc.ciphertext,
        iv=enc.iv,
        authTag=enc.auth_tag,
        cookieCount=1,
        payloadBytes=27,
        expiresAt=datetime.now(UTC) + timedelta(days=1),
        revokedAt=None,
    )
    monkeypatch.setattr(
        "app.browser.local_runner.get_settings",
        lambda: SimpleNamespace(auth_secret=new_secret),
    )

    db = _FakeDb({SessionVaultEntry: [vault_row]})
    cookies = await load_vault_cookies_for_site(db, "open.spotify.com")  # type: ignore[arg-type]
    assert cookies == []

    opts = await list_browser_provider_options(db, site="https://open.spotify.com/")  # type: ignore[arg-type]
    assert opts["hasSavedCookies"] is True
