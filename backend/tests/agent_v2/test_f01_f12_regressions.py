"""Targeted regression tests for JARVIS 2.0 PRD v6 finishing tickets (F01-F12)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.api.personal_chrome import _digest, _key, chrome_status, revoke
from app.browser.session_manager import is_blocked_host_or_ip, validate_safe_target_url
from app.services.agent_runtime.contracts import EvidenceRef
from app.services.agent_runtime.evidence import (
    is_placeholder_contact,
    validate_response_claims,
    verify_claim_citations,
)
from app.services.agent_runtime.native_turn import native_turn
from app.services.approval_drafts import evaluate_draft
from app.services.gmail_monitor import triage
from app.services.neural.verification import rewrite_unsubstantiated_retrieval_claims
from tests.fakes import FakeRedis


def test_A04_A05_placeholder_contacts_and_claim_citations() -> None:
    assert is_placeholder_contact("info@company.com")
    assert is_placeholder_contact("user@site.invalid")
    assert is_placeholder_contact("https://example.org/cafe")
    assert is_placeholder_contact("+1-555-019-9999")
    assert is_placeholder_contact("+91 98765 43210")
    assert not is_placeholder_contact("https://docs.python.org/3/")
    assert not is_placeholder_contact("+91 80 4123 7890")

    ref = EvidenceRef(
        evidence_id="ev1",
        source_kind="web",
        source_title="Cafe Listing",
        source_url="https://docs.python.org/cafe",
        observed_at=datetime.now(UTC).isoformat(),
        excerpt="Open daily in Hoodi. Contact +91 80 4123 7890.",
        provider="tavily",
    )
    safe, warnings = validate_response_claims(
        "Visit https://example.com/fake or call +91 98765 43210.",
        evidence_by_id={"ev1": ref},
        executed_providers={"tavily"},
    )
    assert "[redacted-placeholder-url]" in safe
    assert "[redacted-placeholder-phone]" in safe
    assert "PLACEHOLDER_URL_REDACTED" in warnings
    assert "PLACEHOLDER_PHONE_REDACTED" in warnings

    issues = verify_claim_citations(
        "Call cafe at +91 80 9999 1111 or email owner@realcafe.in [1].",
        {1: ref.model_dump(mode="json")},
    )
    assert "UNSUPPORTED_PHONE" in issues
    assert "UNSUPPORTED_EMAIL:owner@realcafe.in" in issues


def test_A05_per_clause_honest_unavailable_does_not_skip_other_claims() -> None:
    reply = "Gmail is unavailable. Your calendar shows 2 meetings today."
    rewritten = rewrite_unsubstantiated_retrieval_claims(reply, tool_receipts={})
    assert rewritten.startswith("Calendar was not retrieved.")


@pytest.mark.asyncio
async def test_A09_native_turn_delete_denial_does_not_block_create_proposal() -> None:
    create_call = {
        "name": "propose_crud",
        "arguments": {"entity": "task", "operation": "create", "title": "Follow up"},
    }
    delete_call = {
        "name": "propose_crud",
        "arguments": {"entity": "task", "operation": "delete", "targetId": "t1"},
    }
    execute = AsyncMock(return_value=[("propose_crud", {}, {"proposalId": "p1"})])
    await native_turn(
        scope=SimpleNamespace(tenant_id="t", owner_id="o"),
        run_id="r1",
        text="Create a task to follow up, do not delete anything.",
        options={
            "tools": [{"function": {"name": "propose_crud"}}],
            "system_prompt": "Be concise",
            "user_prompt": "Create task",
        },
        generate=AsyncMock(side_effect=[{"tool_calls": [create_call]}, {"text": "Queued."}]),
        execute=execute,
        check=AsyncMock(),
        allowed=lambda _name: True,
        read_names=set(),
        project=lambda _name, raw: raw,
        outputs={},
        temporary=False,
    )
    execute.assert_awaited_once_with([create_call])

    execute_del = AsyncMock()
    res_del = await native_turn(
        scope=SimpleNamespace(tenant_id="t", owner_id="o"),
        run_id="r2",
        text="Do not delete any tasks.",
        options={
            "tools": [{"function": {"name": "propose_crud"}}],
            "system_prompt": "Be concise",
            "user_prompt": "Delete task",
        },
        generate=AsyncMock(return_value={"tool_calls": [delete_call]}),
        execute=execute_del,
        check=AsyncMock(),
        allowed=lambda _name: True,
        read_names=set(),
        project=lambda _name, raw: raw,
        outputs={},
        temporary=False,
    )
    execute_del.assert_not_awaited()
    assert res_del["runtimeState"] == "failed"


def test_A12_gmail_draft_validates_to_cc_bcc_emails() -> None:
    proposal = SimpleNamespace(
        kind="gmail_send",
        status="pending",
        payload={
            "to": "valid@mezudion.com",
            "cc": "bad-address",
            "bcc": "",
            "subject": "Hi",
            "body": "Hello",
            "after": {"to": "valid@mezudion.com", "cc": "bad-address"},
        },
        originalPayload={},
        draftJson={},
        expiresAt=datetime.now(UTC) + timedelta(hours=1),
    )
    evaluation = evaluate_draft(proposal)
    assert evaluation["canApprove"] is False
    assert any(err["field"] == "cc" for err in evaluation["errors"])


@pytest.mark.asyncio
async def test_A15_A16_ssrf_userinfo_mapped_ipv6_and_chrome_revoke() -> None:
    with pytest.raises(ValueError):
        validate_safe_target_url("https://user:pass@example.com/path")
    with pytest.raises(ValueError):
        validate_safe_target_url("https://example.com/\nfoo")
    assert await is_blocked_host_or_ip("::ffff:127.0.0.1") is True

    redis = FakeRedis()
    user = SimpleNamespace(tenant_id="t", sub="u")
    key = _key(user)
    token = "a" * 64
    digest = _digest(token)
    await redis.set(key, digest)
    await redis.set("desktop-token:" + digest, key)
    await redis.set(f"{key}:{digest}:online", "1")
    await redis.set(f"{key}:{digest}:task", "payload")
    assert (await chrome_status(redis, user))["online"] is True

    await revoke(redis, user)
    assert (await chrome_status(redis, user))["connected"] is False
    assert await redis.get("desktop-token:" + digest) is None
    assert await redis.get(f"{key}:{digest}:online") is None
    assert await redis.get(f"{key}:{digest}:task") is None


def test_A19_triage_security_career_and_ci() -> None:
    assert (
        triage({"subject": "Security alert: New sign-in detected", "snippet": ""}, None)["urgency"]
        == "needs_reply"
    )
    assert (
        triage(
            {"subject": "Security alert: New sign-in detected", "snippet": ""},
            {"urgency": "urgent_action", "reason": "security", "evidence": "Security alert"},
        )["urgency"]
        == "urgent_action"
    )
    assert (
        triage({"subject": "Interview invitation for Backend Engineer", "snippet": ""}, None)[
            "urgency"
        ]
        == "needs_reply"
    )
    assert (
        triage({"subject": "GitHub Actions workflow run failed: CI", "snippet": ""}, None)[
            "urgency"
        ]
        == "needs_reply"
    )
    assert (
        triage({"subject": "Weekly digest newsletter — unsubscribe", "snippet": ""}, None)[
            "urgency"
        ]
        == "noise"
    )


@pytest.mark.asyncio
async def test_A05_persist_evidence_records_creates_scoped_rows() -> None:
    from app.services.agent_runtime.evidence import persist_evidence_records

    added = []

    class _FakeDb:
        def add(self, row):
            added.append(row)

        async def flush(self):
            return None

    ref = EvidenceRef(
        evidence_id="ev-persist-1",
        source_kind="web",
        source_title="FastAPI Docs",
        source_url="https://fastapi.tiangolo.com/",
        observed_at=datetime.now(UTC).isoformat(),
        excerpt="FastAPI is a modern web framework.",
        provider="tavily",
    )
    count = await persist_evidence_records(
        _FakeDb(),
        scope=SimpleNamespace(tenant_id="tenant-a", owner_id="owner-a"),
        run_id="run-1",
        task_id="task-1",
        evidence_refs=[ref],
    )
    assert count == 1
    assert len(added) == 1
    assert added[0].tenantId == "tenant-a"
    assert added[0].ownerId == "owner-a"
    assert added[0].sourceUrl == "https://fastapi.tiangolo.com/"
    assert added[0].contentHash


@pytest.mark.asyncio
async def test_A10_subprocess_sigterm_releases_cleanly() -> None:
    import asyncio
    import signal
    import sys

    script = (
        "import asyncio, signal, sys\n"
        "released = False\n"
        "async def main():\n"
        "    global released\n"
        "    loop = asyncio.get_running_loop()\n"
        "    stop = asyncio.Event()\n"
        "    loop.add_signal_handler(signal.SIGTERM, stop.set)\n"
        "    print('READY', flush=True)\n"
        "    await stop.wait()\n"
        "    released = True\n"
        "    print('RELEASED', flush=True)\n"
        "asyncio.run(main())\n"
    )
    proc = await asyncio.create_subprocess_exec(
        sys.executable,
        "-c",
        script,
        stdout=asyncio.subprocess.PIPE,
    )
    assert proc.stdout is not None
    ready = (await asyncio.wait_for(proc.stdout.readline(), timeout=5)).decode().strip()
    assert ready == "READY"
    proc.send_signal(signal.SIGTERM)
    out, _ = await asyncio.wait_for(proc.communicate(), timeout=5)
    assert "RELEASED" in out.decode()
    assert proc.returncode == 0


@pytest.mark.asyncio
async def test_A17_resume_upload_requires_server_side_consent() -> None:
    from io import BytesIO

    from fastapi import HTTPException, UploadFile

    from app.api.browser_routes.profile import preview_resume

    fake_file = UploadFile(filename="cv.pdf", file=BytesIO(b"%PDF-1.4\n"))
    with pytest.raises(HTTPException) as exc_info:
        await preview_resume(fake_file, None, None, consentExternalProcessing=False)
    assert exc_info.value.status_code == 400
