"""Compare swarm gating with the single-agent path on real prompts.

Auto stays off unless a later live eval shows the swarm wins on quality, time,
and call count. This file only checks the gate and default setting.
"""

from __future__ import annotations

import pytest

from app.services.decision.deterministic import DeterministicDecisionProvider
from app.services.decision.questions import build_swarm_gate_questions
from app.services.swarm.planner import fallback_plan
from app.services.swarm.types import SwarmSettings

PROMPTS = (
    ("greeting", "hi", "direct"),
    ("single_fact", "What is a Python list comprehension?", "direct"),
    (
        "compound_research",
        "Research React 19 compiler changes and compare them with Next.js 16 cache components",
        "swarm",
    ),
    (
        "compound_review",
        "Analyze the latest Postgres 17 release notes and review pgvector 0.8 index changes",
        "swarm",
    ),
)


def test_auto_swarm_stays_off_until_evals_win() -> None:
    assert SwarmSettings().mode == "off"
    assert SwarmSettings.from_preferences({"swarm": {"mode": "off"}}).mode == "off"


@pytest.mark.asyncio
async def test_swarm_gate_vs_single_on_real_prompts() -> None:
    provider = DeterministicDecisionProvider()
    questions = build_swarm_gate_questions()
    swarm_calls = 0
    single_calls = 0
    for _id, prompt, expected in PROMPTS:
        result = await provider.decide(
            state=f"User message:\n{prompt}",
            questions=questions,
            model_id="rules",
            timeout_sec=2.0,
        )
        choice = result.answers["execution_mode"].choice
        if expected == "swarm":
            swarm_calls += 1
            assert choice == "swarm", f"{_id}: {choice}"
            plan = fallback_plan(prompt, ())
            assert plan is not None and len(plan.steps) >= 2
        else:
            single_calls += 1
            assert choice in {"direct", "single"}
    # Compound prompts cost extra planner/worker/synth calls, so auto stays off
    # until a live quality/time comparison beats the single-agent path.
    assert swarm_calls >= 1
    assert single_calls >= 1
    assert SwarmSettings.from_preferences(None).mode == "off"
