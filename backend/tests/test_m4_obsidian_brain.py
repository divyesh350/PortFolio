"""Tests for Milestone M4 Obsidian Second Brain, Watchdog Indexer, MCP Server, and Training Compiler."""

from __future__ import annotations

import os
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.security import SESSION_COOKIE_NAME, AdminSessionPayload, create_session_token
from app.db.session import get_db_session
from app.main import create_app
from app.obsidian.mcp_server import obsidian_mcp
from app.obsidian.vault_service import (
    append_daily_journal,
    capture_thought,
    chunk_markdown_heading_aware,
    parse_markdown_note,
    resolve_safe_vault_path,
    save_research_report,
)
from app.obsidian.vault_watcher import should_ignore_vault_path, sync_note_file
from app.rag.memory_compactor import cosine_similarity
from app.rag.rule_detector import extract_salutation_override
from app.rag.training_compiler import run_training_compiler
from tests.fakes import TEST_SECRET, FakeResult


def test_vault_service_safety_frontmatter_wikilinks_and_chunking(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        resolve_safe_vault_path(tmp_path, "../../etc/passwd")

    with pytest.raises(ValueError):
        capture_thought(tmp_path, title="Bad", content="x", folder="99-JARVIS/Dossier")

    # Seed existing note so [[wikilink]] discovery links it
    (tmp_path / "06-Projects").mkdir(parents=True)
    (tmp_path / "06-Projects" / "Mezudion.md").write_text(
        "# Mezudion\nCold chain.", encoding="utf-8"
    )

    captured = capture_thought(
        tmp_path,
        title="Edge Caching Ideas",
        content="We should evaluate Mezudion offline sync and Redis cache TTLs.",
        folder="01-Ideas",
        tags=["Architecture"],
    )
    assert captured["relative_path"].startswith("01-Ideas/")
    assert "Mezudion" in captured["wikilinks"]

    note_file = tmp_path / captured["relative_path"]
    raw = note_file.read_text(encoding="utf-8")
    parsed = parse_markdown_note(raw)
    assert parsed.is_public is False
    assert "architecture" in parsed.tags
    assert "Mezudion" in parsed.wikilinks

    journal = append_daily_journal(tmp_path, entry="Completed M4 Obsidian pipeline.")
    assert journal["relative_path"].startswith("05-Journals/")
    assert (tmp_path / journal["relative_path"]).exists()

    report = save_research_report(
        tmp_path,
        topic="FastAPI MCP Benchmark",
        summary="Streamable HTTP scales cleanly.",
        key_findings=["Zero cold starts", "Sub-2ms local DB"],
        sources=["https://divyesh.mezudion.com"],
    )
    assert report["relative_path"] == "02-Research/fastapi-mcp-benchmark.md"

    long_md = "# Section A\n" + ("word " * 250) + "\n## Section B\n" + ("more " * 200)
    chunks = chunk_markdown_heading_aware(long_md, max_chars=800, overlap=120)
    assert len(chunks) >= 2
    assert chunks[0].startswith("# Section A")


def test_ignored_paths_mcp_tools_and_salutation_rule() -> None:
    assert should_ignore_vault_path(".obsidian/workspace.json") is True
    assert should_ignore_vault_path(".trash/deleted.md") is True
    assert should_ignore_vault_path("99-JARVIS/Dossier/jarvis-master-dossier.md") is True
    assert should_ignore_vault_path("01-Ideas/image.png") is True
    assert should_ignore_vault_path("04-Decisions/adr-01.md") is False

    tool_names = set(obsidian_mcp._tool_manager._tools.keys())
    assert {
        "mcp_capture_thought",
        "mcp_append_daily_journal",
        "mcp_save_research_report",
        "mcp_search_obsidian_vault",
    }.issubset(tool_names)

    assert extract_salutation_override("Please call me Boss from now on") == "Boss"
    assert cosine_similarity([1.0, 0.0], [1.0, 0.0]) == pytest.approx(1.0)
    assert cosine_similarity([1.0, 0.0], [0.0, 1.0]) == pytest.approx(0.0)


@pytest.mark.asyncio
async def test_vault_watcher_hash_dedupe_and_training_compiler(
    tmp_path: Path,
    monkeypatch: object,
) -> None:
    import app.obsidian.vault_watcher as vw

    async def fake_embed(db: object, text: str) -> list[float]:
        return [0.1] * 768

    async def fake_bg_tags(
        db: object, r: object, title: str, content: str, **kw: object
    ) -> list[str]:
        return ["adr"]

    monkeypatch.setattr(vw, "generate_gemini_embedding", fake_embed)  # type: ignore[attr-defined]
    monkeypatch.setattr(vw, "generate_background_tags", fake_bg_tags)  # type: ignore[attr-defined]

    (tmp_path / "04-Decisions").mkdir(parents=True)
    adr_path = tmp_path / "04-Decisions" / "adr-001.md"
    adr_path.write_text(
        "# ADR 001: Sovereign Local Postgres\n\nSecret gsk_abcdefghijklmnopqrstuvwxyz123456.",
        encoding="utf-8",
    )

    stored_index: dict[str, object] = {}

    class FakeDb:
        def __init__(self) -> None:
            self.added: list[object] = []

        async def execute(self, stmt: object, params: object = None) -> FakeResult:
            sql = str(stmt)
            if 'FROM "ObsidianNoteIndex"' in sql:
                if "WHERE" in sql:
                    return FakeResult(scalar=stored_index.get("04-Decisions/adr-001.md"))
                return FakeResult(scalars_list=list(stored_index.values()))
            if 'FROM "PersonaRule"' in sql:
                return FakeResult(
                    scalars_list=[SimpleNamespace(ruleText="Keep replies concise", scope="global")]
                )
            if 'FROM "AgentFeedback"' in sql:
                return FakeResult(
                    scalars_list=[
                        SimpleNamespace(
                            messageId="m1",
                            agentName="ops",
                            rating=-1,
                            correction="Verify task title before creating",
                        )
                    ]
                )
            if 'FROM "JarvisMessage"' in sql:
                return FakeResult(
                    scalars_list=[SimpleNamespace(id="m1", content="Created duplicate task")]
                )
            return FakeResult(scalar=None, scalars_list=[])

        def add(self, obj: object) -> None:
            if hasattr(obj, "relativePath"):
                stored_index[obj.relativePath] = obj
            self.added.append(obj)

        async def commit(self) -> None:
            return None

    fake_db = FakeDb()

    # 1. Initial index
    res1 = await sync_note_file(fake_db, None, tmp_path, "04-Decisions/adr-001.md")  # type: ignore[arg-type]
    assert res1["status"] == "indexed"
    assert res1["chunks"] == 1
    assert "04-Decisions/adr-001.md" in stored_index

    # 2. Repeat sync with unchanged hash incurs 0 tokens
    res2 = await sync_note_file(fake_db, None, tmp_path, "04-Decisions/adr-001.md")  # type: ignore[arg-type]
    assert res2["status"] == "unchanged"
    assert res2["tokens_used"] == 0

    # 3. Training compiler incorporates ADR note, redacts gsk_, and mirrors to 99-JARVIS/Dossier/
    compiled = await run_training_compiler(fake_db, None, vault_path=str(tmp_path))  # type: ignore[arg-type]
    assert compiled["obsidianNotesIncluded"] == 1
    assert compiled["sftExampleCount"] >= 2
    assert compiled["dpoPairCount"] >= 1

    dossier_mirror = tmp_path / "99-JARVIS" / "Dossier" / "jarvis-master-dossier.md"
    assert dossier_mirror.exists()
    dossier_content = dossier_mirror.read_text(encoding="utf-8")
    assert "ADR 001: Sovereign Local Postgres" in dossier_content
    assert "gsk_abcdefghijklmnopqrstuvwxyz" not in dossier_content
    assert "[REDACTED_API_KEY]" in dossier_content


def test_chat_quick_idea_capture_routes_deterministically_into_obsidian(
    tmp_path: Path,
    monkeypatch: object,
) -> None:
    os.environ["AUTH_SECRET"] = TEST_SECRET
    os.environ["OBSIDIAN_VAULT_PATH"] = str(tmp_path)
    from app.core.config import get_settings

    get_settings.cache_clear()

    import app.obsidian.vault_watcher as vw

    async def fake_embed(db: object, text: str) -> list[float]:
        return [0.1] * 768

    monkeypatch.setattr(vw, "generate_gemini_embedding", fake_embed)  # type: ignore[attr-defined]

    class FakeDb:
        async def execute(self, stmt: object, params: object = None) -> FakeResult:
            return FakeResult()

        def add(self, obj: object) -> None:
            if getattr(obj, "id", None) is None:
                obj.id = "msg_1"
            if getattr(obj, "createdAt", None) is None:
                obj.createdAt = datetime.now(UTC)

        async def commit(self) -> None:
            return None

        async def refresh(self, obj: object) -> None:
            return None

    app = create_app()

    async def _override_db() -> AsyncIterator[FakeDb]:
        yield FakeDb()

    app.dependency_overrides[get_db_session] = _override_db
    client = TestClient(app)
    token = create_session_token(
        AdminSessionPayload(sub="adm_1", email="divyesh@example.com", name="Divyesh"),
        secret_override=TEST_SECRET,
    )
    client.cookies.set(SESSION_COOKIE_NAME, token)

    resp = client.post(
        "/api/jarvis/chat",
        json={"message": "idea: Real-time Obsidian voice capture pipeline"},
    )
    assert resp.status_code == 200
    assert "01-Ideas/" in resp.text
    idea_files = list((tmp_path / "01-Ideas").glob("*.md"))
    assert len(idea_files) == 1
    get_settings.cache_clear()
