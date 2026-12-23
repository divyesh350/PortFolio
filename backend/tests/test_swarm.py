"""Swarm planner, gate, safety, and decision helpers."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.core.config import Settings
from app.core.utils import AccountScope
from app.services.decision.engine import answer_confidence
from app.services.decision.gemini import questions_to_gemini_map
from app.services.decision.questions import (
    build_model_assign_questions,
    build_output_check_questions,
    build_swarm_gate_questions,
)
from app.services.decision.types import DecisionAnswer, DecisionResult
from app.services.swarm.planner import fallback_plan, parse_plan_payload, strip_swarm_prefix
from app.services.swarm.runner import WORKER_SYSTEM, ready_step_keys
from app.services.swarm.store import scoped_swarm
from app.services.swarm.types import (
    READ_ONLY_WORKER_TOOLS,
    WRITE_TOOL_NAMES,
    SwarmSettings,
)


def test_swarm_settings_default_off() -> None:
    assert SwarmSettings.from_preferences(None).mode == "off"
    assert SwarmSettings.from_preferences({}).mode == "off"
    assert SwarmSettings.from_preferences({"swarm": {"mode": "auto"}}).mode == "auto"
    assert SwarmSettings.from_preferences({"swarm": {"mode": "nope"}}).mode == "off"


def test_strip_swarm_prefix_forces_flag() -> None:
    clean, forced = strip_swarm_prefix("/swarm research React and Next")
    assert forced is True
    assert clean.startswith("research")
    clean, forced = strip_swarm_prefix("research React")
    assert forced is False


def test_parse_plan_rejects_invalid_and_cycles() -> None:
    assert parse_plan_payload({"steps": []}, prompt="x", prohibitions=()) is None
    cyclic = {
        "steps": [
            {
                "key": "s1",
                "agentId": "research",
                "objective": "A",
                "brief": "Look up A",
                "outputFormat": "notes",
                "doneWhen": "done",
                "dependsOn": ["s2"],
            },
            {
                "key": "s2",
                "agentId": "research",
                "objective": "B",
                "brief": "Look up B",
                "outputFormat": "notes",
                "doneWhen": "done",
                "dependsOn": ["s1"],
            },
        ]
    }
    assert parse_plan_payload(cyclic, prompt="x", prohibitions=()) is None


def test_parse_plan_copies_prohibitions_into_every_step() -> None:
    payload = {
        "steps": [
            {
                "key": "s1",
                "agentId": "research",
                "objective": "React 19",
                "brief": "Summarize React 19",
                "outputFormat": "notes",
                "doneWhen": "covered",
                "dependsOn": [],
            },
            {
                "key": "s2",
                "agentId": "research",
                "objective": "Next 16",
                "brief": "Summarize Next 16",
                "outputFormat": "notes",
                "doneWhen": "covered",
                "dependsOn": [],
            },
        ]
    }
    plan = parse_plan_payload(
        payload, prompt="research both. don't apply", prohibitions=("no_apply",)
    )
    assert plan is not None
    assert all("no_apply" in step.brief for step in plan.steps)


def test_fallback_plan_splits_compound_research() -> None:
    plan = fallback_plan(
        "Research the latest React 19 compiler changes and Next.js 16 cache components",
        ("no_apply",),
    )
    assert plan is not None
    assert 2 <= len(plan.steps) <= 5
    assert all("no_apply" in step.brief for step in plan.steps)


def test_ready_steps_respect_dependencies() -> None:
    steps = [
        SimpleNamespace(
            stepKey="s1", status="completed", dependsOnJson=[], attempt=1, maxAttempts=2
        ),
        SimpleNamespace(
            stepKey="s2", status="pending", dependsOnJson=["s1"], attempt=0, maxAttempts=2
        ),
        SimpleNamespace(
            stepKey="s3", status="pending", dependsOnJson=["s2"], attempt=0, maxAttempts=2
        ),
    ]
    assert ready_step_keys(steps) == ["s2"]


def test_workers_are_read_only() -> None:
    assert WRITE_TOOL_NAMES.isdisjoint(READ_ONLY_WORKER_TOOLS)
    assert "propose_crud" not in READ_ONLY_WORKER_TOOLS
    assert "Never write" in WORKER_SYSTEM
    assert "start other workers" in WORKER_SYSTEM


def test_gemini_stays_blocked_without_billing_flag() -> None:
    cfg = Settings(
        NODE_ENV="production",
        JARVIS_TRUSTED_PRIVATE_PROVIDERS="groq,gemini",
        GEMINI_BILLING_CONFIRMED=False,
    )
    assert not cfg.allows_private("gemini")


def test_account_scope_filters_swarm_rows() -> None:
    scope = AccountScope(tenant_id="t1", owner_id="u1")
    clauses = scoped_swarm(scope)
    rendered = " ".join(str(clause) for clause in clauses)
    assert "tenantId" in rendered or "DurableTaskRun" in rendered
    assert len(clauses) == 3


def test_answer_confidence_uses_acted_question() -> None:
    result = DecisionResult(
        provider="rules",
        model="rules",
        answers={
            "execution_mode": DecisionAnswer(
                question_id="execution_mode", qtype="choice", choice="single", confidence=0.41
            ),
            "intent": DecisionAnswer(
                question_id="intent", qtype="choice", choice="research", confidence=0.99
            ),
        },
        latency_ms=1,
    )
    assert answer_confidence(result, "execution_mode") == 0.41
    assert answer_confidence(result, "missing") == 0.0


def test_gemini_noul_criteria_keys() -> None:
    mapped = questions_to_gemini_map(build_output_check_questions())
    criteria = mapped["meets_done_when"]["criteria"]
    assert "true_description" in criteria
    assert "false_description" in criteria


def test_assign_questions_only_include_eligible_models() -> None:
    questions = build_model_assign_questions(
        (("s1", "research react"),),
        (("openai/gpt-oss-20b", "groq"), ("gemini-3.8-flash", "gemini")),
    )
    assert questions[0].question_id == "model_s1"
    assert set(questions[0].criteria) == {"openai/gpt-oss-20b", "gemini-3.8-flash"}


def test_gate_question_pack() -> None:
    questions = build_swarm_gate_questions()
    assert questions[0].question_id == "execution_mode"
    assert set(questions[0].criteria) == {"direct", "single", "swarm"}


@pytest.mark.asyncio
async def test_deterministic_gate_marks_compound_research_as_swarm() -> None:
    from app.services.decision.deterministic import DeterministicDecisionProvider

    provider = DeterministicDecisionProvider()
    result = await provider.decide(
        state="User message:\nResearch React 19 compiler changes and compare them with Next.js 16 cache components",
        questions=build_swarm_gate_questions(),
        model_id="rules",
        timeout_sec=2.0,
    )
    assert result.answers["execution_mode"].choice == "swarm"
