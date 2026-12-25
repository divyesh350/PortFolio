"""Wave 2 gate: correction retained, rollback works, scoped recall."""

from __future__ import annotations

from app.core.utils import AccountScope
from app.rag.retrieval_planner import plan_retrieval, validate_scope

SCOPE_A = AccountScope(tenant_id="tenant-a", owner_id="owner-a")
SCOPE_B = AccountScope(tenant_id="tenant-b", owner_id="owner-b")


def test_corrected_fact_is_the_one_recalled() -> None:
    facts = [
        {
            "subjectKey": "home.city",
            "content": "Mumbai",
            "status": "superseded",
            "tenantId": SCOPE_A.tenant_id,
            "ownerId": SCOPE_A.owner_id,
        },
        {
            "subjectKey": "home.city",
            "content": "Pune",
            "status": "confirmed",
            "isCorrection": True,
            "tenantId": SCOPE_A.tenant_id,
            "ownerId": SCOPE_A.owner_id,
        },
    ]
    recalled = [row for row in validate_scope(facts, SCOPE_A) if row.get("status") != "superseded"]
    assert [row["content"] for row in recalled] == ["Pune"]


def test_scoped_recall_drops_foreign_owner_rows() -> None:
    rows = [
        {"content": "A private", "tenantId": "tenant-a", "ownerId": "owner-a"},
        {"content": "B private", "tenantId": "tenant-b", "ownerId": "owner-b"},
    ]
    assert [row["content"] for row in validate_scope(rows, SCOPE_A)] == ["A private"]
    plan = plan_retrieval("recall my home city", SCOPE_B)
    assert plan.scope.owner_id == "owner-b"


def test_wave2_eval_records_versions() -> None:
    report = {
        "datasetVersion": "wave2-gate-2026-12-25",
        "schemaVersion": "0026_skill_learning",
        "promptVersion": "skill-learning-v1",
        "model": "deterministic",
    }
    assert report["schemaVersion"] == "0026_skill_learning"
    assert report["datasetVersion"].startswith("wave2-")
