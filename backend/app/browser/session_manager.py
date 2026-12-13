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

import asyncio
import contextlib
import hashlib
import ipaddress
import json
import socket
import time
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlparse

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.provider_router import select_browser_provider
from app.core.config import get_settings
from app.core.utils import (
    enqueue_arq_job,
    get_current_tenant_id,
    redis_delete,
    redis_get_str,
    redis_set_str,
)
from app.db.models.base import new_id
from app.db.models.jarvis import BrowserSession, JarvisProposal
from app.obsidian import vault_service
from app.obsidian.vault_watcher import sync_note_file
from app.services.b2_storage import resolve_b2_settings, upload_b2_bytes
from app.services.entitlements import check_tenant_entitlement
from app.services.state_snapshot import invalidate_state_snapshot

ALLOWED_SESSION_MODES = frozenset({"job_apply", "web_research", "web_action"})
ALLOWED_SESSION_KINDS = frozenset({"general", "research", "job_apply", "login_capture"})
TERMINAL_SESSION_STATUSES = frozenset(
    {"stopped", "failed", "completed", "submitted", "idle_expired", "cancelled"}
)
BROWSER_LOCK_TTL_SECONDS = 600
_SSRF_DNS_CACHE_TTL_SECONDS = 60.0
_SSRF_DNS_CACHE: dict[str, tuple[float, bool]] = {}

_BLOCKED_HOSTNAMES: frozenset[str] = frozenset(
    {
        "localhost",
        "ip6-localhost",
        "0.0.0.0",
        "169.254.169.254",
        "metadata.google.internal",
        "api",
        "postgres",
        "redis",
        "obsidian",
        "caddy",
        "web",
        "worker",
        "cloudflared",
        "local-llm",
        "migrate",
        "migrate-backend",
    }
)


def browser_frames_channel(session_id: str) -> str:
    return f"jarvis:browser:frames:{session_id}"


def browser_latest_frame_key(session_id: str) -> str:
    return f"jarvis:browser:frame:latest:{session_id}"


def browser_ctrl_channel(session_id: str) -> str:
    return f"jarvis:browser:ctrl:{session_id}"


def browser_lock_key(session_id: str) -> str:
    return f"jarvis:browser:lock:{session_id}"


def browser_ack_channel(cmd_id: str) -> str:
    return f"jarvis:browser:ack:{cmd_id}"


ACTIVE_SESSION_STATUSES = ("running", "paused", "takeover", "review")
ALLOWED_BROWSER_ACTS = frozenset(
    {
        "navigate",
        "back",
        "snapshot",
        "click",
        "fill",
        "press",
        "scroll",
        "wait",
        "extract_text",
    }
)


def browser_active_cache_key(tenant_id: str) -> str:
    return f"t:{tenant_id}:jarvis:browser:active"


async def get_active_browser_session(
    db: AsyncSession,
    tenant_id: str,
    redis_client: Redis | None = None,
) -> dict[str, Any] | None:
    """Return the tenant's most recent live BrowserSession summary (or None)."""
    row = (
        await db.execute(
            select(BrowserSession)
            .where(
                BrowserSession.tenantId == tenant_id,
                BrowserSession.status.in_(ACTIVE_SESSION_STATUSES),
            )
            .order_by(BrowserSession.updatedAt.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    key = browser_active_cache_key(tenant_id)
    if row is None:
        await redis_delete(redis_client, key)
        return None
    summary = {
        "id": row.id,
        "status": row.status,
        "currentUrl": getattr(row, "targetUrl", None) or row.sourceUrl or "",
        "pageTitle": "",
        "sessionKind": getattr(row, "sessionKind", None) or "general",
    }
    await redis_set_str(redis_client, key, json.dumps(summary), ex=60)
    return summary


def clear_ssrf_dns_cache() -> None:
    """Clear the in-memory SSRF async DNS decision cache."""
    _SSRF_DNS_CACHE.clear()


def _is_non_public_ip(raw_ip: str) -> bool:
    """Return True if raw_ip parses as an IP that is not globally routable."""
    try:
        ip_obj = ipaddress.ip_address(raw_ip.strip("[]"))
    except ValueError:
        return False
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return _is_non_public_ip(str(ip_obj.ipv4_mapped))
    return bool(
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    )


def _check_static_host_block(hostname: str) -> bool:
    norm = hostname.strip().lower().rstrip(".")
    if (
        not norm
        or norm in _BLOCKED_HOSTNAMES
        or norm.endswith((".local", ".internal", ".localhost"))
    ):
        return True
    return _is_non_public_ip(norm)


def validate_safe_target_url(raw_url: str) -> str:
    """Block SSRF private/loopback/metadata/Docker hosts, non-HTTP(S) schemes, and creds."""
    cleaned = (raw_url or "").strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("Only http:// or https:// URLs are allowed.")
    if parsed.username or parsed.password:
        raise ValueError("Embedded credentials in URLs are forbidden.")
    hostname = (parsed.hostname or "").strip().lower()
    if _check_static_host_block(hostname):
        raise ValueError(f'Blocked internal/non-public host "{hostname}".')
    return cleaned


async def is_blocked_host_or_ip(hostname: str) -> bool:
    """Asynchronously verify hostname & resolved IPs are public (60s in-memory cache)."""
    norm = hostname.strip().lower().rstrip(".")
    if _check_static_host_block(norm):
        return True

    now = time.monotonic()
    cached = _SSRF_DNS_CACHE.get(norm)
    if cached is not None and (now - cached[0]) < _SSRF_DNS_CACHE_TTL_SECONDS:
        return cached[1]

    loop = asyncio.get_running_loop()
    blocked = False
    try:
        infos = await asyncio.wait_for(
            loop.getaddrinfo(norm, None, type=socket.SOCK_STREAM),
            timeout=1.5,
        )
        for info in infos:
            sockaddr = info[4]
            if isinstance(sockaddr, tuple) and sockaddr:
                ip_str = str(sockaddr[0])
                if _is_non_public_ip(ip_str):
                    blocked = True
                    break
    except (OSError, TimeoutError):
        blocked = False

    if len(_SSRF_DNS_CACHE) >= 1024:
        _SSRF_DNS_CACHE.clear()
    _SSRF_DNS_CACHE[norm] = (now, blocked)
    return blocked


async def validate_safe_target_url_async(raw_url: str) -> str:
    """Validate URL syntax + async DNS resolution against SSRF targets."""
    cleaned = validate_safe_target_url(raw_url)
    hostname = (urlparse(cleaned).hostname or "").strip().lower()
    if await is_blocked_host_or_ip(hostname):
        raise ValueError(f'Blocked internal/non-public DNS target "{hostname}".')
    return cleaned


async def acquire_browser_lock(
    redis_client: Redis | None,
    session_id: str,
    reason: str,
    *,
    ttl: int = BROWSER_LOCK_TTL_SECONDS,
) -> None:
    """Acquire or refresh the Take Over / Pause mutex in Redis."""
    await redis_set_str(redis_client, browser_lock_key(session_id), reason, ex=ttl)


async def release_browser_lock(redis_client: Redis | None, session_id: str) -> None:
    """Release the Take Over / Pause mutex in Redis."""
    await redis_delete(redis_client, browser_lock_key(session_id))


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
    session_kind: str | None = None,
    goal_prompt: str = "",
    job_application_id: str | None = None,
    requested_provider: str | None = None,
    tenant_id: str | None = None,
) -> dict[str, Any]:
    """Create a `BrowserSession` row, select runtime via router, and queue ARQ execution."""
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    safe_url = await validate_safe_target_url_async(url)
    norm_mode = mode if mode in ALLOWED_SESSION_MODES else "web_research"
    derived_kind = (
        "job_apply"
        if norm_mode == "job_apply"
        else ("research" if norm_mode == "web_research" else "general")
    )
    resolved_kind = session_kind if session_kind in ALLOWED_SESSION_KINDS else derived_kind
    resolved_site = (site or urlparse(safe_url).hostname or "web").lower()

    decision = await select_browser_provider(
        db,
        redis_client,
        site=resolved_site,
        requested_provider=requested_provider,
    )
    if decision.provider == "local_playwright":
        ent = await check_tenant_entitlement(db, tid, "docker_browser")
        if not ent.allowed:
            raise PermissionError(ent.reason)

    step_log = [
        {
            "at": datetime.now(UTC).isoformat(),
            "message": f"Queued on {decision.provider} ({resolved_kind}): {safe_url}",
        }
    ]
    session_row = BrowserSession(
        tenantId=tid,
        provider=decision.provider,
        providerUsed=decision.provider,
        executionMode=decision.execution_mode,
        site=resolved_site,
        sourceUrl=safe_url,
        targetUrl=safe_url,
        mode=norm_mode,
        sessionKind=resolved_kind,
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
    target_url = getattr(s, "targetUrl", None) or s.sourceUrl
    return {
        "id": s.id,
        "provider": s.provider,
        "providerUsed": s.providerUsed or s.provider,
        "executionMode": s.executionMode,
        "site": s.site,
        "sourceUrl": s.sourceUrl,
        "targetUrl": target_url,
        "mode": s.mode or "web_research",
        "sessionKind": getattr(s, "sessionKind", None) or "general",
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
        await acquire_browser_lock(redis_client, session_id, "paused")
    elif norm_action == "resume":
        session_row.status = "running"
        append_step_log(session_row, "Resumed AI loop")
        await release_browser_lock(redis_client, session_id)
    elif norm_action == "takeover":
        session_row.status = "takeover"
        session_row.stage = "manual_control"
        append_step_log(session_row, "User took direct interactive control")
        await acquire_browser_lock(redis_client, session_id, "takeover")
    elif norm_action in ("human_done", "assist_done"):
        session_row.status = "submitted" if norm_action == "assist_done" else "review"
        session_row.stage = "completed" if norm_action == "assist_done" else "human_done"
        if norm_action == "assist_done":
            session_row.endedAt = datetime.now(UTC)
        append_step_log(session_row, f"Human signaled {norm_action}")
        await release_browser_lock(redis_client, session_id)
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
        await release_browser_lock(redis_client, session_id)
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
        await release_browser_lock(redis_client, session_id)
        await redis_delete(redis_client, browser_latest_frame_key(session_id))
    elif norm_action == "input":
        if session_row.status == "takeover":
            await acquire_browser_lock(redis_client, session_id, "takeover")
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


async def send_browser_act_command(
    db: AsyncSession,
    redis_client: Redis | None,
    session_id: str,
    *,
    action: str,
    target_description: str = "",
    value: str = "",
    submit: bool = False,
    timeout_seconds: float = 15.0,
) -> dict[str, Any]:
    """Dispatch one bounded `browser_act` command to `local_runner.py` and await ack."""
    if action.strip().lower() not in ALLOWED_BROWSER_ACTS:
        return {
            "ok": False,
            "errorCode": "BROWSER_ACTION_UNSUPPORTED",
            "error": f'Unsupported browser action "{action}".',
        }
    if action.strip().lower() == "navigate":
        with contextlib.suppress(ValueError):
            value = validate_safe_target_url(value or target_description)
        timeout_seconds = max(timeout_seconds, 20.0)
    session_row = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    if session_row is None:
        return {
            "ok": False,
            "errorCode": "BROWSER_SESSION_NOT_FOUND",
            "error": "Session not found.",
        }

    if session_row.status in TERMINAL_SESSION_STATUSES:
        return {
            "ok": False,
            "errorCode": "BROWSER_SESSION_ENDED",
            "error": f"Browser session already ended ({session_row.status}).",
        }

    lock_val = await redis_get_str(redis_client, browser_lock_key(session_id))
    if lock_val or session_row.status in ("takeover", "paused"):
        return {
            "ok": False,
            "blockedByUserControl": True,
            "status": lock_val or session_row.status,
            "message": "Session is currently paused or under user Take Over control.",
        }

    if redis_client is None or not hasattr(redis_client, "pubsub"):
        return {
            "ok": False,
            "errorCode": "BROWSER_BRIDGE_UNAVAILABLE",
            "error": "Redis control bridge is unavailable for interactive browser commands.",
        }

    cmd_id = new_id()
    ack_chan = browser_ack_channel(cmd_id)
    ctrl_chan = browser_ctrl_channel(session_id)
    pubsub = redis_client.pubsub()
    await pubsub.subscribe(ack_chan, ctrl_chan)

    try:
        payload = {
            "action": "browser_act",
            "cmdId": cmd_id,
            "act": action.strip().lower(),
            "target": target_description.strip()[:500],
            "value": value[:1000],
            "submit": bool(submit),
        }
        await redis_client.publish(ctrl_chan, json.dumps(payload))

        deadline = time.monotonic() + max(0.02, float(timeout_seconds))
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return {
                    "ok": False,
                    "errorCode": "BROWSER_COMMAND_TIMEOUT",
                    "error": f"Browser action timed out after {timeout_seconds:g}s.",
                }
            msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=remaining)
            if msg is None:
                return {
                    "ok": False,
                    "errorCode": "BROWSER_COMMAND_TIMEOUT",
                    "error": f"Browser action timed out after {timeout_seconds:g}s.",
                }
            if msg.get("type") != "message":
                continue
            channel = msg.get("channel")
            if isinstance(channel, bytes):
                channel = channel.decode("utf-8", errors="ignore")
            raw_data = msg.get("data")
            if isinstance(raw_data, bytes):
                raw_data = raw_data.decode("utf-8", errors="ignore")
            try:
                parsed = json.loads(str(raw_data or "{}"))
            except json.JSONDecodeError:
                continue
            if not isinstance(parsed, dict):
                continue

            if channel == ctrl_chan:
                ctrl_act = str(parsed.get("action") or "").lower()
                if ctrl_act in ("kill", "stop"):
                    return {
                        "ok": False,
                        "errorCode": "BROWSER_SESSION_KILLED",
                        "error": "Browser session was stopped by user.",
                    }
                if ctrl_act in ("takeover", "pause"):
                    return {
                        "ok": False,
                        "blockedByUserControl": True,
                        "status": ctrl_act,
                        "message": "Session interrupted by user Take Over / Pause.",
                    }
                continue

            if channel == ack_chan or "ok" in parsed:
                return parsed
    finally:
        with contextlib.suppress(RedisError, OSError):
            await pubsub.unsubscribe(ack_chan, ctrl_chan)
            if hasattr(pubsub, "aclose"):
                await pubsub.aclose()
