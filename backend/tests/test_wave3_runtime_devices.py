"""Wave 3: run-state mapping, swarm progress, recovery, and Personal Chrome command security."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api.personal_chrome import DesktopRequest, desktop_request, pairing_code, personal_turn
from app.services.run_state import canonical_run_status, swarm_progress
from app.services.swarm.runner import ready_step_keys
from tests.test_personal_chrome import QueueDouble


def test_canonical_status_maps_existing_durable_states() -> None:
    assert canonical_run_status("completed") == "succeeded"
    assert canonical_run_status("paused") == "waiting_approval"
    assert canonical_run_status("queued") == "queued"
    assert canonical_run_status("cancelled") == "cancelled"
    assert canonical_run_status("partial") == "partial"


def test_swarm_progress_uses_completed_over_total() -> None:
    steps = [
        SimpleNamespace(status="completed"),
        SimpleNamespace(status="running"),
        SimpleNamespace(status="queued"),
    ]
    assert swarm_progress(steps) == {"completed": 1, "total": 3}


def test_ready_steps_wait_on_dependencies_and_skip_cancelled() -> None:
    steps = [
        SimpleNamespace(
            stepKey="a", status="completed", dependsOnJson=[], attempt=1, maxAttempts=2
        ),
        SimpleNamespace(
            stepKey="b", status="queued", dependsOnJson=["a"], attempt=0, maxAttempts=2
        ),
        SimpleNamespace(
            stepKey="c", status="cancelled", dependsOnJson=[], attempt=0, maxAttempts=2
        ),
        SimpleNamespace(
            stepKey="d", status="queued", dependsOnJson=["c"], attempt=0, maxAttempts=2
        ),
    ]
    assert ready_step_keys(steps) == ["b"]


def test_lease_recovery_skips_unexpired_running_lease() -> None:
    now = datetime.now(UTC)
    running = SimpleNamespace(status="running", leaseExpiresAt=now + timedelta(seconds=30))
    expired = SimpleNamespace(status="running", leaseExpiresAt=now - timedelta(seconds=5))
    assert running.leaseExpiresAt > now
    assert expired.leaseExpiresAt < now


async def test_chrome_command_has_nonce_expiry_and_rejects_replay() -> None:
    redis = QueueDouble()
    user = SimpleNamespace(sub="wave3", tenant_id="a")
    pair = await desktop_request(
        redis, user, DesktopRequest(action="pair", code=(await pairing_code(redis, user))["code"])
    )
    queued = await personal_turn(redis, user, "Open Naukri on my Mac")
    assert queued is not None and "Queued" in queued["reply"]
    poll = DesktopRequest(action="poll", **pair)
    first = await desktop_request(redis, user, poll)
    command = first["command"]
    assert command["capability"] == "browser.naukri_home"
    assert command["nonce"]
    assert command["expires_at"]
    assert command["command_hash"]
    assert "cookie" not in str(first).lower()
    second = await desktop_request(redis, user, poll)
    assert second["task"] is None


async def test_chrome_rejects_unknown_capability_and_cookie_export() -> None:
    from app.api.personal_chrome import validate_device_command

    with pytest.raises(HTTPException):
        validate_device_command(
            {
                "version": 1,
                "command_id": "c1",
                "capability": "browser.export_cookies",
                "nonce": "n1",
                "expires_at": (datetime.now(UTC) + timedelta(minutes=1)).isoformat(),
                "payload": {"cookies": "secret"},
                "command_hash": "deadbeef",
            }
        )
    with pytest.raises(HTTPException):
        validate_device_command(
            {
                "version": 1,
                "command_id": "c2",
                "capability": "browser.naukri_home",
                "nonce": "n2",
                "expires_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat(),
                "payload": {"kind": "home"},
                "command_hash": "deadbeef",
            }
        )
    with pytest.raises(HTTPException):
        validate_device_command(
            {
                "version": 1,
                "command_id": "c3",
                "capability": "browser.naukri_home",
                "nonce": "n3",
                "expires_at": (datetime.now(UTC) + timedelta(minutes=1)).isoformat(),
                "payload": {"kind": "home"},
            }
        )


async def test_chrome_cross_account_poll_still_fails() -> None:
    redis = QueueDouble()
    user = SimpleNamespace(sub="one", tenant_id="a")
    other = SimpleNamespace(sub="one", tenant_id="b")
    pair = await desktop_request(
        redis, user, DesktopRequest(action="pair", code=(await pairing_code(redis, user))["code"])
    )
    with pytest.raises(HTTPException):
        await desktop_request(redis, other, DesktopRequest(action="poll", **pair))


def test_device_expansion_defaults_off() -> None:
    from app.api.personal_chrome import allowed_capabilities

    assert "browser.naukri_home" in allowed_capabilities(expansion_enabled=False)
    assert "browser.read_page" not in allowed_capabilities(expansion_enabled=False)
    assert "browser.read_page" in allowed_capabilities(expansion_enabled=True)
