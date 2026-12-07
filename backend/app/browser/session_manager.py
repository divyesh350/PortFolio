"""
File: session_manager.py
Description: BrowserSession lifecycle orchestrator, SSRF URL guard, human-in-the-loop
             control publisher, Proposal-gated submit safety, and Obsidian/B2 proof saver.

Responsibilities:
    - Enforce strict SSRF URL validation (blocks private/loopback/metadata IPs & embedded creds).
    - Launch `job_apply`, `web_research`, or `web_action` sessions and dispatch ARQ jobs.
    - Publish & cache live CDP screencast JPEG frames (`jarvis:browser:frames:{id}`).
    - Handle `pause`, `resume`, `takeover`, `human_done`, `assist_done`, `approve_submit`,
      `save_to_obsidian`, `kill`, and live input events.
    - Enforce final submit/payment/login approval gating via `JarvisProposal`.

Dependencies:
    - arq
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlparse

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.provider_router import select_browser_provider
from app.core.config import get_settings
from app.core.utils import enqueue_arq_job, redis_delete
from app.db.models.jarvis import BrowserSession, JarvisProposal
from app.obsidian import vault_service
from app.obsidian.vault_watcher import sync_note_file
from app.services.b2_storage import resolve_b2_settings, upload_b2_bytes
from app.services.state_snapshot import invalidate_state_snapshot

ALLOWED_SESSION_MODES = frozenset({"job_apply", "web_research", "web_action"})


def browser_frames_channel(session_id: str) -> str:
    return f"jarvis:browser:frames:{session_id}"


def browser_latest_frame_key(session_id: str) -> str:
    return f"jarvis:browser:frame:latest:{session_id}"


def browser_ctrl_channel(session_id: str) -> str:
    return f"jarvis:browser:ctrl:{session_id}"


def validate_safe_target_url(raw_url: str) -> str:
    """Block SSRF private/loopback/metadata hosts, non-HTTP(S) schemes, and embedded creds."""
    cleaned = (raw_url or "").strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("Only http:// or https:// URLs are allowed.")
    if parsed.username or parsed.password:
        raise ValueError("Embedded credentials in URLs are forbidden.")
    hostname = (parsed.hostname or "").strip().lower()
    if (
        not hostname
        or hostname in ("localhost", "ip6-localhost")
        or hostname.endswith((".local", ".internal"))
    ):
        raise ValueError(f'Blocked internal/loopback hostname "{hostname}".')
    try:
        ip_obj = ipaddress.ip_address(hostname.strip("[]"))
        if (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_multicast
            or ip_obj.is_reserved
            or ip_obj.is_unspecified
        ):
            raise ValueError(f'Blocked non-public IP address "{hostname}".')
    except ValueError as exc:
        if "Blocked non-public IP address" in str(exc):
            raise
    return cleaned


async def enqueue_browser_session_job(session_id: str) -> None:
    """Best-effort dispatch of `task_run_local_browser_session` onto ARQ Redis."""
    await enqueue_arq_job("task_run_local_browser_session", session_id)


async def publish_screencast_frame(
    redis_client: Redis | None,
    session_id: str,
    jpeg_b64: str,
    *,
    status: str | None = None,
    stage: str | None = None,
    step_message: str | None = None,
) -> None:
    """Store latest JPEG frame in Redis & broadcast over Pub/Sub for WebSocket clients."""
    if redis_client is None or not jpeg_b64:
        return
    payload = {
        "type": "frame",
        "sessionId": session_id,
        "imageBase64": jpeg_b64,
        "status": status,
        "stage": stage,
        "stepMessage": step_message,
        "timestamp": datetime.now(UTC).isoformat(),
    }
    try:
        await redis_client.set(browser_latest_frame_key(session_id), jpeg_b64, ex=600)
        await redis_client.publish(browser_frames_channel(session_id), json.dumps(payload))
    except (RedisError, OSError):
        pass


async def create_browser_session(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    url: str,
    site: str | None = None,
    mode: str = "web_research",
    goal_prompt: str = "",
    job_application_id: str | None = None,
    requested_provider: str | None = None,
) -> dict[str, Any]:
    """Create a `BrowserSession` row, select runtime via router, and queue ARQ execution."""
    safe_url = validate_safe_target_url(url)
    norm_mode = mode if mode in ALLOWED_SESSION_MODES else "web_research"
    resolved_site = (site or urlparse(safe_url).hostname or "web").lower()

    decision = await select_browser_provider(
        db,
        redis_client,
        site=resolved_site,
        requested_provider=requested_provider,
    )

    step_log = [
        {
            "at": datetime.now(UTC).isoformat(),
            "message": f"Queued on {decision.provider} ({norm_mode}): {safe_url}",
        }
    ]
    session_row = BrowserSession(
        provider=decision.provider,
        providerUsed=decision.provider,
        executionMode=decision.execution_mode,
        site=resolved_site,
        sourceUrl=safe_url,
        mode=norm_mode,
        jobApplicationId=job_application_id,
        status="queued",
        stage="initializing",
        stepLogJson=step_log,
        fieldSummaryJson={"goalPrompt": goal_prompt.strip()[:1000]} if goal_prompt.strip() else {},
    )
    db.add(session_row)
    await db.commit()
    await db.refresh(session_row)
    await invalidate_state_snapshot(redis_client)

    await enqueue_browser_session_job(session_row.id)
    return {
        "session": serialize_browser_session(session_row),
        "routeDecision": {
            "provider": decision.provider,
            "reason": decision.reason,
            "executionMode": decision.execution_mode,
        },
    }


def serialize_browser_session(s: BrowserSession) -> dict[str, Any]:
    """Serialize `BrowserSession` cleanly for REST & WebSocket consumers."""
    return {
        "id": s.id,
        "provider": s.provider,
        "providerUsed": s.providerUsed or s.provider,
        "executionMode": s.executionMode,
        "site": s.site,
        "sourceUrl": s.sourceUrl,
        "mode": s.mode or "web_research",
        "obsidianNotePath": s.obsidianNotePath,
        "status": s.status,
        "stage": s.stage,
        "errorKind": s.errorKind,
        "submitProposalId": s.submitProposalId,
        "lastScreenshotKey": s.lastScreenshotKey,
        "proofKey": s.proofKey,
        "stepLogJson": s.stepLogJson or [],
        "fieldSummaryJson": s.fieldSummaryJson or {},
        "wsPath": f"/ws/browser/{s.id}",
        "startedAt": s.startedAt.isoformat() if s.startedAt else None,
        "endedAt": s.endedAt.isoformat() if s.endedAt else None,
    }


def append_step_log(session_row: BrowserSession, message: str) -> None:
    logs = list(session_row.stepLogJson or [])
    logs.append({"at": datetime.now(UTC).isoformat(), "message": message[:300]})
    session_row.stepLogJson = logs[-40:]


async def save_session_proof_and_obsidian(
    db: AsyncSession,
    redis_client: Redis | None,
    session_row: BrowserSession,
    *,
    topic: str | None = None,
    summary: str | None = None,
    key_findings: list[str] | None = None,
    screenshot_bytes: bytes | None = None,
) -> dict[str, Any]:
    """Archive screenshot proof to B2 (never Postgres) and save findings into Obsidian."""
    proof_key = session_row.proofKey
    if screenshot_bytes:
        b2_cfg = await resolve_b2_settings(db)
        if b2_cfg is not None:
            key = (
                f"browser-proofs/{session_row.id}-{datetime.now(UTC).strftime('%Y%m%d-%H%M%S')}.jpg"
            )
            await upload_b2_bytes(b2_cfg, key, screenshot_bytes, "image/jpeg")
            proof_key = key
            session_row.proofKey = key
            session_row.lastScreenshotKey = key

    note_topic = topic or f"Browser Research - {session_row.site}"
    logs_text = "\n".join(
        str(entry.get("message") or "")
        for entry in (session_row.stepLogJson or [])
        if isinstance(entry, dict)
    )
    report_summary = summary or (
        f"Live browser capture from {session_row.sourceUrl or session_row.site} "
        f"via {session_row.providerUsed or session_row.provider}."
    )
    findings = key_findings or ([logs_text] if logs_text else ["Captured live session state."])
    if proof_key:
        findings.append(f"B2 Confirmation Proof Key: {proof_key}")

    vault_root = get_settings().obsidian_vault_path
    saved = vault_service.save_research_report(
        vault_root,
        topic=note_topic,
        summary=report_summary,
        key_findings=findings,
        sources=[session_row.sourceUrl] if session_row.sourceUrl else [],
    )
    await sync_note_file(db, redis_client, vault_root, saved["relative_path"])
    session_row.obsidianNotePath = saved["relative_path"]
    append_step_log(session_row, f"Saved findings to Obsidian {saved['relative_path']}")
    await db.commit()
    return {"relativePath": saved["relative_path"], "proofKey": proof_key}


async def ensure_submit_proposal(
    db: AsyncSession,
    redis_client: Redis | None,
    session_row: BrowserSession,
    *,
    action_description: str,
) -> JarvisProposal:
    """Queue a gating `JarvisProposal` before any irreversible submit/login/payment."""
    if session_row.submitProposalId:
        existing = (
            await db.execute(
                select(JarvisProposal).where(JarvisProposal.id == session_row.submitProposalId)
            )
        ).scalar_one_or_none()
        if existing is not None:
            return existing

    kind = "browser_apply_submit" if session_row.mode == "job_apply" else "browser_web_action"
    payload = {
        "sessionId": session_row.id,
        "site": session_row.site,
        "sourceUrl": session_row.sourceUrl,
        "mode": session_row.mode,
    }
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()[:24]
    prop = JarvisProposal(
        source="browser",
        kind=kind,
        summary=action_description[:400],
        payload=payload,
        payloadHash=digest,
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=12),
    )
    db.add(prop)
    await db.commit()
    await db.refresh(prop)
    session_row.submitProposalId = prop.id
    session_row.status = "review"
    session_row.stage = "awaiting_approval"
    append_step_log(session_row, "Waiting for your confirmation to submit")
    await db.commit()
    await invalidate_state_snapshot(redis_client)
    return prop


async def send_session_command(
    db: AsyncSession,
    redis_client: Redis | None,
    session_id: str,
    action: str,
    *,
    input_event: dict[str, Any] | None = None,
    summary: str | None = None,
) -> dict[str, Any]:
    """Execute or dispatch human-in-the-loop controls on an active `BrowserSession`."""
    session_row = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    if session_row is None:
        raise ValueError("BrowserSession not found.")

    norm_action = action.strip().lower()
    if norm_action == "pause":
        session_row.status = "paused"
        append_step_log(session_row, "Paused AI loop")
    elif norm_action == "resume":
        session_row.status = "running"
        append_step_log(session_row, "Resumed AI loop")
    elif norm_action == "takeover":
        session_row.status = "takeover"
        session_row.stage = "manual_control"
        append_step_log(session_row, "User took direct interactive control")
    elif norm_action in ("human_done", "assist_done"):
        session_row.status = "submitted" if norm_action == "assist_done" else "review"
        session_row.stage = "completed" if norm_action == "assist_done" else "human_done"
        if norm_action == "assist_done":
            session_row.endedAt = datetime.now(UTC)
        append_step_log(session_row, f"Human signaled {norm_action}")
    elif norm_action in ("submit", "approve_submit"):
        if not session_row.submitProposalId:
            raise ValueError("Submit stays locked until review proposal exists.")
        prop = (
            await db.execute(
                select(JarvisProposal).where(JarvisProposal.id == session_row.submitProposalId)
            )
        ).scalar_one_or_none()
        if prop is not None and prop.status == "pending":
            prop.status = "approved"
            prop.resolvedAt = datetime.now(UTC)
        session_row.status = "running"
        session_row.stage = "submitting_approved"
        append_step_log(session_row, "Approved final action submit")
    elif norm_action == "save_to_obsidian":
        saved = await save_session_proof_and_obsidian(
            db, redis_client, session_row, summary=summary
        )
        return {
            "ok": True,
            "obsidianNotePath": saved["relativePath"],
            "session": serialize_browser_session(session_row),
        }
    elif norm_action in ("kill", "stop"):
        session_row.status = "stopped"
        session_row.stage = "killed"
        session_row.endedAt = datetime.now(UTC)
        append_step_log(session_row, "Session stopped by user")
        await redis_delete(redis_client, browser_latest_frame_key(session_id))
    elif norm_action == "input":
        pass
    else:
        raise ValueError(f'Unsupported browser session command "{action}".')

    await db.commit()
    await invalidate_state_snapshot(redis_client)

    if redis_client is not None:
        ctrl_msg = {
            "action": norm_action,
            "input": input_event,
            "status": session_row.status,
            "stage": session_row.stage,
        }
        try:
            await redis_client.publish(browser_ctrl_channel(session_id), json.dumps(ctrl_msg))
            await redis_client.publish(
                browser_frames_channel(session_id),
                json.dumps(
                    {
                        "type": "status",
                        "sessionId": session_id,
                        "status": session_row.status,
                        "stage": session_row.stage,
                        "stepLogJson": session_row.stepLogJson,
                    }
                ),
            )
        except (RedisError, OSError):
            pass

    return {"ok": True, "session": serialize_browser_session(session_row)}
