"""Map existing DurableTaskRun statuses onto the PRD vocabulary without a second state machine."""

from __future__ import annotations

from typing import Any

_CANONICAL = {
    "queued": "queued",
    "running": "running",
    "paused": "waiting_approval",
    "completed": "succeeded",
    "failed": "failed",
    "cancelled": "cancelled",
    "partial": "partial",
    "superseded": "superseded",
}


def canonical_run_status(status: str | None) -> str:
    raw = str(status or "queued")
    return _CANONICAL.get(raw, raw)


def swarm_progress(steps: list[Any]) -> dict[str, int]:
    total = len(steps)
    completed = sum(1 for step in steps if getattr(step, "status", None) == "completed")
    return {"completed": completed, "total": total}
