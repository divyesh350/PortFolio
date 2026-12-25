"""Wave 5: usage-backed ranking, cheapest eligible model, write-safe fallback."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest

from app.core.utils import account_context
from app.services import llm_router
from app.services.llm_usage import (
    TIER_COST_RANK,
    empirical_failure_penalty,
    load_usage_metrics,
    rank_eligible_models,
)
from app.services.local_inference import measure_local_inference
from tests.fakes import FakeRedis


class _UsageStore:
    def __init__(self, rows: list[Any]) -> None:
        self.rows = rows

    async def execute(self, stmt: Any, params: Any = None) -> Any:
        del stmt, params
        from tests.fakes import FakeResult

        return FakeResult(scalars_list=self.rows)


def _usage(*, provider: str, model: str, status: str, latency_ms: int) -> SimpleNamespace:
    return SimpleNamespace(
        provider=provider,
        model=model,
        status=status,
        latencyMs=latency_ms,
        tenantId="tenant-a",
        ownerId="owner-a",
    )


async def test_usage_metrics_aggregate_ok_err_and_latency() -> None:
    db = _UsageStore(
        [
            _usage(provider="groq", model="llama", status="ok", latency_ms=100),
            _usage(provider="groq", model="llama", status="ok", latency_ms=300),
            _usage(provider="groq", model="llama", status="error", latency_ms=900),
        ]
    )
    with account_context("tenant-a", "owner-a"):
        stats = await load_usage_metrics(db)  # type: ignore[arg-type]
    row = stats[("groq", "llama")]
    assert row.ok == 2
    assert row.err == 1
    assert row.latency_ms == 200


def test_rank_prefers_cheaper_healthy_model_under_policy() -> None:
    cheap = SimpleNamespace(
        provider="groq",
        model_id="fast",
        tier="free",
        quality_score=70,
        write_safe=True,
    )
    pricey = SimpleNamespace(
        provider="openai",
        model_id="flagship",
        tier="flagship",
        quality_score=99,
        write_safe=True,
    )
    ranked = rank_eligible_models(
        [pricey, cheap],
        policy="free_first_best",
        usage={
            ("groq", "fast"): SimpleNamespace(ok=20, err=0, latency_ms=120),
            ("openai", "flagship"): SimpleNamespace(ok=20, err=0, latency_ms=80),
        },
    )
    assert [m.model_id for m in ranked] == ["fast", "flagship"]
    assert TIER_COST_RANK["free"] < TIER_COST_RANK["flagship"]


def test_usage_penalty_demotes_flaky_model_inside_same_tier() -> None:
    healthy = SimpleNamespace(
        provider="groq", model_id="steady", tier="free", quality_score=80, write_safe=True
    )
    flaky = SimpleNamespace(
        provider="gemini", model_id="noisy", tier="free", quality_score=90, write_safe=True
    )
    ranked = rank_eligible_models(
        [flaky, healthy],
        policy="free_first_best",
        usage={
            ("groq", "steady"): SimpleNamespace(ok=18, err=2, latency_ms=200),
            ("gemini", "noisy"): SimpleNamespace(ok=4, err=16, latency_ms=900),
        },
    )
    assert ranked[0].model_id == "steady"
    assert empirical_failure_penalty(
        SimpleNamespace(ok=18, err=2, latency_ms=200)
    ) < empirical_failure_penalty(SimpleNamespace(ok=4, err=16, latency_ms=900))


def test_unseen_model_does_not_outrank_healthy_proven_peer() -> None:
    proven = SimpleNamespace(
        provider="groq", model_id="steady", tier="free", quality_score=80, write_safe=True
    )
    unseen = SimpleNamespace(
        provider="gemini", model_id="fresh", tier="free", quality_score=80, write_safe=True
    )
    ranked = rank_eligible_models(
        [unseen, proven],
        policy="free_first_best",
        usage={
            ("groq", "steady"): SimpleNamespace(ok=20, err=0, latency_ms=200),
        },
    )
    assert ranked[0].model_id == "steady"


@pytest.mark.asyncio
async def test_select_candidate_models_uses_usage_rows(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        llm_router,
        "get_configured_provider_keys",
        AsyncMock(return_value={"groq": "fake", "gemini": "fake"}),
    )

    async def fake_usage(_db: Any) -> dict[tuple[str, str], Any]:
        catalog = [m for m in llm_router.MODEL_CATALOG if m.tier == "free"]
        usage: dict[tuple[str, str], SimpleNamespace] = {}
        for spec in catalog:
            if spec.provider == "groq":
                usage[(spec.provider, spec.model_id)] = SimpleNamespace(ok=20, err=0, latency_ms=80)
            elif spec.provider == "gemini":
                usage[(spec.provider, spec.model_id)] = SimpleNamespace(
                    ok=2, err=18, latency_ms=1200
                )
        return usage

    monkeypatch.setattr("app.services.llm_usage.load_usage_metrics", fake_usage)
    models, _ = await llm_router.select_candidate_models(object(), FakeRedis(), agent_id="auto")
    assert models
    assert models[0].provider == "groq"


@pytest.mark.asyncio
async def test_write_fallback_keeps_write_safe_models(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        llm_router,
        "get_configured_provider_keys",
        AsyncMock(return_value={"groq": "fake", "openai": "fake", "gemini": "fake"}),
    )
    models, _ = await llm_router.select_candidate_models(
        None,
        FakeRedis(),
        require_tools=True,
        require_write_safe=True,
    )
    assert models
    assert all(m.write_safe for m in models)


def test_local_inference_measurement_stays_off_by_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("JARVIS_LOCAL_INFERENCE", raising=False)
    report = measure_local_inference("route this", enabled=False)
    assert report["enabled"] is False
    assert report["fallback"] is True
    assert report["authorizedWrite"] is False
    assert "latencyMs" in report
    assert "rssBytes" in report
