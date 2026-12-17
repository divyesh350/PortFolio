"""Tests for JARVIS v16: Encrypted Secrets Vault, Free-First LLM Router, Approval-Gated CRUD, Skill Architect, Agent Routing, and 4-Provider Browser/Cookie Vault."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from app.browser.providers import list_browser_provider_options
from app.browser.session_manager import store_cookies_in_vault
from app.db.models.jarvis import (
    BrowserProviderConfig,
    JarvisProposal,
    JarvisSettings,
    ProviderSecret,
    SessionVaultEntry,
)
from app.db.models.life_os import JarvisTask, WorkspaceProject
from app.db.models.skills_artifacts import JarvisSkill
from app.services.agent_registry import route_prompt_to_agents
from app.services.life_os_crud import execute_crud_proposal, queue_crud_proposal
from app.services.llm_router import select_candidate_models
from app.services.secrets import resolve_secret, upsert_secret
from app.services.skill_architect import materialize_skill_from_proposal
from tests.fakes import TEST_SECRET, FakeRedis, FakeResult


class _InMemSession:
    """Lightweight async session double supporting select/add/delete/commit."""

    def __init__(self, rows: dict[type[Any], list[Any]] | None = None) -> None:
        self.rows = rows or {}
        self.added: list[Any] = []
        self.deleted: list[Any] = []

    def add(self, obj: Any) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = f"id-{len(self.added) + 1}"
        if hasattr(obj, "createdAt") and getattr(obj, "createdAt", None) is None:
            obj.createdAt = datetime.now(UTC)
        if hasattr(obj, "updatedAt") and getattr(obj, "updatedAt", None) is None:
            obj.updatedAt = datetime.now(UTC)
        self.rows.setdefault(type(obj), []).append(obj)
        self.added.append(obj)

    async def delete(self, obj: Any) -> None:
        self.deleted.append(obj)
        lst = self.rows.get(type(obj), [])
        if obj in lst:
            lst.remove(obj)

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        return None

    async def refresh(self, obj: Any) -> None:
        del obj
        return None

    async def execute(self, stmt: Any, params: Any = None) -> FakeResult:
        del params
        col_desc = getattr(stmt, "column_descriptions", None) or []
        if col_desc:
            entity = col_desc[0].get("entity")
            items = list(self.rows.get(entity, []))
            return FakeResult(scalar=items[0] if items else None, scalars_list=items)
        return FakeResult(scalar=None, scalars_list=[])


async def test_encrypted_secret_vault_roundtrip_and_env_fallback(monkeypatch: Any) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    monkeypatch.setenv("GROQ_API_KEY", "gsk_env_fallback_1234")
    db = _InMemSession()

    # Falls back to .env when DB empty
    assert await resolve_secret(db, "groq") == "gsk_env_fallback_1234"  # type: ignore[arg-type]

    # DB encrypted override takes precedence
    saved = await upsert_secret(db, "groq", "gsk_db_override_9999")  # type: ignore[arg-type]
    assert saved["source"] == "db"
    assert saved["lastFour"] == "9999"
    assert await resolve_secret(db, "groq") == "gsk_db_override_9999"  # type: ignore[arg-type]
    assert len(db.rows[ProviderSecret]) == 1


async def test_llm_router_free_first_rotation_and_cooldown(monkeypatch: Any) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "AIza_test_gemini")
    monkeypatch.setenv("GROQ_API_KEY", "gsk_test_groq")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-openai")

    redis = FakeRedis(alive=True)
    db = _InMemSession(
        {JarvisSettings: [JarvisSettings(id="singleton", llmRotationPolicy="free_first_best")]}
    )

    candidates, keys = await select_candidate_models(db, redis, agent_id="auto")  # type: ignore[arg-type]
    assert set(keys.keys()) == {"gemini", "groq", "openai"}
    # Legacy free-first setting is now strict: paid keys remain configured, never routed.
    assert candidates and all(m.tier == "free" for m in candidates)
    assert not any(m.provider == "openai" for m in candidates)

    # Cooldown excludes a rate-limited model
    top_model = candidates[0]
    await redis.set(f"jarvis:llm:cooldown:{top_model.provider}:{top_model.model_id}", "1", ex=60)
    rotated, _ = await select_candidate_models(db, redis, agent_id="auto")  # type: ignore[arg-type]
    assert all(m.model_id != top_model.model_id for m in rotated)


async def test_approval_gated_life_os_crud_proposal_and_execution() -> None:
    db = _InMemSession()
    queued = await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="project",
        operation="create",
        data={"title": "AI Agency Launch", "priority": "high"},
    )
    assert queued["status"] == "pending"
    assert len(db.rows.get(WorkspaceProject, [])) == 0  # Not mutated before approval!

    prop = db.rows[JarvisProposal][0]
    res = await execute_crud_proposal(db, prop)  # type: ignore[arg-type]
    assert res["operation"] == "create"
    assert len(db.rows[WorkspaceProject]) == 1
    assert db.rows[WorkspaceProject][0].title == "AI Agency Launch"

    # Also test task create
    await queue_crud_proposal(
        db,  # type: ignore[arg-type]
        entity="task",
        operation="create",
        data={"title": "Call 5 dental clinics", "priority": "high"},
    )
    tprop = db.rows[JarvisProposal][1]
    tres = await execute_crud_proposal(db, tprop)  # type: ignore[arg-type]
    assert tres["entity"] == "task"
    assert db.rows[JarvisTask][0].title == "Call 5 dental clinics"


async def test_materialize_skill_from_proposal(tmp_path: Any, monkeypatch: Any) -> None:
    monkeypatch.setenv("OBSIDIAN_VAULT_PATH", str(tmp_path))
    from app.core.config import get_settings

    get_settings.cache_clear()
    db = _InMemSession()
    prop = JarvisProposal(
        source="skill_architect",
        kind="skill_create",
        summary="Create reusable skill: Local Lead Finder",
        payload={
            "slug": "local-lead-finder",
            "name": "Local Lead Finder",
            "category": "research",
            "description": "Find businesses without websites in a target city.",
            "instructions": "Run Google Places check and save to Obsidian.",
            "preferredAgent": "research",
            "inputParams": ["niche", "city"],
        },
        payloadHash="abc",
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=24),
    )
    res = await materialize_skill_from_proposal(db, prop)  # type: ignore[arg-type]
    assert res["ok"] is True
    assert len(db.rows[JarvisSkill]) == 1
    assert (tmp_path / "90-Skills" / "local-lead-finder" / "SKILL.md").is_file()
    get_settings.cache_clear()


def test_agent_registry_routing() -> None:
    assert route_prompt_to_agents("Open browser to linkedin.com", "auto")[0] == "browser"
    assert "gmail" in route_prompt_to_agents("Check if any Gmail emails need my attention", "auto")
    assert "research" in route_prompt_to_agents(
        "Find dental clinics without website in Pune", "auto"
    )
    assert route_prompt_to_agents("anything", "obsidian") == ["obsidian"]


async def test_browser_providers_and_portable_cookie_vault(monkeypatch: Any) -> None:
    monkeypatch.setenv("AUTH_SECRET", TEST_SECRET)
    monkeypatch.setenv("ANCHOR_API_KEY", "anch_test_123")
    from app.core.config import get_settings

    get_settings.cache_clear()
    db = _InMemSession({BrowserProviderConfig: []})

    stored = await store_cookies_in_vault(
        db,  # type: ignore[arg-type]
        site="linkedin.com",
        domain_filter=".linkedin.com",
        cookies=[
            {"name": "li_at", "value": "secret_cookie", "domain": ".linkedin.com", "path": "/"}
        ],
        provider_name="docker_chromium",
    )
    assert stored["ok"] is True
    assert stored["cookieCount"] == 1
    assert len(db.rows[SessionVaultEntry]) == 1

    opts = await list_browser_provider_options(db, site="linkedin.com", session_kind="job_apply")  # type: ignore[arg-type]
    ids = {o["id"]: o for o in opts["options"]}
    assert set(ids.keys()) == {"docker_chromium", "browserless", "anchor", "kernel"}
    assert ids["anchor"]["configured"] is True
    assert opts["recommended"] == "docker_chromium"
    assert opts["hasSavedCookies"] is True
    get_settings.cache_clear()
