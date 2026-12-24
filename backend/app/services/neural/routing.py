"""Orchestrator routing."""

from __future__ import annotations

import re
from typing import Any

from app.services.agent_registry import (
    get_tool_names_for_agents,
)

_KEYWORDS: dict[str, re.Pattern[str]] = {
    "finance": re.compile(
        r"(₹|\$|\brs\b|rupee|expense|loan|spent|lunch|dinner|coffee|money|emi|budget|paid|income)",
        re.IGNORECASE,
    ),
    "ops": re.compile(
        r"(task|project|remind|gym|habit|goal|schedule|calendar|todo|routine|check-?in)",
        re.IGNORECASE,
    ),
    "research": re.compile(
        r"(research|search|find|web|website|business|lead|compan|brainstorm|analyze|latest|news|headline|breaking|trending|current events|what happened|happening|update|updates|look up)",
        re.IGNORECASE,
    ),
    "rag": re.compile(
        r"(remember|resume|memory|memories|notes|vault|dossier|who am i|my profile|obsidian|wiki|canvas)",
        re.IGNORECASE,
    ),
    "tools": re.compile(
        r"(browser|open url|open site|open linkedin|apply|job|cookie|chromium|browserless|anchor|kernel)",
        re.IGNORECASE,
    ),
    "voice": re.compile(r"(gmail|email|inbox|mail|unread)", re.IGNORECASE),
    "strategy": re.compile(
        r"(plan|strategy|should i|career|roadmap|decide|prep|priorit)",
        re.IGNORECASE,
    ),
}


_GREETING_RE = re.compile(r"^\s*(hi|hey|hello|thanks|thank you|good\s+\w+|yo)\b", re.IGNORECASE)


_URL_RE = re.compile(r"https?://[^\s<>\"']+", re.IGNORECASE)


_DOMAIN_RE = re.compile(r"\b([a-z0-9-]+\.(?:com|io|ai|co|in|org|net|dev|app))\b", re.IGNORECASE)


def classify_regions(prompt: str) -> list[str]:
    """Deterministically select 1..4 Neural Core regions for a user prompt."""
    hits = [key for key, pat in _KEYWORDS.items() if pat.search(prompt)]
    if not hits:
        return ["voice"] if _GREETING_RE.match(prompt) and len(prompt) < 48 else ["ops"]
    return hits[:4]


_TOOL_DECLARATIONS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "life_os_read",
            "description": (
                "Read current Projects, Tasks (with subtasks), Habits, Goals, Schedules, "
                "Finance Budgets/Entries/Commitments, and Reminders. Supports optional filtering and pagination."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "entity": {
                        "type": "string",
                        "enum": [
                            "all",
                            "tasks",
                            "projects",
                            "habits",
                            "goals",
                            "reminders",
                            "schedules",
                            "finance",
                            "budgets",
                        ],
                    },
                    "search": {"type": "string"},
                    "status": {"type": "string"},
                    "due": {
                        "type": "string",
                        "enum": ["overdue", "today", "tomorrow", "upcoming"],
                    },
                    "limit": {"type": "integer"},
                    "offset": {"type": "integer"},
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_crud",
            "description": "Queue an approval-gated Create, Update, or Delete proposal for ANY Life OS or Finance entity (project, task, subtask, habit, habit_log, goal, area, finance_entry, finance_budget, recurring_commitment, reminder, schedule). NEVER executes directly without user UI approval.",
            "parameters": {
                "type": "object",
                "properties": {
                    "entity": {
                        "type": "string",
                        "enum": [
                            "project",
                            "task",
                            "subtask",
                            "habit",
                            "habit_log",
                            "goal",
                            "area",
                            "finance_entry",
                            "finance_budget",
                            "recurring_commitment",
                            "reminder",
                            "schedule",
                        ],
                    },
                    "operation": {"type": "string", "enum": ["create", "update", "delete"]},
                    "targetId": {"type": "string"},
                    "matchTitle": {"type": "string"},
                    "summary": {"type": "string"},
                    "data": {"type": "object"},
                },
                "required": ["entity", "operation", "data"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "research",
            "description": "Unified research tool — automatically routes to the best source. Use for ANY research question: local businesses, news, deep research, academic papers, code, laws, competitor analysis, market research. Just describe what you need.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Natural language research question or topic",
                    },
                    "context": {
                        "type": "object",
                        "properties": {
                            "projectRef": {"type": "string"},
                            "saveToObsidian": {"type": "boolean"},
                        },
                    },
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "obsidian_save_note",
            "description": "Save a research report, brainstorm, or note into Obsidian vault and optionally link it bidirectionally to a WorkspaceProject.",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "content": {"type": "string"},
                    "folder": {"type": "string"},
                    "tags": {"type": "array", "items": {"type": "string"}},
                    "projectRef": {"type": "string"},
                },
                "required": ["title", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "obsidian_create_canvas",
            "description": "Create an Obsidian visual .canvas board for brainstorming or architecture mapping.",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "cards": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "heading": {"type": "string"},
                                "body": {"type": "string"},
                            },
                        },
                    },
                },
                "required": ["title", "cards"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "obsidian_read_note",
            "description": "Read an indexed Obsidian vault note by relative path or title.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "title": {"type": "string"},
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "obsidian_search_vault",
            "description": "Search indexed Obsidian vault notes. Optional folder prefix.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string"},
                    "folder": {"type": "string"},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "obsidian_link_project",
            "description": "Link an existing Obsidian note to a Life OS WorkspaceProject hub note.",
            "parameters": {
                "type": "object",
                "properties": {
                    "noteRelPath": {"type": "string"},
                    "projectRef": {"type": "string"},
                },
                "required": ["noteRelPath", "projectRef"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "gmail_check_attention",
            "description": "Sync Gmail inbox and check if any unread emails require attention.",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "gmail_propose_send",
            "description": "Queue an approval-gated email draft/send proposal via Gmail.",
            "parameters": {
                "type": "object",
                "properties": {
                    "to": {"type": "string"},
                    "subject": {"type": "string"},
                    "body": {"type": "string"},
                },
                "required": ["to", "subject", "body"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "browser_open_or_apply",
            "description": "Delegate opening a website, logging in, or job application to BrowserAgent. Presents provider options (docker_chromium, browserless, anchor, kernel) or launches directly when provider is specified.",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": {"type": "string"},
                    "provider": {"type": "string"},
                    "sessionKind": {"type": "string", "enum": ["general", "job_apply"]},
                    "goalPrompt": {"type": "string"},
                },
                "required": ["url"],
            },
        },
    },
]


_dates = {
    "start": {"type": "string", "description": "ISO 8601 start with UTC offset"},
    "end": {"type": "string", "description": "Exclusive ISO 8601 end with UTC offset"},
}
_TOOL_DECLARATIONS.extend(
    [
        {
            "type": "function",
            "function": {
                "name": "workspace_read",
                "description": "Read primary Google Calendar (max 8 days) or app-accessible Drive files.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        **_dates,
                        "resource": {"type": "string", "enum": ["calendar", "files"]},
                    },
                    "required": ["resource"],
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "workspace_propose",
                "description": "Propose a private calendar change (eventId and etag from read required for edit/delete) or create_sheet with title and rows from authorized data. For a new tab in an existing private spreadsheet use spreadsheetId from workspace_read files. If the requested destination is unclear ask first. Omit spreadsheetId only for a new file. Requires user review.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        **_dates,
                        "action": {
                            "type": "string",
                            "enum": ["create", "update", "delete", "create_sheet"],
                        },
                        "spreadsheetId": {"type": "string"},
                        "eventId": {"type": "string"},
                        "etag": {"type": "string"},
                        "title": {"type": "string"},
                        "rows": {
                            "type": "array",
                            "items": {"type": "array", "items": {"type": "string"}},
                        },
                    },
                    "required": ["action"],
                },
            },
        },
    ]
)
_TOOL_DECLARATIONS_BY_NAME: dict[str, dict[str, Any]] = {
    t["function"]["name"]: t for t in _TOOL_DECLARATIONS
}


def select_tools_for_agents(agents: list[str], *, max_tools: int = 8) -> list[dict[str, Any]]:
    """Return tool declarations sliced to the routed specialist agents (capped around 8)."""
    names = get_tool_names_for_agents(agents, max_tools=max_tools)
    return [_TOOL_DECLARATIONS_BY_NAME[n] for n in names if n in _TOOL_DECLARATIONS_BY_NAME]


def _should_skip_rag(prompt: str, active_agents: list[str]) -> bool:
    """Gate RAG embeddings out only on short greetings and single-entity mutations."""
    clean = prompt.strip()
    low = clean.lower()
    if len(clean) >= 160:
        return False
    if any(
        k in low
        for k in (
            "remember",
            "memory",
            "memories",
            "vault",
            "obsidian",
            "notes",
            "resume",
            "dossier",
            "income",
            "rent",
            "budget",
            "plan",
            "prefer",
            "goal",
        )
    ):
        return False
    if _GREETING_RE.match(clean) and len(clean) < 48:
        return True
    return (
        active_agents == ["life_os"]
        and len(clean) < 120
        and any(
            v in low
            for v in ("create", "add", "log", "mark", "update", "delete", "remind", "spent", "paid")
        )
        and not any(
            w in low for w in ("plan to", "nothing has been paid", "not paid", "expect", "will pay")
        )
    )


def _infer_pinned_tool(prompt: str, sliced_tools: list[dict[str, Any]]) -> str | None:
    """Conservatively pin `tool_choice` when a non-pre-routed prompt clearly targets one function."""
    names = {t["function"]["name"] for t in sliced_tools}
    low = prompt.lower()
    if "propose_crud" in names and re.search(
        r"\b(?:update|mark|complete|delete|remove)\s+(?:my\s+)?(?:task|project|habit|goal|budget|reminder)\b",
        low,
    ):
        return "propose_crud"
    if "gmail_propose_send" in names and re.search(
        r"\b(?:send|draft|compose|reply)\b.*\b(?:email|gmail|mail)\b",
        low,
    ):
        return "gmail_propose_send"
    if "browser_open_or_apply" in names and len(sliced_tools) == 1:
        return "browser_open_or_apply"
    firecrawl_only = bool(re.search(r"\bfirecrawl\b", low)) and (
        "no other service" in low or "only" in low or _extract_url_from_prompt(prompt)
    )
    if firecrawl_only:
        if "scrape_website" in names:
            return "scrape_website"
        if "research" in names:
            return "research"
    if "workspace_read" in names and re.search(
        r"\b(?:calendar|today'?s events?|events? today|how many events|"
        r"events? (?:are |is )?on)\b",
        low,
    ):
        return "workspace_read"
    if "obsidian_read_note" in names and re.search(
        r"\b(?:read|open|show)\b.+\b(?:note|vault|obsidian)\b|\bjarvis router index\b",
        low,
    ):
        return "obsidian_read_note"
    if "obsidian_search_vault" in names and re.search(
        r"\b(?:search|find|indexed)\b.+\b(?:vault|obsidian|note)\b", low
    ):
        return "obsidian_search_vault"
    if "research" in names and re.search(
        r"\b(?:address of|where is|located)\b.+\b(?:in|near|at)\b|\bmuseum\b.+\b(?:in|near)\b",
        low,
    ):
        return "research"
    return None


def _extract_url_from_prompt(prompt: str) -> str | None:
    m = _URL_RE.search(prompt)
    if m:
        return m.group(0).rstrip(".,);")
    dm = _DOMAIN_RE.search(prompt)
    if dm:
        return f"https://{dm.group(1)}"
    return None
