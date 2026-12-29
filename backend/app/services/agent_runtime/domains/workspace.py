"""
File: workspace.py
Description: Workspace/Calendar capability adapter with conflict-aware free-slot calculation.

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from datetime import datetime


def compute_free_intervals(
    *,
    day_start: datetime,
    day_end: datetime,
    busy_intervals: list[tuple[datetime, datetime]],
    min_minutes: int = 30,
) -> list[dict[str, str]]:
    """Compute conflict-free study/meeting slots within account timezone bounds."""
    if day_end <= day_start:
        return []
    clipped = sorted(
        (max(day_start, s), min(day_end, e))
        for s, e in busy_intervals
        if e > day_start and s < day_end
    )
    free: list[dict[str, str]] = []
    cursor = day_start
    for start, end in clipped:
        if (start - cursor).total_seconds() >= min_minutes * 60:
            free.append({"start": cursor.isoformat(), "end": start.isoformat()})
        cursor = max(cursor, end)
    if (day_end - cursor).total_seconds() >= min_minutes * 60:
        free.append({"start": cursor.isoformat(), "end": day_end.isoformat()})
    return free
