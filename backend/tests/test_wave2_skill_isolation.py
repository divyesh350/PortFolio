"""Wave 2: two-account JarvisSkill isolation regression.

Unscoped `select(JarvisSkill)` must not leak another owner's skills into
Skill Architect, schedule lookup, vault routers, or dashboard counts.
"""

from __future__ import annotations

import ast
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.core.utils import AccountScope, account_context
from app.db.models.skills_artifacts import JarvisSkill

BACKEND_APP = Path(__file__).resolve().parents[1] / "app"
OWNER_A = AccountScope(tenant_id="tenant-a", owner_id="owner-a")
OWNER_B = AccountScope(tenant_id="tenant-b", owner_id="owner-b")


def _skill(*, skill_id: str, slug: str, scope: AccountScope, pinned: bool = True) -> JarvisSkill:
    return JarvisSkill(
        id=skill_id,
        tenantId=scope.tenant_id,
        ownerId=scope.owner_id,
        slug=slug,
        name=slug.replace("-", " ").title(),
        description=f"{scope.owner_id} private skill",
        category="ops",
        vaultPath=f"90-Skills/{slug}/SKILL.md",
        isPinnedToDeck=pinned,
    )


def _sqlite_skills() -> tuple[Any, Session]:
    engine = create_engine("sqlite://")
    JarvisSkill.__table__.create(engine)
    session = Session(engine)
    session.add_all(
        [
            _skill(skill_id="skill-a", slug="daily-brief", scope=OWNER_A),
            _skill(skill_id="skill-b", slug="daily-brief", scope=OWNER_B),
            _skill(skill_id="skill-b-secret", slug="secret-b", scope=OWNER_B),
        ]
    )
    session.flush()
    return engine, session


def _async_db(session: Session) -> SimpleNamespace:
    return SimpleNamespace(execute=AsyncMock(side_effect=session.execute))


def _jarvis_skill_selects(path: Path) -> list[ast.Call]:
    tree = ast.parse(path.read_text(encoding="utf-8"))
    found: list[ast.Call] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if isinstance(func, ast.Name) and func.id == "select" and node.args:
            arg0 = node.args[0]
            if (isinstance(arg0, ast.Name) and arg0.id == "JarvisSkill") or (
                isinstance(arg0, ast.Call)
                and isinstance(arg0.func, ast.Attribute)
                and arg0.func.attr == "count"
                and arg0.args
                and isinstance(arg0.args[0], ast.Attribute)
                and isinstance(arg0.args[0].value, ast.Name)
                and arg0.args[0].value.id == "JarvisSkill"
            ):
                found.append(node)
    return found


def _call_source(path: Path, call: ast.Call) -> str:
    lines = path.read_text(encoding="utf-8").splitlines()
    start = max(0, call.lineno - 1)
    end = min(len(lines), (call.end_lineno or call.lineno) + 6)
    return "\n".join(lines[start:end])


def test_every_jarvis_skill_select_is_account_scoped() -> None:
    offenders: list[str] = []
    for path in BACKEND_APP.rglob("*.py"):
        for call in _jarvis_skill_selects(path):
            snippet = _call_source(path, call)
            if "owned(" not in snippet and "owned_skill" not in snippet:
                offenders.append(f"{path.relative_to(BACKEND_APP.parent)}:{call.lineno}")
    assert offenders == [], f"Unscoped JarvisSkill queries: {offenders}"


async def test_two_accounts_cannot_see_each_others_skills() -> None:
    _engine, session = _sqlite_skills()
    db = _async_db(session)
    from app.services.skill_queries import list_owned_skills, load_owned_skill_by_slug

    with account_context(OWNER_A.tenant_id, OWNER_A.owner_id):
        rows_a = await list_owned_skills(db, OWNER_A)
        brief_a = await load_owned_skill_by_slug(db, "daily-brief", OWNER_A)
        secret_a = await load_owned_skill_by_slug(db, "secret-b", OWNER_A)
    with account_context(OWNER_B.tenant_id, OWNER_B.owner_id):
        rows_b = await list_owned_skills(db, OWNER_B)
        brief_b = await load_owned_skill_by_slug(db, "daily-brief", OWNER_B)

    assert {row.id for row in rows_a} == {"skill-a"}
    assert {row.id for row in rows_b} == {"skill-b", "skill-b-secret"}
    assert brief_a is not None and brief_a.id == "skill-a"
    assert brief_b is not None and brief_b.id == "skill-b"
    assert secret_a is None
    session.close()


async def test_skill_architect_existing_slugs_are_owner_scoped(monkeypatch: Any) -> None:
    _engine, session = _sqlite_skills()
    db = _async_db(session)
    db.add = lambda obj: None
    db.commit = AsyncMock()
    db.refresh = AsyncMock()

    captured: dict[str, Any] = {}

    async def fake_llm(*_args: Any, **kwargs: Any) -> dict[str, Any]:
        captured["user_prompt"] = kwargs.get("user_prompt") or ""
        return {"text": '{"shouldSuggest": false}'}

    monkeypatch.setattr("app.services.skill_architect.call_llm", fake_llm)
    from app.services.skill_architect import maybe_suggest_skill_from_turn

    with account_context(OWNER_A.tenant_id, OWNER_A.owner_id):
        await maybe_suggest_skill_from_turn(
            db,  # type: ignore[arg-type]
            None,
            prompt="Research dental clinics without websites in Pune and save notes",
            agents_used=["research", "obsidian"],
            tool_outputs={"research": {"webResults": [{"title": "Clinic"}]}},
        )

    prompt = str(captured.get("user_prompt") or "")
    assert "daily-brief" in prompt
    assert "secret-b" not in prompt
    session.close()


async def test_schedule_skill_lookup_does_not_run_foreign_slug() -> None:
    _engine, session = _sqlite_skills()
    db = _async_db(session)
    from app.services.skill_queries import load_owned_skill_by_slug

    with account_context(OWNER_A.tenant_id, OWNER_A.owner_id):
        foreign = await load_owned_skill_by_slug(db, "secret-b", OWNER_A)
        own = (
            await db.execute(
                select(JarvisSkill).where(
                    JarvisSkill.slug == "daily-brief",
                    JarvisSkill.ownerId == OWNER_A.owner_id,
                    JarvisSkill.tenantId == OWNER_A.tenant_id,
                )
            )
        ).scalar_one_or_none()
    assert foreign is None
    assert own is not None and own.id == "skill-a"
    session.close()
