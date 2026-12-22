"""Short-lived test identities on the main API. Never issue an admin token."""

from __future__ import annotations

import hashlib
import os
import stat
from pathlib import Path

from fastapi import Request
from redis.exceptions import RedisError

from app.core.security import AdminSessionPayload

WINDOW = Path("/run/jarvis-test/.env.staging")
COOKIE = "__Host-jarvis-test"
TTL = 3600


def credentials() -> tuple[str, str, str] | None:
    """Reopen on each check. A replacement file starts a different window."""
    try:
        fd = os.open(WINDOW, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077:
                return None
            raw = stream.read(4097)
        if len(raw) > 4096:
            return None
        fields = {}
        for line in raw.decode().splitlines():
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            key, value = line.split("=", 1)
            if key in fields:
                return None
            fields[key] = value.strip()
        email = fields["JARVIS_TEST_EMAIL"].lower()
        password = fields["JARVIS_TEST_PASSWORD"]
        if not 3 <= len(email) <= 254 or "@" not in email or not 16 <= len(password) <= 512:
            return None
        version = f"{info.st_dev}-{info.st_ino}-{info.st_ctime_ns}-{info.st_mtime_ns}"
        return email, password, version
    except (OSError, ValueError, KeyError):
        return None


def session_key(token: str, version: str) -> str:
    return f"jarvis:test-window:{version}:{hashlib.sha256(token.encode()).hexdigest()}"


async def tester(request: Request) -> AdminSessionPayload | None:
    token = request.cookies.get(COOKIE)
    if not token:
        return None
    config = credentials()
    redis = getattr(request.app.state, "redis", None)
    if not config or redis is None:
        return None
    email, _, version = config
    try:
        if not await redis.get(session_key(token, version)):
            return None
    except (RedisError, OSError):
        return None
    return AdminSessionPayload(
        sub="tester-" + hashlib.sha256(version.encode()).hexdigest()[:24],
        email=email,
        name="JARVIS Tester",
        tenant_id="test-window",
        role="tester",
    )
