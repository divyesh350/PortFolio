"""
File: session_manager.py
Description: Browser session coordination, SSRF route guard, Redis frame/control PubSub,
             AES-256-GCM cross-browser cookie capture (`SessionVaultEntry`), submit
             approval gating (`JarvisProposal`), and Obsidian/B2 proof persistence.

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import ipaddress
import json
import socket
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlparse
from uuid import uuid4

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.security import encrypt_secret
from app.core.utils import (
    enqueue_arq_job,
    owned,
    redis_delete,
    redis_get_str,
    redis_set_str,
    resolve_account_scope,
)
from app.db.models.jarvis import (
    BrowserSession,
    JarvisProposal,
    SessionVaultEntry,
    SiteConnection,
)
from app.obsidian import vault_service
from app.services.b2_storage import resolve_b2_settings, upload_b2_bytes
from app.services.proposal_lock import lock_proposal


def browser_ctrl_channel(session_id: str) -> str:
    return f"jarvis:browser:ctrl:{session_id}"


def browser_frames_channel(session_id: str) -> str:
    return f"jarvis:browser:frames:{session_id}"


def browser_ack_channel(cmd_id: str) -> str:
    return f"jarvis:browser:ack:{cmd_id}"


def browser_latest_frame_key(session_id: str) -> str:
    return f"jarvis:browser:latest_frame:{session_id}"


def browser_lock_key(session_id: str) -> str:
    return f"jarvis:browser:lock:{session_id}"


def validate_safe_target_url(raw_url: str) -> str:
    """Validate target URL is strictly public http(s) and non-empty."""
    import re

    # Chat clients can append a word joiner and a replacement character.
    cleaned = re.sub(
        r"(?:[\u2060\ufffd]|%e2%81%a0|%ef%bf%bd)+\Z",
        "",
        (raw_url or "").strip(),
        flags=re.IGNORECASE,
    ).rstrip()
    if not cleaned:
        raise ValueError("Empty URL")
    if not cleaned.startswith(("http://", "https://")):
        cleaned = f"https://{cleaned}"
    parsed = urlparse(cleaned)
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.netloc
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or any(ord(ch) < 32 for ch in cleaned)
    ):
        raise ValueError(f"Invalid URL scheme or host: {raw_url}")
    return cleaned


def _ip_is_blocked(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved


async def is_blocked_host_or_ip(hostname: str) -> bool:
    """Async DNS + IP check blocking localhost, RFC1918, link-local, mapped IPv4, and Docker hosts."""
    host = (hostname or "").strip().lower()
    if (
        not host
        or host in ("localhost", "127.0.0.1", "::1", "0.0.0.0")
        or host.endswith((".local", ".internal", ".localhost"))
    ):
        return True
    try:
        return _ip_is_blocked(ipaddress.ip_address(host))
    except ValueError:
        pass

    try:
        infos = await asyncio.to_thread(socket.getaddrinfo, host, None)
        for info in infos:
            addr_str = info[4][0]
            with contextlib.suppress(ValueError):
                if _ip_is_blocked(ipaddress.ip_address(addr_str)):
                    return True
    except OSError:
        # Fail closed on DNS resolution failure so SSRF checks cannot be bypassed.
        return True
    return False


def append_step_log(session_row: BrowserSession, message: str) -> None:
    """Append timestamped step string into `BrowserSession.stepLogJson`."""
    current = session_row.stepLogJson
    steps: list[dict[str, str]] = (
        list(current.get("steps", [])) if isinstance(current, dict) else []
    )
    steps.append({"ts": datetime.now(UTC).isoformat(), "message": message[:300]})
    next_log: dict[str, Any] = dict(current) if isinstance(current, dict) else {}
    next_log["steps"] = steps[-80:]
    session_row.stepLogJson = next_log


async def publish_screencast_frame(
    redis_client: Redis | None,
    session_id: str,
    data_b64: str,
    *,
    status: str,
    stage: str | None,
) -> None:
    if redis_client is None or not data_b64:
        return
    frame_doc = json.dumps(
        {
            "type": "frame",
            "sessionId": session_id,
            "status": status,
            "stage": stage,
            "imageBase64": data_b64,
            "ts": datetime.now(UTC).isoformat(),
        }
    )
    with contextlib.suppress(RedisError, OSError):
        await redis_set_str(redis_client, browser_latest_frame_key(session_id), data_b64, ex=300)
        await redis_client.publish(browser_frames_channel(session_id), frame_doc)


async def emit_screenshot_frame(
    page: Any,
    redis_client: Redis | None,
    session_id: str,
    *,
    status: str,
    stage: str | None,
) -> bytes | None:
    """Capture a JPEG screenshot directly from Playwright and broadcast it to the live stream."""
    import base64

    try:
        shot = await page.screenshot(type="jpeg", quality=60)
    except Exception:
        return None
    if not shot:
        return None
    b64 = base64.b64encode(shot).decode("ascii")
    await publish_screencast_frame(redis_client, session_id, b64, status=status, stage=stage)
    return bytes(shot)


async def release_browser_lock(redis_client: Redis | None, session_id: str) -> None:
    await redis_delete(redis_client, browser_lock_key(session_id))


def review_payload(session_row: BrowserSession) -> dict[str, Any]:
    return {
        "sessionId": session_row.id,
        "site": session_row.site,
        "provider": session_row.providerUsed or session_row.provider,
        "url": session_row.targetUrl or session_row.sourceUrl,
        "fieldSummary": session_row.fieldSummaryJson,
    }


async def decide_submission(
    db: AsyncSession,
    redis_client: Redis | None,
    proposal_id: str,
    action: str,
    *,
    scope: Any | None = None,
    commit: bool = True,
) -> dict[str, Any]:
    """Serialize approval and cancellation before publishing a single review decision."""
    from fastapi import HTTPException

    prop = await lock_proposal(db, proposal_id)
    if (
        not prop
        or prop.kind != "browser_apply_submit"
        or prop.status != "pending"
        or action not in ("approve", "reject")
    ):
        raise HTTPException(409, "Review already resolved or unavailable.")
    from app.core.utils import AccountScope

    prop_tid = str(prop.tenantId or "default")
    prop_oid = str(prop.ownerId or "default")
    eff_scope = scope or AccountScope(tenant_id=prop_tid, owner_id=prop_oid)
    if prop_tid != eff_scope.tenant_id or prop_oid != eff_scope.owner_id:
        raise HTTPException(404, "Review not found.")
    sid = prop.payload.get("sessionId")
    session = (
        await db.execute(
            select(BrowserSession)
            .where(*owned(BrowserSession, eff_scope))
            .where(BrowserSession.id == sid)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    now = datetime.now(UTC)
    active = (
        session
        and session.submitProposalId == prop.id
        and session.status == "review"
        and session.stage == "awaiting_submit_approval"
    )
    if action == "approve":
        expires_at = prop.expiresAt
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=now.tzinfo)
        if not active or expires_at <= now or review_payload(session) != prop.payload:
            raise HTTPException(409, "Review expired or changed. Prepare a new application.")
        if redis_client is None:
            raise HTTPException(503, "Browser worker unavailable. No approval sent.")
    prop.status = "approved" if action == "approve" else "rejected"
    prop.resolvedAt = now
    if active:
        session.stage = "dispatching" if action == "approve" else "cancelled"
    command = (
        {
            "action": "approve_submit" if action == "approve" else "stop",
            "proposalId": proposal_id,
        }
        if active
        else None
    )
    if commit:
        await db.commit()
    else:
        await db.flush()
        return {
            "success": True,
            "proposalId": proposal_id,
            "status": prop.status,
            "execution": {"action": action, "submitted": False},
            "_pendingCommand": {"sessionId": sid, "command": command} if command else None,
        }
    if command is not None and redis_client is not None:
        try:
            listeners = await redis_client.publish(browser_ctrl_channel(sid), json.dumps(command))
        except (RedisError, OSError):
            listeners = 0
        if not listeners and action == "approve":
            raise HTTPException(
                503,
                "Approval recorded. Delivery unconfirmed. Check the application manually before retrying.",
            )
    return {
        "success": True,
        "proposalId": proposal_id,
        "status": prop.status,
        "execution": {"action": action, "submitted": False},
    }


async def claim_submission(db: AsyncSession, session_id: str, proposal_id: str) -> bool:
    """Only one subscribed worker may progress from dispatch to click."""
    from sqlalchemy import update

    claim = await db.execute(
        update(BrowserSession)
        .where(
            *owned(BrowserSession),
            BrowserSession.id == session_id,
            BrowserSession.status == "review",
            BrowserSession.stage == "dispatching",
            BrowserSession.submitProposalId == proposal_id,
            select(JarvisProposal.id)
            .where(
                JarvisProposal.tenantId == BrowserSession.tenantId,
                JarvisProposal.ownerId == BrowserSession.ownerId,
                JarvisProposal.id == proposal_id,
                JarvisProposal.status == "approved",
                JarvisProposal.expiresAt > datetime.now(UTC),
            )
            .exists(),
        )
        .values(stage="submitting")
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    return claim.rowcount == 1


async def ensure_submit_proposal(
    db: AsyncSession,
    redis_client: Redis | None,
    session_row: BrowserSession,
    *,
    action_description: str,
) -> JarvisProposal:
    """Create or reuse a `JarvisProposal` gating final submission in a browser session."""
    if session_row.submitProposalId:
        existing = (
            await db.execute(
                select(JarvisProposal).where(JarvisProposal.id == session_row.submitProposalId)
            )
        ).scalar_one_or_none()
        if existing is not None:
            return existing

    payload = review_payload(session_row)
    ph = hashlib.sha256(
        json.dumps(payload, sort_keys=True, default=str).encode("utf-8")
    ).hexdigest()[:24]
    scope = resolve_account_scope()
    prop = JarvisProposal(
        ownerId=scope.owner_id,
        tenantId=scope.tenant_id,
        source="browser_agent",
        kind="browser_apply_submit",
        summary=action_description[:240],
        payload=payload,
        payloadHash=ph,
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(hours=24),
    )
    from app.services.action_ledger import stamp_proposal_operation_key

    stamp_proposal_operation_key(prop)
    from app.services.approval_drafts import prepare_connected_proposal

    prepare_connected_proposal(prop)
    db.add(prop)
    await db.flush()
    session_row.submitProposalId = prop.id
    session_row.status = "review"
    session_row.stage = "awaiting_submit_approval"
    append_step_log(session_row, f"Prepared form · waiting UI approval ({prop.id})")
    await db.commit()

    if redis_client is not None:
        with contextlib.suppress(RedisError, OSError):
            await redis_client.publish(
                browser_frames_channel(session_row.id),
                json.dumps(
                    {
                        "type": "approval_required",
                        "sessionId": session_row.id,
                        "proposalId": prop.id,
                        "summary": prop.summary,
                    }
                ),
            )
    return prop


async def save_session_proof_and_obsidian(
    db: AsyncSession,
    redis_client: Redis | None,
    session_row: BrowserSession,
    *,
    topic: str,
    screenshot_bytes: bytes | None,
) -> None:
    """Persist proof screenshot to Backblaze B2 (never Postgres!) and log summary note to Obsidian."""
    del redis_client
    proof_key: str | None = None
    if screenshot_bytes:
        key = f"job-proofs/{session_row.site}/{session_row.id}.jpg"
        with contextlib.suppress(Exception):
            b2_cfg = await resolve_b2_settings(db)
            if b2_cfg is not None:
                await upload_b2_bytes(b2_cfg, key, screenshot_bytes, "image/jpeg")
                proof_key = key
                session_row.proofKey = key

    vault_root = get_settings().obsidian_vault_path
    with contextlib.suppress(Exception):
        res = vault_service.save_research_report(
            vault_root,
            topic=topic,
            summary=f"Browser session `{session_row.id}` on `{session_row.site}` via `{session_row.providerUsed or session_row.provider}`.",
            key_findings=[
                f"Target URL: {session_row.targetUrl or session_row.sourceUrl or ''}",
                f"Proof B2 Key: {proof_key or 'local/not uploaded'}",
                f"Fields filled: {len((session_row.fieldSummaryJson or {}).get('answers', {}))}",
            ],
            sources=[str(session_row.targetUrl or session_row.sourceUrl or "")],
        )
        session_row.obsidianNotePath = str(
            res.get("relativePath") or res.get("relative_path") or ""
        )
    await db.commit()


async def store_cookies_in_vault(
    db: AsyncSession,
    *,
    site: str,
    domain_filter: str,
    cookies: list[dict[str, Any]],
    provider_name: str,
    account_label: str | None = None,
) -> dict[str, Any]:
    """Encrypt captured cookies into `SessionVaultEntry` and mark `SiteConnection` connected."""
    secret = (get_settings().auth_secret or "").strip()
    if len(secret) < 32:
        raise ValueError("AUTH_SECRET (>= 32 chars) is required to encrypt browser cookies.")

    clean_site = site.strip().lower()
    raw_json = json.dumps(cookies)
    enc = encrypt_secret(raw_json, secret_override=secret)
    now = datetime.now(UTC)
    expires = now + timedelta(days=7)

    conn = (
        await db.execute(
            select(SiteConnection)
            .where(*owned(SiteConnection))
            .where(SiteConnection.site == clean_site)
        )
    ).scalar_one_or_none()
    if conn is None:
        conn = SiteConnection(
            tenantId=resolve_account_scope().tenant_id,
            ownerId=resolve_account_scope().owner_id,
            site=clean_site,
            loginState="connected",
            authMode="cookie_vault",
            accountLabel=account_label,
            providerName=provider_name,
            lastVerifiedAt=now,
            expiresAt=expires,
        )
        db.add(conn)
        await db.flush()
    else:
        conn.loginState = "connected"
        conn.authMode = "cookie_vault"
        conn.providerName = provider_name
        if account_label:
            conn.accountLabel = account_label
        conn.lastVerifiedAt = now
        conn.expiresAt = expires
        conn.lastError = None

    # Revoke older entries for the same site so the freshest session wins
    old_rows = (
        (
            await db.execute(
                select(SessionVaultEntry)
                .where(*owned(SessionVaultEntry))
                .where(
                    SessionVaultEntry.site == clean_site,
                    SessionVaultEntry.revokedAt.is_(None),
                )
            )
        )
        .scalars()
        .all()
    )
    for old in old_rows:
        old.revokedAt = now

    entry = SessionVaultEntry(
        tenantId=resolve_account_scope().tenant_id,
        ownerId=resolve_account_scope().owner_id,
        site=clean_site,
        siteConnectionId=conn.id,
        domainFilter=domain_filter or clean_site,
        encryptedPayload=enc.ciphertext,
        iv=enc.iv,
        authTag=enc.auth_tag,
        cookieCount=len(cookies),
        payloadBytes=len(raw_json.encode("utf-8")),
        expiresAt=expires,
    )
    db.add(entry)
    await db.commit()
    await db.refresh(entry)
    return {
        "ok": True,
        "vaultEntryId": entry.id,
        "site": clean_site,
        "cookieCount": entry.cookieCount,
        "expiresAt": entry.expiresAt.isoformat(),
        "portableProviders": ["docker_chromium", "browserless", "anchor", "kernel"],
    }


async def send_session_command(
    db: AsyncSession,
    redis_client: Redis | None,
    session_id: str,
    action: str,
    payload: dict[str, Any] | None = None,
    *,
    wait_for_ack: bool = False,
    timeout_sec: float = 15.0,
) -> dict[str, Any]:
    """Send a control command (`takeover`, `resume`, `pause`, `kill`, `browser_act`, `capture_cookies`, `approve_submit`) to a running browser session."""
    session_row = (
        await db.execute(
            select(BrowserSession)
            .where(*owned(BrowserSession))
            .where(BrowserSession.id == session_id)
        )
    ).scalar_one_or_none()
    if session_row is None:
        return {"ok": False, "error": "Session not found"}

    act = action.strip().lower()
    if wait_for_ack and session_row.status in ("failed", "stopped", "completed", "idle_expired"):
        return {
            "ok": False,
            "error": (
                f"Browser session is {session_row.status}. Launch a new session to run commands."
            ),
        }
    if act == "takeover":
        await redis_set_str(redis_client, browser_lock_key(session_id), "takeover", ex=600)
        session_row.status = "takeover"
        session_row.stage = "user_takeover"
        append_step_log(session_row, "User took over live browser control")
        await db.commit()
    elif act in ("resume", "human_done"):
        await redis_delete(redis_client, browser_lock_key(session_id))
        session_row.status = "running"
        session_row.stage = "ai_resumed"
        append_step_log(session_row, "Resumed AI control")
        await db.commit()
    elif act == "pause":
        await redis_set_str(redis_client, browser_lock_key(session_id), "paused", ex=600)
        session_row.status = "paused"
        await db.commit()
    elif act in ("kill", "stop"):
        await redis_delete(
            redis_client, browser_lock_key(session_id), browser_latest_frame_key(session_id)
        )
        session_row.status = "stopped"
        session_row.stage = "stopped"
        session_row.endedAt = datetime.now(UTC)
        append_step_log(session_row, "Session stopped by user")
        await db.commit()

    cmd_id = uuid4().hex[:12]
    if act in ("submit", "approve_submit"):
        return {"ok": False, "error": "Use the individual application review."}
    message = {**(payload or {}), "action": act, "cmdId": cmd_id}
    if redis_client is None:
        if wait_for_ack:
            return {"ok": False, "error": "Browser control is unavailable."}
        return {"ok": True, "dispatched": False, "reason": "Redis not available"}

    if not wait_for_ack:
        with contextlib.suppress(RedisError, OSError):
            await redis_client.publish(browser_ctrl_channel(session_id), json.dumps(message))
            return {"ok": True, "dispatched": True, "action": act}
        return {"ok": True, "dispatched": False, "reason": "Redis publish unavailable"}

    try:
        pubsub = redis_client.pubsub()
        await pubsub.subscribe(browser_ack_channel(cmd_id))
    except (RedisError, OSError):
        return {"ok": False, "error": "Redis pubsub unavailable for browser command."}
    try:
        await redis_client.publish(browser_ctrl_channel(session_id), json.dumps(message))
        deadline = asyncio.get_running_loop().time() + timeout_sec
        while asyncio.get_running_loop().time() < deadline:
            msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=0.5)
            if msg and isinstance(msg.get("data"), str):
                return json.loads(msg["data"])
        return {"ok": False, "error": "Browser action timed out waiting for worker ack."}
    except (RedisError, OSError, json.JSONDecodeError) as exc:
        return {"ok": False, "error": f"Browser control channel error: {exc}"}
    finally:
        with contextlib.suppress(Exception):
            await pubsub.unsubscribe(browser_ack_channel(cmd_id))
            await pubsub.aclose()


async def create_browser_session(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    url: str,
    provider: str = "docker_chromium",
    mode: str = "general",
    session_kind: str = "general",
    goal_prompt: str = "",
    pending_goal: str = "",
) -> dict[str, Any]:
    """Create a `BrowserSession` row and enqueue execution on the ARQ browser worker."""
    if mode == "job_apply" or session_kind == "job_apply":
        from app.services.candidate_profile import (
            get_or_create_candidate_profile,
            missing_profile_fields,
        )

        missing = missing_profile_fields(await get_or_create_candidate_profile(db))
        if missing:
            raise ValueError("Update Job Applier Profile before applying: " + ", ".join(missing))
    del goal_prompt
    safe_url = validate_safe_target_url(url)
    host = (urlparse(safe_url).hostname or "").lower()
    if await is_blocked_host_or_ip(host):
        raise ValueError(f"Blocked internal/private host: {host}")

    site = host.removeprefix("www.").split(":")[0]
    clean_pending = (pending_goal or "").strip()
    initial_log: dict[str, Any] | None = (
        {"steps": [], "pendingGoal": clean_pending} if clean_pending else None
    )
    row = BrowserSession(
        tenantId=resolve_account_scope().tenant_id,
        ownerId=resolve_account_scope().owner_id,
        provider=provider,
        providerUsed=provider,
        site=site,
        sourceUrl=safe_url,
        targetUrl=safe_url,
        mode=mode,
        sessionKind=session_kind,
        executionMode="cdp",
        status="queued",
        stage="queued",
        stepLogJson=initial_log,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)

    # Check if saved vault cookies exist for this site
    existing_cookie_entry = (
        await db.execute(
            select(SessionVaultEntry)
            .where(*owned(SessionVaultEntry))
            .where(
                SessionVaultEntry.site == site,
                SessionVaultEntry.revokedAt.is_(None),
                SessionVaultEntry.expiresAt > datetime.now(UTC),
            )
            .order_by(SessionVaultEntry.createdAt.desc())
            .limit(1)
        )
    ).scalar_one_or_none()

    job_id = await enqueue_arq_job("execute_browser_session_job", row.id)
    if not job_id:
        row.status = "failed"
        row.stage = "queue_unavailable"
        row.endedAt = datetime.now(UTC)
        await db.commit()
        raise ValueError("Browser queue unavailable. No session was started.")

    return {
        "ok": True,
        "sessionId": row.id,
        "provider": provider,
        "site": site,
        "url": safe_url,
        "mode": mode,
        "hasSavedCookies": existing_cookie_entry is not None,
        "arqJobId": job_id,
    }


async def get_active_browser_session(db: AsyncSession) -> BrowserSession | None:
    """Return most recent active browser session if running/paused/takeover/review."""
    return (
        await db.execute(
            select(BrowserSession)
            .where(*owned(BrowserSession))
            .where(BrowserSession.status.in_(["queued", "running", "paused", "takeover", "review"]))
            .order_by(BrowserSession.startedAt.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def read_browser_lock(redis_client: Redis | None, session_id: str) -> str | None:
    return await redis_get_str(redis_client, browser_lock_key(session_id))
