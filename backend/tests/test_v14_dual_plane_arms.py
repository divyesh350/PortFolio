"""JARVIS v14 dual-plane isolation and ARMS entitlement tests."""

from __future__ import annotations

from pathlib import Path


def test_0011_migration_revokes_tenant_role_on_owner_tables() -> None:
    text = (
        Path(__file__)
        .resolve()
        .parents[1]
        .joinpath("alembic/versions/0011_jarvis_v14_agentic_os.py")
        .read_text(encoding="utf-8")
    )
    assert 'REVOKE ALL ON TABLE "{tbl}" FROM jarvis_app' in text
    assert "OwnerDashboardConfig" in text
    assert "TO jarvis_owner_ops" in text


def test_arms_effort_cap_starter() -> None:
    from app.services.arms_entitlements import check_effort_level

    assert check_effort_level("starter", "xhigh").allowed is False
    assert check_effort_level("ultra", "xhigh").allowed is True


def test_skill_slug_path_jail_rejects_traversal() -> None:
    from app.skills.path_jail import assert_skill_reference

    try:
        assert_skill_reference("inbox-triage", "../../etc/passwd", tenant_id="default")
        raised = False
    except ValueError:
        raised = True
    assert raised is True


def test_owner_health_plane_tag() -> None:
    from app.owner_main import app

    routes = [getattr(r, "path", "") for r in app.routes]
    assert "/api/owner/health" in routes
