"""Tests for Obsidian note save endpoint (relativePath) and Firecrawl v2 research routing."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.auth import require_admin
from app.core.config import get_settings
from app.core.security import AdminSessionPayload
from app.db.models.jarvis import KnowledgeEmbedding
from app.db.models.obsidian import ObsidianNoteIndex
from app.db.session import get_db_session
from app.main import create_app
from app.obsidian.vault_service import capture_thought, write_note_atomic
from app.services import obsidian_tools, research_tools
from app.services.research_router import (
    GooglePlacesTool,
    IntentClassifier,
    ResearchRouter,
    ToolConfig,
    ToolRegistry,
)
from tests.fakes import FakeResult


class _InMemObsidianSession:
    """Minimal async DB session double for Obsidian note saving & indexing."""

    def __init__(self) -> None:
        self.rows: dict[type[Any], list[Any]] = {}
        self.added: list[Any] = []
        self.committed = 0

    def add(self, obj: Any) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = f"id-{len(self.added) + 1}"
        if hasattr(obj, "createdAt") and getattr(obj, "createdAt", None) is None:
            obj.createdAt = datetime.now(UTC)
        if hasattr(obj, "updatedAt") and getattr(obj, "updatedAt", None) is None:
            obj.updatedAt = datetime.now(UTC)
        self.rows.setdefault(type(obj), []).append(obj)
        self.added.append(obj)

    async def commit(self) -> None:
        self.committed += 1

    async def execute(self, stmt: Any, params: Any = None) -> FakeResult:
        del params
        col_desc = getattr(stmt, "column_descriptions", None) or []
        if col_desc:
            entity = col_desc[0].get("entity")
            items = list(self.rows.get(entity, []))
            return FakeResult(scalar=items[0] if items else None, scalars_list=items)
        return FakeResult(scalar=None, scalars_list=[])


def _override_admin() -> AdminSessionPayload:
    return AdminSessionPayload(
        sub="owner-1",
        email="owner@mezudion.com",
        name="Divyesh",
        role="admin",
    )


def test_post_obsidian_notes_saves_file_and_returns_relative_path(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("OBSIDIAN_VAULT_PATH", str(tmp_path))
    get_settings.cache_clear()

    async def _fake_embed(*args: Any, **kwargs: Any) -> list[float]:
        del args, kwargs
        return [0.1] * 768

    monkeypatch.setattr("app.obsidian.vault_watcher.generate_gemini_embedding", _fake_embed)
    monkeypatch.setattr(obsidian_tools, "generate_gemini_embedding", _fake_embed)

    app = create_app()
    fake_db = _InMemObsidianSession()
    app.dependency_overrides[require_admin] = _override_admin
    app.dependency_overrides[get_db_session] = lambda: fake_db
    client = TestClient(app)

    resp = client.post(
        "/api/obsidian/notes",
        json={
            "title": "Real estate business (No website)",
            "content": "## Leads\n- Example Realty, Mumbai",
            "folder": "02-Research",
            "tags": ["jarvis", "note"],
            "projectRef": None,
            "useAsMemory": False,
        },
    )
    assert resp.status_code == 201
    data = resp.json()
    assert data["relativePath"].startswith("02-Research/")
    assert data["relativePath"].endswith(".md")
    assert data["memoryIndexed"] is False
    assert (tmp_path / data["relativePath"]).is_file()
    assert len(fake_db.rows[ObsidianNoteIndex]) == 1

    # Also verify useAsMemory=True writes KnowledgeEmbedding memory row
    resp_mem = client.post(
        "/api/obsidian/notes",
        json={
            "title": "Real estate playbook",
            "content": "Pitch modern landing pages to agencies without websites.",
            "folder": "02-Research",
            "tags": ["jarvis", "memory"],
            "projectRef": None,
            "useAsMemory": True,
        },
    )
    assert resp_mem.status_code == 201
    assert resp_mem.json()["memoryIndexed"] is True
    assert any(
        isinstance(obj, KnowledgeEmbedding) and obj.sourceType == "obsidian_note"
        for obj in fake_db.added
    )

    # Disallowed system folder returns 400 JSON detail instead of unhandled 500
    bad_resp = client.post(
        "/api/obsidian/notes",
        json={
            "title": "System tamper",
            "content": "nope",
            "folder": "99-JARVIS/Dossier",
            "useAsMemory": False,
        },
    )
    assert bad_resp.status_code == 400
    assert "99-JARVIS" in bad_resp.json()["detail"]
    get_settings.cache_clear()


class _MockResponse:
    def __init__(self, status_code: int, payload: dict[str, Any]) -> None:
        self.status_code = status_code
        self._payload = payload
        self.text = str(payload)

    @property
    def is_success(self) -> bool:
        return 200 <= self.status_code < 300

    def json(self) -> dict[str, Any]:
        return self._payload


@pytest.mark.asyncio
async def test_research_router_uses_firecrawl_v2_and_avoids_places_hijack(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, str, dict[str, Any] | None]] = []

    class _MockHttpClient:
        async def post(self, url: str, **kwargs: Any) -> _MockResponse:
            calls.append(("POST", url, kwargs.get("json")))
            if url == "https://api.firecrawl.dev/v2/search":
                return _MockResponse(
                    200,
                    {
                        "success": True,
                        "data": {
                            "web": [
                                {
                                    "title": "Firecrawl v2 Result",
                                    "url": "https://firecrawl.dev/docs",
                                    "description": "Web search via Firecrawl v2",
                                }
                            ]
                        },
                    },
                )
            if url == "https://api.firecrawl.dev/v2/scrape":
                return _MockResponse(
                    200,
                    {
                        "success": True,
                        "data": {
                            "markdown": "# Pricing\nStarter $19/mo",
                            "metadata": {"title": "Stripe Pricing"},
                        },
                    },
                )
            raise AssertionError(f"Unexpected POST URL: {url}")

        async def get(self, url: str, **kwargs: Any) -> _MockResponse:
            del kwargs
            calls.append(("GET", url, None))
            if url.startswith("https://api.firecrawl.dev/v2/search/research/papers"):
                return _MockResponse(
                    200,
                    {
                        "success": True,
                        "data": [
                            {"title": "Attention Is All You Need", "primaryId": "arxiv:1706.03762"}
                        ],
                    },
                )
            raise AssertionError(f"Unexpected GET URL: {url}")

    monkeypatch.setenv("FIRECRAWL_API_KEY", "fc-test-key")
    monkeypatch.setattr(research_tools, "get_http_client", lambda: _MockHttpClient())

    db = _InMemObsidianSession()
    classifier = IntentClassifier()

    # General query with " in " must NOT be hijacked by GooglePlacesTool
    assert classifier.classify("AI market trends in 2026")[0] == "tavily"
    assert not GooglePlacesTool("gp-key").can_handle("AI market trends in 2026")

    # Local business query with "without website" strips filler in _parse_query
    places_tool = GooglePlacesTool("gp-key")
    assert places_tool.can_handle("Real estate businesses without website in Mumbai")
    niche, loc = places_tool._parse_query("Real estate businesses without website in Mumbai")
    assert niche == "real estate businesses"
    assert loc == "mumbai"

    router = ResearchRouter(
        registry=ToolRegistry(ToolConfig(firecrawl_key="fc-test-key", google_places_key="gp-key"))
    )

    # 1. General query containing "in" -> Firecrawl v2 search
    res_web = await router.research(db, "AI market trends in 2026")  # type: ignore[arg-type]
    assert res_web.provider == "firecrawl_v2"
    assert res_web.data["results"][0]["title"] == "Firecrawl v2 Result"

    # 2. Local business lead query when only Firecrawl is configured -> Firecrawl v2 search
    fc_only_router = ResearchRouter(registry=ToolRegistry(ToolConfig(firecrawl_key="fc-test-key")))
    res_biz = await fc_only_router.research(
        db,  # type: ignore[arg-type]
        "Real estate businesses without website in Mumbai",
    )
    assert res_biz.provider == "firecrawl_v2"

    # 3. URL analysis query -> Firecrawl v2 scrape
    res_url = await router.research(db, "Analyze https://stripe.com/pricing")  # type: ignore[arg-type]
    assert res_url.provider == "firecrawl_scrape_v2"
    assert "Starter $19/mo" in res_url.data["pages"][0]["content"]

    # 4. Academic paper query -> Firecrawl Research Index
    res_paper = await router.research(
        db,  # type: ignore[arg-type]
        "Find arxiv papers on attention mechanisms",
    )
    assert res_paper.provider == "firecrawl_research_index"
    assert res_paper.data["papers"][0]["primaryId"] == "arxiv:1706.03762"

    # Verify Firecrawl v2 endpoints were actually called
    called_urls = [u for _, u, _ in calls]
    assert "https://api.firecrawl.dev/v2/search" in called_urls
    assert "https://api.firecrawl.dev/v2/scrape" in called_urls
    assert any(
        u.startswith("https://api.firecrawl.dev/v2/search/research/papers") for u in called_urls
    )


@pytest.mark.asyncio
async def test_firecrawl_failure_does_not_mislabel_tavily_as_firecrawl(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _FailingFirecrawlHttp:
        async def post(self, url: str, **kwargs: Any) -> _MockResponse:
            del kwargs
            if "firecrawl.dev" in url:
                return _MockResponse(500, {"error": "firecrawl down"})
            if url == "https://api.tavily.com/search":
                return _MockResponse(
                    200,
                    {
                        "results": [
                            {
                                "title": "Tavily Result",
                                "url": "https://example.com",
                                "content": "Fallback content",
                            }
                        ]
                    },
                )
            raise AssertionError(f"Unexpected POST URL: {url}")

    monkeypatch.setenv("FIRECRAWL_API_KEY", "fc-test-key")
    monkeypatch.setenv("TAVILY_API_KEY", "tvly-test-key")
    monkeypatch.setattr(research_tools, "get_http_client", lambda: _FailingFirecrawlHttp())

    db = _InMemObsidianSession()
    router = ResearchRouter(
        registry=ToolRegistry(ToolConfig(firecrawl_key="fc-test-key", tavily_key="tvly-test-key"))
    )
    res = await router.research(db, "SaaS pricing model documentation")  # type: ignore[arg-type]
    assert res.provider == "tavily"
    assert res.data["results"][0]["title"] == "Tavily Result"


def test_same_title_captures_keep_separate_note_identity(tmp_path: Path) -> None:
    first = capture_thought(tmp_path, title="Dental clinic research", content="Initial evidence")
    second = capture_thought(tmp_path, title="Dental clinic research", content="New evidence")
    first_path = tmp_path / first["relative_path"]
    second_path = tmp_path / second["relative_path"]
    assert first_path != second_path
    assert "Initial evidence" in first_path.read_text()
    assert "New evidence" in second_path.read_text()

    write_note_atomic(first_path, "Updated evidence")
    assert first_path.read_text() == "Updated evidence"
    assert "New evidence" in second_path.read_text()
