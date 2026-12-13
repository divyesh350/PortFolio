"""
File: workflow.py
Description: LangGraph 1.2 orchestration graph for Project JARVIS v11.

Responsibilities:
    - Execute 0ms deterministic Pre-Router for greetings, proposal approvals, and state queries.
    - Route complex turns through Planner -> Specialist (`ops`, `finance`, `research`, `brain`, `strategy`, `voice`).
    - Inject active PersonaRules, `preferredAddress` salutation, canonical StateSnapshot, and hybrid RAG.
    - Execute Life OS read/write tools on `WRITE_SAFE_MODELS` and enforce `JarvisProposal` gating on finance/deletes.
    - Run anti-hallucination mutation receipt verification and ID scrubbing before returning.

Dependencies:
    - langgraph
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import hashlib
import json
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, TypedDict

from langgraph.graph import END, START, StateGraph
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.outbound_guards import (
    build_habit_action_chips,
    build_task_action_chips,
    format_outbound_message,
    verify_mutation_receipts,
)
from app.browser.intent_router import classify_browser_intent
from app.browser.provider_router import (
    BrowserPreflightError,
    BrowserRouterError,
    preflight_browser_launch,
)
from app.browser.session_manager import (
    create_browser_session,
    ensure_submit_proposal,
    get_active_browser_session,
    send_browser_act_command,
    send_session_command,
    validate_safe_target_url_async,
)
from app.core.config import get_settings
from app.core.redaction import redact_secrets
from app.core.utils import (
    format_assistant_identity_directive,
    get_jarvis_settings,
    interpolate_assistant_name,
    redis_get_str,
    resolve_assistant_name,
)
from app.db.models.base import new_id
from app.db.models.jarvis import (
    BrowserSession,
    JarvisMessage,
    JarvisProposal,
    PersonaConfig,
    PersonaRule,
)
from app.db.models.life_os import HabitLog, JarvisTask
from app.google_workspace.auth import GoogleAuthError
from app.google_workspace.mcp_client import (
    call_google_mcp_tool,
    get_google_tool_catalog,
    resolve_google_mcp_tool,
)
from app.google_workspace.tasks_sync import enqueue_google_task_push, sync_google_tasks_two_way
from app.obsidian import vault_service
from app.obsidian.vault_watcher import sync_note_file
from app.rag.gmail_training_guard import turn_used_gmail_tools
from app.rag.hybrid_retriever import hybrid_retrieve
from app.rag.rule_detector import detect_and_persist_rule
from app.router.model_factory import run_routed_completion
from app.router.schema_normalizer import slice_tools_by_namespaces
from app.router.semantic_cache import get_hot_dossier
from app.services.background_llm import refresh_rolling_summary_offloaded
from app.services.candidate_profile import (
    apply_interview_answers,
    get_or_create_candidate_profile,
    serialize_candidate_profile,
)
from app.services.state_snapshot import (
    format_inr,
    get_authoritative_state_snapshot,
    get_ist_today_date,
    invalidate_state_snapshot,
    render_authoritative_state_block,
)

_GREETING_RE = re.compile(
    r"^(?:hi|hello|hey|yo|good\s+(?:morning|afternoon|evening))(?:\s*,?\s*jarvis)?[!.\s]*$|^jarvis[!.\s]*$",
    re.IGNORECASE,
)
_APPROVE_RE = re.compile(
    r"^(?:yes(?:\s*,?\s*(?:approve|confirm|please|do\s+it))?|yep|yeah|approve(?:\s+it)?|confirm(?:\s+it)?|ok\s+do\s+it)[!.\s]*$",
    re.IGNORECASE,
)
_STATE_QUERY_RE = re.compile(
    r"\b(?:what\s+(?:tasks?|habits?|goals?|loan|balance|budget|schedule)|my\s+(?:tasks?|habits?|goals?|day|status|summary))\b",
    re.IGNORECASE,
)
_QUICK_CAPTURE_RE = re.compile(r"^(note|idea)\s*:\s*(.+)$", re.IGNORECASE | re.DOTALL)


class GraphTurnState(TypedDict, total=False):
    """Typed state passed through the LangGraph StateGraph."""

    user_input: str
    channel: str
    voice_mode: bool
    salutation: str
    rules_block: str
    snapshot: dict[str, Any]
    rag_context: str
    route_mode: str  # "deterministic" | "llm"
    specialist: str
    reply: str
    action_chips: list[dict[str, str]]
    executed_tools: list[dict[str, Any]]
    mutated_domains: list[str]
    created_proposals: list[dict[str, Any]]
    ui_commands: list[dict[str, Any]]


@dataclass(slots=True)
class TurnExecutionHooks:
    """Optional SSE streaming callbacks invoked during turn execution."""

    on_token: Callable[[str], Awaitable[None]] | None = None
    on_tool_start: Callable[[str], Awaitable[None]] | None = None
    on_tool_done: Callable[[str, int, bool], Awaitable[None]] | None = None
    on_plan_created: Callable[[dict[str, Any]], Awaitable[None]] | None = None
    on_agent_start: Callable[[dict[str, Any]], Awaitable[None]] | None = None
    on_agent_done: Callable[[dict[str, Any]], Awaitable[None]] | None = None
    on_rag_retrieved: Callable[[dict[str, Any]], Awaitable[None]] | None = None
    on_step_start: Callable[[dict[str, Any]], Awaitable[None]] | None = None
    on_thinking_delta: Callable[[dict[str, Any]], Awaitable[None]] | None = None
    on_step_complete: Callable[[dict[str, Any]], Awaitable[None]] | None = None
    on_browser_session_event: Callable[[dict[str, Any]], Awaitable[None]] | None = None
    on_approval_required: Callable[[dict[str, Any]], Awaitable[None]] | None = None
    on_ui_command: Callable[[dict[str, Any]], Awaitable[None]] | None = None


@dataclass(slots=True)
class TurnResult:
    """Final response & metadata produced for Chat, Voice, or Telegram."""

    reply: str
    assistant_message_id: str | None
    specialist: str
    action_chips: list[dict[str, str]] = field(default_factory=list)
    mutated_domains: list[str] = field(default_factory=list)
    created_proposals: list[dict[str, Any]] = field(default_factory=list)
    executed_tools: list[dict[str, Any]] = field(default_factory=list)
    execution_trace: dict[str, Any] = field(default_factory=dict)
    ui_commands: list[dict[str, Any]] = field(default_factory=list)


_OPS_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "create_task",
            "description": "Create a new task in JARVIS Life OS.",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "priority": {"type": "string", "enum": ["low", "medium", "high"]},
                    "projectTag": {"type": "string"},
                },
                "required": ["title"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "complete_task",
            "description": "Mark an open task as completed by title match.",
            "parameters": {
                "type": "object",
                "properties": {"titleQuery": {"type": "string"}},
                "required": ["titleQuery"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "sync_google_tasks",
            "description": "Trigger two-way sync between local Life OS tasks and Google Tasks.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "log_habit",
            "description": "Mark or unmark a daily habit check-in for today IST.",
            "parameters": {
                "type": "object",
                "properties": {
                    "habitName": {"type": "string"},
                    "completed": {"type": "boolean"},
                },
                "required": ["habitName"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_finance_entry",
            "description": "Queue a JarvisProposal for logging an expense, income, or loan payment.",
            "parameters": {
                "type": "object",
                "properties": {
                    "entryType": {"type": "string", "enum": ["expense", "income", "loan_payment"]},
                    "amountRupees": {"type": "number"},
                    "category": {"type": "string"},
                    "description": {"type": "string"},
                },
                "required": ["entryType", "amountRupees", "category", "description"],
            },
        },
    },
]

_OBSIDIAN_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "capture_thought",
            "description": "Save a structured thought, idea, or project note into Obsidian /vault.",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "content": {"type": "string"},
                    "folder": {
                        "type": "string",
                        "enum": [
                            "00-Inbox/Thoughts",
                            "01-Ideas",
                            "03-Study",
                            "04-Decisions",
                            "06-Projects",
                        ],
                    },
                    "tags": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["title", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "append_daily_journal",
            "description": "Append a timestamped reflection to today's Obsidian daily journal.",
            "parameters": {
                "type": "object",
                "properties": {
                    "entry": {"type": "string"},
                    "section": {"type": "string"},
                },
                "required": ["entry"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "save_research_report",
            "description": "Save structured research findings and sources into 02-Research/<slug>.md.",
            "parameters": {
                "type": "object",
                "properties": {
                    "topic": {"type": "string"},
                    "summary": {"type": "string"},
                    "keyFindings": {"type": "array", "items": {"type": "string"}},
                    "sources": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["topic", "summary", "keyFindings"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_obsidian_vault",
            "description": "Search Obsidian notes semantically and lexically with file citations.",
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
]

_BROWSER_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "open_external_url",
            "description": "Open a URL in the user's own browser/app (best for Spotify/DRM/audio).",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": {"type": "string"},
                    "label": {"type": "string"},
                    "reason": {"type": "string"},
                },
                "required": ["url", "label"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "start_live_browser_session",
            "description": "Start a live Docker/Cloud Chromium session visible inside /admin/chat.",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": {"type": "string"},
                    "objective": {"type": "string"},
                    "sessionKind": {
                        "type": "string",
                        "enum": ["general", "research", "job_apply"],
                    },
                },
                "required": ["url", "objective"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "browser_act",
            "description": "Execute a bounded Playwright step on an active live browser session.",
            "parameters": {
                "type": "object",
                "properties": {
                    "sessionId": {"type": "string"},
                    "action": {
                        "type": "string",
                        "enum": [
                            "navigate",
                            "back",
                            "snapshot",
                            "click",
                            "fill",
                            "press",
                            "scroll",
                            "wait",
                            "extract_text",
                        ],
                    },
                    "targetDescription": {
                        "type": "string",
                        "description": "Element ref like e12 from the latest snapshot, or a label.",
                    },
                    "value": {"type": "string", "description": "URL for navigate, text for fill."},
                    "submit": {"type": "boolean", "description": "Press Enter after fill."},
                },
                "required": ["sessionId", "action"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "request_browser_approval",
            "description": "Pause browser automation for user approval before submit/login/payment.",
            "parameters": {
                "type": "object",
                "properties": {
                    "sessionId": {"type": "string"},
                    "actionSummary": {"type": "string"},
                },
                "required": ["sessionId", "actionSummary"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "browser_start_session",
            "description": "Launch a live Indian-IP browser session (job_apply, web_research, or web_action) with inline Chat viewport.",
            "parameters": {
                "type": "object",
                "properties": {
                    "url": {"type": "string"},
                    "mode": {"type": "string", "enum": ["job_apply", "web_research", "web_action"]},
                    "goalPrompt": {"type": "string"},
                },
                "required": ["url"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "browser_control_session",
            "description": "Pause, resume, take over, save findings to Obsidian, or stop an active browser session.",
            "parameters": {
                "type": "object",
                "properties": {
                    "sessionId": {"type": "string"},
                    "action": {
                        "type": "string",
                        "enum": ["pause", "resume", "takeover", "save_to_obsidian", "kill"],
                    },
                },
                "required": ["sessionId", "action"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "candidate_get_apply_profile",
            "description": "Fetch Divyesh's CandidateApplyProfile, CTC/Notice answers, completeness score, and missing screening questions.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "candidate_save_qa_answer",
            "description": "Save an answered job screening/apply-profile question into CandidateApplyProfile.",
            "parameters": {
                "type": "object",
                "properties": {
                    "fieldKey": {"type": "string"},
                    "answer": {"type": "string"},
                },
                "required": ["fieldKey", "answer"],
            },
        },
    },
]


def _detect_google_namespaces(user_input: str) -> list[str]:
    """Select only the relevant Google Workspace MCP namespaces for the current turn."""
    lower = (user_input or "").lower()
    selected: list[str] = []
    if any(kw in lower for kw in ("gmail", "email", "mail", "inbox", "draft", "unread", "thread")):
        selected.append("google_gmail")
    if any(
        kw in lower
        for kw in (
            "calendar",
            "meeting",
            "free time",
            "free slot",
            "reschedule",
            "appointment",
            "event",
        )
    ):
        selected.append("google_calendar")
    if any(kw in lower for kw in ("google drive", "drive", "shared file", "copy file")):
        selected.append("google_drive")
    if any(kw in lower for kw in ("google doc", "gdoc", "docs", "cover letter", "document")):
        selected.append("google_docs")
    if any(kw in lower for kw in ("google sheet", "sheet", "spreadsheet", "tracker")):
        selected.append("google_sheets")
    if any(kw in lower for kw in ("google slide", "slides", "presentation", "deck")):
        selected.append("google_slides")
    if any(kw in lower for kw in ("contact", "contacts", "recruiter email", "email address")) or (
        "google_gmail" in selected and any(kw in lower for kw in ("draft", "reply", "recruiter"))
    ):
        selected.append("google_contacts")
    return selected[:3]


def _browser_step_title(act: str, target: str, value: str, res: dict[str, Any]) -> str:
    """Human-readable glass-box title for one browser action."""
    if act == "navigate":
        return f"Navigating to {value or target}"
    if act == "snapshot":
        return f"Scanning {len(res.get('interactiveElements') or [])} interactive elements"
    if act == "back":
        return "Going back"
    suffix = " -> loaded new page" if res.get("urlChanged") else ""
    return f"{act.title()} {target or 'page'}{suffix}"


def _active_session_prompt(active: dict[str, Any] | None) -> str:
    if not active:
        return ""
    return (
        "\n\n[ACTIVE BROWSER SESSION]\n"
        f"sessionId={active.get('id')} status={active.get('status')} "
        f"url={active.get('currentUrl')}\n"
        "Reuse this session: call browser_act with this sessionId. Never start a second "
        "browser. Protocol: Observe (browser_act snapshot) -> Plan -> Act using exact refs "
        "(targetDescription='e12') -> Verify urlChanged/currentUrl/interactiveElements. "
        "Dismiss cookie banners by clicking the dismiss ref, then retry. Use fill with "
        "submit=true for searches. Never claim success unless the tool returned ok:true and "
        "the verified URL/title/DOM confirms it. Call request_browser_approval before any "
        "login, checkout, form submit or account change."
    )


def _detect_browser_intent(user_input: str) -> bool:
    lower = (user_input or "").lower()
    return any(
        kw in lower
        for kw in (
            "http://",
            "https://",
            "browser",
            "website",
            "portal",
            "apply",
            "naukri",
            "instahyre",
            "hirist",
            "ctc",
            "notice period",
            "apply profile",
            "prepare this form",
        )
    )


def _classify_specialist(user_input: str, voice_mode: bool) -> str:
    lower = user_input.lower()
    google_ns = _detect_google_namespaces(user_input)
    has_browser = _detect_browser_intent(user_input)
    if (
        voice_mode
        and not google_ns
        and not has_browser
        and not any(
            kw in lower
            for kw in (
                "task",
                "habit",
                "goal",
                "expense",
                "loan",
                "log",
                "add",
                "create",
                "complete",
            )
        )
    ):
        return "voice"
    if (
        any(
            kw in lower
            for kw in ("expense", "spent", "loan", "emi", "budget", "income", "rupee", "₹")
        )
        and not google_ns
    ):
        return "finance"
    if "google_gmail" in google_ns or "google_calendar" in google_ns:
        return "ops"
    if any(kw in lower for kw in ("task", "todo", "habit", "gym", "remind", "mark", "complete")):
        return "ops"
    if has_browser or google_ns:
        return "research"
    if any(kw in lower for kw in ("search", "research", "find", "compare", "web")):
        return "research"
    if any(kw in lower for kw in ("note", "idea", "obsidian", "journal", "memory", "brain")):
        return "brain"
    return "strategy"


async def _execute_tool(
    db: AsyncSession,
    redis_client: Redis | None,
    name: str,
    args: dict[str, Any],
    channel: str,
) -> tuple[dict[str, Any], list[str], list[dict[str, Any]]]:
    mutated: list[str] = []
    proposals: list[dict[str, Any]] = []

    if name == "create_task":
        title = str(args.get("title") or "").strip()
        if not title:
            return {"ok": False, "error": "Task title missing"}, mutated, proposals
        task = JarvisTask(
            title=title,
            status="todo",
            priority=str(args.get("priority") or "medium"),
            projectTag=str(args.get("projectTag") or "personal"),
            syncStatus="pending_push",
        )
        db.add(task)
        await db.commit()
        await db.refresh(task)
        await invalidate_state_snapshot(redis_client)
        await enqueue_google_task_push(task.id)
        mutated.append("tasks")
        return {"ok": True, "isWrite": True, "title": task.title}, mutated, proposals

    if name == "complete_task":
        query = str(args.get("titleQuery") or "").strip().lower()
        open_tasks = (
            (await db.execute(select(JarvisTask).where(JarvisTask.status != "completed")))
            .scalars()
            .all()
        )
        match = next((t for t in open_tasks if query and query in t.title.lower()), None)
        if match is None:
            return (
                {"ok": False, "isWrite": False, "error": "No matching open task found"},
                mutated,
                proposals,
            )
        match.status = "completed"
        match.syncStatus = "pending_push"
        await db.commit()
        await invalidate_state_snapshot(redis_client)
        await enqueue_google_task_push(match.id)
        mutated.append("tasks")
        return {"ok": True, "isWrite": True, "completedTitle": match.title}, mutated, proposals

    if name == "sync_google_tasks":
        sync_res = await sync_google_tasks_two_way(db, redis_client)
        if sync_res.get("ok"):
            mutated.append("tasks")
        return {"isWrite": False, **sync_res}, mutated, proposals

    if name == "log_habit":
        habit_name = str(args.get("habitName") or "").strip()
        completed = bool(args.get("completed", True))
        today_ist = get_ist_today_date()
        existing = (
            await db.execute(
                select(HabitLog).where(
                    HabitLog.habitName == habit_name, HabitLog.logDate == today_ist
                )
            )
        ).scalar_one_or_none()
        if existing is None:
            db.add(HabitLog(habitName=habit_name, logDate=today_ist, completed=completed))
        else:
            existing.completed = completed
        await db.commit()
        await invalidate_state_snapshot(redis_client)
        mutated.append("habits")
        return (
            {"ok": True, "isWrite": True, "habitName": habit_name, "completed": completed},
            mutated,
            proposals,
        )

    if name == "propose_finance_entry":
        payload = {
            "entryType": args.get("entryType", "expense"),
            "amountRupees": float(args.get("amountRupees") or 0),
            "category": str(args.get("category") or "general"),
            "description": str(args.get("description") or "Finance entry"),
        }
        digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()[
            :24
        ]
        summary = (
            f"Log {payload['entryType']} {format_inr(payload['amountRupees'])} "
            f"({payload['category']}): {payload['description']}"
        )
        prop = JarvisProposal(
            source=channel,
            kind="finance_entry",
            summary=summary,
            payload=payload,
            payloadHash=digest,
            status="pending",
            expiresAt=datetime.now(UTC) + timedelta(hours=24),
        )
        db.add(prop)
        await db.commit()
        await db.refresh(prop)
        await invalidate_state_snapshot(redis_client)
        mutated.append("proposals")
        proposals.append(
            {
                "id": prop.id,
                "source": prop.source,
                "kind": prop.kind,
                "summary": prop.summary,
                "payload": prop.payload,
                "status": prop.status,
                "expiresAt": prop.expiresAt.isoformat() if prop.expiresAt else None,
            }
        )
        return {"ok": True, "isWrite": True, "proposalSummary": summary}, mutated, proposals

    vault_root = get_settings().obsidian_vault_path
    if name == "capture_thought":
        res = vault_service.capture_thought(
            vault_root,
            title=str(args.get("title") or "Captured Thought"),
            content=str(args.get("content") or ""),
            folder=str(args.get("folder") or "00-Inbox/Thoughts"),
            tags=list(args.get("tags") or []),
        )
        await sync_note_file(db, redis_client, vault_root, res["relative_path"])
        mutated.append("brain")
        return {"ok": True, "isWrite": True, **res}, mutated, proposals

    if name == "append_daily_journal":
        res = vault_service.append_daily_journal(
            vault_root,
            entry=str(args.get("entry") or ""),
            section=str(args.get("section") or "Reflections"),
        )
        await sync_note_file(db, redis_client, vault_root, res["relative_path"])
        mutated.append("brain")
        return {"ok": True, "isWrite": True, **res}, mutated, proposals

    if name == "save_research_report":
        res = vault_service.save_research_report(
            vault_root,
            topic=str(args.get("topic") or "Research"),
            summary=str(args.get("summary") or ""),
            key_findings=list(args.get("keyFindings") or []),
            sources=list(args.get("sources") or []),
        )
        await sync_note_file(db, redis_client, vault_root, res["relative_path"])
        mutated.append("brain")
        return {"ok": True, "isWrite": True, **res}, mutated, proposals

    if name == "search_obsidian_vault":
        hits = await vault_service.search_obsidian_vault(
            db, str(args.get("query") or ""), folder=args.get("folder")
        )
        return {"ok": True, "isWrite": False, "hits": hits}, mutated, proposals

    if name == "open_external_url":
        raw_url = str(args.get("url") or "").strip()
        label = str(args.get("label") or "Open in My Browser").strip()[:40]
        try:
            safe_url = await validate_safe_target_url_async(raw_url)
        except ValueError as exc:
            return {"ok": False, "isWrite": False, "error": str(exc)}, mutated, proposals
        chip = {
            "id": f"browser_open_external:{hashlib.sha256(safe_url.encode('utf-8')).hexdigest()[:10]}",
            "kind": "browser_open_external",
            "label": f"↗ {label}",
            "url": safe_url,
            "siteLabel": label,
        }
        return (
            {
                "ok": True,
                "isWrite": False,
                "url": safe_url,
                "actionChips": [chip],
                "browserEvents": [
                    {
                        "sessionId": f"ext_{new_id()[:8]}",
                        "status": "external_ready",
                        "url": safe_url,
                        "stepTitle": f"Prepared external launch for {label}",
                        "targetMode": "external",
                    }
                ],
            },
            mutated,
            proposals,
        )

    if name in ("start_live_browser_session", "browser_start_session"):
        url = str(args.get("url") or "").strip()
        session_kind = str(args.get("sessionKind") or "").strip() or None
        mode = str(
            args.get("mode") or ("job_apply" if session_kind == "job_apply" else "web_action")
        ).strip()
        goal = str(args.get("goalPrompt") or args.get("objective") or "")
        try:
            await preflight_browser_launch(db, redis_client, url=url)
            started = await create_browser_session(
                db,
                redis_client,
                url=url,
                mode=mode,
                session_kind=session_kind,
                goal_prompt=goal,
            )
            mutated.append("browser")
            sess = started.get("session", {})
            provider_used = str(sess.get("providerUsed") or "local_indian_ip")
            target_mode = "docker" if provider_used == "local_indian_ip" else "cloud"
            return (
                {
                    "ok": True,
                    "isWrite": True,
                    **started,
                    "browserEvents": [
                        {
                            "sessionId": sess.get("id"),
                            "status": sess.get("status", "queued"),
                            "url": sess.get("targetUrl") or url,
                            "stepTitle": f"Opened live browser session on {sess.get('site', 'web')}",
                            "targetMode": target_mode,
                            "session": sess,
                        }
                    ],
                },
                mutated,
                proposals,
            )
        except BrowserPreflightError as exc:
            return (
                {
                    "ok": False,
                    "isWrite": False,
                    "error": exc.explanation,
                    "errorDiagnostic": exc.to_diagnostic(),
                },
                mutated,
                proposals,
            )
        except (ValueError, BrowserRouterError) as exc:
            return {"ok": False, "isWrite": False, "error": str(exc)}, mutated, proposals

    if name == "browser_act":
        sid = str(args.get("sessionId") or "").strip()
        act = str(args.get("action") or "extract_text").strip()
        target_desc = str(args.get("targetDescription") or "").strip()
        val = str(args.get("value") or "")
        act_res = await send_browser_act_command(
            db,
            redis_client,
            sid,
            action=act,
            target_description=target_desc,
            value=val,
            submit=bool(args.get("submit")),
        )
        return (
            {
                "isWrite": act in ("click", "fill", "press", "navigate"),
                **act_res,
                "browserEvents": [
                    {
                        "sessionId": sid,
                        "status": "running"
                        if act_res.get("ok")
                        else str(act_res.get("status") or "error"),
                        "url": str(act_res.get("currentUrl") or act_res.get("url") or ""),
                        "stepTitle": _browser_step_title(act, target_desc, val, act_res),
                        "targetMode": "docker",
                    }
                ],
            },
            mutated,
            proposals,
        )

    if name == "request_browser_approval":
        sid = str(args.get("sessionId") or "").strip()
        summary = str(args.get("actionSummary") or "Confirm browser action").strip()
        row = (
            await db.execute(select(BrowserSession).where(BrowserSession.id == sid))
        ).scalar_one_or_none()
        if row is None:
            return (
                {"ok": False, "isWrite": False, "error": "BrowserSession not found."},
                mutated,
                proposals,
            )
        prop = await ensure_submit_proposal(db, redis_client, row, action_description=summary)
        mutated.extend(["browser", "proposals"])
        proposals.append(
            {
                "id": prop.id,
                "source": prop.source,
                "kind": prop.kind,
                "summary": prop.summary,
                "payload": prop.payload,
                "status": prop.status,
                "expiresAt": prop.expiresAt.isoformat() if prop.expiresAt else None,
            }
        )
        return (
            {
                "ok": True,
                "isWrite": True,
                "proposalId": prop.id,
                "browserEvents": [
                    {
                        "sessionId": sid,
                        "status": "review",
                        "url": row.targetUrl or row.sourceUrl or "",
                        "stepTitle": f"Waiting for approval: {summary[:80]}",
                        "targetMode": "docker",
                    }
                ],
                "approvalEvents": [
                    {
                        "approvalId": prop.id,
                        "kind": prop.kind,
                        "title": "Browser Action Approval",
                        "description": prop.summary,
                        "payloadPreview": prop.payload,
                        "actions": [
                            {"id": "approve", "label": "Approve", "style": "primary"},
                            {"id": "reject", "label": "Reject", "style": "outline"},
                        ],
                    }
                ],
            },
            mutated,
            proposals,
        )

    if name == "browser_control_session":
        sid = str(args.get("sessionId") or "").strip()
        act = str(args.get("action") or "").strip()
        try:
            ctrl_res = await send_session_command(db, redis_client, sid, act)
            mutated.append("browser")
            return {"isWrite": True, **ctrl_res}, mutated, proposals
        except ValueError as exc:
            return {"ok": False, "isWrite": False, "error": str(exc)}, mutated, proposals

    if name == "candidate_get_apply_profile":
        prof = await get_or_create_candidate_profile(db)
        return (
            {"ok": True, "isWrite": False, "profile": serialize_candidate_profile(prof)},
            mutated,
            proposals,
        )

    if name == "candidate_save_qa_answer":
        fkey = str(args.get("fieldKey") or "").strip()
        ans = str(args.get("answer") or "").strip()
        saved_qa = await apply_interview_answers(db, {fkey: ans}, redis_client)
        mutated.append("profile")
        return {"ok": True, "isWrite": True, **saved_qa}, mutated, proposals

    google_resolved = resolve_google_mcp_tool(name)
    if google_resolved is not None:
        ns, raw_tool = google_resolved
        try:
            g_res = await call_google_mcp_tool(
                db, redis_client, ns, raw_tool, args, channel=channel
            )
            if g_res.get("proposal"):
                proposals.append(g_res["proposal"])
                mutated.append("proposals")
            elif g_res.get("ok") and g_res.get("isWrite"):
                mutated.append("google_workspace")
            return g_res, mutated, proposals
        except GoogleAuthError as exc:
            return {"ok": False, "isWrite": False, "error": str(exc)}, mutated, proposals

    return {"ok": False, "isWrite": False, "error": f"Unknown tool {name}"}, mutated, proposals


async def run_jarvis_turn(
    db: AsyncSession,
    redis_client: Redis | None,
    user_input: str,
    *,
    channel: str = "web",
    voice_mode: bool = False,
    hooks: TurnExecutionHooks | None = None,
) -> TurnResult:
    """Execute a complete JARVIS LangGraph turn and persist conversation messages."""
    clean_input = redact_secrets(user_input).strip()
    if not clean_input:
        return TurnResult(
            reply="Please share what you need help with.",
            assistant_message_id=None,
            specialist="ops",
        )

    settings = await get_jarvis_settings(db)
    salutation = (
        settings.preferredAddress if settings and settings.preferredAddress else None
    ) or "Divyesh"
    assistant_name = resolve_assistant_name(settings)
    identity_directive = format_assistant_identity_directive(assistant_name)

    rules = (
        (await db.execute(select(PersonaRule).where(PersonaRule.isActive.is_(True))))
        .scalars()
        .all()
    )
    rules_block = (
        "[LEARNED OPERATING RULES]\n" + "\n".join(f"- {r.ruleText}" for r in rules[:12])
        if rules
        else "[LEARNED OPERATING RULES]\n- Be concise, accurate, and grounded."
    )

    snapshot = await get_authoritative_state_snapshot(db, redis_client)
    browser_launch_default = (
        getattr(settings, "browserLaunchDefault", None) if settings else None
    ) or "ask"
    active_browser_box: dict[str, Any] = {"session": None}
    turn_t0 = time.perf_counter()
    trace_steps: list[dict[str, Any]] = []
    trace_model_info: dict[str, Any] = {}

    async def _step_start(phase: str, title: str, detail: str | None = None) -> str:
        step_id = f"step_{len(trace_steps) + 1}"
        entry: dict[str, Any] = {
            "stepId": step_id,
            "phase": phase,
            "title": title,
            "status": "running",
            "thinkingChunks": [],
        }
        if detail:
            entry["detail"] = detail
        trace_steps.append(entry)
        if hooks and hooks.on_step_start:
            payload = {"stepId": step_id, "phase": phase, "title": title}
            if detail:
                payload["detail"] = detail
            await hooks.on_step_start(payload)
        return step_id

    async def _thinking_delta(step_id: str, summary_chunk: str) -> None:
        clean_chunk = redact_secrets(summary_chunk).strip()
        if not clean_chunk:
            return
        for entry in trace_steps:
            if entry["stepId"] == step_id:
                entry["thinkingChunks"].append(clean_chunk)
                break
        if hooks and hooks.on_thinking_delta:
            await hooks.on_thinking_delta({"stepId": step_id, "summaryChunk": clean_chunk})

    async def _step_complete(
        step_id: str,
        status: str,
        start_perf: float,
        summary: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        latency_ms = max(1, int((time.perf_counter() - start_perf) * 1000))
        for entry in trace_steps:
            if entry["stepId"] == step_id:
                entry["status"] = status
                entry["latencyMs"] = latency_ms
                if summary:
                    entry["summary"] = summary
                if metadata:
                    entry["metadata"] = metadata
                break
        if hooks and hooks.on_step_complete:
            payload: dict[str, Any] = {
                "stepId": step_id,
                "status": status,
                "latencyMs": latency_ms,
            }
            if summary:
                payload["summary"] = summary
            if metadata:
                payload["metadata"] = metadata
            await hooks.on_step_complete(payload)

    async def pre_router_node(state: GraphTurnState) -> GraphTurnState:
        text = state["user_input"]
        snap = state["snapshot"]
        t_intent = time.perf_counter()
        intent_step = await _step_start("thinking", f"Understood intent: {text[:72]}")

        if _GREETING_RE.match(text):
            await _step_complete(intent_step, "ok", t_intent, "Matched fast greeting path")
            tasks_open = snap.get("tasks", {}).get("openCount", 0)
            habits = snap.get("habits", {})
            reply = (
                f"Hey {salutation}. You have {tasks_open} open tasks and "
                f"{habits.get('completedToday', 0)}/{habits.get('total', 0)} habits logged today."
            )
            return {"route_mode": "deterministic", "specialist": "voice", "reply": reply}

        if _APPROVE_RE.match(text):
            pending_rows = (
                (
                    await db.execute(
                        select(JarvisProposal)
                        .where(JarvisProposal.status == "pending")
                        .order_by(JarvisProposal.createdAt.desc())
                        .limit(3)
                    )
                )
                .scalars()
                .all()
            )
            if len(pending_rows) > 1:
                titles = "; ".join(p.summary[:60] for p in pending_rows)
                await _step_complete(
                    intent_step,
                    "warning",
                    t_intent,
                    f"{len(pending_rows)} pending proposals require explicit choice",
                )
                return {
                    "route_mode": "deterministic",
                    "specialist": "ops",
                    "reply": (
                        f"You have {len(pending_rows)} pending approvals ({titles}). "
                        "Tap Approve on the specific card you want to execute."
                    ),
                }
            if len(pending_rows) == 1:
                from app.services.approval_engine import decide_approval

                pending = pending_rows[0]
                res = await decide_approval(
                    db,
                    redis_client,
                    pending.id,
                    "approve",
                    channel=state.get("channel", "web"),
                )
                await _step_complete(intent_step, "ok", t_intent, f"Approved {pending.kind}")
                return {
                    "route_mode": "deterministic",
                    "specialist": "ops",
                    "reply": f"Approved: {pending.summary}",
                    "mutated_domains": list(res.get("mutatedDomains") or ["proposals"]),
                }

        from app.core.utils import get_current_tenant_id
        from app.router.tier1_fast_read import try_tier1_fast_read

        tier1_enabled = bool(getattr(settings, "tier1FastReadsEnabled", True))
        tier1 = await try_tier1_fast_read(
            tenant_id=get_current_tenant_id(),
            user_text=text,
            redis_client=redis_client,
            snapshot=snap,
            tier1_enabled=tier1_enabled,
        )
        if tier1:
            await _step_complete(intent_step, "ok", t_intent, "Tier-1 fast read (0 LLM)")
            return tier1.as_graph_state()

        capture_match = _QUICK_CAPTURE_RE.match(text)
        if capture_match:
            kind_kw, body_text = capture_match.group(1).lower(), capture_match.group(2).strip()
            folder = "01-Ideas" if kind_kw == "idea" else "00-Inbox/Thoughts"
            title = body_text.splitlines()[0][:60]
            vault_root = get_settings().obsidian_vault_path
            saved = vault_service.capture_thought(
                vault_root,
                title=title,
                content=body_text,
                folder=folder,
                tags=[kind_kw],
            )
            await sync_note_file(db, redis_client, vault_root, saved["relative_path"])
            links_msg = (
                f" Linked: {', '.join(f'[[{link}]]' for link in saved['wikilinks'])}."
                if saved["wikilinks"]
                else ""
            )
            return {
                "route_mode": "deterministic",
                "specialist": "brain",
                "reply": f"Captured into Obsidian `{saved['relative_path']}`.{links_msg}",
                "mutated_domains": ["brain"],
            }

        if _STATE_QUERY_RE.search(text):
            await _step_complete(intent_step, "ok", t_intent, "Matched live state query")
            block = render_authoritative_state_block(snap)
            chips = [
                *build_task_action_chips(snap.get("tasks", {}).get("open") or []),
                *build_habit_action_chips(snap.get("habits", {}).get("items") or []),
            ]
            return {
                "route_mode": "deterministic",
                "specialist": "ops",
                "reply": block,
                "action_chips": chips,
            }

        from app.browser.intent_router import is_browser_follow_up

        active_browser_box["session"] = await get_active_browser_session(
            db, get_current_tenant_id(), redis_client
        )
        active_sess = active_browser_box["session"]
        if active_sess and is_browser_follow_up(text):
            if active_sess.get("status") in ("paused", "takeover"):
                await _step_complete(intent_step, "ok", t_intent, "Browser session paused")
                return {
                    "route_mode": "deterministic",
                    "specialist": "browser",
                    "reply": (
                        "Your browser session is currently paused / in Take Over mode. "
                        "Click Resume AI in the Browser Dock to let me continue controlling it."
                    ),
                }
            await _step_complete(
                intent_step, "ok", t_intent, "Follow-up routed to the open browser session"
            )
            return {"route_mode": "llm", "specialist": "research"}

        browser_decision = classify_browser_intent(
            text, browser_launch_default=browser_launch_default
        )
        if (
            browser_decision.action in ("ask_disambiguation", "open_external")
            and browser_decision.target_url
        ):
            await _thinking_delta(
                intent_step,
                f"Detected {browser_decision.site_label} browser request ({browser_decision.action}).",
            )
            await _step_complete(intent_step, "ok", t_intent, browser_decision.reason)
            t_pref = time.perf_counter()
            pref_step = await _step_start(
                "routing",
                f"Checked browser preferences: {browser_launch_default.title()} Mode active",
            )
            url_hash = hashlib.sha256(browser_decision.target_url.encode("utf-8")).hexdigest()[:10]
            ext_chip = {
                "id": f"browser_open_external:{url_hash}",
                "kind": "browser_open_external",
                "label": f"↗ Open in My Browser / {browser_decision.site_label}",
                "url": browser_decision.target_url,
                "siteLabel": browser_decision.site_label,
            }
            if browser_decision.action == "ask_disambiguation":
                docker_chip = {
                    "id": f"browser_start_docker:{url_hash}",
                    "kind": "browser_start_docker",
                    "label": "🖥 Open in Docker Browser (Live View)",
                    "url": browser_decision.target_url,
                    "objective": browser_decision.objective,
                    "mode": "web_action",
                }
                await _step_complete(
                    pref_step,
                    "ok",
                    t_pref,
                    f"Prepared launch options (Native App/Tab vs. Docker Browser) for {browser_decision.site_label}",
                )
                return {
                    "route_mode": "deterministic",
                    "specialist": "browser",
                    "reply": (
                        f"Where should I open **{browser_decision.site_label}**?\n\n"
                        f"{browser_decision.reason}"
                    ),
                    "action_chips": [ext_chip, docker_chip],
                }
            if hooks and hooks.on_browser_session_event:
                await hooks.on_browser_session_event(
                    {
                        "sessionId": f"ext_{url_hash}",
                        "status": "external_ready",
                        "url": browser_decision.target_url,
                        "stepTitle": f"Open {browser_decision.site_label} in your browser",
                        "targetMode": "external",
                    }
                )
            await _step_complete(
                pref_step,
                "ok",
                t_pref,
                f"Ready to launch {browser_decision.site_label} externally",
            )
            return {
                "route_mode": "deterministic",
                "specialist": "browser",
                "reply": (
                    f"Ready to open **{browser_decision.site_label}** in your browser: "
                    f"[{browser_decision.target_url}]({browser_decision.target_url})"
                ),
                "action_chips": [ext_chip],
                "ui_commands": [
                    {
                        "commandId": f"uic_ext_{url_hash}",
                        "action": "open_external_url",
                        "url": browser_decision.target_url,
                        "label": f"Open {browser_decision.site_label}",
                    }
                ]
                if browser_decision.target_url.startswith("https://")
                else [],
            }

        spec = _classify_specialist(text, state.get("voice_mode", False))
        await _thinking_delta(intent_step, f"Routing to {spec.title()}Agent.")
        await _step_complete(intent_step, "ok", t_intent, f"Selected {spec} specialist")
        return {"route_mode": "llm", "specialist": spec}

    async def specialist_node(state: GraphTurnState) -> GraphTurnState:
        spec = state.get("specialist") or "strategy"
        t_route = time.perf_counter()
        route_step = await _step_start("routing", f"Activating {spec.title()}Agent")
        if hooks and hooks.on_plan_created:
            await hooks.on_plan_created({"agents": [spec], "mode": "auto"})
        if hooks and hooks.on_agent_start:
            await hooks.on_agent_start({"agent": spec})
        await _step_complete(route_step, "ok", t_route, f"{spec.title()}Agent ready")

        rag_chunks = []
        if spec != "voice":
            t_rag = time.perf_counter()
            rag_step = await _step_start("memory", "Searching memory & Obsidian vault")
            rag_chunks = await hybrid_retrieve(db, state["user_input"], top_k=4, public_only=False)
            if hooks and hooks.on_rag_retrieved:
                await hooks.on_rag_retrieved({"count": len(rag_chunks)})
            await _step_complete(
                rag_step,
                "ok",
                t_rag,
                f"Retrieved {len(rag_chunks)} relevant memory chunks",
            )

        rag_text = "\n".join(f"- [{c.source_type}] {c.content[:400]}" for c in rag_chunks)
        dossier_block = ""
        router_block = ""
        if spec in ("strategy", "brain", "research"):
            try:
                from app.core.utils import get_current_tenant_id
                from app.obsidian.router_index import load_router_context

                router_md = await load_router_context(
                    db,
                    tenant_id=get_current_tenant_id(),
                    redis_client=redis_client,
                )
                if router_md:
                    router_block = f"\n[VAULT ROUTER INDEX]\n{router_md[:800]}"
            except (OSError, ValueError, RuntimeError):
                router_block = ""

        if spec in ("strategy", "brain"):
            hot_dossier = await get_hot_dossier(redis_client)
            if hot_dossier:
                dossier_block = f"\n[COMPILED MASTER DOSSIER]\n{hot_dossier[:2500]}"

        persona = (
            await db.execute(select(PersonaConfig).where(PersonaConfig.isActive.is_(True)).limit(1))
        ).scalar_one_or_none()
        raw_persona_prompt = (
            persona.systemPrompt
            if persona
            else "You are {{ASSISTANT_NAME}}, Divyesh's sovereign AI OS."
        )
        persona_prompt = interpolate_assistant_name(raw_persona_prompt, assistant_name)

        system_prompt = interpolate_assistant_name(
            f"{rules_block}\n\n"
            f"Address the user as: {salutation}\n\n"
            f"[ASSISTANT IDENTITY]\n{identity_directive}\n\n"
            f"{persona_prompt}\n\n"
            f"{render_authoritative_state_block(state['snapshot'])}\n"
            + dossier_block
            + router_block
            + (f"\n[MEMORY CONTEXT]\n{rag_text}" if rag_text else "")
            + (
                "\n\nRespond in under 50 spoken words with zero markdown."
                if state.get("voice_mode")
                else ""
            ),
            assistant_name,
        )

        messages: list[dict[str, Any]] = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": state["user_input"]},
        ]

        active_session = active_browser_box.get("session")
        has_browser_intent = bool(active_session) or _detect_browser_intent(state["user_input"])
        if active_session:
            messages[0]["content"] += _active_session_prompt(active_session)
        require_write = spec in ("ops", "finance")
        google_namespaces = _detect_google_namespaces(state["user_input"])
        google_catalog = (
            await get_google_tool_catalog(db, redis_client, google_namespaces)
            if google_namespaces
            else {}
        )
        tool_catalog: dict[str, list[dict[str, Any]]] = {
            "tasks": _OPS_TOOLS[:3],
            "habits": _OPS_TOOLS[3:4],
            "finance": _OPS_TOOLS[4:5],
            "obsidian": _OBSIDIAN_TOOLS,
            "browser": _BROWSER_TOOLS,
            **google_catalog,
        }
        if spec == "finance":
            selected_ns = ["finance"]
        elif spec == "ops":
            selected_ns = ["tasks", "habits", "finance", *google_namespaces]
        elif spec == "brain":
            selected_ns = ["obsidian"]
        elif spec == "research":
            selected_ns = []
            if has_browser_intent:
                selected_ns.extend(["browser", "obsidian"])
            selected_ns.extend(google_namespaces)
            if not selected_ns:
                selected_ns = ["obsidian"]
        else:
            selected_ns = ["browser"] if has_browser_intent else []

        tools = slice_tools_by_namespaces(tool_catalog, selected_ns) if selected_ns else None
        executed_tools: list[dict[str, Any]] = []
        mutated: list[str] = []
        created_props: list[dict[str, Any]] = []
        collected_chips: list[dict[str, str]] = []

        max_tool_rounds = 8 if has_browser_intent else 1
        t_llm = time.perf_counter()
        llm_step = await _step_start("thinking", f"Planning response with {spec.title()}Agent")
        completion = await run_routed_completion(
            db=db,
            redis_client=redis_client,
            profile=spec,
            messages=messages,
            tools=tools,
            require_write_safe=require_write,
            surface=state.get("channel", "web"),
        )
        trace_model_info["provider"] = completion.provider
        trace_model_info["model"] = completion.model
        await _step_complete(
            llm_step,
            "ok",
            t_llm,
            f"Completed planning via {completion.model}",
            {"provider": completion.provider, "model": completion.model},
        )

        round_idx = 0
        while completion.tool_calls and round_idx < max_tool_rounds:
            round_idx += 1
            messages.append(
                {
                    "role": "assistant",
                    "content": completion.text or "",
                    "tool_calls": completion.tool_calls,
                }
            )
            for tc in completion.tool_calls[:4]:
                fn = tc.get("function", {})
                t_name = str(fn.get("name") or "")
                try:
                    t_args = json.loads(fn.get("arguments") or "{}")
                except json.JSONDecodeError:
                    t_args = {}
                if hooks and hooks.on_tool_start:
                    await hooks.on_tool_start(t_name)
                t0 = time.perf_counter()
                phase_name = (
                    "browser"
                    if t_name.startswith(
                        ("browser_", "start_live_browser", "open_external", "request_browser")
                    )
                    else "tool"
                )
                t_step = await _step_start(phase_name, f"Running {t_name}")
                res_obj, m_domains, c_props = await _execute_tool(
                    db, redis_client, t_name, t_args, state.get("channel", "web")
                )
                elapsed = max(1, int((time.perf_counter() - t0) * 1000))
                ok = bool(res_obj.get("ok"))
                if hooks and hooks.on_tool_done:
                    await hooks.on_tool_done(t_name, elapsed, ok)
                if hooks and hooks.on_browser_session_event:
                    for b_ev in res_obj.get("browserEvents") or []:
                        if isinstance(b_ev, dict):
                            await hooks.on_browser_session_event(b_ev)
                if hooks and hooks.on_approval_required:
                    for a_ev in res_obj.get("approvalEvents") or []:
                        if isinstance(a_ev, dict):
                            await hooks.on_approval_required(a_ev)
                await _step_complete(
                    t_step,
                    "ok" if ok else "warning",
                    t0,
                    str(res_obj.get("error") or f"{t_name} completed"),
                )
                executed_tools.append({"name": t_name, **res_obj})
                mutated.extend(m_domains)
                created_props.extend(c_props)
                for chip in res_obj.get("actionChips") or []:
                    if isinstance(chip, dict):
                        collected_chips.append(chip)
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": tc.get("id", t_name),
                        "content": json.dumps(res_obj),
                    }
                )
            t_synth = time.perf_counter()
            synth_step = await _step_start("synthesis", "Synthesizing response")
            completion = await run_routed_completion(
                db=db,
                redis_client=redis_client,
                profile=spec,
                messages=messages,
                tools=tools if round_idx < max_tool_rounds else None,
                require_write_safe=require_write,
                surface=state.get("channel", "web"),
            )
            trace_model_info["provider"] = completion.provider
            trace_model_info["model"] = completion.model
            await _step_complete(
                synth_step, "ok", t_synth, f"Generated reply via {completion.model}"
            )

        guarded_reply, _ = verify_mutation_receipts(completion.text, executed_tools)
        final_reply = format_outbound_message(
            guarded_reply, voice_mode=bool(state.get("voice_mode"))
        )
        if hooks and hooks.on_agent_done:
            await hooks.on_agent_done({"agent": spec, "model": completion.model})

        return {
            "reply": final_reply,
            "action_chips": collected_chips,
            "executed_tools": executed_tools,
            "mutated_domains": list(dict.fromkeys(mutated)),
            "created_proposals": created_props,
        }

    def route_edge(state: GraphTurnState) -> str:
        return "end" if state.get("route_mode") == "deterministic" else "specialist"

    builder = StateGraph(GraphTurnState)
    builder.add_node("pre_router", pre_router_node)
    builder.add_node("specialist", specialist_node)
    builder.add_edge(START, "pre_router")
    builder.add_conditional_edges(
        "pre_router", route_edge, {"end": END, "specialist": "specialist"}
    )
    builder.add_edge("specialist", END)
    graph = builder.compile()

    final_state = await graph.ainvoke(
        {
            "user_input": clean_input,
            "channel": channel,
            "voice_mode": voice_mode,
            "salutation": salutation,
            "rules_block": rules_block,
            "snapshot": snapshot,
            "action_chips": [],
            "executed_tools": [],
            "mutated_domains": [],
            "created_proposals": [],
            "ui_commands": [],
        }
    )

    ui_commands = list(final_state.get("ui_commands") or [])
    if hooks and hooks.on_ui_command:
        for cmd in ui_commands:
            await hooks.on_ui_command(cmd)

    reply_text = format_outbound_message(str(final_state.get("reply") or ""), voice_mode=voice_mode)
    if hooks and hooks.on_token and reply_text:
        await hooks.on_token(reply_text)

    execution_trace: dict[str, Any] = {
        "steps": trace_steps,
        "totalLatencyMs": max(1, int((time.perf_counter() - turn_t0) * 1000)),
        "specialist": str(final_state.get("specialist") or "ops"),
        **trace_model_info,
    }

    is_voice = bool(voice_mode or channel == "voice")
    executed = list(final_state.get("executed_tools") or [])
    gmail_untrusted = turn_used_gmail_tools(executed)
    user_meta: dict[str, Any] = {"channel": channel, **({"viaVoice": True} if is_voice else {})}
    assistant_meta: dict[str, Any] = {
        "channel": channel,
        **({"viaVoice": True} if is_voice else {}),
        "specialist": final_state.get("specialist"),
        "actionChips": final_state.get("action_chips") or [],
        "executionTrace": execution_trace,
    }
    if gmail_untrusted:
        user_meta["untrustedSources"] = ["gmail"]
        assistant_meta["untrustedSources"] = ["gmail"]

    user_msg = JarvisMessage(
        role="user",
        content=clean_input,
        metadataJson=user_meta,
    )
    assistant_msg = JarvisMessage(
        role="assistant",
        content=reply_text,
        metadataJson=assistant_meta,
    )
    db.add(user_msg)
    db.add(assistant_msg)
    await db.commit()
    await db.refresh(assistant_msg)

    # Layer 1 behavioral adaptation + offloaded rolling summary refresh
    await detect_and_persist_rule(db, redis_client, clean_input, source_message_id=assistant_msg.id)
    if final_state.get("route_mode") == "llm":
        prev = await redis_get_str(redis_client, "jarvis:hot:rolling_summary:v1") or ""
        await refresh_rolling_summary_offloaded(db, redis_client, prev, clean_input, reply_text)

    return TurnResult(
        reply=reply_text,
        assistant_message_id=assistant_msg.id,
        specialist=str(final_state.get("specialist") or "ops"),
        action_chips=list(final_state.get("action_chips") or []),
        mutated_domains=list(final_state.get("mutated_domains") or []),
        created_proposals=list(final_state.get("created_proposals") or []),
        executed_tools=list(final_state.get("executed_tools") or []),
        execution_trace=execution_trace,
        ui_commands=ui_commands,
    )
