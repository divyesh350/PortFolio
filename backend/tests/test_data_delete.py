"""Owner-only selective personal data delete."""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import AccountScope
from app.db.models.jarvis import PersonaConfig
from app.db.session import get_db_session
from app.main import create_app
from app.services.data_delete import (
    CONFIRMATION_PHRASE,
    _reset_persona,
    delete_personal_data,
    is_owner_session,
)
from tests.fakes import TEST_SECRET


class _DummySession:
    async def commit(self) -> None:
        return None


class _PersonaSession:
    def __init__(self) -> None:
        self.added: list[PersonaConfig] = []
        self.flushed = 0

    async def execute(self, _stmt: Any) -> Any:
        class _Result:
            rowcount = 0

        return _Result()

    def add(self, obj: PersonaConfig) -> None:
        self.added.append(obj)

    async def flush(self) -> None:
        self.flushed += 1


def test_owner_session_accepts_legacy_admin_role() -> None:
    owner = AdminSessionPayload(
        sub="admin", email="admin@example.com", name="Admin", role="owner", sid="sid-1"
    )
    tenant = AdminSessionPayload(
        sub="tenant-1",
        email="user@example.com",
        name="User",
        role="user",
        sid="sid-2",
        tenant_id="tenant-1",
    )
    assert is_owner_session(owner) is True
    assert is_owner_session(tenant) is False


@pytest.mark.asyncio
async def test_delete_personal_data_requires_phrase_and_known_category() -> None:
    db = _DummySession()
    with pytest.raises(ValueError, match="DELETE MY DATA"):
        await delete_personal_data(
            db,  # type: ignore[arg-type]
            categories=["chat"],
            confirmation_phrase="please",
        )
    with pytest.raises(ValueError, match="Unknown data category"):
        await delete_personal_data(
            db,  # type: ignore[arg-type]
            categories=["secrets"],
            confirmation_phrase=CONFIRMATION_PHRASE,
        )
    with pytest.raises(ValueError, match="at least one"):
        await delete_personal_data(
            db,  # type: ignore[arg-type]
            categories=[],
            confirmation_phrase=CONFIRMATION_PHRASE,
        )


def test_data_delete_routes_require_owner_and_phrase(monkeypatch: Any) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    app = create_app()
    db = _DummySession()

    async def _override_db() -> Any:
        yield db

    app.dependency_overrides[get_db_session] = _override_db
    app.dependency_overrides[require_admin] = lambda: AdminSessionPayload(
        sub="tenant-1",
        email="user@example.com",
        name="User",
        role="user",
        sid="sid-2",
        tenant_id="tenant-1",
    )
    client = TestClient(app)
    denied = client.get("/api/settings/data/preview")
    assert denied.status_code == 403

    app.dependency_overrides[require_admin] = lambda: AdminSessionPayload(
        sub="admin", email="admin@example.com", name="Admin", role="owner", sid="sid-1"
    )

    async def fake_preview(_db: Any, _admin: Any = None) -> dict[str, Any]:
        return {
            "categories": [{"id": "chat", "label": "Chat", "count": 3}],
            "confirmationPhrase": CONFIRMATION_PHRASE,
            "kept": ["API keys"],
        }

    async def fake_delete(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
        return {"ok": True, "deleted": {"chat": {"sessions": 1}}, "categories": ["chat"]}

    monkeypatch.setattr("app.api.settings.preview_personal_data", fake_preview)
    monkeypatch.setattr("app.api.settings.delete_personal_data", fake_delete)

    preview = client.get("/api/settings/data/preview")
    assert preview.status_code == 200
    assert preview.json()["categories"][0]["count"] == 3

    missing = client.post(
        "/api/settings/data/delete",
        json={"categories": ["chat"], "confirmationPhrase": "nope"},
    )
    assert missing.status_code == 400

    ok = client.post(
        "/api/settings/data/delete",
        json={"categories": ["chat"], "confirmationPhrase": CONFIRMATION_PHRASE},
    )
    assert ok.status_code == 200
    assert ok.json()["ok"] is True


@pytest.mark.asyncio
async def test_reset_persona_reseeds_default_active_row() -> None:
    db = _PersonaSession()
    result = await _reset_persona(
        db,  # type: ignore[arg-type]
        AccountScope(tenant_id="default", owner_id="default"),
    )
    assert result == {"deleted": 0, "reseeded": 1}
    assert db.flushed >= 2
    assert len(db.added) == 1
    seeded = db.added[0]
    assert seeded.tenantId == "default"
    assert seeded.ownerId == "default"
    assert seeded.version == 1
    assert seeded.isActive is True
    assert seeded.systemPrompt == "You are JARVIS."
