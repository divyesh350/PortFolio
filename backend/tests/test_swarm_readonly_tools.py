"""Swarm planner keeps specialist IDs and workers can run read-only tools."""

from types import SimpleNamespace

from app.services.swarm.planner import parse_plan_payload
from app.services.swarm.runner import _output_ok, _run_worker
from app.services.swarm.store import serialize_swarm
from app.services.swarm.types import ALLOWED_AGENT_IDS, SwarmPlan, SwarmStepPlan


def test_planner_keeps_workspace_and_life_os_ids() -> None:
    payload = {
        "steps": [
            {
                "key": "cal",
                "agentId": "workspace",
                "objective": "Read calendar",
                "brief": "Count today's events",
                "outputFormat": "notes",
                "doneWhen": "count listed",
                "dependsOn": [],
            },
            {
                "key": "life",
                "agentId": "life_os",
                "objective": "Read tasks",
                "brief": "Count open tasks",
                "outputFormat": "notes",
                "doneWhen": "count listed",
                "dependsOn": [],
            },
        ]
    }
    plan = parse_plan_payload(payload, prompt="calendar and tasks", prohibitions=())
    assert plan is not None
    assert [step.agent_id for step in plan.steps] == ["workspace", "life_os"]
    assert "workspace" in ALLOWED_AGENT_IDS
    assert "gmail" in ALLOWED_AGENT_IDS


def test_unknown_agent_is_not_rewritten_to_research() -> None:
    payload = {
        "steps": [
            {
                "key": "a",
                "agentId": "spaceship",
                "objective": "Nope",
                "brief": "Do a thing",
                "outputFormat": "notes",
                "doneWhen": "done",
                "dependsOn": [],
            },
            {
                "key": "b",
                "agentId": "research",
                "objective": "Ok",
                "brief": "Research",
                "outputFormat": "notes",
                "doneWhen": "done",
                "dependsOn": [],
            },
        ]
    }
    plan = parse_plan_payload(payload, prompt="x", prohibitions=())
    assert plan is not None
    assert plan.steps[0].agent_id == "spaceship"


async def test_short_arithmetic_is_accepted() -> None:
    add = SwarmStepPlan(
        key="add",
        agent_id="conversation",
        objective="Add",
        brief="What is 19 + 23?",
        output_format="number",
        done_when="42",
    )
    mul = SwarmStepPlan(
        key="mul",
        agent_id="conversation",
        objective="Multiply",
        brief="What is 7 * 18?",
        output_format="number",
        done_when="126",
    )
    scope = SimpleNamespace(tenant_id="default", owner_id="default")
    settings = SimpleNamespace(noul_threshold=0.5)
    assert (
        await _output_ok(
            None,  # type: ignore[arg-type]
            None,
            scope=scope,  # type: ignore[arg-type]
            step=add,
            output="42",
            sources=[],
            settings=settings,  # type: ignore[arg-type]
        )
        is True
    )
    assert (
        await _output_ok(
            None,  # type: ignore[arg-type]
            None,
            scope=scope,  # type: ignore[arg-type]
            step=mul,
            output="126",
            sources=[],
            settings=settings,  # type: ignore[arg-type]
        )
        is True
    )


async def test_life_os_and_workspace_workers_invoke_reads(monkeypatch) -> None:
    seen: dict[str, object] = {}

    async def fake_life(db, redis_client=None, **kwargs):
        seen["life"] = True
        return {
            "counts": {"tasksOpen": 1},
            "tasks": [{"title": "Pay rent", "status": "open"}],
        }

    async def fake_settings(db):
        return SimpleNamespace(primaryTimezone="Asia/Kolkata")

    async def fake_calendar(db, resource, start, end):
        seen["workspace"] = resource
        return {"events": [{"summary": "Standup"}]}

    async def fake_llm(*args, **kwargs):
        seen["prompt"] = kwargs.get("user_prompt") or (args[3] if len(args) > 3 else "")
        return {"text": "ok notes from tools", "model": "test"}

    monkeypatch.setattr("app.services.swarm.runner.read_life_os_snapshot", fake_life)
    monkeypatch.setattr("app.services.swarm.runner.get_jarvis_settings", fake_settings)
    monkeypatch.setattr("app.services.swarm.runner.work.google_read", fake_calendar)
    monkeypatch.setattr("app.services.swarm.runner.call_llm", fake_llm)

    plan = SwarmPlan(
        steps=(
            SwarmStepPlan(
                key="life",
                agent_id="life_os",
                objective="Count tasks",
                brief="Count open tasks",
                output_format="notes",
                done_when="count listed",
            ),
        ),
        prompt="count tasks",
    )
    text, sources, model, receipts = await _run_worker(
        None,  # type: ignore[arg-type]
        None,
        plan=plan,
        step=plan.steps[0],
        assigned=None,
        prior={},
    )
    assert seen.get("life") is True
    assert "life_os_read" in sources
    assert model == "deterministic"
    assert "1" in text
    assert "life_os_read" in text
    assert receipts and receipts[0].tool == "life_os_read"

    cal_step = SwarmStepPlan(
        key="cal",
        agent_id="workspace",
        objective="Read calendar",
        brief="Count today's events",
        output_format="notes",
        done_when="count listed",
    )
    cal_text, cal_sources, cal_model, cal_receipts = await _run_worker(
        None,  # type: ignore[arg-type]
        None,
        plan=SwarmPlan(steps=(cal_step,), prompt="calendar"),
        step=cal_step,
        assigned=None,
        prior={},
    )
    assert seen.get("workspace") == "calendar"
    assert any(item.startswith("workspace_read") for item in cal_sources)
    assert cal_model == "deterministic"
    assert "1" in cal_text
    assert "Standup" in cal_text
    assert cal_receipts and cal_receipts[0].tool == "workspace_read"


async def test_unknown_agent_fails_without_rewriting() -> None:
    step = SwarmStepPlan(
        key="x",
        agent_id="spaceship",
        objective="Nope",
        brief="Do a thing",
        output_format="notes",
        done_when="done",
    )
    text, sources, model, receipts = await _run_worker(
        None,  # type: ignore[arg-type]
        None,
        plan=SwarmPlan(steps=(step,), prompt="x"),
        step=step,
        assigned=None,
        prior={},
    )
    assert text == ""
    assert sources == []
    assert model == "unknown_agent"
    assert receipts == []


async def test_retry_clears_previous_output(monkeypatch) -> None:
    from app.api.jarvis_routes import swarms as swarm_routes

    step = SimpleNamespace(
        stepKey="s1",
        kind="conversation",
        status="failed",
        attempt=2,
        errorCode="weak_output",
        outputJson={"text": "7", "errorMessage": "weak_output"},
        dependsOnJson=[],
        inputJson={"objective": "Add", "brief": "19+23"},
        checkpointJson={},
        startedAt=None,
        completedAt=None,
    )
    run = SimpleNamespace(
        id="run-1",
        steps=[step],
        status="failed",
        phase="failed",
        leaseExpiresAt="soon",
        sessionId=None,
        title="Swarm",
        errorMessage=None,
        createdAt=None,
        updatedAt=None,
        prohibitionsJson=[],
        lastCheckpointJson={},
        filtersJson={},
    )

    async def fake_load(db, swarm_id, scope=None):
        return run

    async def fake_enqueue(name, run_id):
        return True

    async def fake_publish(redis_client, current):
        return None

    class FakeDb:
        async def commit(self):
            return None

    monkeypatch.setattr(swarm_routes, "load_swarm", fake_load)
    monkeypatch.setattr(swarm_routes, "enqueue_arq_job", fake_enqueue)
    monkeypatch.setattr(swarm_routes, "publish_swarm_update", fake_publish)
    monkeypatch.setattr(swarm_routes, "get_redis", lambda request: None)
    monkeypatch.setattr(swarm_routes, "resolve_account_scope", lambda: None)

    payload = await swarm_routes.retry_swarm_step(
        "run-1",
        "s1",
        SimpleNamespace(),  # type: ignore[arg-type]
        None,  # type: ignore[arg-type]
        FakeDb(),  # type: ignore[arg-type]
    )
    assert step.outputJson is None
    assert step.errorCode is None
    assert payload["ok"] is True


def test_serialize_includes_error_message() -> None:
    step = SimpleNamespace(
        stepKey="s1",
        kind="workspace",
        status="failed",
        attempt=2,
        dependsOnJson=[],
        inputJson={"objective": "Read calendar", "brief": "today"},
        outputJson={"text": "nope", "errorMessage": "weak_output"},
        checkpointJson={},
        errorCode="weak_output",
        startedAt=None,
        completedAt=None,
    )
    run = SimpleNamespace(
        id="run-1",
        sessionId=None,
        title="Swarm",
        status="failed",
        phase="failed",
        errorMessage=None,
        createdAt=None,
        updatedAt=None,
        prohibitionsJson=[],
        lastCheckpointJson={},
        filtersJson={},
        steps=[step],
    )
    payload = serialize_swarm(run)  # type: ignore[arg-type]
    assert payload["steps"][0]["error"] == "weak_output"
    assert payload["steps"][0]["errorMessage"] == "weak_output"
