"""Wave 2: retrieval planner, one corrective pass, scoped recall, context budgets."""

from __future__ import annotations

from typing import Any

from app.core.utils import AccountScope
from app.services.neural.context_assembler import (
    ContextInputs,
    assemble_turn_context,
    estimate_tokens,
)

SCOPE = AccountScope(tenant_id="tenant-a", owner_id="owner-a")


def test_planner_routes_counts_to_sql_notes_to_rag_and_mail_to_tools() -> None:
    from app.rag.retrieval_planner import plan_retrieval

    counts = plan_retrieval("How many overdue tasks do I have?", SCOPE)
    notes = plan_retrieval("Find my Obsidian note about the Pune lease", SCOPE)
    mail = plan_retrieval("What unread Gmail arrived this morning?", SCOPE)
    calendar = plan_retrieval("What is on my calendar today?", SCOPE)

    assert counts.sources == ("sql_facts",)
    assert "hybrid_rag" in notes.sources
    assert mail.sources == ("live_tools",)
    assert calendar.sources == ("live_tools",)
    assert counts.scope == SCOPE
    assert notes.scope == SCOPE


async def test_corrective_pass_runs_at_most_once() -> None:
    from app.rag.retrieval_planner import retrieve_for_intent

    calls = {"n": 0}

    async def fetch(plan: Any, *, corrective: bool = False) -> dict[str, Any]:
        calls["n"] += 1
        if corrective:
            return {"facts": [{"subjectKey": "home.city", "content": "Pune"}], "chunks": []}
        return {"facts": [], "chunks": []}

    result = await retrieve_for_intent(
        query="Where do I live?",
        scope=SCOPE,
        fetch=fetch,
    )
    assert calls["n"] == 2
    assert result.corrective_passes == 1
    assert result.evidence["facts"][0]["content"] == "Pune"
    assert result.uncertain is False


async def test_insufficient_evidence_returns_uncertainty() -> None:
    from app.rag.retrieval_planner import retrieve_for_intent

    async def fetch(plan: Any, *, corrective: bool = False) -> dict[str, Any]:
        del plan, corrective
        return {"facts": [], "chunks": []}

    result = await retrieve_for_intent(
        query="Where do I live?",
        scope=SCOPE,
        fetch=fetch,
    )
    assert result.corrective_passes == 1
    assert result.uncertain is True


async def test_planner_rejects_cross_tenant_evidence() -> None:
    from app.rag.retrieval_planner import retrieve_for_intent

    async def fetch(plan: Any, *, corrective: bool = False) -> dict[str, Any]:
        del plan, corrective
        return {
            "facts": [
                {
                    "subjectKey": "home.city",
                    "content": "Secret",
                    "tenantId": "tenant-b",
                    "ownerId": "owner-b",
                }
            ],
            "chunks": [],
        }

    result = await retrieve_for_intent(
        query="Where do I live?",
        scope=SCOPE,
        fetch=fetch,
    )
    assert result.evidence["facts"] == []
    assert result.uncertain is True


def test_context_checkpoint_keeps_provenance_and_current_request() -> None:
    assembled = assemble_turn_context(
        ContextInputs(
            base_persona="You are JARVIS.",
            static_rules="Stay grounded.",
            user_prompt="Continue the lease review.",
            session_summary="Earlier we compared two Pune listings.",
            session_summary_provenance="checkpoint after turn 12",
            context_checkpoint="Unfinished goal: confirm deposit amount.",
            checkpoint_provenance="run r-44 receipt rec-9",
        )
    )
    assert "Continue the lease review." in assembled.user_prompt
    assert "checkpoint after turn 12" in assembled.user_prompt
    assert "Unfinished goal: confirm deposit amount." in assembled.user_prompt
    assert "run r-44 receipt rec-9" in assembled.user_prompt


def test_long_indic_text_and_tool_json_stay_inside_budget() -> None:
    indic = "મારું નામ દિવ્યેશ છે અને હું પુણેમાં રહું છું. " * 80
    tools = [
        {"tool": "workspace_read", "result": {"events": [{"title": f"Event {i}"}]}}
        for i in range(30)
    ]
    assembled = assemble_turn_context(
        ContextInputs(
            base_persona="You are JARVIS.",
            static_rules="Stay grounded.",
            user_prompt=indic,
            tool_transcript=tools,
            is_follow_up=True,
            structured_facts=[{"subjectKey": "home.city", "content": "Pune"}],
        ),
        context_window=4096,
        output_headroom=512,
    )
    assert assembled.budget["overBudget"] is False
    total = (
        estimate_tokens(assembled.system_prompt)
        + estimate_tokens(assembled.user_prompt)
        + sum(estimate_tokens(item["content"]) for item in assembled.history)
    )
    assert total <= assembled.budget["inputBudget"]
    if "Executed tool results" in assembled.user_prompt:
        assert assembled.user_prompt.count("{") == assembled.user_prompt.count("}")
        assert '"tool": "workspace_read"' in assembled.user_prompt
