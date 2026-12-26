"""Session-pinned finance planning that never writes the ledger."""

from __future__ import annotations

import re
from typing import Any

from app.services.neural.cashflow import format_budget_worksheet_reply, parse_budget_worksheet
from app.services.neural.intent import (
    is_explicit_finance_log_request,
    is_planning_only_finance_request,
    is_save_budgets_request,
)

PLANNING_BANNER = "Planning only · No ledger transactions"
_BARE_NUMBER_RE = re.compile(r"^\s*([1-9]\d?)\s*[.!]?\s*$")


def planning_questions() -> list[str]:
    return [
        "What is your monthly take-home amount?",
        "Which planned costs should I include (rent, food, and others)?",
        "Should any leftover stay unallocated?",
    ]


def format_planning_open_reply() -> str:
    questions = planning_questions()
    numbered = "\n".join(f"{idx}. {text}" for idx, text in enumerate(questions, start=1))
    return (
        f"**{PLANNING_BANNER}**\n\n"
        "I can draft a monthly plan without creating ledger entries, budgets, or commitments.\n\n"
        f"{numbered}"
    )


def handle_planning_turn(
    prompt: str,
    session_ctx: dict[str, Any],
) -> dict[str, Any] | None:
    """Return a deterministic planning reply and updated context, or None to continue."""
    pinned = bool(session_ctx.get("financePlanningOnly"))
    if is_planning_only_finance_request(prompt):
        session_ctx["financePlanningOnly"] = True
        session_ctx["financePlanningQuestions"] = planning_questions()
        return {"reply": format_planning_open_reply(), "model": "finance_planning"}

    if not pinned:
        return None

    if is_explicit_finance_log_request(prompt) or is_save_budgets_request(prompt):
        return None

    bare = _BARE_NUMBER_RE.match(prompt or "")
    if bare:
        questions = session_ctx.get("financePlanningQuestions") or planning_questions()
        idx = int(bare.group(1)) - 1
        if 0 <= idx < len(questions):
            question = questions[idx]
            if idx == 0:
                reply = f"**{PLANNING_BANNER}**\n\nDo you mean monthly income? What is your take-home amount?"
            else:
                reply = f"**{PLANNING_BANNER}**\n\n{question}"
            return {"reply": reply, "model": "finance_planning"}
        return {
            "reply": f"**{PLANNING_BANNER}**\n\nThat number does not match a planning question. I will not set an amount from it.",
            "model": "finance_planning",
        }

    sheet = parse_budget_worksheet(prompt)
    if sheet is not None:
        previous = (
            session_ctx.get("financePlan")
            if isinstance(session_ctx.get("financePlan"), dict)
            else {}
        )
        merged_costs = dict(previous.get("costs") or {})
        merged_costs.update(sheet.get("costs") or {})
        income = sheet.get("income") if sheet.get("income") is not None else previous.get("income")
        allocated = sum(int(v) for v in merged_costs.values())
        merged = {
            **sheet,
            "income": income,
            "costs": merged_costs,
            "allocated": allocated,
            "unallocated": (int(income) - allocated) if income is not None else None,
        }
        session_ctx["financePlan"] = merged
        session_ctx["financePlanningOnly"] = True
        return {"reply": format_budget_worksheet_reply(merged), "model": "finance_planning"}

    return None


def planning_blocks_finance_write(session_ctx: dict[str, Any], prompt: str, entity: str) -> bool:
    if not session_ctx.get("financePlanningOnly"):
        return False
    if entity not in {"finance_entry", "finance_budget", "recurring_commitment"}:
        return False
    if entity == "finance_budget" and is_save_budgets_request(prompt):
        return False
    return not (entity == "finance_entry" and is_explicit_finance_log_request(prompt))
