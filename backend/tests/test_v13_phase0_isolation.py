"""
File: test_v13_phase0_isolation.py
Description: Verify JARVIS v13 Phase 0 key/audience separation and isolated owner_api routing.

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.core.security import (
    AdminSessionPayload,
    OwnerSessionPayload,
    create_owner_token,
    create_tenant_token,
    verify_owner_token,
    verify_tenant_token,
)
from app.owner_main import app as owner_app

TENANT_KEY = "t" * 40
OWNER_KEY = "o" * 40


def test_tenant_and_owner_tokens_cannot_be_swapped() -> None:
    """Tenant JWTs must be rejected by owner verifier and vice versa."""
    tenant_token = create_tenant_token(
        AdminSessionPayload(
            sub="user_1",
            email="user@example.com",
            name="User One",
            tenant_id="tenant_a",
            sid="sid_t1",
        ),
        TENANT_KEY,
    )
    owner_token = create_owner_token(
        OwnerSessionPayload(
            sub="owner_1",
            email="owner@mezudion.com",
            name="Divyesh",
            sid="sid_o1",
            amr=("google", "cf_access", "webauthn"),
        ),
        OWNER_KEY,
    )

    assert verify_tenant_token(tenant_token, TENANT_KEY) is not None
    assert verify_owner_token(owner_token, OWNER_KEY) is not None

    # Cross-plane verification must fail
    assert verify_owner_token(tenant_token, OWNER_KEY) is None
    assert verify_owner_token(tenant_token, TENANT_KEY) is None
    assert verify_tenant_token(owner_token, TENANT_KEY) is None
    assert verify_tenant_token(owner_token, OWNER_KEY) is None


def test_owner_api_mounts_only_owner_routes() -> None:
    """owner_api must expose /api/owner/health and never mount tenant/public routes."""
    paths = {r.path for r in owner_app.routes if hasattr(r, "path")}
    assert "/api/owner/health" in paths
    assert not any(p.startswith("/api/jarvis") for p in paths)
    assert not any(p.startswith("/api/admin") for p in paths)
    assert not any(p.startswith("/api/public") for p in paths)

    with TestClient(owner_app) as client:
        res = client.get("/api/owner/health")
        assert res.status_code == 200
        assert res.json()["plane"] == "owner_hq"
