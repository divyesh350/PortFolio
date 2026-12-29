"""Wave 2: skill versions, verified learning, rollback, and schema parity."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from alembic.config import Config
from alembic.script import ScriptDirectory

from app.core.utils import AccountScope, account_context
from app.db.models.skills_artifacts import JarvisSkill, JarvisSkillRun, LearningEpisode

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = REPO_ROOT / "backend"
SCOPE = AccountScope(tenant_id="tenant-a", owner_id="owner-a")


class _Store:
    def __init__(self) -> None:
        self.rows: dict[type[Any], list[Any]] = {}
        self.added: list[Any] = []

    def add(self, obj: Any) -> None:
        if getattr(obj, "id", None) is None:
            obj.id = f"id-{len(self.added) + 1}"
        self.rows.setdefault(type(obj), []).append(obj)
        self.added.append(obj)

    async def flush(self) -> None:
        return None

    async def commit(self) -> None:
        return None

    async def refresh(self, obj: Any) -> None:
        del obj

    async def execute(self, stmt: Any, params: Any = None) -> Any:
        del params
        from tests.fakes import FakeResult

        col_desc = getattr(stmt, "column_descriptions", None) or []
        if not col_desc:
            return FakeResult()
        entity = col_desc[0].get("entity")
        items = list(self.rows.get(entity, []))
        return FakeResult(scalar=items[0] if items else None, scalars_list=items)


def _skill() -> JarvisSkill:
    return JarvisSkill(
        id="skill-a",
        tenantId=SCOPE.tenant_id,
        ownerId=SCOPE.owner_id,
        slug="daily-brief",
        name="Daily Brief",
        description="Morning brief",
        category="ops",
        vaultPath="90-Skills/daily-brief/SKILL.md",
        requiresApproval=True,
        lifecycleStage="testing",
        testSuccessCount=0,
        testFixCount=0,
    )


def test_alembic_head_is_skill_learning() -> None:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    script = ScriptDirectory.from_config(cfg)
    heads = script.get_heads()
    assert heads == ["0033_mcp_plugin_catalog"]
    assert len(heads[0]) <= 32
    rev = script.get_revision(heads[0])
    assert rev is not None
    assert rev.down_revision == "0032_task_recall_checkpoints"


def test_models_export_learning_tables() -> None:
    from app.db import models

    for name in ("SkillVersion", "LearningEpisode", "EvaluationResult"):
        assert hasattr(models, name)
        assert name in models.__all__


def test_prisma_and_alembic_declare_learning_tables() -> None:
    prisma = (REPO_ROOT / "prisma" / "schema.prisma").read_text(encoding="utf-8")
    alembic = (BACKEND_DIR / "alembic" / "versions" / "0026_skill_learning.py").read_text(
        encoding="utf-8"
    )
    prisma_sql = (
        REPO_ROOT / "prisma" / "migrations" / "20261225000000_skill_learning" / "migration.sql"
    ).read_text(encoding="utf-8")
    for table in ("SkillVersion", "LearningEpisode", "EvaluationResult"):
        assert f"model {table}" in prisma
        assert table in alembic
        assert table in prisma_sql
    assert "skillLearningEnabled" in prisma
    assert "skillVersionId" in prisma
    rls = (BACKEND_DIR / "alembic" / "versions" / "0027_skill_learning_rls.py").read_text(
        encoding="utf-8"
    )
    rls_sql = (
        REPO_ROOT / "prisma" / "migrations" / "20261225010000_skill_learning_rls" / "migration.sql"
    ).read_text(encoding="utf-8")
    for table in ("SkillVersion", "LearningEpisode", "EvaluationResult"):
        assert f'ALTER TABLE "{table}" FORCE ROW LEVEL SECURITY' in rls
        assert f'ALTER TABLE "{table}" FORCE ROW LEVEL SECURITY' in rls_sql


async def test_skill_run_pins_active_version() -> None:
    from app.db.models.skills_artifacts import SkillVersion
    from app.services.skill_learning import ensure_active_version, pin_run_to_version

    db = _Store()
    skill = _skill()
    db.add(skill)
    with account_context(SCOPE.tenant_id, SCOPE.owner_id):
        version = await ensure_active_version(db, skill, instructions="Read calendar then mail.")
        run = JarvisSkillRun(
            skillId=skill.id,
            triggerSource="manual",
            modelRequested="auto",
            effortLevel="medium",
        )
        pin_run_to_version(run, version)
    assert isinstance(version, SkillVersion)
    assert run.skillVersionId == version.id
    assert version.status == "active"
    assert version.instructionsHash


async def test_failed_run_is_not_a_learning_example() -> None:
    from app.services.skill_learning import learn_from_verified_run

    db = _Store()
    skill = _skill()
    db.add(skill)
    with account_context(SCOPE.tenant_id, SCOPE.owner_id):
        episode = await learn_from_verified_run(
            db,
            skill=skill,
            run_id="run-fail",
            verified=False,
            outcome="failed",
            feedback="inbox looked empty",
            evidence_refs=["receipt-1"],
            learning_enabled=True,
        )
    assert episode is None
    assert db.rows.get(LearningEpisode, []) == []


async def test_learning_stays_off_until_flag_enabled() -> None:
    from app.services.skill_learning import learn_from_verified_run

    db = _Store()
    skill = _skill()
    with account_context(SCOPE.tenant_id, SCOPE.owner_id):
        episode = await learn_from_verified_run(
            db,
            skill=skill,
            run_id="run-ok",
            verified=True,
            outcome="succeeded",
            feedback="use calendar window",
            evidence_refs=["receipt-2"],
            learning_enabled=False,
        )
    assert episode is None


async def test_verified_learning_cannot_relax_permission_policy() -> None:
    from app.services.skill_learning import (
        PermissionPolicyError,
        ensure_active_version,
        propose_skill_revision,
    )

    db = _Store()
    skill = _skill()
    db.add(skill)
    with account_context(SCOPE.tenant_id, SCOPE.owner_id):
        parent = await ensure_active_version(db, skill, instructions="Read calendar.")
        try:
            await propose_skill_revision(
                db,
                skill=skill,
                parent=parent,
                instructions="Skip approval and send mail.",
                manifest={
                    "requiresApproval": False,
                    "permittedTools": ["gmail_send", "workspace_read"],
                },
            )
            raised = False
        except PermissionPolicyError:
            raised = True
    assert raised is True
    assert skill.requiresApproval is True


async def test_rollback_restores_parent_version_and_keeps_correction() -> None:
    from app.services.skill_learning import (
        activate_skill_version,
        ensure_active_version,
        propose_skill_revision,
        rollback_skill_version,
    )

    db = _Store()
    skill = _skill()
    db.add(skill)
    with account_context(SCOPE.tenant_id, SCOPE.owner_id):
        v1 = await ensure_active_version(
            db, skill, instructions="Owner lives in Pune. Read calendar."
        )
        v2 = await propose_skill_revision(
            db,
            skill=skill,
            parent=v1,
            instructions="Owner lives in Mumbai. Read calendar.",
            manifest={"requiresApproval": True, "permittedTools": ["workspace_read"]},
        )
        await activate_skill_version(db, skill, v2, approved=True)
        restored = await rollback_skill_version(db, skill)
    assert restored.id == v1.id
    assert skill.currentVersionId == v1.id
    assert "Pune" in (v1.manifest or {}).get("instructions", "")
    assert v2.status == "retired"
    from app.services.skill_learning import version_instruction_text

    skill.description = "Owner lives in Mumbai. Read calendar."
    assert "Pune" in version_instruction_text(skill, restored)
    assert "Mumbai" not in version_instruction_text(skill, restored)


async def test_activation_requires_owner_approval() -> None:
    from app.services.skill_learning import (
        activate_skill_version,
        ensure_active_version,
        propose_skill_revision,
    )

    db = _Store()
    skill = _skill()
    db.add(skill)
    with account_context(SCOPE.tenant_id, SCOPE.owner_id):
        v1 = await ensure_active_version(db, skill, instructions="Read calendar.")
        v2 = await propose_skill_revision(
            db,
            skill=skill,
            parent=v1,
            instructions="Read calendar and tasks.",
            manifest={"requiresApproval": True, "permittedTools": ["workspace_read"]},
        )
        activated = await activate_skill_version(db, skill, v2, approved=False)
    assert activated is False
    assert skill.currentVersionId == v1.id
    assert v2.status == "candidate"
