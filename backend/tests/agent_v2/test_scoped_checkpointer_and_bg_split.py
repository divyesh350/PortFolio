"""
File: test_scoped_checkpointer_and_bg_split.py
Description: Regression tests for RLS-scoped LangGraph checkpointing, prefixed
             background research splitting, and compound prohibition parsing.

Author: Divyesh
Created: 2026-12-28
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any

import pytest

from app.core.utils import account_context
from app.services.agent_runtime.policy import extract_turn_prohibitions
from app.services.approvals.task_review_graph import ScopedAsyncPostgresSaver
from app.services.background_agents import split_background_and_lead


class _FakeCursor:
    def __init__(self, log: list[Any]) -> None:
        self._log = log

    async def __aenter__(self) -> _FakeCursor:
        self._log.append(("cursor_enter",))
        return self

    async def __aexit__(self, *args: object) -> None:
        self._log.append(("cursor_exit",))


class _FakeConn:
    def __init__(self, log: list[Any]) -> None:
        self._log = log

    @asynccontextmanager
    async def transaction(self):
        self._log.append(("tx_enter",))
        try:
            yield
        finally:
            self._log.append(("tx_exit",))

    async def execute(self, sql: str, params: tuple[Any, ...]) -> None:
        self._log.append(("execute", sql, params))

    def cursor(self, *, binary: bool = False, row_factory: Any = None) -> _FakeCursor:
        self._log.append(("cursor_create", binary))
        return _FakeCursor(self._log)


@pytest.mark.asyncio
async def test_scoped_checkpointer_sets_transaction_local_rls_scope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """ScopedAsyncPostgresSaver binds active tenant/owner inside a transaction."""
    from langgraph.checkpoint.postgres import _ainternal

    log: list[Any] = []
    conn = _FakeConn(log)
    saver = ScopedAsyncPostgresSaver(conn)  # type: ignore[arg-type]

    @asynccontextmanager
    async def _fake_get_conn(_c: Any):
        yield conn

    monkeypatch.setattr(_ainternal, "get_connection", _fake_get_conn)

    with account_context("tenant_a", "owner_42"):
        async with saver._cursor():
            log.append(("inside",))

    assert log[0] == ("tx_enter",)
    assert log[1][0] == "execute"
    assert "set_config('app.current_tenant_id'" in log[1][1]
    assert "set_config('app.current_owner_id'" in log[1][1]
    assert log[1][2] == ("tenant_a", "owner_42")
    assert ("inside",) in log
    assert log[-1] == ("tx_exit",)


def test_split_background_and_lead_handles_prefixed_research_prompt() -> None:
    """Leading 'Research in the background: ... Meanwhile, ...' splits into task + lead."""
    prompt = (
        "Research in the background: compare the architecture of FastAPI and NestJS "
        "for a small AI assistant. Find two official documentation sources. Meanwhile, "
        "tell me in one sentence what I should prioritize for Mezudion today. Do not "
        "send messages, create skills, or modify my data outside the background task itself."
    )
    tasks, lead = split_background_and_lead(prompt)

    assert tasks == [
        (
            "Research",
            "compare the architecture of FastAPI and NestJS for a small AI assistant. "
            "Find two official documentation sources",
        )
    ]
    assert lead is not None
    assert lead.startswith("tell me in one sentence what I should prioritize for Mezudion today.")


def test_extract_turn_prohibitions_handles_compound_denials() -> None:
    """Comma-separated prohibitions disable skill suggestions, CRUD, and external writes."""
    prompt = (
        "Do not send messages, create skills, or modify my data outside the background task itself."
    )
    policy = extract_turn_prohibitions(prompt)

    assert policy.allow_skill_suggestion is False
    assert policy.allow_local_crud is False
    assert policy.allow_external_write is False
    assert policy.allow_background_task is True
    assert "gmail.send" in policy.denied_capabilities
    assert "skill.suggest" in policy.denied_capabilities
    assert "local_crud" in policy.denied_capabilities


def test_models_default_tenant_and_owner_non_null() -> None:
    """JarvisMessage, JarvisSkillRun, and ResumeDocument never emit NULL tenantId/ownerId."""
    from app.db.models.cms import ResumeDocument
    from app.db.models.jarvis import JarvisMessage
    from app.db.models.skills_artifacts import JarvisSkillRun

    for model in (JarvisMessage, JarvisSkillRun, ResumeDocument):
        tenant_col = model.__table__.c.tenantId
        owner_col = model.__table__.c.ownerId
        assert tenant_col.nullable is False
        assert owner_col.nullable is False
        assert tenant_col.default is not None
        assert owner_col.default is not None
        assert tenant_col.default.arg(None) == "default"
        assert owner_col.default.arg(None) == "default"
        with account_context("t_custom", "u_custom"):
            assert tenant_col.default.arg(None) == "t_custom"
            assert owner_col.default.arg(None) == "u_custom"
