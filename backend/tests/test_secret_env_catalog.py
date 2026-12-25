"""Settings vault catalog must stay aligned with `.env.example` and env fallback."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from app.services.secrets import SECRET_CATALOG, get_secret_status_map, resolve_secret
from tests.fakes import FakeResult

_REPO_ROOT = Path(__file__).resolve().parents[2]


class _EmptySession:
    async def execute(self, stmt: Any, params: Any = None) -> FakeResult:
        del stmt, params
        return FakeResult(scalar=None, scalars_list=[])


def test_env_example_lists_every_secret_catalog_key() -> None:
    example = (_REPO_ROOT / ".env.example").read_text(encoding="utf-8")
    missing = [spec.env_name for spec in SECRET_CATALOG if f"{spec.env_name}=" not in example]
    assert missing == []


async def test_secret_status_uses_env_when_database_row_is_absent(monkeypatch: Any) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "sk-env-fallback-4242")
    statuses = await get_secret_status_map(_EmptySession(), ["openai"])  # type: ignore[arg-type]
    assert statuses["openai"]["configured"] is True
    assert statuses["openai"]["source"] == "env"
    assert statuses["openai"]["lastFour"] == "4242"
    assert await resolve_secret(_EmptySession(), "openai") == "sk-env-fallback-4242"  # type: ignore[arg-type]


async def test_missing_vault_row_and_env_returns_none(monkeypatch: Any) -> None:
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    assert await resolve_secret(_EmptySession(), "openai") is None  # type: ignore[arg-type]
