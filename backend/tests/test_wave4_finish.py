"""Wave 4 remaining: skill versions, Today freshness, Brain cap, mail sender."""

from __future__ import annotations

from pathlib import Path

from app.core.utils import AccountScope, account_context
from app.db.models.skills_artifacts import JarvisSkill, SkillVersion
from app.services.skill_learning import ensure_active_version, list_owned_versions

BACKEND_APP = Path(__file__).resolve().parents[1] / "app"
SCOPE = AccountScope(tenant_id="tenant-a", owner_id="owner-a")


class _Store:
    def __init__(self) -> None:
        self.rows: dict[type[object], list[object]] = {}

    def add(self, obj: object) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = f"id-{sum(len(v) for v in self.rows.values()) + 1}"  # type: ignore[attr-defined]
        self.rows.setdefault(type(obj), []).append(obj)

    async def flush(self) -> None:
        return None

    async def execute(self, stmt: object, params: object = None) -> object:
        del params
        from tests.fakes import FakeResult

        col_desc = getattr(stmt, "column_descriptions", None) or []
        if not col_desc:
            return FakeResult()
        entity = col_desc[0].get("entity")
        items = list(self.rows.get(entity, []))
        return FakeResult(scalar=items[0] if items else None, scalars_list=items)


def test_today_snapshot_declares_generated_at_and_card_states() -> None:
    source = (BACKEND_APP / "api" / "jarvis_routes" / "today.py").read_text(encoding="utf-8")
    assert '"generatedAt"' in source
    assert '"cards"' in source
    assert '"freshness"' in source


def test_brain_facts_cap_is_raised_above_100() -> None:
    memories = (BACKEND_APP / "api" / "brain_routes" / "memories.py").read_text(encoding="utf-8")
    query = (BACKEND_APP / "rag" / "memory_service.py").read_text(encoding="utf-8")
    assert "min(limit, 100)" not in memories
    assert "min(limit, 100)" not in query
    assert "250" in memories or "FACT_LIST_CAP" in memories


def test_mail_thread_snapshot_includes_sender_and_attachments() -> None:
    source = (BACKEND_APP / "services" / "mailbox.py").read_text(encoding="utf-8")
    assert '"sender"' in source or '"from"' in source
    assert "attachments" in source
    assert '"format": "full"' in source or "'format': 'full'" in source
    assert '"format": "metadata"' not in source


def test_today_gmail_card_is_not_always_ok() -> None:
    source = (BACKEND_APP / "api" / "jarvis_routes" / "today.py").read_text(encoding="utf-8")
    assert '"gmail": {\n            "status": "ok"' not in source
    assert "googleConnectedEmail" in source


async def test_list_owned_versions_is_account_scoped() -> None:
    db = _Store()
    skill = JarvisSkill(
        id="skill-a",
        tenantId=SCOPE.tenant_id,
        ownerId=SCOPE.owner_id,
        slug="daily-brief",
        name="Daily Brief",
        description="Morning brief",
        category="ops",
        vaultPath="90-Skills/daily-brief/SKILL.md",
    )
    db.add(skill)
    with account_context(SCOPE.tenant_id, SCOPE.owner_id):
        version = await ensure_active_version(db, skill, instructions="Read calendar.")  # type: ignore[arg-type]
        rows = await list_owned_versions(db, skill.id)  # type: ignore[arg-type]
    assert isinstance(version, SkillVersion)
    assert [row.id for row in rows] == [version.id]
    foreign = SkillVersion(
        id="foreign",
        skillId=skill.id,
        tenantId="tenant-b",
        ownerId="owner-b",
        version=9,
        instructionsHash="abc",
        manifest={},
        status="active",
    )
    db.add(foreign)
    with account_context(SCOPE.tenant_id, SCOPE.owner_id):
        scoped = await list_owned_versions(db, skill.id)  # type: ignore[arg-type]
    assert all(row.ownerId == SCOPE.owner_id for row in scoped)
    assert "foreign" not in {row.id for row in scoped}
