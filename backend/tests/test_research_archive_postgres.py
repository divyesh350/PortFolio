"""Verify research archival after a temporary vault or indexing failure."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.db.models.skills_artifacts import JarvisArtifact
from app.services import research_archive
from tests.test_jarvis_postgres import postgres_app  # noqa: F401


async def test_archive_recovers_with_stable_note_and_preserves_research_order(
    postgres_app,  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, engine = postgres_app()
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    vault = tmp_path / "vault"
    content = '[{"data":{"results":[{"name":"Clinic One"},{"name":"Clinic Two"}]}}]'
    indexing = AsyncMock(side_effect=[RuntimeError("index unavailable"), {"status": "synced"}])
    monkeypatch.setattr(research_archive, "index_single_note", indexing)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(JarvisArtifact.__table__.create)
        async with sessions.begin() as db:
            db.add(
                JarvisArtifact(
                    id="dental-research",
                    sourceType="chat_research",
                    sourceRefId="conversation",
                    title="Bengaluru dental clinics",
                    kind="json",
                    contentText=content,
                )
            )

        async with sessions() as db:
            assert not await research_archive.sync_next_research_note(db, vault)
        vault.mkdir()
        async with sessions() as db:
            with pytest.raises(RuntimeError, match="index unavailable"):
                await research_archive.sync_next_research_note(db, vault)
            await db.rollback()

        (path,) = vault.rglob("*.md")
        note = path.read_text()
        assert note.index("Clinic One") < note.index("Clinic Two")
        assert "dental-research" in note
        path.write_text(note + "\nEdited in Obsidian.\n")

        async with sessions() as db:
            assert await research_archive.sync_next_research_note(db, vault)
            artifact = await db.get(JarvisArtifact, "dental-research")
            assert artifact.obsidianPath == path.relative_to(vault).as_posix()
            assert artifact.contentText == content
            assert not await research_archive.sync_next_research_note(db, vault)

        assert list(vault.rglob("*.md")) == [path]
        assert path.read_text().endswith("Edited in Obsidian.\n")
        assert indexing.await_count == 2
    finally:
        await engine.dispose()
