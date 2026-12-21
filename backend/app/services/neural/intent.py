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

# Phrases indicating hypothetical, future, planned, or negated financial/tool activity.
_NON_ACTION_FINANCE_RE = re.compile(
    r"\b(?:plan(?:ning)?\s+to|will\s+pay|going\s+to\s+pay|expect(?:ing|ed)?|"
    r"want\s+to\s+pay|thinking\s+(?:about|of)\s+paying|hope\s+to|"
    r"nothing\s+has\s+been\s+paid|not\s+paid|haven'?t\s+paid|did\s+not\s+pay|didn'?t\s+pay|"
    r"unpaid|estimate[sd]?|budget(?:ing)?\s+for|earn|income|salary|if\s+i|suppose)\b",
    re.IGNORECASE,
)

_ACK_ONLY_ENABLE_RE = re.compile(
    r"\b(?:just\s+acknowledge|only\s+acknowledge|acknowledge\s+only|"
    r"don'?t\s+(?:make|give|create)\s+(?:a\s+)?(?:plan|suggestions?)\s+yet|"
    r"no\s+(?:plan|advice|actions?)\s+(?:yet|until)|"
    r"until\s+i\s+say\s+done|wait\s+until\s+i\s+(?:say\s+done|finish))\b",
    re.IGNORECASE,
)

_ACK_DONE_RE = re.compile(
    r"^\s*(?:i(?:'m|\s+am)\s+)?(?:done|finished|that'?s\s+(?:all|everything|it))"
    r"(?:[,.! ]+(?:now\s+)?(?:give|make|create|share|build|summari[sz]e|review|tell|analy[sz]e|show)\b.*)?\s*[.!]?\s*$",
    re.IGNORECASE,
)

_INFORMATIONAL_MENTION_RE = re.compile(
    r"\b(?:i\s+work\s+with|i\s+use|want\s+to\s+learn|learning\s+about|how\s+(?:does|do|to)|"
    r"explain|what\s+is|tell\s+me\s+about|studying|curious\s+about|building\s+(?:a|an))\b",
    re.IGNORECASE,
)

_GUJARATI_SCRIPT_RE = re.compile(r"[\u0A80-\u0AFF]")
_DEVANAGARI_SCRIPT_RE = re.compile(r"[\u0900-\u097F]")
_HINGLISH_MARKERS_RE = re.compile(
    r"\b(?:aaj|kal|mere|mera|meri|kya|hai|hain|nahi|karo|batao|yaad|dilao|chahiye|mein|ko|se|ka|ki|ke|theek|samajh|hoon|hun)\b",
    re.IGNORECASE,
)
_EXPLICIT_LANG_GU_RE = re.compile(r"\b(?:in\s+gujarati|gujarati\s+m[ae]in?|ગુજરાતી)\b", re.I)
_EXPLICIT_LANG_HI_RE = re.compile(
    r"\b(?:in\s+hinglish|in\s+hindi|hinglish\s+m[ae]in?|hindi\s+m[ae]in?)\b", re.I
)
_EXPLICIT_LANG_EN_RE = re.compile(
    r"\b(?:in\s+english|english\s+please|switch\s+to\s+english)\b", re.I
)


def is_ack_only_request(prompt: str) -> bool:
    """Return True when the user explicitly asks JARVIS to acknowledge without planning/acting."""
    return bool(_ACK_ONLY_ENABLE_RE.search(prompt or ""))


def is_done_signal(prompt: str) -> bool:
    """Return True when the user finishes a multi-message dump and releases ack-only mode."""
    clean = (prompt or "").strip()
    if len(clean) > 260:
        return False
    return bool(_ACK_DONE_RE.match(clean))


def is_informational_mention(prompt: str) -> bool:
    """Return True when a tool keyword (e.g. Gmail) appears in a learning/descriptive context."""
    return bool(_INFORMATIONAL_MENTION_RE.search(prompt or ""))


def is_non_action_finance_statement(prompt: str) -> bool:
    """Return True for future, hypothetical, planning, or negated payment statements."""
    if _REMINDER_CREATE_RE.match(prompt or "") or _TASK_CREATE_RE.match(prompt or ""):
        return False
    return bool(_NON_ACTION_FINANCE_RE.search(prompt or ""))


def detect_language_preference(prompt: str, previous_pref: str | None = None) -> tuple[str, str]:
    """Detect `(code, system_instruction)` supporting English, Hinglish, and Gujarati naturally."""
    text = (prompt or "").strip()
    if _EXPLICIT_LANG_GU_RE.search(text) and not _EXPLICIT_LANG_EN_RE.search(text):
        return (
            "gu",
            "Language preference: Reply naturally in Gujarati (matching the user's script and tone).",
        )
    if _EXPLICIT_LANG_HI_RE.search(text):
        return (
            "hinglish",
            "Language preference: Reply naturally in Hinglish (Roman Hindi mixed with English) unless asked for Devanagari.",
        )
    if _EXPLICIT_LANG_EN_RE.search(text):
        return (
            "en",
            "Language preference: Reply clearly in English.",
        )
    if _GUJARATI_SCRIPT_RE.search(text):
        return ("gu", "Language preference: Reply naturally in Gujarati.")
    if _DEVANAGARI_SCRIPT_RE.search(text):
        return (
            "hi",
            "Language preference: Reply naturally in Hindi/Hinglish matching the user's script.",
        )
    if len(_HINGLISH_MARKERS_RE.findall(text)) >= 2:
        return (
            "hinglish",
            "Language preference: Reply naturally in Hinglish (Roman Hindi mixed with English).",
        )
    if previous_pref == "gu":
        return ("gu", "Language preference: Continue replying naturally in Gujarati.")
    if previous_pref == "hinglish":
        return ("hinglish", "Language preference: Continue replying naturally in Hinglish.")
    if previous_pref == "hi":
        return ("hi", "Language preference: Continue replying naturally in Hindi/Hinglish.")
    return ("en", "Language preference: Reply clearly in English.")


def classify_turn_intent(prompt: str) -> str:
    """Classify the primary intent so informational/memory messages never launch side effects."""
    clean = (prompt or "").strip()
    if not clean:
        return "conversation"
    if is_ack_only_request(clean):
        return "memory_input"
    if is_non_action_finance_statement(clean) and not re.match(
        r"^\s*(?:please\s+)?(?:log|record|add)\s+(?:an?\s+)?expense\b", clean, re.I
    ):
        return "memory_input" if len(clean) >= 45 else "advice"
    if re.search(
        r"\b(?:what\s+do\s+you\s+remember|do\s+you\s+remember|recall|from\s+my\s+notes|what\s+did\s+i\s+(?:tell|say|share))\b",
        clean,
        re.I,
    ):
        return "recall"
    if is_informational_mention(clean) and not re.search(
        r"\b(?:check\s+my\s+(?:gmail|inbox|email)|send\s+(?:an?\s+)?email|open\s+https?://)\b",
        clean,
        re.I,
    ):
        return "advice"
    if _RESEARCH_DIRECT_RE.match(clean):
        return "research"
    if _READ_LIST_RE.match(clean):
        return "recall"
    if (
        _TASK_CREATE_RE.match(clean)
        or _REMINDER_CREATE_RE.match(clean)
        or re.match(r"^\s*(?:please\s+)?(?:log|spent|paid)\b", clean, re.I)
    ):
        return "action_request"
    return "conversation"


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

    # 2. Gmail attention check (read-only) — never trigger on informational/learning mentions
    if (
        requested_agent in ("auto", "gmail")
        and re.search(r"\b(?:gmail|inbox|emails?|mails?)\b", low)
        and re.search(r"\b(?:check|any|unread|attention|triage|status|show|sync)\b", low)
        and not any(w in low for w in ("send", "reply", "compose", "draft", "write"))
        and not is_informational_mention(clean)
        and len(clean) <= 120
    ):
        return {"tool": "gmail_check_attention", "output_key": "gmail", "args": {}}

    # 3. Single expense log -> propose_crud(finance_entry, create)
    # Block hypothetical, planned, future, income, or negated statements ("nothing has been paid yet").
    if requested_agent in ("auto", "life_os") and not is_non_action_finance_statement(clean):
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
                    "repay",
                    "rent",
                    "home",
                    "plan",
                    "expect",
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
