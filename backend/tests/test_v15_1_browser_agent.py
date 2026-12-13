"""v15.1 browser agent: active-session reuse, navigate SSRF, ref targeting, media URLs."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import pytest

from app.browser.intent_router import (
    build_media_search_url,
    classify_browser_intent,
    is_browser_follow_up,
)
from app.browser.local_runner import REF_PATTERN, execute_page_action
from app.browser.session_manager import (
    browser_active_cache_key,
    get_active_browser_session,
    send_browser_act_command,
)
from app.command_center.hydration import SYSTEM_ROUTINES, next_fire_ist
from app.services.ui_command_allowlist import sanitize_ui_command
from tests.fakes import FakeRedis, FakeResult


class _FakeLocator:
    def __init__(self, count: int = 1) -> None:
        self._count = count
        self.clicked = False

    @property
    def first(self) -> _FakeLocator:
        return self

    async def count(self) -> int:
        return self._count

    async def scroll_into_view_if_needed(self, **_: Any) -> None:
        return None

    async def click(self, **_: Any) -> None:
        self.clicked = True


class _FakePage:
    def __init__(self) -> None:
        self.url = "https://news.ycombinator.com/"
        self.refs: dict[str, _FakeLocator] = {}
        self.goto_calls: list[str] = []

    def locator(self, selector: str) -> _FakeLocator:
        ref = selector.split('"')[1] if '"' in selector else ""
        return self.refs.setdefault(ref, _FakeLocator())

    async def goto(self, url: str, **_: Any) -> None:
        self.goto_calls.append(url)
        self.url = url

    async def wait_for_load_state(self, *_: Any, **__: Any) -> None:
        return None

    async def title(self) -> str:
        return "Title"

    async def inner_text(self, _sel: str) -> str:
        return "body"

    async def evaluate(self, *_: Any) -> list[str]:
        return ['[e1] link "Home" href="/"']


class _FakeDb:
    def __init__(self, row: Any) -> None:
        self._row = row

    async def execute(self, *_: Any, **__: Any) -> FakeResult:
        return FakeResult(scalar=self._row)


@pytest.mark.asyncio
async def test_navigate_blocks_private_targets() -> None:
    page = _FakePage()
    for bad in ("http://127.0.0.1/admin", "http://api:8000/x", "file:///etc/passwd"):
        res = await execute_page_action(page, action="navigate", value=bad)
        assert res["ok"] is False
    assert page.goto_calls == []


@pytest.mark.asyncio
async def test_ref_click_reports_url_change_and_elements() -> None:
    page = _FakePage()
    assert REF_PATTERN.match("e12")
    res = await execute_page_action(page, action="click", target="e1")
    assert res["ok"] is True
    assert page.refs["e1"].clicked is True
    assert res["interactiveElements"] == ['[e1] link "Home" href="/"']
    assert res["urlChanged"] is False


@pytest.mark.asyncio
async def test_unsupported_action_rejected_without_redis() -> None:
    res = await send_browser_act_command(None, None, "sid", action="rm_rf")  # type: ignore[arg-type]
    assert res["errorCode"] == "BROWSER_ACTION_UNSUPPORTED"


@pytest.mark.asyncio
async def test_active_session_lookup_and_redis_mirror() -> None:
    row = SimpleNamespace(
        id="sess1",
        status="running",
        targetUrl="https://github.com/trending",
        sourceUrl=None,
        sessionKind="general",
    )
    redis = FakeRedis()
    found = await get_active_browser_session(_FakeDb(row), "t1", redis)  # type: ignore[arg-type]
    assert found is not None and found["id"] == "sess1"
    assert browser_active_cache_key("t1") in redis.kv
    assert await get_active_browser_session(_FakeDb(None), "t1", redis) is None  # type: ignore[arg-type]
    assert browser_active_cache_key("t1") not in redis.kv


def test_follow_up_routing_and_media_urls() -> None:
    assert is_browser_follow_up("go to github.com/trending")
    assert is_browser_follow_up("click the first result")
    assert not is_browser_follow_up("play lofi on spotify")
    assert build_media_search_url("spotify", "lofi beats") == (
        "https://open.spotify.com/search/lofi%20beats"
    )
    assert build_media_search_url("youtube", "lofi beats") == (
        "https://www.youtube.com/results?search_query=lofi+beats"
    )
    dec = classify_browser_intent("play lofi on spotify")
    assert dec.action == "open_external" and dec.is_media_or_drm


def test_open_external_url_ui_command_https_only() -> None:
    ok = sanitize_ui_command({"action": "open_external_url", "url": "https://open.spotify.com/x"})
    assert ok is not None and ok["url"].startswith("https://")
    assert sanitize_ui_command({"action": "open_external_url", "url": "http://x.test"}) is None
    assert sanitize_ui_command({"action": "open_external_url", "url": "javascript:1"}) is None


def test_system_routines_next_fire_in_ist() -> None:
    now = datetime(2026, 12, 13, 21, 0, tzinfo=UTC)  # 02:30 IST next day
    assert len(SYSTEM_ROUTINES) == 5
    fire = next_fire_ist("02:45", now)
    assert fire.hour == 2 and fire.minute == 45
    assert fire > now
