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
_PLANNING_ONLY_FINANCE_RE = re.compile(
    r"\b(?:plan(?:ning)?\s+(?:my\s+)?(?:monthly\s+)?budget|monthly\s+budget|"
    r"without\s+creating\s+(?:any\s+)?(?:ledger\s+)?transactions|"
    r"no\s+ledger\s+transactions|planning\s+only)\b",
    re.IGNORECASE,
)
_SAVE_BUDGETS_RE = re.compile(
    r"\b(?:save\s+(?:these\s+)?budgets?|set\s+(?:the\s+)?(?:monthly\s+)?budgets?)\b",
    re.IGNORECASE,
)
_LOG_PAYMENT_RE = re.compile(
    r"\b(?:i\s+paid|log|record|spent)\b.{0,40}\b(?:₹|rs\.?|inr|\d)",
    re.IGNORECASE,
)

_ACK_ONLY_ENABLE_RE = re.compile(
    r"\b(?:just\s+acknowledge|only\s+acknowledge|acknowledge\s+only|"
    r"don'?t\s+(?:make|give|create)\s+(?:a\s+)?(?:plan|suggestions?)\s+yet|"
    r"no\s+(?:plan|advice|actions?)\s+(?:yet|until)|"
    r"until\s+i\s+say\s+done|wait\s+until\s+i\s+(?:say\s+done|finish)|"
    r"abhi\s+(?:kuch\s+|jawab\s+|reply\s+)?mat\s+(?:batao|batana|bolo|do)|"
    r"jab\s+(?:main\s+|me\s+)?done\s+bolu[n]?|jab\s+tak\s+(?:main\s+)?done\s+(?:na\s+)?bolu[n]?|"
    r"(?:bas|sirf)\s+acknowledge|haji\s+na\s+kaheta|done\s+kahu\s+tyare|"
    r"tyare\s+(?:j\s+)?jawab)\b",
    re.IGNORECASE,
)

_QUOTED_DONE_RE = re.compile(
    r"""["'\u2018\u2019\u201c\u201d]\s*(?:done|finished)\s*["'\u2018\u2019\u201c\u201d]""",
    re.IGNORECASE,
)

_NEGATED_DONE_RE = re.compile(
    r"\b(?:not\s+(?:done|finished)|ain'?t\s+done|don'?t\s+stop(?:\s+yet)?|"
    r"keep\s+listening|no,\s*wait|wait\s*[,!. ]+no|abhi\s+done\s+nahi|"
    r"done\s+nahi\s+hua|haji\s+puro\s+nathi)\b",
    re.IGNORECASE,
)

_ACK_DONE_RE = re.compile(
    r"^\s*(?:(?:okay|ok|alright)[,.! ]+)?(?:i(?:'m|\s+am)\s+)?(?:done|finished|that'?s\s+(?:all|everything|it))"
    r"(?:(?P<sep>[,.!:\-\u2014;]+)\s*(?P<rest>.+?)|\s+(?P<inline>(?:now|only|just|please|pls|give|make|create|share|build|summari[sz]e|review|tell|analy[sz]e|show|answer|explain|list|compare)\b.+?))?"
    r"\s*[.!]?\s*$",
    re.IGNORECASE,
)

_DONE_TRAILING_BLOCK_RE = re.compile(
    r"^\s*(?:no\b|not\b|wait\b|hold\s+on\b|don'?t\s+stop\b|actually\s+wait\b|nahi\b|ruko\b)",
    re.IGNORECASE,
)

_CANCEL_LISTENING_RE = re.compile(
    r"^\s*(?:please\s+)?(?:cancel(?:\s+(?:listening|this|that|it|pending(?:\s+questions?)?))?|"
    r"stop\s+listening|never\s*mind|abort(?:\s+listening)?|discard(?:\s+pending)?|"
    r"chhod\s+do|rehne\s+do|radd\s+karo)\s*[.!]*\s*$",
    re.IGNORECASE,
)

_ANSWER_NOW_RE = re.compile(
    r"^\s*(?:please\s+)?(?:answer\s+(?:that|it|this|my\s+question|"
    r"(?:the\s+)?(?:first|second|third|fourth|fifth|\d+(?:st|nd|rd|th)?)(?:\s+(?:one|question))?)?\s*now|"
    r"abhi\s+(?:batao|jawab\s+do))\s*[.!?]*\s*$",
    re.IGNORECASE,
)

_STOP_SEARCH_RE = re.compile(
    r"\b(?:stop|cancel|abort|end|pause)\s+(?:the\s+|my\s+)?(?:job\s+)?(?:search|searching|job\s+scout)\b",
    re.IGNORECASE,
)

_SAVE_PREFERENCE_RE = re.compile(
    r"\b(?:always|from\s+now\s+on|remember\s+(?:this|that)|save\s+(?:this|that|it)\s+(?:preference|filter|as\s+default)|"
    r"make\s+(?:this|that)\s+my\s+default)\b",
    re.IGNORECASE,
)

_PROFILE_RECALL_RE = re.compile(
    r"\b(?:what\s+do\s+you\s+remember|do\s+you\s+remember|recall|from\s+my\s+notes|"
    r"what\s+did\s+i\s+(?:tell|say|share)|what\s+do\s+i\s+earn|what\s+(?:is|are)\s+my\b|"
    r"what(?:'s|\s+is)\s+on\s+my\s+plate|"
    r"who\s+am\s+i|"
    r"what\s+(?:do\s+)?(?:you|u)\s+know\s+(?:about|abt)\s+(?:me|my\s*self|my\s+profile)|"
    r"mera\s+profile|mere\s+baare\s+mein\s+kya|mere\s+bare\s+me\s+kya|"
    r"kya\s+pata\s+hai|kya\s+jaante\s+ho|kya\s+jante\s+ho|"
    r"mara\s+vishe\s+shu|maru\s+profile)\b",
    re.IGNORECASE,
)

_PENDING_QUESTION_RE = re.compile(
    r"\?|"
    r"^\s*(?:also[, ]+)?(?:what|who|where|when|why|how|which|tell\s+me|show\s+me|"
    r"summari[sz]e|list|compare|explain|give\s+me|can\s+you|could\s+you|would\s+you|"
    r"do\s+you\s+know|what\s+(?:u|you)\s+know)\b|"
    r"\b(?:kya\s+pata|kya\s+jaante|kya\s+jante|kya\s+hai|ke\s+baare\s+mein|ke\s+bare\s+me|"
    r"mere\s+baare\s+mein|mere\s+bare\s+me|shu\s+chhe|su\s+chhe|shu\s+khabar|mane\s+kaho|"
    r"क्या\s+पता|जानते\s+हो|શું\s+છે)\b",
    re.IGNORECASE,
)

_SEND_OR_SUBMIT_ACTION_RE = re.compile(
    r"\b(?:send\s+(?:my\s+|an?\s+|the\s+)?(?:resume|résumé|cv|email|mail|message|application)|"
    r"submit\s+(?:the\s+|my\s+)?(?:application|form|proposal)|"
    r"email\s+\S+@\S+|apply\s+to\s+(?:this|the))\b",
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
_ROMAN_GUJARATI_MARKERS_RE = re.compile(
    r"\b(?:mane|maru|maro|mari|tamne|tamaru|samjavo|kaho|batao|chhe|che|nathi|su|shu|gujarati|aaje|kaale)\b",
    re.IGNORECASE,
)
_EXPLICIT_LANG_GU_RE = re.compile(
    r"\b(?:in\s+gujarati|gujarati\s+m[ae]in?|gujarati\s+ma|reply\s+in\s+gujarati|ગુજરાતીમાં|ગુજરાતી)\b",
    re.I,
)
_EXPLICIT_LANG_HI_RE = re.compile(
    r"\b(?:in\s+hinglish|in\s+hindi|hinglish\s+m[ae]in?|hindi\s+m[ae]in?|reply\s+in\s+hindi)\b",
    re.I,
)
_EXPLICIT_LANG_EN_RE = re.compile(
    r"\b(?:in\s+english|simple\s+english(?:\s+ma)?|english\s+please|switch\s+to\s+english|reply\s+in\s+english|english\s+ma)\b",
    re.I,
)
_JOB_SEARCH_RE = re.compile(
    r"\b(?:find|search|look\s+for|show|list|discover|scout|get)\b.{0,50}\b(?:jobs?|roles?|openings?|positions?|vacancies|internships?)\b",
    re.I,
)
_LEARNING_TUTORING_RE = re.compile(
    r"^\s*(?:please\s+)?(?:teach\s+me|explain|walk\s+me\s+through|help\s+me\s+(?:learn|understand)|"
    r"what\s+is|what\s+are|how\s+does|how\s+do|define|compare\s+(?!the\s+(?:first|second|third|fourth|fifth|\d+))|"
    r"summarize\s+(?!my\s+(?:inbox|gmail|emails?|tasks?))|give\s+me\s+an?\s+(?:overview|intro|explanation|example))\b",
    re.I,
)
_PROHIBITION_NO_APPLY_RE = re.compile(
    r"\b(?:don'?t|do\s+not|never)\s+(?:auto[- ]?)?apply(?:\s+anywhere|\s+to\s+any)?\b|\bleave\s+applications?\s+untouched\b",
    re.I,
)
_PROHIBITION_NO_WRITE_RE = re.compile(
    r"\b(?:don['\u2019]?t|do\s+not|never)\s+(?:do\s+anything\s+yet|make\s+changes|save|remember|store|memorize|retain|write|modify|delete|create\s+any|log\s+any)\b|\bno\s+writes?\b|\bkeep\s+(?:this|it)\s+out\s+of\s+memory\b|\bread[- ]only\b|\bdo not create, modify, delete(?:,| or) send\b|\bdo not (?:create|modify|delete|send) anything\b",
    re.I,
)
_PROHIBITION_NO_EMAIL_RE = re.compile(
    r"\b(?:don'?t|do\s+not|never)\s+(?:send|reply\s+to)\s+(?:an?\s+|any\s+)?(?:emails?|gmail|mail|messages?)\b",
    re.I,
)
_CONSTRAINT_AMEND_RE = re.compile(
    r"\b(?:actually|instead|change\s+(?:it\s+)?to|switch\s+to|only\s+remote|remote\s+(?:roles?\s+)?only|keep\s+the\s+(?:salary|pay|other)\s+filter)\b",
    re.I,
)
_ORDINAL_WORDS_MAP = {
    "first": 1,
    "second": 2,
    "third": 3,
    "fourth": 4,
    "fifth": 5,
    "sixth": 6,
    "seventh": 7,
    "eighth": 8,
    "ninth": 9,
    "tenth": 10,
}


def is_ack_only_request(prompt: str) -> bool:
    """Return True when the user explicitly asks JARVIS to acknowledge without planning/acting."""
    return bool(_ACK_ONLY_ENABLE_RE.search(prompt or ""))


def is_done_signal(prompt: str) -> bool:
    """Return True when the user finishes a multi-message dump and releases ack-only mode.

    Rejects quoted examples (e.g. `"done" means ...`) and negated continuations (`I'm not done`,
    `done? no, wait`), while accepting explicit completion overrides (`done, only summarize my career`).
    """
    clean = (prompt or "").strip()
    if not clean or len(clean) > 260:
        return False
    if _QUOTED_DONE_RE.search(clean) or _NEGATED_DONE_RE.search(clean):
        return False
    match = _ACK_DONE_RE.match(clean)
    if not match:
        return False
    trailing = (match.group("rest") or match.group("inline") or "").strip()
    return not (trailing and _DONE_TRAILING_BLOCK_RE.match(trailing))


def extract_done_override(prompt: str) -> str | None:
    """Return explicit instruction following a completion signal (e.g. 'only summarize my career')."""
    if not is_done_signal(prompt):
        return None
    match = _ACK_DONE_RE.match((prompt or "").strip())
    if not match:
        return None
    trailing = (match.group("rest") or match.group("inline") or "").strip(" .!")
    return trailing or None


def is_not_done_signal(prompt: str) -> bool:
    """Return True when the user explicitly states they are not done yet."""
    return bool(_NEGATED_DONE_RE.search(prompt or ""))


def is_cancel_listening_signal(prompt: str) -> bool:
    """Return True for listening-mode cancel phrases without matching 'stop the search'."""
    return bool(_CANCEL_LISTENING_RE.match((prompt or "").strip()))


def is_answer_now_signal(prompt: str) -> bool:
    """Return True for immediate deferred-question triggers like 'Answer that now'."""
    clean = (prompt or "").strip()
    if re.search(r"\babhi\s+mat\b", clean, re.IGNORECASE):
        return False
    return bool(_ANSWER_NOW_RE.match(clean))


def is_stop_search_signal(prompt: str) -> bool:
    """Return True when the user asks to stop/cancel the background job search."""
    return bool(_STOP_SEARCH_RE.search(prompt or ""))


def is_durable_preference_request(prompt: str) -> bool:
    """Return True only when the user explicitly asks to persist a constraint/preference."""
    return bool(_SAVE_PREFERENCE_RE.search(prompt or ""))


def is_profile_recall_question(prompt: str) -> bool:
    """Return True for personal recall/profile questions across EN, HI/Hinglish, GU, and typos."""
    return bool(_PROFILE_RECALL_RE.search((prompt or "").strip()))


def is_pending_question(prompt: str) -> bool:
    """Return True when a listening-mode turn contains a question/recall request (with or without '?')."""
    clean = (prompt or "").strip()
    if not clean:
        return False
    if re.search(r"\bno\s+question(?:\s+yet)?\b", clean, re.IGNORECASE):
        return False
    if is_ack_only_request(clean) and "?" not in clean:
        return False
    # Ignore pure quoted-word meta examples like '"done" means stop listening later'.
    if _QUOTED_DONE_RE.search(clean) and "?" not in clean and not is_profile_recall_question(clean):
        return False
    # Ignore pure negated meta lines like "I'm not done" or "done? no, wait".
    if re.fullmatch(r"\s*done\?\s*no[, ]+wait\s*[.!]*\s*", clean, re.IGNORECASE):
        return False
    return bool(is_profile_recall_question(clean) or _PENDING_QUESTION_RE.search(clean))


def is_send_or_submit_action_request(prompt: str) -> bool:
    """Return True when text requests an external send or form submission needing approval."""
    return bool(_SEND_OR_SUBMIT_ACTION_RE.search(prompt or ""))


def is_informational_mention(prompt: str) -> bool:
    """Return True when a tool keyword (e.g. Gmail) appears in a learning/descriptive context."""
    return bool(_INFORMATIONAL_MENTION_RE.search(prompt or ""))


def is_job_search_request(prompt: str) -> bool:
    """Return True when the prompt asks to discover/search job roles (salary is a filter, not income)."""
    return bool(_JOB_SEARCH_RE.search(prompt or ""))


def is_learning_or_tutoring_prompt(prompt: str) -> bool:
    """Return True for pure tutoring/explanation requests that need zero external tools."""
    clean = (prompt or "").strip()
    if not clean:
        return False
    if re.search(
        r"\b(?:check\s+my\s+(?:gmail|inbox|email|tasks?|habits?|reminders?)|"
        r"send\s+(?:an?\s+)?email|open\s+https?://|save\s+(?:it|this)\s+to\s+obsidian|"
        r"add\s+(?:a\s+)?task|create\s+(?:a\s+)?task)\b",
        clean,
        re.I,
    ):
        return False
    return bool(_LEARNING_TUTORING_RE.match(clean))


def extract_prohibitions(prompt: str) -> list[str]:
    """Extract explicit user prohibitions that execution and tool slicing must honor."""
    clean = prompt or ""
    out: list[str] = []
    if _PROHIBITION_NO_APPLY_RE.search(clean):
        out.append("no_apply")
    if _PROHIBITION_NO_WRITE_RE.search(clean):
        out.append("no_write")
    if _PROHIBITION_NO_EMAIL_RE.search(clean):
        out.append("no_send_email")
    if is_ack_only_request(clean):
        out.append("ack_only")
    return out


def is_constraint_amendment(prompt: str) -> bool:
    """Return True when the user amends an active search/task filter."""
    return bool(_CONSTRAINT_AMEND_RE.search(prompt or ""))


def extract_comparison_ordinals(prompt: str) -> list[int]:
    """Extract 1-based ordinal indices referenced in a comparison question (e.g. second and fourth)."""
    clean = (prompt or "").lower()
    found: list[int] = []
    for m in re.finditer(
        r"\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th))\b",
        clean,
    ):
        tok = m.group(1)
        val = _ORDINAL_WORDS_MAP[tok] if tok in _ORDINAL_WORDS_MAP else int(re.sub(r"\D", "", tok))
        if 1 <= val <= 50 and val not in found:
            found.append(val)
    return found


def extract_job_constraints(prompt: str) -> dict[str, Any]:
    """Extract structured job search constraints without confusing salary filters with personal income."""
    clean = (prompt or "").strip()
    low = clean.lower()
    out: dict[str, Any] = {}
    if not (
        is_job_search_request(clean)
        or is_constraint_amendment(clean)
        or re.search(r"\b(?:remote|salary|ctc|roles?|jobs?)\b", low)
    ):
        return out

    # Count / limit (e.g. "up to five FastAPI jobs")
    word_nums = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "ten": 10}
    cnt_m = re.search(
        r"\b(?:up\s+to\s+|find\s+|top\s+)?(\d+|one|two|three|four|five|six|ten)\s+(?:[a-z0-9.+#-]+\s+){0,2}(?:jobs?|roles?|openings?|positions?)\b",
        low,
    )
    if cnt_m:
        raw_c = cnt_m.group(1)
        out["limit"] = int(raw_c) if raw_c.isdigit() else word_nums.get(raw_c, 5)

    # Role / stack hint
    stack_m = re.search(
        r"\b(fastapi|django|flask|python|node\.?js|typescript|react|next\.?js|go|golang|rust|java|ml|ai|backend|frontend|full[- ]?stack)\b",
        low,
    )
    if stack_m:
        out["stack"] = stack_m.group(1)

    # Remote vs city location
    if re.search(r"\bremote\s+(?:roles?\s+)?only\b|\bonly\s+remote\b", low):
        out["workMode"] = "remote"
        out["remoteOnly"] = True
        out["location"] = "remote"
    elif re.search(r"\bremote\b", low):
        out["workMode"] = "remote"
    else:
        city_m = re.search(
            r"\bin\s+(bengaluru|bangalore|mumbai|delhi|pune|hyderabad|chennai|ahmedabad|surat|noida|gurgaon|gurugram|remote|india)\b",
            low,
        )
        if city_m:
            out["location"] = city_m.group(1).title()

    # Salary filter (monthly vs annual/LPA kept distinct!)
    sal_m = re.search(
        r"(?P<comparison>above|over|minimum|min|at\s+least|>=|>)\s*(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d+)?)\s*(k|lpa)?(?:\s*(?:a|per|/)\s*(month|mo|year|yr|annum))?",
        low,
    )
    if sal_m:
        out["strictSalary"] = sal_m.group("comparison") in ("above", "over", ">")
        num = float(sal_m.group(2).replace(",", ""))
        unit = (sal_m.group(3) or "").lower()
        period = (sal_m.group(4) or "").lower()
        if unit == "lpa" or period in ("year", "yr", "annum"):
            out["minSalaryInr"] = round(num * (100_000 if unit == "lpa" else 1))
            out["salaryPeriod"] = "annual"
        else:
            if unit == "k":
                num *= 1000
            out["minSalaryInr"] = round(num)
            out["salaryPeriod"] = "monthly"

    if re.search(r"\b(?:compare\b.*r[eé]sum[eé]|with\s+my\s+r[eé]sum[eé]|\bcv\b)", low):
        out["compareResume"] = True
    if _PROHIBITION_NO_APPLY_RE.search(clean):
        out["noApply"] = True
    return out


def is_planning_only_finance_request(prompt: str) -> bool:
    """True when the owner asked to plan money without writing ledger records."""
    clean = prompt or ""
    if _SAVE_BUDGETS_RE.search(clean) or _LOG_PAYMENT_RE.search(clean):
        return False
    return bool(_PLANNING_ONLY_FINANCE_RE.search(clean))


def is_save_budgets_request(prompt: str) -> bool:
    return bool(_SAVE_BUDGETS_RE.search(prompt or ""))


def is_explicit_finance_log_request(prompt: str) -> bool:
    return bool(_LOG_PAYMENT_RE.search(prompt or ""))


def is_non_action_finance_statement(prompt: str) -> bool:
    """Return True for future, hypothetical, planning, or negated payment statements."""
    if _REMINDER_CREATE_RE.match(prompt or "") or _TASK_CREATE_RE.match(prompt or ""):
        return False
    # Job-search queries mentioning salary/pay filters are NOT personal finance statements.
    if is_job_search_request(prompt):
        return False
    if is_planning_only_finance_request(prompt):
        return True
    return bool(_NON_ACTION_FINANCE_RE.search(prompt or ""))


def detect_language_preference(prompt: str, previous_pref: str | None = None) -> tuple[str, str]:
    """Detect `(code, system_instruction)` supporting English, Hinglish, Hindi, and Gujarati.

    Explicit reply-language requests always override script found inside quoted source text.
    """
    text = (prompt or "").strip()
    # Explicit English request (e.g. "Mane simple English ma samjavo" or "Explain this Gujarati sentence in English")
    # must win over Gujarati/Devanagari characters inside the sentence.
    if _EXPLICIT_LANG_EN_RE.search(text):
        return (
            "en",
            "Language preference: Reply clearly in simple English. Keep any quoted source text separate from the reply language.",
        )
    if _EXPLICIT_LANG_GU_RE.search(text):
        return (
            "gu",
            "Language preference: Reply naturally in Gujarati (matching the user's script and tone).",
        )
    if _EXPLICIT_LANG_HI_RE.search(text):
        return (
            "hinglish",
            "Language preference: Reply naturally in Hinglish (Roman Hindi mixed with English) unless asked for Devanagari.",
        )
    if _GUJARATI_SCRIPT_RE.search(text):
        return ("gu", "Language preference: Reply naturally in Gujarati.")
    if _DEVANAGARI_SCRIPT_RE.search(text):
        return (
            "hi",
            "Language preference: Reply naturally in Hindi/Hinglish matching the user's script.",
        )
    if len(_ROMAN_GUJARATI_MARKERS_RE.findall(text)) >= 2:
        return (
            "gu_roman",
            "Language preference: Reply naturally in Roman Gujarati (or Gujarati script if helpful).",
        )
    if len(_HINGLISH_MARKERS_RE.findall(text)) >= 2:
        return (
            "hinglish",
            "Language preference: Reply naturally in Hinglish (Roman Hindi mixed with English).",
        )
    if previous_pref == "gu":
        return ("gu", "Language preference: Continue replying naturally in Gujarati.")
    if previous_pref == "gu_roman":
        return ("gu_roman", "Language preference: Continue replying naturally in Roman Gujarati.")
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
    # Personal recall questions must beat tutoring/finance heuristics (e.g. "What is my salary?").
    if is_profile_recall_question(clean):
        return "recall"
    # Job search requests with salary filters must classify as job_discovery, never memory_input.
    if is_job_search_request(clean):
        return "job_discovery"
    if _READ_LIST_RE.match(clean):
        return "recall"
    if is_learning_or_tutoring_prompt(clean):
        return "tutoring"
    if is_non_action_finance_statement(clean) and not re.match(
        r"^\s*(?:please\s+)?(?:log|record|add)\s+(?:an?\s+)?expense\b", clean, re.I
    ):
        return "memory_input" if len(clean) >= 45 else "advice"
    if is_informational_mention(clean) and not re.search(
        r"\b(?:check\s+my\s+(?:gmail|inbox|email)|send\s+(?:an?\s+)?email|open\s+https?://)\b",
        clean,
        re.I,
    ):
        return "advice"
    if _RESEARCH_DIRECT_RE.match(clean):
        return "research"
    if (
        _TASK_CREATE_RE.match(clean)
        or _REMINDER_CREATE_RE.match(clean)
        or re.match(r"^\s*(?:please\s+)?(?:log|spent|paid)\b", clean, re.I)
    ):
        return "action_request"
    return "conversation"


def hypothetical_schedule(prompt: str) -> bool:
    return bool(
        re.search(
            r"\b(?:puzzle|hypothetical(?:ly)?|imagine|suppose|assume|thought experiment|scheduling problem)\b",
            prompt,
            re.I,
        )
        and re.search(r"\b(?:tasks?|schedul\w*|jobs?|minutes?|hours?)\b", prompt, re.I)
    )


def review_entities(prompt: str) -> bool:
    return bool(
        re.search(r"\b(?:projects?|goals?)\b", prompt, re.I)
        and re.search(r"\b(?:review|show|list|names?|plan|summarize|prioriti[sz]e)\b", prompt, re.I)
        and not re.search(r"\b(?:create|add|update|delete|remove|change|rename)\b", prompt, re.I)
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
    if hypothetical_schedule(clean):
        return None
    if (
        requested_agent in ("auto", "life_os")
        and review_entities(clean)
        and re.search(r"\b(?:my|our|life os)\b", low)
    ):
        return {"tool": "life_os_read", "output_key": "life_os", "args": {}}
    task_only = False
    if _TASK_CREATE_RE.match(clean):
        original = clean
        clean = re.sub(
            r"""[\s,;.(—-]+(?:no|without(?:\s+a)?)\s+reminders?(?:\s+please)?[.!)]*$""",
            "",
            clean,
            flags=re.I,
        )
        task_only = clean != original
        low = clean.lower()
    if not clean or len(clean) > 220:
        return None
    if requested_agent not in ("auto", "life_os", "research", "gmail", "workspace", "obsidian"):
        return None
    if _COMPOUND_CLAUSE_RE.search(low) or "&" in clean or ";" in clean:
        return None
    if re.search(r"\bfirecrawl\b", low) and (
        "http://" in low or "https://" in low or "no other service" in low
    ):
        return {
            "tool": "research",
            "output_key": "research",
            "args": {"query": clean},
        }
    calendar_read = re.search(
        r"\b(?:calendar|today'?s events?|events? today|how many events|"
        r"events? (?:are |is )?on|what(?:'s| is) on (?:my )?calendar)\b",
        low,
    )
    calendar_mutation = re.search(
        r"\b(?:create|add|update|delete|remove|reschedule|cancel)\b",
        low,
    )
    calendar_question = re.search(
        r"\b(?:what|what's|whats|show|list|how many|which|when)\b",
        low,
    )
    if (
        requested_agent in ("auto", "workspace")
        and calendar_read
        and calendar_question
        and not calendar_mutation
    ):
        return {
            "tool": "workspace_read",
            "output_key": "workspace",
            "args": {"resource": "calendar"},
        }
    if requested_agent in ("auto", "obsidian") and re.search(
        r"\b(?:read|open|show|search|indexed)\b.+\b(?:note|vault|obsidian)\b|\bjarvis router index\b",
        low,
    ):
        title_m = re.search(r"(?:note|called|titled)\s+(.+)$", clean, re.I)
        title = (title_m.group(1) if title_m else clean).strip(" .?!")
        tool = (
            "obsidian_search_vault"
            if re.search(r"\b(?:search|indexed)\b", low)
            else "obsidian_read_note"
        )
        return {
            "tool": tool,
            "output_key": "obsidian",
            "args": {"query": clean, "title": title, "path": title if "/" in title else ""},
        }
    if requested_agent in ("auto", "research") and re.search(
        r"\b(?:address of|where is)\b.+\b(?:in|near|at)\b|\bmuseum\b.+\b(?:in|near)\b",
        low,
    ):
        return {"tool": "research", "output_key": "research", "args": {"query": clean}}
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
            from app.services.finance_amounts import parse_amount_value

            parsed_amt = parse_amount_value(amt_m.group(1))
            rupees = parsed_amt.rupees if parsed_amt else 0
            return {
                "tool": "propose_crud",
                "output_key": "life_os_proposal",
                "args": {
                    "entity": "finance_entry",
                    "operation": "create",
                    "summary": f"Log ₹{rupees:.0f} expense",
                    "data": {
                        "amount": rupees,
                        "amountPaise": parsed_amt.paise if parsed_amt else None,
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
        if task_only or (
            "task" in low
            and not any(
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
            )
        ):
            task_m = _TASK_CREATE_RE.match(clean)
            if task_m:
                title = re.sub(
                    r"^(?:named|called|titled)\s+",
                    "",
                    task_m.group(1).strip(" .,!\"'"),
                    flags=re.I,
                )[:140]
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
