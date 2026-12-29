"""Integration coverage for chat, job worker, verification, and task state transitions."""

import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.core.utils import AccountScope
from app.db.models.jarvis import JarvisMessage, JarvisSettings, JobApplication, KnowledgeEmbedding
from app.db.models.skills_artifacts import JarvisArtifact
from app.services import background_agents as agents
from app.services import job_workflow, orchestrator
from app.services.neural.verification import deduplicate_and_partition_jobs
from app.services.session_context import load_session_context, save_session_context
from tests.fakes import FakeRedis, FakeResult
from tests.test_fast_tool_calling import _InMemOrchSession, _patch_enqueue, _patch_no_rag


class WorkflowDb(_InMemOrchSession):
    def __init__(self):
        super().__init__({JarvisSettings: [JarvisSettings(id="singleton")]})

    def add_all(self, rows):
        for row in rows:
            self.add(row)

    async def get(self, model, ident, **kwargs):
        return await super().get(model, ident)

    async def scalars(self, stmt):
        return self.rows.get(JarvisArtifact, [])

    async def execute(self, stmt, params=None):
        entity = (stmt.column_descriptions or [{}])[0].get("entity")
        if entity is JobApplication:
            return FakeResult(scalar=None)
        if entity is JarvisMessage:
            return FakeResult(scalars_list=list(reversed(self.rows.get(entity, []))))
        if entity is JarvisArtifact:
            return FakeResult(scalar=None)
        return await super().execute(stmt, params)


@pytest.fixture
def flow(monkeypatch):
    db = WorkflowDb()
    redis = FakeRedis()
    _patch_no_rag(monkeypatch)
    jobs = _patch_enqueue(monkeypatch)
    llm = AsyncMock(return_value={"text": "OK", "model": "fixture", "tool_calls": []})
    queue = AsyncMock(return_value=True)
    monkeypatch.setattr(orchestrator, "call_llm", llm)
    monkeypatch.setattr(agents, "enqueue_arq_job", queue)

    @asynccontextmanager
    async def session():
        yield db

    monkeypatch.setattr(
        agents, "get_db_manager", lambda: SimpleNamespace(get_active_session_maker=lambda: session)
    )

    async def send(message):
        return await orchestrator.run_neural_turn(db, redis, prompt=message, session_id="a")

    return SimpleNamespace(db=db, redis=redis, send=send, queue=queue, jobs=jobs, llm=llm)


@pytest.mark.parametrize(
    "prompt",
    [
        "Don't write anything to memory. I live in Mysuru.",
        "I live in Mysuru. Don't save this to memory.",
        "I live in Mysuru. Do not remember this.",
    ],
)
async def test_opt_out_prevents_both_memory_paths(flow, prompt):
    result = await flow.send(prompt)
    receipt = result["memoryReceipt"]
    assert receipt["savedCount"] == 0 and receipt["workerQueue"] == "skipped"
    assert receipt["reason"] == "user_opt_out"
    assert not flow.jobs and not flow.db.rows.get(KnowledgeEmbedding)
    flow.queue.assert_not_awaited()
    saved = await flow.send("I live in Chennai.")
    assert saved["memoryReceipt"]["savedCount"] == 1


async def test_no_write_blocks_unrequested_model_tool(flow, monkeypatch):
    execute = AsyncMock()
    monkeypatch.setattr(orchestrator, "_execute_tool_batch", execute)
    flow.llm.return_value = {
        "model": "fixture",
        "text": "OK",
        "tool_calls": [{"name": "obsidian_save_note", "args": {}}],
    }
    await flow.send("Don't write anything. I live in Mysuru.")
    flow.llm.assert_awaited_once()
    execute.assert_not_awaited()


START = "I have 45 minutes tonight. While we practise English, find up to five FastAPI jobs in Bengaluru above ₹50,000 a month and compare them with my résumé. Don't apply anywhere."
AMEND = "Actually, remote roles only. Keep the salary filter."


async def test_worker_uses_real_discovery_and_serialized_results(flow, monkeypatch):
    readiness = {
        "missingCoreFields": [],
        "missingPreferenceFields": [],
        "profile": SimpleNamespace(),
        "targetRoles": ["React"],
        "preferredLocations": ["Delhi"],
        "skills": ["React"],
        "resume": {"version": 3, "skills": ["FastAPI"]},
    }
    monkeypatch.setattr(
        job_workflow, "assess_candidate_readiness", AsyncMock(return_value=readiness)
    )
    listings = [
        {
            "url": f"https://jobs.lever.co/demo/{idx}",
            "title": "FastAPI Engineer at Demo",
            "snippet": f"Remote · Bangalore · ₹{amount:,} per month",
        }
        for idx, amount in enumerate([50000] * 5 + [60000, 70000])
    ]
    search = AsyncMock(return_value={"results": listings})
    monkeypatch.setattr(job_workflow, "web_search", search)
    # The test URLs are synthetic. Simulate board downtime without making external requests.
    import httpx

    from app.services import ats_sources

    monkeypatch.setattr(
        ats_sources,
        "get_http_client",
        lambda: SimpleNamespace(get=AsyncMock(return_value=httpx.Response(503))),
    )
    response = await flow.send(START)
    assert response["backgroundQueued"] == 1 and response["model"] == "fixture"
    task = flow.db.rows[JarvisArtifact][0]
    payload = json.loads(task.contentText)
    assert payload["originatingTurnId"] and "no_apply" in payload["prohibitions"]
    await agents.run_specialist({}, task.id)
    assert "fastapi bengaluru" in search.await_args.args[1].lower()
    assert task.summary == "Ready"
    rows = json.loads(task.contentText)
    assert [r["monthlySalaryInr"] for r in rows] == [60000, 70000]
    assert len({r["url"] for r in rows}) == 2
    assert "Résumé skills in listing: FastAPI" in rows[0]["matchReasons"]
    assert agents.task_summary(task) == "2 roles verified · 0 salaries unknown"
    response = await flow.send(AMEND)
    assert response["backgroundQueued"] == 1 and task.summary == "Superseded"
    updated = flow.db.rows[JarvisArtifact][-1]
    assert json.loads(updated.contentText)["constraints"]["compareResume"]
    await agents.run_specialist({}, updated.id)
    assert "fastapi remote" in search.await_args.args[1].lower()
    assert len(json.loads(updated.contentText)) == 2
    assert all(r.status == "discovered" for r in flow.db.rows[JobApplication])


def test_period_currency_and_conflicts():
    rows = [
        job_workflow.serialize_job_application(
            JobApplication(
                id=str(i),
                company="Demo",
                role="FastAPI",
                jobUrl=f"https://example.org/jobs/{i}",
                salaryRange=pay,
                workMode="remote",
                descriptionSnippet="Onsite only" if i == 4 else "Remote",
            )
        )
        for i, pay in enumerate(
            ["₹60,000 per month", "₹70,000/month", "12 LPA", "USD 90000 per year", "₹80,000/month"]
        )
    ]
    monthly = deduplicate_and_partition_jobs(rows, remote_only=True, min_monthly_salary_inr=50000)
    assert [j["id"] for j in monthly["verified"]] == ["0", "1"]
    assert [j["id"] for j in monthly["undisclosed"]] == ["2", "3"]
    assert monthly["excluded"][0]["excludeReason"] == "location_conflict"
    annual = deduplicate_and_partition_jobs(rows, min_annual_salary_inr=900000)
    assert [j["id"] for j in annual["verified"]] == ["2"]


async def test_queue_failure_preserves_previous_results_and_focus(flow):
    await flow.send(START)
    previous = flow.db.rows[JarvisArtifact][0]
    previous.summary = "Ready"
    previous.contentText = "[]"
    before = await load_session_context(flow.db, flow.redis, "a")
    assert before["activeResearchArtifactId"] == previous.id
    flow.queue.return_value = False
    result = await flow.send(AMEND)
    assert result["backgroundQueued"] == 0 and "started" not in result["reply"].lower()
    assert result["jobRevision"] == 1 and result["constraints"]["location"] == "Bengaluru"
    assert previous.summary == "Ready"
    assert await load_session_context(flow.db, flow.redis, "a") == before
    assert flow.db.rows[JarvisArtifact][-1].summary == "Queue unavailable"


async def test_partial_batch_counts_only_accepted_work(flow, monkeypatch):
    # Explicitly exercises the V1 rollback dispatch_batch() path (JarvisArtifact queue).
    monkeypatch.setenv("JARVIS_AGENT_RUNTIME", "v1")
    flow.queue.side_effect = [True, False]
    result = await flow.send("Research compiler design; research language models")
    assert result["backgroundQueued"] == 1
    children = [row for row in flow.db.rows[JarvisArtifact] if row.sourceType == "agent_task"]
    assert [row.summary for row in children] == ["Queued", "Queue unavailable"]
    (parent,) = [row for row in flow.db.rows[JarvisArtifact] if row.sourceType == "agent_group"]
    assert parent.summary == "Running"
    assert all(agents.parent_of(child) == parent.id for child in children)
    assert flow.queue.await_count == 2


@pytest.mark.parametrize(("count", "other_chat"), [(5, False), (3, False), (5, True)])
async def test_followup_uses_pinned_order_and_rejects_cross_chat(flow, count, other_chat):
    scope = AccountScope()
    await save_session_context(flow.db, flow.redis, "a", {"activeResearchArtifactId": "jobs"})
    for key, size in [("jobs", count), ("late", 3)]:
        flow.db.add(
            JarvisArtifact(
                id=key,
                ownerId=scope.owner_id,
                tenantId=scope.tenant_id,
                sourceRefId="b" if other_chat and key == "jobs" else "a",
                summary="Ready",
                sourceType="agent_task",
                contentText=json.dumps(
                    [{"id": f"{key}-{i}", "role": f"{key}-role-{i}"} for i in range(1, size + 1)]
                ),
            )
        )
        flow.db.add(
            JarvisMessage(
                sessionId="a",
                role="assistant",
                content="Done",
                metadataJson={"researchArtifactId": key},
            )
        )
    result = await flow.send(
        "Compare the second and fourth ones. Which gap should I work on tonight?"
    )
    assert result["researchArtifactId"] == "jobs"
    if other_chat:
        assert "aren't available" in result["reply"]
        flow.llm.assert_not_awaited()
    elif count == 3:
        assert result["missingOrdinals"] == [4]
        flow.llm.assert_not_awaited()
    else:
        prompt = flow.llm.await_args.kwargs["user_prompt"]
        assert "jobs-role-2" in prompt and "jobs-role-4" in prompt
        assert "late-role" not in prompt and "jobs-role-1" not in prompt


async def test_retry_idempotence_and_scope(flow):
    flow.queue.return_value = False
    result = await flow.send("Find FastAPI jobs in Bengaluru above ₹50,000.")
    assert result["backgroundQueued"] == 0
    task = flow.db.rows[JarvisArtifact][0]
    assert task.summary == "Queue unavailable"
    denied = await agents.retry_background_task(
        flow.db, task.id, scope=AccountScope(owner_id="other")
    )
    assert denied["state"] == "not_found"
    flow.queue.return_value = True
    assert (await agents.retry_background_task(flow.db, task.id))["state"] == "Queued"
    assert (await agents.retry_background_task(flow.db, task.id))["alreadyActive"]
    assert flow.queue.await_count == 2
    assert (await agents.cancel_background_task(flow.db, task.id))["cancelledIds"] == [task.id]
    await agents.run_specialist({}, task.id)
    assert task.summary == "Cancelled"


async def test_briefing_finds_gap_after_overlapping_windows_and_honors_dismissal():
    from datetime import UTC, datetime, timedelta

    from app.db.models.life_os import JarvisNotification, JarvisTask, ScheduleWindow
    from app.services.proactive_assistant import build_daily_briefing_payload

    now = datetime(2026, 12, 21, 4, 30, tzinfo=UTC)
    settings = JarvisSettings(primaryTimezone="Asia/Kolkata")
    task = JarvisTask(
        title="Fix report",
        status="pending",
        dueDate=now - timedelta(days=1),
        estimatedMinutes=30,
        priority="high",
    )
    windows = [
        ScheduleWindow(name="Work", startTime="09:00", endTime="10:20", weekdays=["Mon"]),
        ScheduleWindow(name="Call", startTime="10:15", endTime="10:45", weekdays=["Mon"]),
    ]
    dismissed = []

    class BriefDb:
        async def execute(self, stmt):
            model = stmt.column_descriptions[0]["entity"]
            if model is JarvisSettings:
                return FakeResult(scalar=settings)
            if model is JarvisTask:
                assert {"done", "cancelled", "completed"} <= set(
                    next(iter(stmt.compile().params.values()))
                )
                return FakeResult(scalars_list=[task])
            if model is ScheduleWindow:
                return FakeResult(scalars_list=windows)
            if model is JarvisNotification:
                return FakeResult(scalars_list=dismissed)
            return FakeResult()

    db = BriefDb()
    plan = await build_daily_briefing_payload(db, now_utc=now)
    focus = plan["focusWindow"]
    assert (focus["start"], focus["end"], focus["title"]) == ("10:45", "11:15", "Fix report")
    settings.quietHoursEnabled = True
    settings.quietHoursStart = "09:30"
    settings.quietHoursEnd = "12:00"
    assert (await build_daily_briefing_payload(db, now_utc=now))["focusWindow"] is None
    settings.quietHoursEnabled = False
    dismissed.append("proactive:overdue_nudge:2026-12-21")
    after = await build_daily_briefing_payload(db, now_utc=now)
    assert after["focusWindow"] is None and not after["suggestions"]
    assert after["counts"]["overdueTasks"] == 1


async def test_late_worker_respects_explicit_memory_opt_out():
    from app.rag.memory_service import persist_turn_facts
    from app.rag.session_memory import distill_turn_memory

    db = WorkflowDb()
    prompt = "I live in Mysuru. Do not save this to memory."
    saved = await persist_turn_facts(
        db, scope=AccountScope(), session_id="a", message_id="m", user_prompt=prompt
    )
    distilled = await distill_turn_memory(
        db, session_id="a", user_prompt=prompt, assistant_reply="OK", tool_outputs={}
    )
    assert saved["reason"] == distilled["reason"] == "user_opt_out"
    assert not db.added and db.committed == 0
