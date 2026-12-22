"""Check the loopback staging release without printing staging credentials."""

from __future__ import annotations

import http.cookiejar
import json
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPCookieProcessor, Request, build_opener


def main() -> None:
    env = dict(
        line.split("=", 1)
        for line in Path(".env.staging").read_text().splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    )
    test_login = bool(env.get("JARVIS_TEST_EMAIL") or env.get("JARVIS_TEST_PASSWORD"))
    prefix = "JARVIS_TEST" if test_login else "STAGING_ADMIN"
    origin = f"http://localhost:{int(env.get('STAGING_PORT', '3330'))}"
    client = build_opener(HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def request(path: str, body: dict | None = None, *, status: int = 200):
        payload = json.dumps(body).encode() if body is not None else None
        req = Request(
            origin + path, data=payload, headers={"Content-Type": "application/json"}
        )
        try:
            with client.open(req, timeout=15) as response:
                if response.status != status:
                    raise RuntimeError(
                        f"{path}: expected {status}, got {response.status}"
                    )
                if urlsplit(response.geturl()).path != path:
                    raise RuntimeError(
                        f"{path}: unexpected redirect to {urlsplit(response.geturl()).path}"
                    )
                if response.headers.get_content_type() == "application/json":
                    return json.load(response)
        except HTTPError as error:
            if error.code != status:
                raise RuntimeError(
                    f"{path}: expected {status}, got {error.code}"
                ) from None
        return None

    health = request("/api/health")
    if health.get("database") != "connected" or health.get("redis") != "connected":
        raise RuntimeError("Staging database or Redis is unavailable")
    request("/api/browser/candidate-profile", status=401)
    request("/api/telegram/status", status=403)
    request(
        "/api/auth/login",
        {
            "email": env[f"{prefix}_EMAIL"],
            "password": env[f"{prefix}_PASSWORD"],
        },
    )
    identity = request("/api/auth/me")["user"]
    if identity["sub"] != "qa-tester" or identity["role"] != "user":
        raise RuntimeError("Expected an isolated test session")
    for path in (
        "/today",
        "/chat",
        "/life-os",
        "/brain",
        "/obsidian",
        "/skills",
        "/browser",
        "/artifacts",
        "/settings",
        "/api/jarvis/today",
        "/api/jarvis/chat/sessions",
        "/api/jarvis/skills",
        "/api/jarvis/artifacts",
        "/api/jarvis/proposals",
        "/api/jarvis/runs",
        "/api/obsidian/notes",
        "/api/life-os/tasks",
        "/api/life-os/schedules",
        "/api/browser/candidate-profile",
        "/api/browser/jobs",
    ):
        request(path)
    print(
        "Staging health, authentication, external route guard, pages and schema reads passed."
    )


if __name__ == "__main__":
    main()
