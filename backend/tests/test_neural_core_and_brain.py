"""Tests for Neural Core Today tools, telemetry bus, SSE stream, and Brain reference graph."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

from fastapi.testclient import TestClient

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.cms import ResumeDocument
from app.db.models.jarvis import (
    JarvisExecutionRun,
    JarvisProposal,
    JarvisSettings,
    JarvisToolCallEvent,
    KnowledgeEmbedding,
    PersonaConfig,
)
from app.db.models.life_os import (
    FinanceBudget,
    HabitDefinition,
    JarvisTask,
    LifeArea,
    LifeGoal,
    ScheduleWindow,
    WorkspaceProject,
)
from app.db.models.obsidian import ObsidianNoteIndex
from app.db.models.skills_artifacts import JarvisArtifact, JarvisSkill
from app.db.session import get_db_session
from app.main import create_app
from app.services.orchestrator import classify_regions
from app.services.telemetry_bus import LIVE_EVENTS_CHANNEL, redact_payload, start_run
from tests.fakes import FakeRedis, FakeResult


class _FakeAsyncSession:
    """Flexible async DB double dispatching responses by query table or default empty."""

    def __init__(self, table_rows: dict[type[Any], list[Any]] | None = None) -> None:
        self.table_rows = table_rows or {}
        self.added: list[Any] = []
        self.committed = 0

    def add(self, obj: Any) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = f"gen-{len(self.added) + 1}"
        if hasattr(obj, "createdAt") and getattr(obj, "createdAt", None) is None:
            obj.createdAt = datetime.now(UTC)
        if hasattr(obj, "startedAt") and getattr(obj, "startedAt", None) is None:
            obj.startedAt = datetime.now(UTC)
        self.added.append(obj)

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        self.committed += 1

    async def rollback(self) -> None:
        pass

    async def refresh(self, obj: Any, attribute_names: list[str] | None = None) -> None:
        del obj, attribute_names
        return None

    async def execute(self, stmt: Any, params: dict[str, Any] | None = None) -> FakeResult:
        del params
        # Check count() queries or single-table selects
        col_desc = getattr(stmt, "column_descriptions", None) or []
        if col_desc:
            first = col_desc[0]
            entity = first.get("entity")
            expr = first.get("expr")
            text_expr = str(expr).lower() if expr is not None else ""
            if first.get("name") == "habit_total":
                from unittest.mock import Mock

                totals = Mock()
                budgets = self.table_rows.get(FinanceBudget, [])
                totals.one.return_value = (
                    len(self.table_rows.get(HabitDefinition, [])),
                    0,
                    len(budgets),
                    sum(b.monthlyLimitPaise for b in budgets),
                    0,
                    0,
                    0,
                )
                return totals
            if first.get("name") == "task_total":
                from unittest.mock import Mock

                counts = Mock()
                counts.one.return_value = (len(self.table_rows[JarvisTask]), 0, 0, 0, 0, 0)
                return counts
            if "count(" in text_expr or "sum(" in text_expr or "coalesce(" in text_expr:
                if "count(" in text_expr and entity in self.table_rows:
                    return FakeResult(scalar=len(self.table_rows[entity]))
                return FakeResult(scalar=0)

            if entity in self.table_rows:
                rows = self.table_rows[entity]
                return FakeResult(scalar=rows[0] if rows else None, scalars_list=rows)

        return FakeResult(scalar=None, scalars_list=[])


def _override_admin() -> AdminSessionPayload:
    return AdminSessionPayload(
        sub="owner-1",
        email="owner@mezudion.com",
        name="Divyesh",
        role="admin",
    )


def test_classify_regions_deterministic() -> None:
    assert classify_regions("Hey Jarvis") == ["voice"]
    regions = classify_regions("Log ₹500 lunch and remind me to hit the gym")
    assert "finance" in regions
    assert "ops" in regions
    assert "rag" in classify_regions("What do you remember about my resume?")


def test_redact_payload_strips_secrets_and_live_urls() -> None:
    dirty = {
        "apiKey": "AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456",
        "nested": ["Bearer secret_token_1234567890", "https://connect.browserless.io/abc"],
    }
    clean = redact_payload(dirty)
    assert "AIzaSy" not in clean["apiKey"]
    assert "[REDACTED_TOKEN]" in clean["nested"][0]
    assert "[REDACTED_LIVE_URL]" in clean["nested"][1]


async def test_telemetry_bus_publishes_live_events() -> None:
    db = _FakeAsyncSession()
    redis = FakeRedis(alive=True)

    handle = await start_run(
        db,  # type: ignore[arg-type]
        redis,  # type: ignore[arg-type]
        trigger_type="chat",
        title="Test run",
    )
    ev = await handle.emit(
        "tool_start",
        "rag",
        "Searching vault",
        tool_id="obsidian",
        tool_name="search_obsidian_vault",
        orbit_id="vault",
        status="running",
    )
    assert ev.sequence == 1
    assert any(ch == LIVE_EVENTS_CHANNEL for ch, _ in redis.published)
    finished = await handle.finish("completed", "Done")
    assert finished.status == "completed"


def test_tools_and_today_endpoints_with_readable_orbit_labels() -> None:
    app = create_app()
    fake_db = _FakeAsyncSession(
        {
            JarvisSettings: [JarvisSettings(id="singleton", assistantName="JARVIS")],
            ObsidianNoteIndex: [
                ObsidianNoteIndex(
                    id="n1",
                    relativePath="02-Research/jarvis.md",
                    folder="02-Research",
                    title="JARVIS Architecture",
                    contentHash="abc",
                    tags=["ai", "architecture"],
                    wikilinks=["Memory Map"],
                    isPublic=False,
                    chunkCount=2,
                    lastIndexedAt=datetime.now(UTC),
                )
            ],
            JarvisSkill: [
                JarvisSkill(
                    id="s1",
                    slug="daily-brief",
                    name="Daily Brief",
                    description="Morning summary",
                    category="ops",
                    vaultPath="90-Skills/daily-brief.md",
                    isPinnedToDeck=True,
                )
            ],
            ScheduleWindow: [
                ScheduleWindow(
                    id="sch1",
                    name="Morning Briefing",
                    kind="briefing",
                    weekdays=["mon", "tue"],
                    startTime="08:30",
                    isActive=True,
                )
            ],
            JarvisTask: [JarvisTask(id="t1", title="Ship Today UI", status="pending")],
            HabitDefinition: [HabitDefinition(id="h1", name="Gym", isActive=True)],
            FinanceBudget: [FinanceBudget(id="b1", category="food", monthlyLimitPaise=1000000)],
            JarvisProposal: [
                JarvisProposal(
                    id="p1",
                    source="neural_core",
                    kind="finance_expense",
                    summary="Log ₹500 lunch",
                    payload={"amountPaise": 50000},
                    payloadHash="hash",
                    status="pending",
                    expiresAt=datetime.now(UTC),
                )
            ],
            JarvisExecutionRun: [],
            JarvisToolCallEvent: [],
        }
    )

    app.dependency_overrides[require_admin] = _override_admin
    app.dependency_overrides[get_db_session] = lambda: fake_db
    app.state.redis = None
    client = TestClient(app)

    tools_resp = client.get("/api/jarvis/tools")
    assert tools_resp.status_code == 200
    tools_data = tools_resp.json()
    orbit_labels = {c["orbitLabel"] for c in tools_data["connectors"]}
    assert {"Vault", "Brain", "Tasks", "Money", "Browser", "Google", "Telegram", "Skills"}.issubset(
        orbit_labels
    )

    today_resp = client.get("/api/jarvis/today")
    assert today_resp.status_code == 200
    today_data = today_resp.json()
    assert today_data["pulse"]["tasks"]["total"] == 1
    assert today_data["assistantName"] == "JARVIS"
    assert len(today_data["orbitItems"]) >= 8
    assert all(len(item["label"]) >= 4 for item in today_data["orbitItems"])
    assert len(today_data["routines"]) >= 4  # 3 system + 1 user schedule

    sse_resp = client.get("/api/jarvis/events/stream")
    assert sse_resp.status_code == 200
    assert "event: snapshot" in sse_resp.text


def test_brain_graph_links_memories_notes_and_semantic_neighbors() -> None:
    app = create_app()
    now = datetime.now(UTC)
    vec_a = [1.0, 0.0, 0.0]
    vec_b = [0.98, 0.1, 0.0]

    mem_a = KnowledgeEmbedding(
        id="m1",
        title="JARVIS Architecture Memory",
        autoTitle="JARVIS Architecture Memory",
        content="JARVIS uses pgvector and Obsidian wikilinks.",
        category="obsidian",
        kind="fact",
        entityKey="jarvis-core",
        sourceType="obsidian",
        sourceRef="02-Research/jarvis.md",
        isPublic=True,
        isActive=True,
        embedding=vec_a,
        createdAt=now,
    )
    mem_b = KnowledgeEmbedding(
        id="m2",
        title="Resume AI Stack",
        autoTitle="Resume AI Stack",
        content="Built multi-agent RAG with FastAPI and pgvector.",
        category="career",
        kind="fact",
        entityKey="jarvis-core",
        sourceType="resume",
        sourceRef="v7",
        isPublic=True,
        isActive=True,
        embedding=vec_b,
        createdAt=now,
    )
    note_1 = ObsidianNoteIndex(
        id="n1",
        relativePath="02-Research/jarvis.md",
        folder="02-Research",
        title="JARVIS",
        contentHash="h1",
        tags=["rag", "pgvector"],
        wikilinks=["Memory Map"],
        isPublic=False,
        chunkCount=1,
        lastIndexedAt=now,
    )
    note_2 = ObsidianNoteIndex(
        id="n2",
        relativePath="03-Study/Memory Map.md",
        folder="03-Study",
        title="Memory Map",
        contentHash="h2",
        tags=["rag"],
        wikilinks=[],
        isPublic=False,
        chunkCount=1,
        lastIndexedAt=now,
    )
    resume_1 = ResumeDocument(
        id="r1",
        version=7,
        fileName="Divyesh_Resume.pdf",
        fileSize=1024,
        parsedJson={},
        summaryText="AI Engineer",
        isActive=True,
        createdAt=now,
    )
    area_1 = LifeArea(id="a1", slug="career", name="Career", createdAt=now)
    goal_1 = LifeGoal(
        id="g1", title="AI Staff Role", kind="career", areaId="a1", status="active", createdAt=now
    )
    proj_1 = WorkspaceProject(
        id="pr1", title="JARVIS OS", goalId="g1", status="active", priority="high", createdAt=now
    )

    fake_db = _FakeAsyncSession(
        {
            KnowledgeEmbedding: [mem_a, mem_b],
            ObsidianNoteIndex: [note_1, note_2],
            ResumeDocument: [resume_1],
            JarvisArtifact: [],
            PersonaConfig: [],
            LifeArea: [area_1],
            LifeGoal: [goal_1],
            WorkspaceProject: [proj_1],
            SimpleNamespace: [],
        }
    )

    app.dependency_overrides[require_admin] = _override_admin
    app.dependency_overrides[get_db_session] = lambda: fake_db
    client = TestClient(app)

    graph_resp = client.get("/api/brain/graph")
    assert graph_resp.status_code == 200
    g = graph_resp.json()
    edge_types = {e["edgeType"] for e in g["edges"]}
    assert "sourced_from" in edge_types
    assert "wikilink" in edge_types
    assert "semantic_similarity" in edge_types
    assert "shared_entity" in edge_types
    assert "tagged_with" in edge_types
    assert "life_hierarchy" in edge_types

    detail_resp = client.get("/api/brain/nodes/mem:m1")
    assert detail_resp.status_code == 200
    detail = detail_resp.json()
    assert detail["node"]["id"] == "mem:m1"
    assert detail["references"][0]["kind"] == "obsidian_note"
    assert detail["references"][0]["pathOrId"] == "02-Research/jarvis.md"
    assert len(detail["links"]) >= 2
