"""ProviderSecret vault must persist tenant and owner scope on upsert."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

from app.core.utils import account_context
from app.db.models.jarvis import ProviderSecret
from app.services.secrets import upsert_secret
from tests.fakes import TEST_SECRET, FakeResult


class _ScopedSession:
    def __init__(self) -> None:
        self.rows: list[ProviderSecret] = []

    def add(self, obj: Any) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = f"secret-{len(self.rows) + 1}"
        if getattr(obj, "createdAt", None) is None:
            obj.createdAt = datetime.now(UTC)
        if getattr(obj, "updatedAt", None) is None:
            obj.updatedAt = datetime.now(UTC)
        if isinstance(obj, ProviderSecret):
            self.rows = [r for r in self.rows if r.keyName != obj.keyName]
            self.rows.append(obj)

    async def commit(self) -> None:
        return None

    async def refresh(self, obj: Any) -> None:
        del obj
        return None

    async def execute(self, stmt: Any, params: Any = None) -> FakeResult:
        del params, stmt
        row = self.rows[0] if self.rows else None
        return FakeResult(scalar=row, scalars_list=list(self.rows))


@pytest.mark.asyncio
async def test_upsert_secret_sets_tenant_and_owner(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    db = _ScopedSession()
    with account_context("default", "default"):
        saved = await upsert_secret(db, "cartesia", "sk-car-test-key-0123456789abcdef")  # type: ignore[arg-type]
    assert saved["configured"] is True
    assert db.rows[0].tenantId == "default"
    assert db.rows[0].ownerId == "default"
    assert db.rows[0].isGlobalFallback is False
