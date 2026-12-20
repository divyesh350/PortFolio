"""Orchestrator cancellation."""

from __future__ import annotations

import re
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


_KEYWORDS: dict[str, re.Pattern[str]] = {
    "finance": re.compile(
        r"(₹|\$|\brs\b|rupee|expense|loan|spent|lunch|dinner|coffee|money|emi|budget|paid|income)",
        re.IGNORECASE,
    ),
    "ops": re.compile(
        r"(task|project|remind|gym|habit|goal|schedule|calendar|todo|routine|check-?in)",
        re.IGNORECASE,
    ),
    "research": re.compile(
        r"(research|search|find|web|website|business|lead|compan|brainstorm|analyze|latest|news|headline|breaking|trending|current events|what happened|happening|update|updates|look up)",
        re.IGNORECASE,
    ),
    "rag": re.compile(
        r"(remember|resume|memory|memories|notes|vault|dossier|who am i|my profile|obsidian|wiki|canvas)",
        re.IGNORECASE,
    ),
    "tools": re.compile(
        r"(browser|open url|open site|open linkedin|apply|job|cookie|chromium|browserless|anchor|kernel)",
        re.IGNORECASE,
    ),
    "voice": re.compile(r"(gmail|email|inbox|mail|unread)", re.IGNORECASE),
    "strategy": re.compile(
        r"(plan|strategy|should i|career|roadmap|decide|prep|priorit)",
        re.IGNORECASE,
    ),
}
