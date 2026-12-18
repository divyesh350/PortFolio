"""Tests for universal AI execution cancellation in telemetry_bus and orchestrator."""

from __future__ import annotations

import time
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest

from app.services.orchestrator import RunCancelledError, _assert_not_cancelled
from app.services.telemetry_bus import (
    CANCEL_ALL_KEY,
    cancel_run_key,
    is_run_cancelled,
    request_run_cancel,
)
from tests.fakes import FakeRedis, FakeResult


class _FakeDb:
    def __init__(self, runs: list[Any] | None = None) -> None:
        self._runs = runs or []
        self.committed = False
        self.refreshed: list[Any] = []

    async def execute(self, _stmt: Any) -> FakeResult:
        return FakeResult(scalars_list=self._runs)

    async def commit(self) -> None:
        self.committed = True

    async def refresh(self, obj: Any) -> None:
        self.refreshed.append(obj)


@pytest.mark.asyncio
async def test_is_run_cancelled_individual_and_timestamp_guard() -> None:
    redis = FakeRedis()
    assert await is_run_cancelled(redis, "run-1", started_epoch=100.0) is False

    await redis.set(cancel_run_key("run-1"), "101.0")
    assert await is_run_cancelled(redis, "run-1", started_epoch=100.0) is True
    assert await is_run_cancelled(redis, "run-2", started_epoch=100.0) is False

    # Cancel-all at t=200 cancels run started at t=150, but NOT a new run started at t=250
    await redis.set(CANCEL_ALL_KEY, "200.0")
    assert await is_run_cancelled(redis, "run-2", started_epoch=150.0) is True
    assert await is_run_cancelled(redis, "run-3", started_epoch=250.0) is False


@pytest.mark.asyncio
async def test_request_run_cancel_marks_running_rows_and_publishes() -> None:
    redis = FakeRedis()
    run = SimpleNamespace(
        id="run-abc",
        triggerType="chat",
        triggerRefId=None,
        title="Test turn",
        status="running",
        activeRegion="router",
        summary=None,
        latencyMs=None,
        startedAt=None,
        endedAt=None,
    )
    db = _FakeDb([run])

    cancelled = await request_run_cancel(db, redis, run_id=None)  # type: ignore[arg-type]
    assert len(cancelled) == 1
    assert run.status == "cancelled"
    assert run.summary == "Cancelled by user"
    assert db.committed is True
    assert redis.kv.get(CANCEL_ALL_KEY) is None
    assert redis.kv.get(cancel_run_key("run-abc")) is not None
    assert len(redis.published) == 1


@pytest.mark.asyncio
async def test_assert_not_cancelled_raises_on_disconnect_or_redis() -> None:
    redis = FakeRedis()
    handle = SimpleNamespace(
        run=SimpleNamespace(id="run-xyz"),
        started_epoch=time.time(),
        cancellation_requested=AsyncMock(return_value=False),
    )

    await _assert_not_cancelled(redis, handle, AsyncMock(return_value=False))  # type: ignore[arg-type]

    with pytest.raises(RunCancelledError):
        await _assert_not_cancelled(redis, handle, AsyncMock(return_value=True))  # type: ignore[arg-type]

    await redis.set(cancel_run_key("run-xyz"), str(time.time()))
    with pytest.raises(RunCancelledError):
        await _assert_not_cancelled(redis, handle, None)  # type: ignore[arg-type]
