"""Orchestrator intent."""

from __future__ import annotations

import re
from typing import Any

from app.services.datetime_parser import parse_natural_datetime
from app.services.research_router import (
    check_research_clarification,
)

_COMPOUND_CLAUSE_RE = re.compile(
    r"\b(?:and\s+(?:then\s+)?(?:log|create|add|update|delete|send|open|save|search|research|remind|check)|"
    r"save\s+(?:it\s+)?to\s+obsidian|link\s+(?:to\s+)?project)\b",
    re.IGNORECASE,
)


_READ_LIST_RE = re.compile(
    r"^\s*(?:please\s+)?(?:(?:what(?:'s|\s+is)|whats)\s+on\s+my\s+plate|"
    r"(?:list|show|get|view|check|what\s+are|what(?:'s|s))\s+(?:all\s+)?(?:my\s+)?"
    r"(?:open\s+|active\s+|pending\s+|today(?:'s)?\s+)?"
    r"(?:tasks?|habits?|reminders?|projects?|goals?|budgets?|schedule|life\s*os)"
    r"(?:\s+status|\s+today|\s+summary|\s+for\s+today)?)\s*[?!.]*\s*$",
    re.IGNORECASE,
)


_HABIT_LOG_RE = re.compile(
    r"^\s*(?:please\s+)?(?:log|mark|complete(?:d)?|finish(?:ed)?|did|track|check[- ]?in)\s+"
    r"(?:my\s+)?(?:the\s+)?(?:habit\s+)?(.+?)(?:\s+habit)?(?:\s+(?:as\s+)?(?:done|completed|today))?\s*[.!]?\s*$",
    re.IGNORECASE,
)


_TASK_CREATE_RE = re.compile(
    r"^\s*(?:please\s+)?(?:add|create|make|new)\s+(?:a\s+)?(?:new\s+)?task(?:\s+to|\s+for|\s*[:\-])?\s+(.+?)\s*[.!]?\s*$",
    re.IGNORECASE,
)


_REMINDER_CREATE_RE = re.compile(
    r"^\s*(?:please\s+)?(?:set\s+(?:a\s+)?|add\s+(?:a\s+)?|create\s+(?:a\s+)?)?"
    r"remind(?:er)?(?:\s+me)?(?:\s+to)?\s+(.+?)\s*[.!]?\s*$",
    re.IGNORECASE,
)


_RESEARCH_DIRECT_RE = re.compile(
    r"^\s*(?:please\s+)?(?:research|search(?:\s+for|\s+the\s+web\s+for)?|look\s+up|find(?:\s+me)?|"
    r"latest\s+news\s+(?:on|about)|news\s+(?:on|about))\s+(.+?)\s*[.?!]*\s*$",
    re.IGNORECASE,
)


def _match_high_confidence_intent(
    prompt: str,
    *,
    requested_agent: str,
    active_agents: list[str],
) -> dict[str, Any] | None:
    """Return a single deterministic tool action for unambiguous high-confidence prompts."""
    clean = prompt.strip()
    low = clean.lower()
    if not clean or len(clean) > 220:
        return None
    if requested_agent not in ("auto", "life_os", "research", "gmail"):
        return None
    if _COMPOUND_CLAUSE_RE.search(low) or "&" in clean or ";" in clean:
        return None
    if any(
        w in low for w in ("obsidian", "canvas", "browser", "linkedin", "naukri", "indeed", "apply")
    ):
        return None

    # 1. Status-style Life OS read
    if (
        requested_agent in ("auto", "life_os")
        and _READ_LIST_RE.match(clean)
        and not any(
            w in low
            for w in (
                "add",
                "create",
                "update",
                "delete",
                "remove",
                "log",
                "spent",
                "paid",
                "should",
            )
        )
    ):
        return {"tool": "life_os_read", "output_key": "life_os", "args": {}}

    # 2. Gmail attention check (read-only)
    if (
        requested_agent in ("auto", "gmail")
        and re.search(r"\b(?:gmail|inbox|emails?|mails?)\b", low)
        and re.search(r"\b(?:check|any|unread|attention|triage|status|show|sync)\b", low)
        and not any(w in low for w in ("send", "reply", "compose", "draft", "write"))
        and len(clean) <= 120
    ):
        return {"tool": "gmail_check_attention", "output_key": "gmail", "args": {}}

    # 3. Single expense log -> propose_crud(finance_entry, create)
    if requested_agent in ("auto", "life_os"):
        amt_m = re.search(r"(?:₹|rs\.?|inr|\$)?\s*(\d+(?:\.\d{1,2})?)", clean, re.IGNORECASE)
        if (
            amt_m
            and any(
                k in low for k in ("log", "spent", "paid", "expense", "lunch", "dinner", "coffee")
            )
            and not any(
                w in low
                for w in (
                    "project",
                    "task",
                    "budget",
                    "remind",
                    "habit",
                    "goal",
                    "schedule",
                    "research",
                    "search",
                    "gmail",
                    "email",
                )
            )
        ):
            rupees = float(amt_m.group(1))
            return {
                "tool": "propose_crud",
                "output_key": "life_os_proposal",
                "args": {
                    "entity": "finance_entry",
                    "operation": "create",
                    "summary": f"Log ₹{rupees:.0f} expense",
                    "data": {
                        "amount": rupees,
                        "amountPaise": max(1, round(rupees * 100)),
                        "type": "expense",
                        "category": "food"
                        if any(k in low for k in ("lunch", "dinner", "coffee"))
                        else "general",
                        "description": clean[:200],
                    },
                },
            }

        # 4. Single reminder create -> propose_crud(reminder, create)
        if "remind" in low and not any(w in low for w in ("list", "show", "what", "which")):
            rem_m = _REMINDER_CREATE_RE.match(clean)
            if rem_m:
                title = rem_m.group(1).strip(" .,!\"'")[:120]
                if len(title) >= 2 and not any(
                    w in title.lower() for w in (" and ", "task", "expense", "project")
                ):
                    parsed_rem = parse_natural_datetime(clean)
                    rem_data: dict[str, Any] = {"title": title}
                    if parsed_rem is not None:
                        rem_data["dueAt"] = parsed_rem.dt_utc.isoformat()
                    return {
                        "tool": "propose_crud",
                        "output_key": "life_os_proposal",
                        "args": {
                            "entity": "reminder",
                            "operation": "create",
                            "summary": f"Create reminder: {title}"
                            + (f" ({parsed_rem.display_local})" if parsed_rem else ""),
                            "data": rem_data,
                        },
                    }

        # 5. Single habit log -> propose_crud(habit_log, create)
        if "habit" in low and not any(
            w in low
            for w in (
                "list",
                "show",
                "what",
                "which",
                "create a",
                "new habit",
                "add habit",
                "delete",
            )
        ):
            hab_m = _HABIT_LOG_RE.match(clean)
            if hab_m:
                raw_name = hab_m.group(1).strip(" .,:!\"'")
                habit_name = re.sub(
                    r"^(?:my|the|habit|for)\s+|\s+(?:habit|done|completed|today)$",
                    "",
                    raw_name,
                    flags=re.IGNORECASE,
                ).strip()
                if (
                    2 <= len(habit_name) <= 80
                    and len(habit_name.split()) <= 6
                    and " and " not in habit_name.lower()
                ):
                    return {
                        "tool": "propose_crud",
                        "output_key": "life_os_proposal",
                        "args": {
                            "entity": "habit_log",
                            "operation": "create",
                            "summary": f"Log habit: {habit_name}",
                            "data": {"habitName": habit_name, "completed": True},
                        },
                    }

        # 6. Single task create -> propose_crud(task, create)
        if "task" in low and not any(
            w in low
            for w in (
                "project",
                "subtask",
                "budget",
                "habit",
                "goal",
                "remind",
                "expense",
                "list",
                "show",
                "what",
                "delete",
                "remove",
                "update",
            )
        ):
            task_m = _TASK_CREATE_RE.match(clean)
            if task_m:
                title = task_m.group(1).strip(" .,!\"'")[:140]
                if 2 <= len(title) <= 140 and not re.search(r"\bwith\s+\d+\s+tasks\b", low):
                    return {
                        "tool": "propose_crud",
                        "output_key": "life_os_proposal",
                        "args": {
                            "entity": "task",
                            "operation": "create",
                            "summary": f"Create task: {title}",
                            "data": {"title": title, "status": "pending", "priority": "medium"},
                        },
                    }

    # 7. Single research query -> research
    if (
        requested_agent in ("auto", "research")
        and (_RESEARCH_DIRECT_RE.match(clean) or active_agents == ["research"])
        and not any(
            w in low
            for w in ("task", "project", "habit", "goal", "budget", "expense", "remind", "gmail")
        )
    ):
        clarification = check_research_clarification(clean)
        if clarification:
            return {"clarification": clarification}
        return {
            "tool": "research",
            "output_key": "research",
            "args": {"query": clean},
        }

    return None
