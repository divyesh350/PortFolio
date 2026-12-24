"""
File: agent_registry.py
Description: Registry of JARVIS specialized AI agents and their capabilities,
             Brain region mappings, and user-facing selection metadata.

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True, slots=True)
class AgentSpec:
    """Definition of an executable JARVIS agent."""

    id: str
    name: str
    role: str
    region_id: str
    orbit_id: str
    description: str
    keywords: tuple[str, ...]


AGENT_SPECS: tuple[AgentSpec, ...] = (
    AgentSpec(
        id="auto",
        name="Auto (Orchestrator)",
        role="Master Orchestrator",
        region_id="planner",
        orbit_id="models",
        description="Runs on the best free-first model, plans multi-step turns, and routes to specialist sub-agents.",
        keywords=(),
    ),
    AgentSpec(
        id="life_os",
        name="Life OS & Finance",
        role="Operations & Ledger Specialist",
        region_id="ops",
        orbit_id="tasks",
        description="Manages Projects, Tasks, Subtasks, Habits, Goals, Budgets, Expenses & Reminders with UI approval gates.",
        keywords=(
            "task",
            "project",
            "habit",
            "goal",
            "remind",
            "budget",
            "expense",
            "spent",
            "paid",
            "finance",
            "income",
            "commitment",
            "schedule",
            "routine",
            "todo",
        ),
    ),
    AgentSpec(
        id="research",
        name="Research & Leads",
        role="Deep Research & Lead-Gen Specialist",
        region_id="research",
        orbit_id="models",
        description="Web research, website teardowns, business lead discovery (no-website finder), and brainstorming.",
        keywords=(
            "research",
            "search",
            "scrape",
            "brainstorm",
            "business",
            "website",
            "no website",
            "without website",
            "lead",
            "competitor",
            "analyze",
            "find out",
            "what does",
            "news",
            "paper",
            "papers",
            "arxiv",
        ),
    ),
    AgentSpec(
        id="obsidian",
        name="Obsidian Second Brain",
        role="Knowledge & Living Wiki Specialist",
        region_id="rag",
        orbit_id="vault",
        description="Reads/writes Obsidian notes, builds .canvas boards, links notes to projects, and compiles 10-Raw -> 20-Wiki.",
        keywords=(
            "obsidian",
            "vault",
            "note",
            "wiki",
            "canvas",
            "remember",
            "memory",
            "journal",
            "link project",
        ),
    ),
    AgentSpec(
        id="browser",
        name="Browser & Job Applier",
        role="Live Browser & Session Automation Specialist",
        region_id="tools",
        orbit_id="browser",
        description="Opens Docker Chromium / Browserless / Anchor / Kernel, captures login cookies, and fills job applications.",
        keywords=(
            "browser",
            "open site",
            "open url",
            "open linkedin",
            "open chrome",
            "apply",
            "job",
            "cookie",
            "login",
            "browserless",
            "anchor",
            "kernel",
            "chromium",
        ),
    ),
    AgentSpec(
        id="workspace",
        name="Google Workspace",
        role="Calendar and files",
        region_id="ops",
        orbit_id="google",
        description="Read calendar and files, propose calendar changes and new Sheets.",
        keywords=(
            "calendar",
            "event",
            "events",
            "meeting",
            "meetings",
            "google sheet",
            "spreadsheet",
            "google drive",
            "reschedule meeting",
        ),
    ),
    AgentSpec(
        id="gmail",
        name="Gmail Monitor",
        role="Inbox Attention & Triage Specialist",
        region_id="voice",
        orbit_id="google",
        description="Checks Gmail for emails needing attention, summarizes threads, and drafts approval-gated replies.",
        keywords=(
            "gmail",
            "email",
            "inbox",
            "mail",
            "unread",
            "reply",
        ),
    ),
    AgentSpec(
        id="skills",
        name="Skill Architect",
        role="Reusable Workflow & Skill Builder",
        region_id="planner",
        orbit_id="skills",
        description="Creates reusable SKILL.md automations from workflows and executes saved skills with parameters.",
        keywords=("skill", "create skill", "run skill", "automate workflow"),
    ),
    AgentSpec(
        id="strategy",
        name="Strategy & Career",
        role="Career & Portfolio Strategist",
        region_id="strategy",
        orbit_id="resume",
        description="Resume tailoring, career decisions, interview prep, and high-context personal strategy.",
        keywords=("resume", "career", "interview", "strategy", "roadmap", "portfolio"),
    ),
)

AGENT_MAP: dict[str, AgentSpec] = {a.id: a for a in AGENT_SPECS}


def serialize_agents() -> list[dict[str, Any]]:
    """Return frontend-friendly metadata for agent dropdowns."""
    return [
        {
            "id": a.id,
            "name": a.name,
            "role": a.role,
            "regionId": a.region_id,
            "orbitId": a.orbit_id,
            "description": a.description,
        }
        for a in AGENT_SPECS
    ]


def route_prompt_to_agents(prompt: str, requested_agent: str = "auto") -> list[str]:
    """Select one or more specialist agents for a prompt when in `auto` mode."""
    req = (requested_agent or "auto").strip().lower()
    if req != "auto" and req in AGENT_MAP:
        return [req]

    low = prompt.lower()
    # Descriptive/learning mentions like "I work with Gmail and want to learn agents"
    # must stay conversational and must not launch external tools like Gmail/Browser.
    from app.services.neural.intent import (
        is_informational_mention,
        is_job_search_request,
        is_learning_or_tutoring_prompt,
        is_non_action_finance_statement,
    )

    # Pure learning/tutoring requests (e.g. "Teach me about RAG") need zero unrelated tools.
    if is_learning_or_tutoring_prompt(prompt) and not is_job_search_request(prompt):
        return []

    suppress_gmail = is_informational_mention(prompt) and not any(
        p in low
        for p in (
            "check my gmail",
            "check gmail",
            "check inbox",
            "unread email",
            "send email",
            "reply to",
        )
    )
    suppress_browser = (
        is_informational_mention(prompt)
        and "http://" not in low
        and "https://" not in low
        and "open " not in low
    )
    suppress_finance_only = (
        is_non_action_finance_statement(prompt) and "task" not in low and "habit" not in low
    )

    matched: list[str] = []
    for spec in AGENT_SPECS:
        if spec.id == "auto":
            continue
        if spec.id == "gmail" and suppress_gmail:
            continue
        if spec.id == "browser" and suppress_browser:
            continue
        if spec.id == "life_os" and suppress_finance_only:
            continue
        if spec.id == "workspace":
            workspace_hit = any(
                kw in low
                for kw in spec.keywords
                if kw not in {"event", "events", "meeting", "meetings"}
            ) or (
                bool(re.search(r"\b(?:events?|meetings?)\b", low)) and "current events" not in low
            )
            if workspace_hit:
                matched.append(spec.id)
            continue
        if any(kw in low for kw in spec.keywords):
            matched.append(spec.id)

    # Explicit browser intent always activates browser sub-agent
    if (
        ("http://" in low or "https://" in low or "open " in low)
        and any(
            b in low for b in ("browser", "website", "site", "page", "linkedin", "naukri", "indeed")
        )
        and "browser" not in matched
    ):
        matched.insert(0, "browser")

    if matched:
        return matched[:4]
    if suppress_finance_only:
        return ["obsidian"]
    return []


AGENT_TOOL_NAMES: dict[str, tuple[str, ...]] = {
    "life_os": ("life_os_read", "propose_crud"),
    "research": ("research", "obsidian_save_note"),
    "obsidian": (
        "obsidian_read_note",
        "obsidian_search_vault",
        "obsidian_save_note",
        "obsidian_create_canvas",
        "obsidian_link_project",
    ),
    "workspace": ("workspace_read", "workspace_propose"),
    "gmail": ("gmail_check_attention", "gmail_propose_send"),
    "browser": ("browser_open_or_apply",),
    "skills": (
        "life_os_read",
        "workspace_read",
        "gmail_check_attention",
        "research",
        "obsidian_search_vault",
        "obsidian_save_note",
    ),
    "strategy": ("life_os_read", "research", "obsidian_save_note"),
}

_DEFAULT_AUTO_TOOLS: tuple[str, ...] = (
    "life_os_read",
    "propose_crud",
    "research",
    "obsidian_save_note",
    "gmail_check_attention",
    "browser_open_or_apply",
)


def get_tool_names_for_agents(
    agents: list[str], *, max_tools: int = 8, allow_default_fallback: bool = False
) -> list[str]:
    """Return deduplicated, order-preserving tool names sliced for the routed agents.

    When `agents` is empty (plain conversation/tutoring), returns `[]` unless
    `allow_default_fallback=True` is explicitly requested.
    """
    selected: list[str] = []
    seen: set[str] = set()
    for agent_id in agents:
        for tool_name in AGENT_TOOL_NAMES.get(agent_id, ()):
            if tool_name not in seen:
                seen.add(tool_name)
                selected.append(tool_name)
                if len(selected) >= max_tools:
                    return selected
    if not selected and allow_default_fallback:
        return list(_DEFAULT_AUTO_TOOLS[:max_tools])
    return selected
