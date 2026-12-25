"""Wave 5: prompt-free usage events, empirical ranking inputs, local inference default off."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from app.core.utils import account_context
from app.services.llm_usage import record_llm_usage_event
from app.services.local_inference import classify_with_local_model, local_inference_enabled


class _Store:
    def __init__(self) -> None:
        self.added: list[Any] = []

    def add(self, obj: Any) -> None:
        self.added.append(obj)

    async def flush(self) -> None:
        return None


async def test_usage_event_never_stores_prompt_text() -> None:
    db = _Store()
    with account_context("tenant-a", "owner-a"):
        row = await record_llm_usage_event(
            db,  # type: ignore[arg-type]
            provider="groq",
            model="llama",
            surface="chat",
            latency_ms=12,
            status="ok",
            prompt_tokens_est=40,
        )
    assert row is not None
    payload = row.__dict__
    blob = str(payload).lower()
    assert "secret prompt" not in blob
    assert not hasattr(row, "prompt")
    assert row.tenantId == "tenant-a"
    assert row.ownerId == "owner-a"
    assert row.provider == "groq"


def test_local_inference_defaults_off(monkeypatch: Any) -> None:
    monkeypatch.delenv("JARVIS_LOCAL_INFERENCE", raising=False)
    assert local_inference_enabled(settings_flag=False) is False
    assert classify_with_local_model("route this", enabled=False) is None


def test_local_inference_falls_back_when_uncertain() -> None:
    result = classify_with_local_model("route this", enabled=True, model_path="")
    assert result is None


def test_empirical_rank_prefers_cheaper_healthy_model() -> None:
    from app.services.llm_usage import empirical_failure_penalty

    healthy = SimpleNamespace(ok=18, err=2, latency_ms=200)
    flaky = SimpleNamespace(ok=4, err=16, latency_ms=900)
    assert empirical_failure_penalty(healthy) < empirical_failure_penalty(flaky)
