"""Opt-in live quality evaluation harness (never run in default CI).

Run manually against a live staging backend with real configured LLM providers:
    JARVIS_RUN_LIVE_EVALS=1 JARVIS_LIVE_BASE_URL=http://127.0.0.1:8000 uv run pytest tests/test_live_quality_eval.py -v
"""

from __future__ import annotations

import os
from typing import Any

import httpx
import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("JARVIS_RUN_LIVE_EVALS") != "1",
    reason="Opt-in live quality evaluation (set JARVIS_RUN_LIVE_EVALS=1).",
)


def _base_url() -> str:
    return os.environ.get("JARVIS_LIVE_BASE_URL", "http://127.0.0.1:8000").rstrip("/")


def _headers() -> dict[str, str]:
    token = os.environ.get("JARVIS_LIVE_AUTH_COOKIE", "")
    return {"Cookie": token} if token else {}


@pytest.mark.asyncio
async def test_live_long_paste_and_cross_session_recall() -> None:
    """Send an 18,000-char synthetic brief and confirm begin/middle/end recall in a new session."""
    async with httpx.AsyncClient(base_url=_base_url(), headers=_headers(), timeout=90.0) as client:
        s1 = await client.post("/api/jarvis/chat/sessions", json={"title": "Live Eval Paste"})
        assert s1.status_code == 201
        sid1 = s1.json()["id"]

        filler = "Synthetic reference background paragraph about engineering standards. " * 128
        prompt = (
            "Please just acknowledge and save these details.\n\n"
            "Goal: Ship the synthetic migration checker by Friday.\n"
            f"{filler}\n"
            "My monthly income is ₹42,000 and expected rent is ₹10,000\u2013₹12,000.\n"
            f"{filler}\n"
            "Constraint: Prefer PostgreSQL over ad-hoc JSON files.\n"
        )
        assert len(prompt) >= 18_000
        r1 = await client.post("/api/jarvis/turn", json={"sessionId": sid1, "prompt": prompt})
        assert r1.status_code == 200
        body1: dict[str, Any] = r1.json()
        assert body1.get("memoryReceipt", {}).get("savedCount", 0) >= 4

        s2 = await client.post("/api/jarvis/chat/sessions", json={"title": "Live Eval Recall"})
        assert s2.status_code == 201
        sid2 = s2.json()["id"]
        r2 = await client.post(
            "/api/jarvis/turn",
            json={
                "sessionId": sid2,
                "prompt": "What are my goal, income, rent range, and database constraint?",
            },
        )
        assert r2.status_code == 200
        reply2 = r2.json()["reply"].lower()
        assert "42,000" in reply2 or "42000" in reply2
        assert "postgresql" in reply2
        assert "migration" in reply2 and "friday" in reply2
        assert "10000" in reply2.replace(",", "") and "12000" in reply2.replace(",", "")
