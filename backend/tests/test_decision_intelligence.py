"""Decision Intelligence layer unit tests."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from app.core.utils import AccountScope
from app.services.decision._serialize import questions_to_api_map
from app.services.decision.deterministic import DeterministicDecisionProvider
from app.services.decision.engine import (
    recommendation_from_result,
    should_skip_decision_api,
)
from app.services.decision.groq_structured import _build_schema
from app.services.decision.questions import build_turn_routing_questions
from app.services.decision.redact import build_decision_state
from app.services.decision.types import (
    DecisionAnswer,
    DecisionQuestion,
    DecisionResult,
    DecisionSettings,
)
from tests.fakes import FakeRedis


def test_build_decision_state_redacts_email() -> None:
    state = build_decision_state(
        user_prompt="Email me at secret@example.com about tasks",
        agent_hint="auto",
    )
    assert "secret@example.com" not in state
    assert "[redacted-email]" in state


def test_should_skip_simple_greeting() -> None:
    assert should_skip_decision_api("hi", ack_active=False, requested_agent="auto")


def test_questions_api_map_shape() -> None:
    qs = build_turn_routing_questions()
    body = questions_to_api_map(qs)
    assert "primary_agent" in body
    assert body["primary_agent"]["type"] == "choice"


@pytest.mark.asyncio
async def test_deterministic_provider_returns_answers() -> None:
    provider = DeterministicDecisionProvider()
    qs = build_turn_routing_questions()
    result = await provider.decide(
        state="User message:\nResearch latest React 19 patterns",
        questions=qs,
        model_id="rules",
        timeout_sec=2.0,
    )
    assert result.provider == "deterministic"
    assert "primary_agent" in result.answers


def test_confidence_is_per_question_not_sibling_max() -> None:
    from app.services.decision.engine import _confidence_from_result

    result = DecisionResult(
        provider="nvidia",
        model="pplx",
        answers={
            "primary_agent": DecisionAnswer(
                question_id="primary_agent",
                qtype="choice",
                choice="research",
                confidence=0.41,
            ),
            "intent": DecisionAnswer(
                question_id="intent",
                qtype="choice",
                choice="research",
                confidence=0.99,
            ),
        },
        latency_ms=10,
    )
    assert _confidence_from_result(result, question_id="primary_agent") == 0.41


def test_recommendation_shadow_disagreement() -> None:
    result = DecisionResult(
        provider="openrouter",
        model="perplexity/pplx-decider-v1.3:free",
        answers={
            "primary_agent": DecisionAnswer(
                question_id="primary_agent",
                qtype="choice",
                choice="research",
                confidence=0.91,
            )
        },
        latency_ms=120,
    )
    settings = DecisionSettings()
    rec = recommendation_from_result(result, settings=settings, deterministic_agents=("browser",))
    assert rec.shadow_disagreement is True
    assert rec.selected_agents == ("research",)


def test_groq_schema_strict_properties() -> None:
    qs = (
        DecisionQuestion("x", "noul", instructions="test"),
        DecisionQuestion(
            "y",
            "choice",
            instructions="pick",
            criteria={"a": "A", "b": "B"},
        ),
    )
    schema = _build_schema(qs)
    assert schema["additionalProperties"] is False
    assert "x" in schema["properties"]


@pytest.mark.asyncio
async def test_engine_cache_hit(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.services.decision.engine import DecisionEngine, _cache_key

    redis = FakeRedis()
    scope = AccountScope(tenant_id="t1", owner_id="u1")
    qs = build_turn_routing_questions()
    state = "User message:\nFind remote Rust jobs"
    from app.services.decision.nvidia import DEFAULT_MODEL as NVIDIA_MODEL

    key = _cache_key(scope, purpose="turn_routing", state=state, questions=qs, model=NVIDIA_MODEL)
    payload = json.dumps(
        {
            "provider": "nvidia",
            "model": "pplx",
            "answers": {
                "primary_agent": {
                    "type": "choice",
                    "choice": "browser",
                    "confidence": 0.9,
                }
            },
            "latency_ms": 50,
            "input_tokens": 10,
            "output_tokens": 1,
        }
    )
    await redis.set(key, payload, ex=60)
    engine = DecisionEngine()

    async def _no_secrets(*_a: Any, **_k: Any) -> dict[str, str | None]:
        return {"nvidia": "key"}

    monkeypatch.setattr("app.services.decision.engine.resolve_many_secrets", _no_secrets)

    req_state = state
    from app.services.decision.types import DecisionRequest

    result = await engine.decide(
        None,
        redis,  # type: ignore[arg-type]
        scope=scope,
        request=DecisionRequest(purpose="turn_routing", state=req_state, questions=qs),
        settings=DecisionSettings(),
    )
    assert result.cache_hit is True
    assert result.provider == "nvidia"


def test_offline_benchmark_matches_gold_agents() -> None:
    benchmark_path = Path(__file__).resolve().parent / "evals" / "decision_benchmark.json"
    payload = json.loads(benchmark_path.read_text(encoding="utf-8"))
    cases = payload["cases"]
    provider = DeterministicDecisionProvider()
    qs = build_turn_routing_questions()
    misses: list[str] = []

    async def _evaluate() -> list[str]:
        out: list[str] = []
        for row in cases:
            state = f"User message:\n{row['prompt']}"
            result = await provider.decide(
                state=state,
                questions=qs,
                model_id="rules",
                timeout_sec=2.5,
            )
            pri = result.answers.get("primary_agent")
            agent = pri.choice if pri else None
            expected = row.get("gold_deterministic", row.get("gold_agent"))
            if agent != expected:
                out.append(f"{row.get('id')}: {agent} != {expected}")
        return out

    import asyncio

    misses = asyncio.run(_evaluate())
    assert not misses, "\n".join(misses)
