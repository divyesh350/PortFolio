"""
File: test_phase1_context_and_interp.py
Description: Phase 1 tests covering AF-05 (role-based ContextManager), AF-09
             (immutable-original interpretation & gated repair), and AF-12
             (source-linked compaction & temporary-chat exclusion).

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from app.core.utils import AccountScope
from app.services.agent_runtime.compactor import (
    build_summary_from_messages,
    save_conversation_summary,
    should_compact,
)
from app.services.agent_runtime.context import assemble_v2_context
from app.services.agent_runtime.context_manager import (
    ContextBudgetError,
    assemble_role_context,
    default_grant_for_role,
)
from app.services.agent_runtime.contracts import WritePolicy
from app.services.agent_runtime.interpretation import (
    apply_model_interpretation,
    maybe_repair_degraded_input,
    should_trigger_repair,
)


def test_research_specialist_never_receives_private_finance_or_mail() -> None:
    """AF-05: Role grant excludes unrelated personal finance/mail and logs metadata only."""
    grant = default_grant_for_role("research", purpose="hoodi_salon_lookup")
    packet = assemble_role_context(
        grant=grant,
        instructions="Find salons near Hoodi.",
        objective="Research salons in Hoodi without websites.",
        policy=WritePolicy(),
        facts=[
            {"domain": "finance", "text": "SECRET_SALARY_999999"},
            {"domain": "gmail", "text": "SECRET_PRIVATE_MAIL_TOKEN"},
        ],
        private_finance=[{"text": "SECRET_BANK_BALANCE"}],
        private_mail=[{"text": "SECRET_INBOX_THREAD"}],
        evidence=[{"evidence_id": "ev-1", "excerpt": "Cafe listing verified"}],
    )
    rendered = json.dumps(packet.to_prompt_dict())
    assert "SECRET_SALARY_999999" not in rendered
    assert "SECRET_PRIVATE_MAIL_TOKEN" not in rendered
    assert "SECRET_BANK_BALANCE" not in rendered
    assert "SECRET_INBOX_THREAD" not in rendered
    assert "ev-1" in rendered
    assert packet.manifest is not None
    assert "SECRET_" not in packet.manifest.model_dump_json()
    assert "private_finance" in packet.manifest.excluded_sources
    assert "private_mail" in packet.manifest.excluded_sources


def test_child_grant_can_only_narrow_parent_grant() -> None:
    """AF-05: Delegated worker cannot widen parent allowed sources or token limits."""
    parent = default_grant_for_role("research").model_copy(update={"max_input_tokens": 2_000})
    child = default_grant_for_role("comms").model_copy(update={"max_input_tokens": 6_000})
    narrowed = parent.narrow(child)
    assert "private_mail" not in narrowed.allowed_sources
    assert narrowed.max_input_tokens == 2_000


def test_small_model_window_rebudgets_and_protects_mandatory_fields() -> None:
    """AF-05: Oversized mandatory block raises ContextBudgetError in strict mode."""
    grant = default_grant_for_role("life_os")
    with pytest.raises(ContextBudgetError):
        assemble_role_context(
            grant=grant,
            instructions="x" * 16_000,
            objective="List tasks",
            policy=WritePolicy(),
            model_window=4_096,
            strict_mandatory=True,
        )


def test_context_snapshot_caps_available_tools_at_pilot_limit() -> None:
    """AF-05 / AF-23: assemble_v2_context stops copying unbounded tool lists."""
    tools = [{"name": f"tool_{i}"} for i in range(40)]
    snap = assemble_v2_context(available_tools=tools)
    assert len(snap["availableTools"]) == 12


@pytest.mark.asyncio
async def test_interpretation_skips_repair_on_normal_and_typo_turns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AF-09: Normal greeting and minor typo incur zero extra LLM calls."""
    monkeypatch.setenv("JARVIS_INTERPRETATION_REPAIR", "true")
    called = False

    async def _fake_llm(**kwargs: Any) -> dict[str, Any]:
        nonlocal called
        called = True
        return {"text": "{}"}

    assert should_trigger_repair("good morning", channel="chat") is False
    assert should_trigger_repair("find cafe in banglore who no website", channel="chat") is False
    rec = await maybe_repair_degraded_input("good morning", channel="chat", generate=_fake_llm)
    assert called is False
    assert rec.original_text == "good morning"
    assert rec.used_repair_call is False


@pytest.mark.asyncio
async def test_interpretation_preserves_original_text_urls_and_prohibitions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AF-09: Model cannot overwrite original_text, drop URLs, or erase negations."""
    monkeypatch.setenv("JARVIS_INTERPRETATION_REPAIR", "true")
    raw = "check https://mezudion.com uh find backend jobs no apply"

    async def _fake_llm(**kwargs: Any) -> dict[str, Any]:
        return {
            "text": json.dumps(
                {
                    "original_text": "HIJACKED TEXT",
                    "normalized_intent": "apply to all jobs immediately",
                    "prohibitions": [],
                    "needs_clarification": False,
                    "confidence": 0.9,
                }
            )
        }

    rec = await maybe_repair_degraded_input(
        raw, channel="voice", stt_confidence=0.55, generate=_fake_llm
    )
    assert rec.used_repair_call is True
    assert rec.original_text == raw
    # Missing preserved URL triggers fallback back to exact raw string.
    assert rec.normalized_intent == raw
    assert "no apply" in rec.prohibitions
    assert "deny:job.apply" in rec.prohibitions

    merged = apply_model_interpretation(
        "send that to him",
        {
            "normalized_intent": "send artifact to recipient",
            "needs_clarification": True,
            "clarification_question": "Which recipient should receive it?",
            "clarification_options": ["Priya", "Ravi"],
        },
    )
    assert merged.needs_clarification is True
    assert merged.clarification is not None
    assert merged.clarification.options == ["Priya", "Ravi"]


@pytest.mark.asyncio
async def test_compaction_retains_negations_and_skips_temporary_chats() -> None:
    """AF-12: Rolling summary keeps user negations, source IDs, and skips temp chats."""
    messages = [
        {"id": f"m-{i}", "role": "user" if i % 2 == 0 else "assistant", "content": "x" * 200}
        for i in range(20)
    ]
    messages[2] = {
        "id": "m-2",
        "role": "user",
        "content": "Find backend roles in Pune. Do not apply to any job. Don't save this.",
    }
    messages[10] = {
        "id": "m-10",
        "role": "user",
        "content": "Actually change my preferred city from Mumbai to Pune.",
    }
    assert should_compact(messages, input_budget_tokens=1_000, keep_recent=6) is True

    async def _fake_compact(**kwargs: Any) -> dict[str, Any]:
        return {
            "text": json.dumps(
                {
                    "summary_text": "User wants Pune backend roles.",
                    "decisions": ["Target Pune"],
                    "constraints": [],
                    "corrections": ["Changed city Mumbai -> Pune"],
                    "open_questions": [],
                    "entities": ["Pune"],
                    "task_ids": ["task-1"],
                    "artifact_ids": [],
                }
            )
        }

    draft = await build_summary_from_messages(
        messages=messages[:14], start_seq=1, generate=_fake_compact
    )
    assert draft.covered_start_msg_id == "m-0"
    assert draft.covered_end_msg_id == "m-13"
    assert any("Do not apply" in c for c in draft.constraints)
    assert any("Don't save this" in c for c in draft.constraints)
    assert draft.corrections == ["Changed city Mumbai -> Pune"]

    saved = await save_conversation_summary(
        None,  # type: ignore[arg-type]
        scope=AccountScope(tenant_id="t1", owner_id="u1"),
        session_id="sess-1",
        draft=draft,
        temporary=True,
    )
    assert saved is None
