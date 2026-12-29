"""
File: registry.py
Description: Single canonical capability specification catalog for JARVIS 2.0 (AF-16).

Responsibilities:
    - Declare typed Pydantic input contracts & server-owned risk/capability metadata for
      all built-in domains (Research, Life OS, Career, Browser, Developer, Business,
      Workspace, Comms, Knowledge, Skills/Learning, Artifacts/Media, Task Recall).
    - Build a unified `ToolRegistry` by binding domain handlers onto canonical specs.
    - Project safe health/connector metadata without duplicating tool schemas elsewhere.

Dependencies:
    - pydantic
    - app.services.agent_runtime.broker
    - app.services.agent_runtime.contracts

Used by:
    - agent_runtime/catalog/discovery.py
    - agent_runtime/{react_subgraph,run_service,specialist}.py
    - tests/agent_v2/test_phase2_catalog.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.services.agent_runtime.broker import ToolDef, ToolHandler, ToolRegistry
from app.services.agent_runtime.contracts import ToolErrorCode, ToolResult
from app.services.agent_runtime.policy import ToolRisk


class EmptyQueryArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")


class WebSearchArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=320)
    limit: int = Field(default=6, ge=1, le=20)
    recency_days: int | None = Field(default=None, ge=1, le=365)


class WebExtractArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(min_length=8, max_length=1_000)


class LocalBusinessArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    category: str = Field(min_length=1, max_length=120)
    location: str = Field(min_length=1, max_length=160)
    limit: int = Field(default=10, ge=1, le=25)


class LeadVerifyArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    business_name: str = Field(min_length=1, max_length=200)
    location: str = Field(min_length=1, max_length=160)
    listed_website: str | None = None


class PitchDraftArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    business_name: str = Field(min_length=1, max_length=200)
    verified_highlights: list[str] = Field(default_factory=list, max_length=10)
    tone: str = Field(default="concise_consultative", max_length=64)


class LifeOsReadArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    entity: Literal[
        "tasks",
        "projects",
        "habits",
        "goals",
        "reminders",
        "schedules",
        "finance",
        "budgets",
        "all",
    ] = "tasks"
    search: str | None = None
    status: str | None = None
    due: Literal["overdue", "today", "tomorrow", "upcoming"] | None = None
    limit: int = Field(default=20, ge=1, le=100)
    offset: int = Field(default=0, ge=0)


class ProposeCrudArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    entity: Literal[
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
    ]
    operation: Literal["create", "update", "delete"]
    targetId: str | None = None
    matchTitle: str | None = None
    summary: str | None = None
    data: dict[str, object] = Field(default_factory=dict)


class CareerDiscoverArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role_query: str = Field(min_length=1, max_length=200)
    location: str | None = None
    remote_only: bool = False


class CareerScoreArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    job_description: str = Field(min_length=10, max_length=8_000)


class BrowserInspectArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: str = Field(min_length=8, max_length=1_000)
    objective: str = Field(min_length=1, max_length=400)


class RepoRefArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner: str = Field(min_length=1, max_length=64)
    repo: str = Field(min_length=1, max_length=120)
    query: str | None = None


class IssueSearchArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(default="", max_length=240)
    status: str | None = "open"
    connector_hint: str | None = None


class CalendarReadArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    date_iso: str | None = None
    range_days: int = Field(default=1, ge=1, le=31)


class CalendarProposeArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=200)
    start_iso: str = Field(min_length=10, max_length=64)
    duration_minutes: int = Field(default=30, ge=5, le=480)
    attendees: list[str] = Field(default_factory=list, max_length=20)


class InboxReadArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(default="", max_length=240)
    unread_only: bool = True
    limit: int = Field(default=10, ge=1, le=50)


class EmailProposeSendArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    to: list[str] = Field(min_length=1, max_length=10)
    subject: str = Field(min_length=1, max_length=240)
    body: str = Field(min_length=1, max_length=16_000)
    thread_id: str | None = None


class VaultSearchArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=320)
    limit: int = Field(default=8, ge=1, le=30)


class NoteSaveArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=200)
    content: str = Field(min_length=1, max_length=32_000)
    project_ref: str | None = None


class TaskSearchArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(default="", max_length=240)
    status: str | None = None
    limit: int = Field(default=8, ge=1, le=25)


class TaskIdArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    task_id: str = Field(min_length=1, max_length=128)
    expected_checkpoint_version: int | None = None


class ArtifactCreateArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=200)
    format: Literal["markdown", "json", "csv", "html"] = "markdown"
    content: str = Field(min_length=1, max_length=64_000)


class MediaControlArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["play", "pause", "next", "previous", "status"]
    query: str | None = None


class DiscoverToolsArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    query: str = Field(min_length=1, max_length=240)
    capability_hint: str | None = None


@dataclass(frozen=True, slots=True)
class CapabilitySpec:
    """Metadata-only canonical tool declaration decoupled from runtime handler wiring."""

    name: str
    capability: str
    description: str
    args_model: type[BaseModel]
    risk: ToolRisk
    connector_id: str = "builtin"
    providers: tuple[str, ...] = ()
    requires: tuple[str, ...] = ()
    limitations: tuple[str, ...] = ()
    tags: tuple[str, ...] = ()
    idempotent: bool = True
    connection_required: bool = False
    cost_tier: Literal["free", "metered", "paid"] = "free"
    data_scope: str = "account_scoped"
    channels: tuple[str, ...] = ("chat", "voice", "today")


def _unwired_handler(tool_name: str) -> ToolHandler:
    async def _handler(_ctx: object, _args: BaseModel) -> ToolResult:
        return ToolResult(
            call_id="unwired",
            tool=tool_name,
            status="error",
            error_code=ToolErrorCode.UNSUPPORTED,
            user_message=f"Tool '{tool_name}' is declared in catalog but not bound in this worker.",
        )

    return _handler


# Single canonical declaration inventory covering ALL domains (no duplicate schemas).
BUILTIN_CAPABILITY_SPECS: tuple[CapabilitySpec, ...] = (
    # Research & Business Discovery
    CapabilitySpec(
        name="web_search",
        capability="web.search",
        description="Search public web pages and return source-backed URLs and excerpts.",
        args_model=WebSearchArgs,
        risk="read",
        providers=("tavily", "firecrawl_search", "free_web_fallback"),
        limitations=("snippets_are_not_full_pages",),
        tags=(
            "web",
            "search",
            "research",
            "news",
            "latest",
            "compare",
            "official",
            "docs",
            "website",
            "verify",
            "vagar",
        ),
        data_scope="public_web",
    ),
    CapabilitySpec(
        name="web_news",
        capability="web.news",
        description="Fetch recent news and release notes with publication provenance.",
        args_model=WebSearchArgs,
        risk="read",
        providers=("tavily", "firecrawl_search", "free_web_fallback"),
        tags=("news", "latest", "release", "headline", "week", "trending"),
        data_scope="public_web",
    ),
    CapabilitySpec(
        name="web_extract",
        capability="web.extract",
        description="Extract readable content or structured tables from a known public URL.",
        args_model=WebExtractArgs,
        risk="read",
        providers=("firecrawl", "permitted_fetch"),
        limitations=("may_fail_on_bot_gated_pages",),
        tags=(
            "url",
            "read",
            "extract",
            "scrape",
            "pricing",
            "page",
            "table",
            "docs",
            "website",
            "services",
            "providers",
            "compare",
        ),
        data_scope="public_web",
    ),
    CapabilitySpec(
        name="discover_local_businesses",
        capability="local_business.search",
        description="Find real establishments by category and location; missing website means not listed.",
        args_model=LocalBusinessArgs,
        risk="read",
        providers=("google_places", "permitted_public_web_fallback"),
        requires=("location", "category"),
        limitations=("missing_fields_do_not_imply_absence",),
        tags=(
            "cafe",
            "salon",
            "spa",
            "bakery",
            "clinic",
            "coworking",
            "local",
            "business",
            "near",
            "hoodi",
            "banglore",
            "bangalore",
            "whitefield",
            "indiranagar",
            "shodh",
            "places",
            "rating",
        ),
        cost_tier="metered",
        data_scope="public_business_data",
    ),
    CapabilitySpec(
        name="verify_business_lead",
        capability="business.leads.verify",
        description="Cross-check business identity and independent website presence without inferring absence.",
        args_model=LeadVerifyArgs,
        risk="read",
        providers=("web_search", "google_places"),
        limitations=("no_site_found_requires_two_checks",),
        tags=("website", "verify", "lead", "vagar", "no website", "client", "mezudion", "salon"),
        data_scope="public_business_data",
    ),
    CapabilitySpec(
        name="draft_business_pitch",
        capability="business.pitch.draft",
        description="Draft personalized outreach text from verified highlights without contacting anyone.",
        args_model=PitchDraftArgs,
        risk="read",
        tags=("pitch", "outreach", "draft", "client", "mezudion", "personal"),
        data_scope="public_business_data",
    ),
    # Life OS
    CapabilitySpec(
        name="life_os_tasks_read",
        capability="life_os.tasks.read",
        description="Read scoped open, overdue, or due tasks without loading finance or mail records.",
        args_model=LifeOsReadArgs,
        risk="read",
        tags=(
            "task",
            "tasks",
            "pending",
            "overdue",
            "todo",
            "today",
            "aaje",
            "kaam",
            "bataavo",
            "ટાસ્ક",
            "પેન્ડિંગ",
            "આજના",
            "આજ",
            "કામ",
            "move",
            "complete",
            "prioritize",
            "plan",
            "schedule",
        ),
    ),
    CapabilitySpec(
        name="life_os_habits_read",
        capability="life_os.habits.read",
        description="Read scoped habits and completion streaks.",
        args_model=LifeOsReadArgs,
        risk="read",
        tags=("habit", "habits", "workout", "routine", "streak", "log", "evening"),
    ),
    CapabilitySpec(
        name="life_os_goals_read",
        capability="life_os.goals.read",
        description="Read scoped personal and quarterly goals.",
        args_model=LifeOsReadArgs,
        risk="read",
        tags=("goal", "goals", "progress", "q4", "target", "milestone"),
    ),
    CapabilitySpec(
        name="life_os_finance_read",
        capability="life_os.finance.read",
        description="Read scoped finance entries and budgets when explicitly requested.",
        args_model=LifeOsReadArgs,
        risk="read",
        tags=("spend", "spent", "expense", "budget", "finance", "money", "rupee", "food"),
        data_scope="private_finance",
    ),
    CapabilitySpec(
        name="propose_crud",
        capability="life_os.propose_mutation",
        description="Create an approval-gated Life OS proposal (never executes directly without approval).",
        args_model=ProposeCrudArgs,
        risk="local_write",
        idempotent=False,
        tags=(
            "add",
            "create",
            "task",
            "mark",
            "complete",
            "move",
            "log",
            "habit",
            "delete",
            "kal",
            "tomorrow",
            "karvanu",
        ),
    ),
    # Career (assist-only; job.auto_submit is permanently hard-denied)
    CapabilitySpec(
        name="career_profile_read",
        capability="career.profile.read",
        description="Read user-authorized candidate profile and career preferences.",
        args_model=EmptyQueryArgs,
        risk="read",
        tags=(
            "career",
            "profile",
            "preferences",
            "cover letter",
            "role",
            "skills",
            "fit",
            "openings",
        ),
    ),
    CapabilitySpec(
        name="career_resume_read",
        capability="career.resume.read",
        description="Read active resume drafts and versions for fit analysis.",
        args_model=EmptyQueryArgs,
        risk="read",
        tags=("resume", "cv", "draft", "compare", "skills", "missing"),
    ),
    CapabilitySpec(
        name="career_jobs_discover",
        capability="career.jobs.discover",
        description="Discover matching job openings (assist-only, never auto-applies).",
        args_model=CareerDiscoverArgs,
        risk="read",
        providers=("ats_sources", "web_search"),
        limitations=("assist_only_never_submits",),
        tags=("job", "jobs", "backend", "remote", "fastapi", "openings", "linkedin", "dhundho"),
    ),
    CapabilitySpec(
        name="career_jobs_score",
        capability="career.jobs.score",
        description="Score resume fit against a job description and highlight gaps.",
        args_model=CareerScoreArgs,
        risk="read",
        tags=("score", "fit", "jd", "match", "resume", "engineer"),
    ),
    CapabilitySpec(
        name="career_application_draft",
        capability="career.application.draft",
        description="Draft a tailored cover letter or application text without submitting.",
        args_model=CareerScoreArgs,
        risk="read",
        tags=("cover", "letter", "draft", "application", "tailored"),
    ),
    # Browser & Developer
    CapabilitySpec(
        name="browser_inspect",
        capability="browser.inspect",
        description="Inspect a live web page in the isolated worker browser (read-only).",
        args_model=BrowserInspectArgs,
        risk="read",
        providers=("playwright_worker", "obscura"),
        limitations=("no_captcha_bypass", "worker_only"),
        tags=("browser", "open", "ui", "renders", "staging", "checkout", "live", "form"),
    ),
    CapabilitySpec(
        name="browser_submit_proposal",
        capability="browser.submit_proposal",
        description="Queue approval-gated interactive browser submission.",
        args_model=BrowserInspectArgs,
        risk="external_write",
        idempotent=False,
        connection_required=True,
        tags=("submit", "form", "browser", "apply"),
    ),
    CapabilitySpec(
        name="code_repo_read",
        capability="code.repo.read",
        description="Inspect connected repository files, refs, or auth/error context.",
        args_model=RepoRefArgs,
        risk="read",
        providers=("github_mcp",),
        connection_required=True,
        tags=("repo", "code", "fix", "diff", "auth", "token", "github"),
    ),
    CapabilitySpec(
        name="code_prs_read",
        capability="code.prs.read",
        description="List open pull requests in a connected GitHub repository.",
        args_model=RepoRefArgs,
        risk="read",
        providers=("github_mcp",),
        connection_required=True,
        tags=("pr", "prs", "pull", "request", "github", "divyesh350"),
    ),
    CapabilitySpec(
        name="code_issues_read",
        capability="code.issues.read",
        description="Search unresolved issues across connected issue tracker MCP servers.",
        args_model=IssueSearchArgs,
        risk="read",
        providers=("github_mcp", "mcp_dynamic"),
        connection_required=True,
        tags=("issue", "issues", "bug", "bugs", "jira", "tracker", "sprint", "checkout"),
    ),
    CapabilitySpec(
        name="qa_status_read",
        capability="qa.status.read",
        description="Read staging build and QA workspace status.",
        args_model=EmptyQueryArgs,
        risk="read",
        tags=("qa", "test", "staging", "build", "status", "ci"),
    ),
    # Workspace & Comms
    CapabilitySpec(
        name="workspace_calendar_read",
        capability="workspace.calendar.read",
        description="Read calendar events and compute free intervals in account timezone.",
        args_model=CalendarReadArgs,
        risk="read",
        connection_required=True,
        tags=("calendar", "schedule", "meeting", "meetings", "slot", "study", "tomorrow", "free"),
    ),
    CapabilitySpec(
        name="workspace_event_propose",
        capability="workspace.event.propose",
        description="Queue approval-gated calendar event creation after checking conflicts.",
        args_model=CalendarProposeArgs,
        risk="external_write",
        idempotent=False,
        connection_required=True,
        tags=("schedule", "meeting", "sync", "calendar", "event", "book"),
    ),
    CapabilitySpec(
        name="comms_inbox_read",
        capability="comms.inbox.read",
        description="Read Gmail inbox items needing attention.",
        args_model=InboxReadArgs,
        risk="read",
        connection_required=True,
        tags=("gmail", "email", "emails", "inbox", "unread", "urgent", "mail"),
        data_scope="private_mail",
    ),
    CapabilitySpec(
        name="comms_thread_read",
        capability="comms.thread.read",
        description="Read a specific Gmail thread context.",
        args_model=InboxReadArgs,
        risk="read",
        connection_required=True,
        tags=("thread", "invoice", "reply", "email", "gmail", "ravi"),
        data_scope="private_mail",
    ),
    CapabilitySpec(
        name="comms_email_propose_send",
        capability="comms.email.propose_send",
        description="Draft an approval-gated email send proposal (never sends without approval).",
        args_model=EmailProposeSendArgs,
        risk="external_write",
        idempotent=False,
        connection_required=True,
        tags=("draft", "reply", "email", "send", "gst", "invoice"),
        data_scope="private_mail",
    ),
    # Knowledge, Learning, Skills, Artifacts, Media
    CapabilitySpec(
        name="knowledge_vault_search",
        capability="knowledge.vault.search",
        description="Search Obsidian Second Brain vault notes.",
        args_model=VaultSearchArgs,
        risk="read",
        tags=("obsidian", "vault", "notes", "pricing", "second brain", "wiki", "mezudion"),
    ),
    CapabilitySpec(
        name="knowledge_note_propose_save",
        capability="knowledge.note.propose_save",
        description="Propose saving a note or explicit user preference correction.",
        args_model=NoteSaveArgs,
        risk="local_write",
        idempotent=False,
        tags=(
            "save",
            "note",
            "obsidian",
            "architecture",
            "preferred",
            "city",
            "change",
            "remember",
        ),
    ),
    CapabilitySpec(
        name="learning_plan_read",
        capability="learning.plan.read",
        description="Read active study/learning plan and upcoming lessons.",
        args_model=EmptyQueryArgs,
        risk="read",
        tags=("learning", "lesson", "study", "plan", "langgraph"),
    ),
    CapabilitySpec(
        name="skills_catalog_read",
        capability="skills.catalog.read",
        description="List enabled JARVIS skills and versions.",
        args_model=EmptyQueryArgs,
        risk="read",
        tags=("skill", "skills", "enabled", "catalog"),
    ),
    CapabilitySpec(
        name="artifact_create",
        capability="artifact.create",
        description="Persist a verified markdown/JSON/CSV/HTML report artifact in B2 storage.",
        args_model=ArtifactCreateArgs,
        risk="local_write",
        idempotent=False,
        tags=("export", "artifact", "report", "markdown", "shortlist", "save"),
    ),
    CapabilitySpec(
        name="media_control",
        capability="media.control",
        description="Control configured media playback (play/pause/skip/status).",
        args_model=MediaControlArgs,
        risk="local_write",
        idempotent=False,
        tags=("play", "music", "spotify", "pause", "media", "focus"),
    ),
    # Durable Task Recall (AF-15)
    CapabilitySpec(
        name="search_tasks",
        capability="task.search",
        description="Search durable background tasks across chats inside the signed-in scope.",
        args_model=TaskSearchArgs,
        risk="read",
        tags=(
            "task",
            "tasks",
            "research",
            "crm",
            "status",
            "happened",
            "active",
            "background",
            "report",
            "artifacts",
            "continue",
            "cancel",
            "pause",
            "again",
        ),
    ),
    CapabilitySpec(
        name="get_task_status",
        capability="task.status",
        description="Read authoritative canonical status, milestones, and blockers for a task ID.",
        args_model=TaskIdArgs,
        risk="read",
        tags=("status", "happened", "task", "crm", "progress", "id"),
    ),
    CapabilitySpec(
        name="get_task_artifacts",
        capability="task.artifacts",
        description="Read authorized partial or final report artifacts for a task ID.",
        args_model=TaskIdArgs,
        risk="read",
        tags=("artifact", "artifacts", "report", "verified", "result", "task"),
    ),
    CapabilitySpec(
        name="resume_task",
        capability="task.resume",
        description="Resume an unfinished paused/partial task from its valid durable checkpoint.",
        args_model=TaskIdArgs,
        risk="local_write",
        idempotent=False,
        tags=("continue", "resume", "task", "unfinished"),
    ),
    CapabilitySpec(
        name="pause_task",
        capability="task.pause",
        description="Pause an active background task at the next durable boundary.",
        args_model=TaskIdArgs,
        risk="local_write",
        idempotent=False,
        tags=("pause", "hold", "task", "background"),
    ),
    CapabilitySpec(
        name="cancel_task",
        capability="task.cancel",
        description="Cancel a queued/running/paused task and propagate to child steps.",
        args_model=TaskIdArgs,
        risk="local_write",
        idempotent=False,
        tags=("cancel", "stop", "task", "background", "running"),
    ),
    CapabilitySpec(
        name="rerun_task",
        capability="task.rerun",
        description="Start a new task linked to a prior run rather than mutating old history.",
        args_model=TaskIdArgs,
        risk="local_write",
        idempotent=False,
        tags=("again", "rerun", "fresh", "task"),
    ),
    # Meta discovery tool
    CapabilitySpec(
        name="discover_tools",
        capability="catalog.discover",
        description="Search permitted capabilities/tools dynamically within active grant.",
        args_model=DiscoverToolsArgs,
        risk="read",
        tags=("discover", "tools", "search", "capability", "connector"),
    ),
)


def build_canonical_registry(
    handlers: dict[str, ToolHandler] | None = None,
    *,
    specs: tuple[CapabilitySpec, ...] = BUILTIN_CAPABILITY_SPECS,
) -> ToolRegistry:
    """Instantiate a canonical `ToolRegistry` with real handlers or safe unwired stubs.

    All canonical declarations are registered so the catalog stays complete and
    auditable. Specs without a bound live handler fall back to `_unwired_handler`,
    which returns `ToolErrorCode.UNSUPPORTED` on invocation — a safe fail that
    never executes an external effect. Use `catalog_binding_matrix()` to audit
    which declarations are bound vs unwired.
    """
    reg = ToolRegistry()
    bound = handlers or {}
    for spec in specs:
        reg.register(
            ToolDef(
                name=spec.name,
                description=spec.description,
                args_model=spec.args_model,
                risk=spec.risk,
                capability=spec.capability,
                handler=bound.get(spec.name, _unwired_handler(spec.name)),
                idempotent=spec.idempotent,
                connection_required=spec.connection_required,
                connector_id=spec.connector_id,
                tags=spec.tags,
                providers=spec.providers,
                requires=spec.requires,
                limitations=spec.limitations,
                data_scope=spec.data_scope,
                cost_tier=spec.cost_tier,
            )
        )
    return reg


def catalog_binding_matrix(
    specs: tuple[CapabilitySpec, ...] = BUILTIN_CAPABILITY_SPECS,
    *,
    handlers: dict[str, ToolHandler] | None = None,
) -> dict[str, Any]:
    """Deterministic declaration/binding matrix for the capability catalog.

    Returns every canonical spec with a `bound` flag so operators and tests can
    verify zero unwired tools are advertised as ready-to-use to models.
    """
    bound = set((handlers or {}).keys())
    spec_names = {s.name for s in specs}
    declared = []
    unbound = []
    for spec in specs:
        entry = {
            "name": spec.name,
            "capability": spec.capability,
            "risk": spec.risk,
            "bound": spec.name in bound,
        }
        declared.append(entry)
        if spec.name not in bound:
            unbound.append(spec.name)
    return {
        "schema_version": "2.0.0",
        "declared_count": len(declared),
        "bound_count": len(bound & spec_names),
        "unbound_count": len(unbound),
        "declared": declared,
        "unbound": sorted(unbound),
        "zero_unwired_ready": len(unbound) == 0,
    }


def project_connector_catalog(registry: ToolRegistry) -> list[dict[str, object]]:
    """Safe metadata projection for HUD/telemetry dashboards (no schemas, no secrets)."""
    return [
        {
            "name": d.name,
            "capability": d.capability,
            "connector": d.connector_id,
            "risk": d.risk,
            "providers": list(d.providers),
            "connectionRequired": d.connection_required,
            "costTier": d.cost_tier,
            "generation": d.generation,
        }
        for d in (registry.get(n) for n in registry.list_names())
        if d is not None
    ]
