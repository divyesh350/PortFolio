"""
File: test_v13_phase1_owner_hq.py
Description: Verify JARVIS v13 Phase 1 PLATFORM_KEK envelope encryption, OwnerAuditLog chain,
             FORCE RLS migration lint, and Owner HQ passkey step-up guards.

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest
from cryptography.exceptions import InvalidTag
from fastapi.testclient import TestClient

from app.core.security import OWNER_SESSION_COOKIE_NAME, OwnerSessionPayload, create_owner_token
from app.db.models import Base
from app.db.models.platform import OwnerAuditLog
from app.owner_main import app as owner_app
from app.services.platform_ops import (
    compute_audit_row_hash,
    decrypt_platform_secret,
    encrypt_platform_secret,
    verify_audit_chain_rows,
)

TEST_KEK = "k" * 40
WRONG_KEK = "w" * 40


def test_platform_kek_envelope_round_trip_and_wrong_kek_rejection() -> None:
    """PlatformSecret envelope encryption must round-trip and reject wrong KEK."""
    env = encrypt_platform_secret("rzp_live_secret_12345", kek_override=TEST_KEK)
    assert env.last_four == "2345"
    assert env.ciphertext != "rzp_live_secret_12345"
    assert decrypt_platform_secret(env, kek_override=TEST_KEK) == "rzp_live_secret_12345"

    with pytest.raises(InvalidTag):
        decrypt_platform_secret(env, kek_override=WRONG_KEK)


def test_owner_audit_chain_verifies_and_detects_tampering() -> None:
    """OwnerAuditLog hash chain must verify intact rows and catch any mutation."""
    t1 = datetime(2026, 12, 10, 10, 0, tzinfo=UTC)
    t2 = datetime(2026, 12, 10, 10, 5, tzinfo=UTC)

    h1 = compute_audit_row_hash(
        prev_hash="GENESIS",
        actor="owner@mezudion.com",
        action="flag.update",
        target="browser_enabled",
        details_json={"enabled": False},
        created_at=t1,
    )
    h2 = compute_audit_row_hash(
        prev_hash=h1,
        actor="owner@mezudion.com",
        action="tenant.suspend",
        target="tenant_123",
        details_json={},
        created_at=t2,
    )

    r1 = OwnerAuditLog(
        id="a1",
        actor="owner@mezudion.com",
        action="flag.update",
        target="browser_enabled",
        detailsJson={"enabled": False},
        prevHash="GENESIS",
        rowHash=h1,
        createdAt=t1,
    )
    r2 = OwnerAuditLog(
        id="a2",
        actor="owner@mezudion.com",
        action="tenant.suspend",
        target="tenant_123",
        detailsJson={},
        prevHash=h1,
        rowHash=h2,
        createdAt=t2,
    )

    ok, count = verify_audit_chain_rows([r1, r2])
    assert ok is True
    assert count == 2

    # Tamper with r1 action
    r1.action = "flag.tampered"
    ok_tampered, bad_idx = verify_audit_chain_rows([r1, r2])
    assert ok_tampered is False
    assert bad_idx == 0


def test_every_tenant_scoped_model_has_force_rls_in_migrations() -> None:
    """CI lint: every SQLAlchemy table with `tenantId` must have FORCE ROW LEVEL SECURITY."""
    migrations_dir = Path(__file__).resolve().parents[1] / "alembic" / "versions"
    m0005 = (migrations_dir / "0005_jarvis_v12_m4_multitenant_rls.py").read_text(encoding="utf-8")
    all_v13_migrations = "\n".join(
        p.read_text(encoding="utf-8") for p in sorted(migrations_dir.glob("000[6-9]_*.py"))
    )
    m0010 = (migrations_dir / "0010_jarvis_v13_agentic_os.py").read_text(encoding="utf-8")
    m0011 = (migrations_dir / "0011_jarvis_v14_agentic_os.py").read_text(encoding="utf-8")
    m0012 = (migrations_dir / "0012_jarvis_v15_flagship_os.py").read_text(encoding="utf-8")
    all_v13_migrations = f"{all_v13_migrations}\n{m0010}\n{m0011}\n{m0012}"

    # Platform telemetry rollups (§10.1) are content-free and readable by jarvis_owner_ops.
    telemetry_rollups = {"TenantUsageDaily", "TenantHealth", "TenantCost"}

    for table in Base.metadata.tables.values():
        if "tenantId" not in table.c or table.name in telemetry_rollups:
            continue
        name = table.name
        in_0005 = f'"{name}"' in m0005 and "FORCE ROW LEVEL SECURITY" in m0005
        in_v13 = f'ALTER TABLE "{name}" FORCE ROW LEVEL SECURITY' in all_v13_migrations
        assert in_0005 or in_v13, f"Table {name} has tenantId but lacks FORCE ROW LEVEL SECURITY"


def test_owner_ops_role_never_granted_content_tables() -> None:
    """jarvis_owner_ops must never receive grants on tenant content tables in 0006."""
    m0006 = (
        Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0006_platform_plane.py"
    ).read_text(encoding="utf-8")
    forbidden_tables = (
        "JarvisMessage",
        "JarvisTask",
        "FinanceEntry",
        "ProviderSecret",
        "SessionVaultEntry",
        "ResumeDocument",
        "KnowledgeEmbedding",
    )
    for tbl in forbidden_tables:
        assert tbl not in m0006, f"Forbidden content table {tbl} referenced in 0006 role grants"


def test_owner_endpoints_enforce_auth_and_passkey_stepup(monkeypatch: pytest.MonkeyPatch) -> None:
    """Owner HQ endpoints require OWNER_JWT_KEY and passkey `webauthn` amr for mutations."""
    monkeypatch.setenv("OWNER_JWT_KEY", "o" * 40)
    monkeypatch.setenv("CF_ACCESS_AUD", "")
    from app.core.config import get_settings

    get_settings.cache_clear()

    with TestClient(owner_app) as client:
        # Unauthenticated -> 401
        assert client.get("/api/owner/overview").status_code == 401

        # Authenticated without webauthn amr -> 403 on step-up mutation
        no_stepup = create_owner_token(
            OwnerSessionPayload(
                sub="own_1",
                email="owner@mezudion.com",
                name="Divyesh",
                sid="sid_1",
                amr=("google", "cf_access"),
            ),
            "o" * 40,
        )
        client.cookies.set(OWNER_SESSION_COOKIE_NAME, no_stepup)
        res = client.post("/api/owner/tenants/t_1/suspend")
        assert res.status_code == 403

    get_settings.cache_clear()
