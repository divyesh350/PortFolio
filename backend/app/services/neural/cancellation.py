"""Orchestrator cancellation."""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from redis.asyncio import Redis

from app.services.telemetry_bus import TelemetryRunHandle, is_run_cancelled


class RunCancelledError(Exception):
    """Raised when an active execution run is cancelled by the user or client disconnect."""


async def _assert_not_cancelled(
    redis_client: Redis | None,
    handle: TelemetryRunHandle,
    disconnect_check: Callable[[], Awaitable[bool]] | None = None,
) -> None:
    """Raise `RunCancelledError` if the run was cancelled in Redis or the client disconnected."""
    if await handle.cancellation_requested() or await is_run_cancelled(
        redis_client, handle.run.id, handle.started_epoch
    ):
        raise RunCancelledError("Execution cancelled by user")
    if disconnect_check is not None:
        try:
            if await disconnect_check():
                raise RunCancelledError("Client disconnected")
        except RunCancelledError:
            raise
        except Exception:
            pass
