"""Tests for Milestone M6 CandidateApplyProfile, Local Indian-IP Browser Router, CDP Screencast WS, and Workflow Tools."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.agents.workflow import run_jarvis_turn
from app.browser.local_runner import ScreencastThrottle
from app.browser.provider_router import (
    BrowserRouterError,
    select_browser_provider,
)
from app.browser.session_manager import (
    browser_latest_frame_key,
    create_browser_session,
    ensure_submit_proposal,
    publish_screencast_frame,
    send_session_command,
    validate_safe_target_url,
)
from app.core.security import (
    SESSION_COOKIE_NAME,
    AdminSessionPayload,
    create_session_token,
    encrypt_secret,
)
from app.db.models.jarvis import (
    BrowserProviderConfig,
    BrowserSession,
    JarvisProposal,
    JarvisSettings,
    ProviderSecret,
)
from app.db.models.v11 import CandidateApplyProfile, ObsidianNoteIndex
from app.db.session import get_db_session
from app.main import create_app
from app.router.model_factory import CompletionResult
from app.router.schema_normalizer import MAX_BOUND_TOOL_TOKENS, estimate_tool_schema_tokens
from app.services.candidate_profile import (
    apply_interview_answers,
    hydrate_candidate_profile_from_resume,
    resolve_deterministic_field_answer,
)
from tests.fakes import TEST_SECRET, FakeRedis
from tests.fakes import FakeResult as _FakeResult


@pytest.mark.asyncio
async def test_candidate_profile_hydration_scoring_and_qa(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    from app.core.config import get_settings

    get_settings.cache_clear()

    profile_row = CandidateApplyProfile(
        id="default",
        linksJson={"portfolio": "https://divyesh.mezudion.com"},
        narrativeBankJson={},
        customQaOverridesJson={},
    )

    class ProfileFakeDb:
        async def execute(self, stmt: object, params: object = None) -> _FakeResult:
            sql = str(stmt)
            if 'FROM "CandidateApplyProfile"' in sql:
                return _FakeResult(scalar=profile_row)
            return _FakeResult()

        def add(self, obj: object) -> None:
            return None

        async def commit(self) -> None:
            return None

        async def refresh(self, obj: object) -> None:
            return None

    db: Any = ProfileFakeDb()
    redis = FakeRedis()

    # 1. Resume auto-hydration populates identity & projects cleanly
    hydrated = await hydrate_candidate_profile_from_resume(
        db,
        {
            "fullName": "Divyesh Bakaraniya",
            "email": "divyesh@mezudion.com",
            "totalExperienceYears": 4.5,
            "experiences": [
                {"role": "Lead Full-Stack & AI Engineer", "company": "Mezudion", "isCurrent": True}
            ],
            "skills": [{"category": "Backend", "items": ["Python", "FastAPI", "Next.js"]}],
            "education": [{"degree": "B.Tech CS", "institution": "GTU", "year": "2021"}],
            "projects": [{"title": "JARVIS OS", "summary": "Sovereign AI OS"}],
        },
        redis,  # type: ignore[arg-type]
    )
    assert hydrated["fullName"] == "Divyesh Bakaraniya"
    assert hydrated["currentRole"] == "Lead Full-Stack & AI Engineer"
    assert hydrated["completenessScore"] < 100
    assert len(hydrated["missingQuestions"]) == 2
    assert hydrated["missingQuestions"][0]["field"] == "currentCtcInr"

    # 2. Interactive "Complete with JARVIS" answers fill missing fields & custom Q&A
    qa_res = await apply_interview_answers(
        db,
        {
            "currentCtcInr": "1500000",
            "expectedCtcTargetInr": "2400000",
            "noticePeriodDays": "15",
            "currentCity": "Bengaluru",
            "workMode": "hybrid",
            "workAuth": "Indian Citizen (Authorized)",
            "phone": "+91 9999988888",
            "linksJson.linkedin": "https://linkedin.com/in/divyesh",
            "linksJson.github": "https://github.com/divyesh",
            "narrativeBankJson.three_line_pitch": "Built sovereign AI OS.",
            "custom:Are you comfortable with 5-day WFO?": "Yes, for high-ownership founding teams.",
        },
        redis,  # type: ignore[arg-type]
    )
    assert qa_res["profile"]["completenessScore"] >= 90
    assert qa_res["isComplete"] is False or qa_res["profile"]["completenessScore"] >= 90

    # 3. Re-uploading a newer resume preserves manually confirmed CTC/Notice/Custom Q&A
    rehydrated = await hydrate_candidate_profile_from_resume(
        db,
        {
            "fullName": "Divyesh Bakaraniya",
            "email": "divyesh@mezudion.com",
            "totalExperienceYears": 5.0,
            "experiences": [{"role": "Principal AI Engineer", "company": "Mezudion"}],
        },
        redis,  # type: ignore[arg-type]
    )
    assert rehydrated["currentRole"] == "Principal AI Engineer"
    assert rehydrated["currentCtcInr"] == 1500000
    assert rehydrated["noticePeriodDays"] == 15
    assert (
        resolve_deterministic_field_answer(profile_row, "Are you comfortable with 5-day WFO?")
        == "Yes, for high-ownership founding teams."
    )
    assert resolve_deterministic_field_answer(profile_row, "Notice period in days") == "15"
    get_settings.cache_clear()


@pytest.mark.asyncio
async def test_hybrid_browser_provider_router_priority_and_failover(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    from app.core.config import get_settings

    get_settings.cache_clear()

    kill_switch = False
    active_local_sessions = 0
    secrets_map = {
        "kernel_api_key": encrypt_secret("kn_live_12345", TEST_SECRET),
        "anchor_api_key": encrypt_secret("an_live_12345", TEST_SECRET),
        "browserless_token": encrypt_secret("bl_live_12345", TEST_SECRET),
    }
    provider_configs = [
        BrowserProviderConfig(
            provider="kernel", enabled=True, priority=10, monthlyBudgetMicros=1000, spentMicros=100
        ),
        BrowserProviderConfig(
            provider="anchor", enabled=True, priority=20, monthlyBudgetMicros=1000, spentMicros=100
        ),
        BrowserProviderConfig(
            provider="browserless",
            enabled=True,
            priority=30,
            monthlyBudgetMicros=1000,
            spentMicros=100,
        ),
    ]

    class RouterFakeDb:
        async def execute(self, stmt: object, params: object = None) -> _FakeResult:
            sql = str(stmt)
            if 'FROM "JarvisSettings"' in sql:
                return _FakeResult(
                    scalar=JarvisSettings(id="default", browserKillSwitch=kill_switch)
                )
            if 'FROM "BrowserSiteConfig"' in sql:
                return _FakeResult(scalar=None)
            if 'count("BrowserSession".id)' in sql:
                return _FakeResult(scalar=active_local_sessions)
            if 'FROM "BrowserProviderConfig"' in sql:
                return _FakeResult(scalars_list=provider_configs)
            if 'FROM "ProviderSecret"' in sql:
                compiled = stmt.compile()  # type: ignore[attr-defined]
                for val in compiled.params.values():
                    if val in secrets_map:
                        enc = secrets_map[val]
                        return _FakeResult(
                            scalar=ProviderSecret(
                                provider=val,
                                ciphertext=enc.ciphertext,
                                iv=enc.iv,
                                authTag=enc.auth_tag,
                                lastFour=enc.last_four,
                            )
                        )
                return _FakeResult(scalar=None)
            return _FakeResult()

    db: Any = RouterFakeDb()
    redis = FakeRedis()

    # 1. Primary local Indian-IP selected at $0 when RAM <= 80% and idle
    d1 = await select_browser_provider(db, redis, site="naukri", ram_usage_pct=42.0)  # type: ignore[arg-type]
    assert d1.provider == "local_indian_ip"
    assert d1.execution_mode == "cdp"

    # 2. Fails over cleanly to kernel when RAM > 80%
    d2 = await select_browser_provider(db, redis, site="naukri", ram_usage_pct=86.0)  # type: ignore[arg-type]
    assert d2.provider == "kernel"
    assert d2.execution_mode == "remote_exec"

    # 3. Respects 85% monthly budget cutoff on kernel and fails over to anchor
    provider_configs[0].spentMicros = 900  # 90% >= 85%
    active_local_sessions = 1  # also tests concurrency saturation on local
    d3 = await select_browser_provider(db, redis, site="instahyre", ram_usage_pct=40.0)  # type: ignore[arg-type]
    assert d3.provider == "anchor"

    # 4. Kill switch blocks everything immediately
    kill_switch = True
    with pytest.raises(BrowserRouterError, match="kill switch"):
        await select_browser_provider(db, redis, site="naukri", ram_usage_pct=20.0)  # type: ignore[arg-type]
    get_settings.cache_clear()


@pytest.mark.asyncio
async def test_browser_session_lifecycle_ssrf_safety_proposals_and_screencast_ws(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    monkeypatch.setenv("OBSIDIAN_VAULT_PATH", str(tmp_path))
    from app.core.config import get_settings

    get_settings.cache_clear()

    # SSRF validation blocks private, loopback, metadata, credentials
    for bad in (
        "http://127.0.0.1:8000/admin",
        "http://169.254.169.254/latest/meta-data",
        "http://user:pass@jobs.example.com",
        "file:///etc/passwd",
    ):
        with pytest.raises(ValueError):
            validate_safe_target_url(bad)

    # Screencast throttle caps at <= 4 FPS (>= 250ms)
    throttle = ScreencastThrottle(min_interval_sec=0.25)
    assert throttle.should_emit(1.0) is True
    assert throttle.should_emit(1.1) is False
    assert throttle.should_emit(1.3) is True

    sessions_store: dict[str, BrowserSession] = {}
    proposals_store: dict[str, JarvisProposal] = {}
    notes_store: dict[str, ObsidianNoteIndex] = {}

    class BrowserFakeDb:
        async def execute(self, stmt: object, params: object = None) -> _FakeResult:
            sql = str(stmt)
            if 'FROM "JarvisSettings"' in sql:
                return _FakeResult(scalar=JarvisSettings(id="default", browserKillSwitch=False))
            if 'count("BrowserSession".id)' in sql:
                return _FakeResult(scalar=0)
            if 'FROM "BrowserSession"' in sql:
                compiled = stmt.compile()  # type: ignore[attr-defined]
                for v in compiled.params.values():
                    if v in sessions_store:
                        return _FakeResult(scalar=sessions_store[v])
                return _FakeResult(scalars_list=list(sessions_store.values()))
            if 'FROM "JarvisProposal"' in sql:
                compiled = stmt.compile()  # type: ignore[attr-defined]
                for v in compiled.params.values():
                    if v in proposals_store:
                        return _FakeResult(scalar=proposals_store[v])
                return _FakeResult(scalar=None)
            if 'FROM "ObsidianNoteIndex"' in sql:
                return _FakeResult(scalar=next(iter(notes_store.values()), None))
            return _FakeResult()

        def add(self, obj: object) -> None:
            if isinstance(obj, BrowserSession):
                if not getattr(obj, "id", None):
                    obj.id = f"bs_{len(sessions_store) + 1}"
                if not getattr(obj, "startedAt", None):
                    obj.startedAt = datetime.now(UTC)
                sessions_store[obj.id] = obj
            elif isinstance(obj, JarvisProposal):
                if not getattr(obj, "id", None):
                    obj.id = f"prop_{len(proposals_store) + 1}"
                proposals_store[obj.id] = obj
            elif isinstance(obj, ObsidianNoteIndex):
                notes_store[obj.relativePath] = obj

        async def commit(self) -> None:
            return None

        async def refresh(self, obj: object) -> None:
            return None

    fake_db: Any = BrowserFakeDb()
    redis = FakeRedis()

    created = await create_browser_session(
        fake_db,
        redis,  # type: ignore[arg-type]
        url="https://jobs.acme.dev/roles/ai-engineer",
        mode="job_apply",
        goal_prompt="Prepare AI Engineer application",
    )
    sid = created["session"]["id"]
    assert created["routeDecision"]["provider"] == "local_indian_ip"

    # Submit locked until review proposal exists
    with pytest.raises(ValueError, match="Submit stays locked"):
        await send_session_command(fake_db, redis, sid, "approve_submit")  # type: ignore[arg-type]

    # Queue review proposal, test interactive controls & Save to Obsidian
    prop = await ensure_submit_proposal(
        fake_db,
        redis,  # type: ignore[arg-type]
        sessions_store[sid],
        action_description="Submit application to Acme AI",
    )
    assert prop.kind == "browser_apply_submit"
    assert sessions_store[sid].status == "review"

    await send_session_command(fake_db, redis, sid, "takeover")  # type: ignore[arg-type]
    assert sessions_store[sid].status == "takeover"

    saved_obs = await send_session_command(fake_db, redis, sid, "save_to_obsidian")  # type: ignore[arg-type]
    assert saved_obs["obsidianNotePath"].startswith("02-Research/")
    assert (tmp_path / saved_obs["obsidianNotePath"]).exists()

    # Approve submit marks proposal approved and switches session state
    await send_session_command(fake_db, redis, sid, "approve_submit")  # type: ignore[arg-type]
    assert prop.status == "approved"

    # Seed latest screencast frame in Redis & test authenticated WebSocket /ws/browser/{id}
    await publish_screencast_frame(
        redis,  # type: ignore[arg-type]
        sid,
        "ZmFrZV9qcGVnX2J5dGVz",
        status="review",
    )
    assert redis.kv[browser_latest_frame_key(sid)] == "ZmFrZV9qcGVnX2J5dGVz"

    app = create_app()
    app.state.redis = redis

    async def _override_db() -> AsyncIterator[Any]:
        yield fake_db

    app.dependency_overrides[get_db_session] = _override_db
    client = TestClient(app)

    # Unauthenticated WS rejected cleanly with 4001
    with pytest.raises(WebSocketDisconnect), client.websocket_connect(f"/ws/browser/{sid}"):
        pass

    token = create_session_token(
        AdminSessionPayload(sub="adm_1", email="divyesh@example.com", name="Divyesh"),
        secret_override=TEST_SECRET,
    )
    client.cookies.set(SESSION_COOKIE_NAME, token)
    with client.websocket_connect(f"/ws/browser/{sid}") as ws:
        status_pkt = json.loads(ws.receive_text())
        assert status_pkt["type"] == "status"
        frame_pkt = json.loads(ws.receive_text())
        assert frame_pkt["type"] == "frame"
        assert frame_pkt["imageBase64"] == "ZmFrZV9qcGVnX2J5dGVz"

        ws.send_text(
            json.dumps({"action": "input", "input": {"type": "click", "x": 420, "y": 300}})
        )
        ack = json.loads(ws.receive_text())
        assert ack["type"] == "ack"
        assert ack["action"] == "input"
        assert ack["ok"] is True

    # Kill clears latest Redis frame key
    await send_session_command(fake_db, redis, sid, "kill")  # type: ignore[arg-type]
    assert sessions_store[sid].status == "stopped"
    assert browser_latest_frame_key(sid) not in redis.kv
    get_settings.cache_clear()


@pytest.mark.asyncio
async def test_langgraph_browser_tool_slice_and_profile_routes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    from app.core.config import get_settings

    get_settings.cache_clear()

    profile_row = CandidateApplyProfile(
        id="default",
        fullName="Divyesh Bakaraniya",
        currentCtcInr=1500000,
        linksJson={"portfolio": "https://divyesh.mezudion.com"},
        narrativeBankJson={},
        customQaOverridesJson={},
    )
    sessions_store: list[BrowserSession] = []

    class RouteFakeDb:
        async def execute(self, stmt: object, params: object = None) -> _FakeResult:
            sql = str(stmt)
            if 'FROM "CandidateApplyProfile"' in sql:
                return _FakeResult(scalar=profile_row)
            if 'FROM "JarvisSettings"' in sql:
                return _FakeResult(scalar=JarvisSettings(id="default", browserKillSwitch=False))
            if 'count("BrowserSession".id)' in sql:
                return _FakeResult(scalar=0)
            return _FakeResult()

        def add(self, obj: object) -> None:
            if isinstance(obj, BrowserSession):
                obj.id = f"bs_route_{len(sessions_store) + 1}"
                obj.startedAt = datetime.now(UTC)
                sessions_store.append(obj)
            elif getattr(obj, "id", None) is None:
                obj.id = "gen_1"  # type: ignore[attr-defined]
            if getattr(obj, "createdAt", None) is None:
                obj.createdAt = datetime.now(UTC)  # type: ignore[attr-defined]

        async def commit(self) -> None:
            return None

        async def refresh(self, obj: object) -> None:
            return None

    app = create_app()

    async def _override_db() -> AsyncIterator[RouteFakeDb]:
        yield RouteFakeDb()

    app.dependency_overrides[get_db_session] = _override_db
    client = TestClient(app)
    token = create_session_token(
        AdminSessionPayload(sub="adm_1", email="divyesh@example.com", name="Divyesh"),
        secret_override=TEST_SECRET,
    )
    client.cookies.set(SESSION_COOKIE_NAME, token)

    prof_get = client.get("/api/admin/preferences/apply-profile")
    assert prof_get.status_code == 200
    assert prof_get.json()["profile"]["fullName"] == "Divyesh Bakaraniya"

    prof_put = client.put(
        "/api/admin/preferences/apply-profile",
        json={"noticePeriodDays": 15, "workMode": "remote"},
    )
    assert prof_put.status_code == 200
    assert profile_row.noticePeriodDays == 15

    # Verify LangGraph turn binds browser + obsidian tools (<= 2200 tokens) and creates BrowserSession
    import app.agents.workflow as wf

    seen_tools: list[dict[str, Any]] = []
    call_idx = 0

    async def fake_completion(
        *,
        db: object,
        redis_client: object,
        profile: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        require_write_safe: bool = False,
        surface: str = "web",
        **kwargs: Any,
    ) -> CompletionResult:
        nonlocal call_idx
        call_idx += 1
        if call_idx == 1 and tools:
            seen_tools.extend(tools)
            assert estimate_tool_schema_tokens(tools) <= MAX_BOUND_TOOL_TOKENS
            return CompletionResult(
                text="",
                provider="gemini",
                model="gemini-4-hydrogen",
                tool_calls=[
                    {
                        "id": "call_br_1",
                        "function": {
                            "name": "browser_start_session",
                            "arguments": json.dumps(
                                {
                                    "url": "https://careers.acme.dev/ml-engineer",
                                    "mode": "job_apply",
                                    "goalPrompt": "Prepare application using profile",
                                }
                            ),
                        },
                    }
                ],
                input_tokens=15,
                output_tokens=20,
                latency_ms=10,
            )
        return CompletionResult(
            text="Opened live Indian-IP browser viewport for Acme Careers.",
            provider="gemini",
            model="gemini-4-hydrogen",
            tool_calls=[],
            input_tokens=20,
            output_tokens=10,
            latency_ms=8,
        )

    monkeypatch.setattr(wf, "run_routed_completion", fake_completion)

    turn = await run_jarvis_turn(
        RouteFakeDb(),  # type: ignore[arg-type]
        None,
        "Prepare job application form on https://careers.acme.dev/ml-engineer",
    )
    assert turn.specialist == "research"
    assert any(t["function"]["name"] == "browser_start_session" for t in seen_tools)
    assert "browser" in turn.mutated_domains
    assert len(sessions_store) == 1
    assert sessions_store[0].providerUsed == "local_indian_ip"
    get_settings.cache_clear()
