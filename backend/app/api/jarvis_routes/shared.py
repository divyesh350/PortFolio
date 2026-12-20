"""Jarvis shared."""

from __future__ import annotations

from datetime import timedelta, timezone
from typing import Any

from fastapi import Request

IST = timezone(timedelta(hours=5, minutes=30))


def _get_redis(request: Request) -> Any:
    return getattr(request.app.state, "redis", None)
