"""
File: providers.py
Description: Multi-provider browser runtime router supporting Docker Chromium,
             Browserless, Anchor, and Kernel with shared AES-256-GCM Session Vault
             cookie injection, live cookie capture, screencast streaming, and
             AI provider recommendation/choice generation.

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlparse

import httpx
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.application import (
    form_digest,
    prepare_application,
    submit_application,
    wait_for_decision,
)
from app.browser.local_runner import (
    IDLE_REAPER_TIMEOUT_SEC,
    IdleReaperTracker,
    ScreencastThrottle,
    execute_local_browser_session,
    execute_page_action,
    execute_pending_goal_on_page,
    forward_takeover_input,
    load_vault_cookies_for_site,
    ssrf_route_guard,
)
from app.browser.session_manager import (
    append_step_log,
    browser_ack_channel,
    browser_ctrl_channel,
    browser_latest_frame_key,
    browser_lock_key,
    claim_submission,
    emit_screenshot_frame,
    ensure_submit_proposal,
    is_blocked_host_or_ip,
    publish_screencast_frame,
    release_browser_lock,
    save_session_proof_and_obsidian,
    store_cookies_in_vault,
)
from app.core.utils import owned, redis_delete, redis_get_str
from app.db.models.jarvis import BrowserProviderConfig, BrowserSession, SessionVaultEntry
from app.services.candidate_profile import (
    get_or_create_candidate_profile,
)
from app.services.secrets import resolve_many_secrets

logger = logging.getLogger(__name__)


async def list_browser_provider_options(
    db: AsyncSession,
    *,
    site: str = "",
    session_kind: str = "general",
) -> dict[str, Any]:
    """Return all 4 browser configurations with readiness, cost profile, and AI recommendation."""
    keys = await resolve_many_secrets(
        db,
        [
            "browserless_token",
            "browserless_proxy",
            "anchor_api_key",
            "kernel_api_key",
            "obscura_cdp_token",
        ],
    )
    configs = (await db.execute(select(BrowserProviderConfig))).scalars().all()
    cfg_map = {c.provider: c for c in configs}

    # Check if site already has saved vault cookies
    has_cookies = False
    if site:
        raw_site = site.strip().lower()
        if "://" in raw_site:
            clean_site = (urlparse(raw_site).hostname or raw_site).removeprefix("www.")
        else:
            clean_site = raw_site.split("/")[0].split(":")[0].removeprefix("www.")
        cookie_row = (
            await db.execute(
                select(SessionVaultEntry)
                .where(*owned(SessionVaultEntry))
                .where(
                    SessionVaultEntry.site == clean_site,
                    SessionVaultEntry.revokedAt.is_(None),
                    SessionVaultEntry.expiresAt > datetime.now(UTC),
                )
                .order_by(SessionVaultEntry.createdAt.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        has_cookies = cookie_row is not None

    is_job = session_kind == "job_apply" or any(
        j in site.lower()
        for j in ("linkedin", "naukri", "wellfound", "indeed", "workday", "lever", "greenhouse")
    )

    def _enabled(name: str, default: bool = True) -> bool:
        c = cfg_map.get(name)
        return c.enabled if c is not None else default

    anchor_ready = bool(keys.get("anchor_api_key")) and _enabled("anchor")
    browserless_ready = bool(
        keys.get("browserless_token") or keys.get("browserless_proxy")
    ) and _enabled("browserless")
    kernel_ready = bool(keys.get("kernel_api_key")) and _enabled("kernel")
    docker_ready = _enabled("docker_chromium", True)
    from app.services.feature_flags import obscura_enabled

    obscura_ready = obscura_enabled() and bool(
        (keys.get("obscura_cdp_token") or "").strip()
        or os.environ.get("OBSCURA_CDP_TOKEN", "").strip()
    )

    recommended = "docker_chromium"
    if not docker_ready:
        if is_job and anchor_ready:
            recommended = "anchor"
        elif browserless_ready:
            recommended = "browserless"
        elif anchor_ready:
            recommended = "anchor"
        elif kernel_ready:
            recommended = "kernel"

    options = [
        {
            "id": "docker_chromium",
            "name": "Docker Chromium (Local)",
            "configured": docker_ready,
            "cost": "Free (local container)",
            "bestFor": "Interactive Take Over login, Indian IP, zero API cost",
            "recommended": recommended == "docker_chromium",
        },
        {
            "id": "browserless",
            "name": "Browserless Cloud",
            "configured": browserless_ready,
            "cost": "Token-metered cloud",
            "bestFor": "Fast headless cloud CDP & web scraping",
            "recommended": recommended == "browserless",
            "missingKey": None
            if keys.get("browserless_token") or keys.get("browserless_proxy")
            else "BROWSERLESS_TOKEN",
        },
        {
            "id": "anchor",
            "name": "Anchor Browser",
            "configured": anchor_ready,
            "cost": "Cloud isolated profiles",
            "bestFor": "Anti-bot job portals & persistent cloud profiles",
            "recommended": recommended == "anchor",
            "missingKey": None if keys.get("anchor_api_key") else "ANCHOR_API_KEY",
        },
        {
            "id": "kernel",
            "name": "Kernel Cloud Browser",
            "configured": kernel_ready,
            "cost": "Ephemeral cloud units",
            "bestFor": "Isolated serverless browser tasks",
            "recommended": recommended == "kernel",
            "missingKey": None if keys.get("kernel_api_key") else "KERNEL_API_KEY",
        },
    ]
    if obscura_enabled():
        options.append(
            {
                "id": "obscura",
                "name": "Obscura (experimental)",
                "configured": obscura_ready,
                "cost": "Local optional profile",
                "bestFor": "Eligible public reads after the isolation benchmark",
                "recommended": False,
                "missingKey": None if obscura_ready else "OBSCURA_CDP_TOKEN",
            }
        )
    return {
        "recommended": recommended,
        "hasSavedCookies": has_cookies,
        "options": options,
    }


async def _resolve_remote_cdp_endpoint(db: AsyncSession, provider: str) -> tuple[str, str | None]:
    """Provision a remote CDP WebSocket URL for Browserless, Anchor, or Kernel."""
    keys = await resolve_many_secrets(
        db,
        [
            "browserless_token",
            "browserless_proxy",
            "anchor_api_key",
            "kernel_api_key",
            "obscura_cdp_token",
        ],
    )
    if provider == "obscura":
        from app.services.feature_flags import obscura_enabled

        if not obscura_enabled():
            raise RuntimeError("Obscura is disabled.")
        token = (keys.get("obscura_cdp_token") or os.environ.get("OBSCURA_CDP_TOKEN") or "").strip()
        url = (os.environ.get("OBSCURA_CDP_URL") or "ws://obscura:9222/devtools/browser").strip()
        if not token:
            raise RuntimeError("OBSCURA_CDP_TOKEN is not configured.")
        return url, token

    if provider == "browserless":
        proxy = (keys.get("browserless_proxy") or "").strip()
        if proxy:
            return proxy, None
        token = (keys.get("browserless_token") or "").strip()
        if not token:
            raise RuntimeError("BROWSERLESS_TOKEN is not configured in Settings -> API Keys Vault.")
        return f"wss://production-sfo.browserless.io?token={token}", None

    if provider == "anchor":
        api_key = (keys.get("anchor_api_key") or "").strip()
        if not api_key:
            raise RuntimeError("ANCHOR_API_KEY is not configured in Settings -> API Keys Vault.")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                "https://api.anchorbrowser.io/v1/sessions",
                headers={"anchor-api-key": api_key},
                json={"headless": False},
            )
            resp.raise_for_status()
            data = resp.json().get("data") or resp.json()
            cdp_url = str(data.get("cdp_url") or data.get("wsEndpoint") or "")
            ext_id = str(data.get("id") or "") or None
            if not cdp_url:
                raise RuntimeError("Anchor session response did not include cdp_url.")
            parsed_cdp = urlparse(cdp_url)
            if not parsed_cdp.hostname or await is_blocked_host_or_ip(parsed_cdp.hostname):
                raise RuntimeError("Remote CDP endpoint failed SSRF validation.")
            return cdp_url, ext_id

    if provider == "kernel":
        api_key = (keys.get("kernel_api_key") or "").strip()
        if not api_key:
            raise RuntimeError("KERNEL_API_KEY is not configured in Settings -> API Keys Vault.")
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                "https://api.onkernel.com/browsers",
                headers={"Authorization": f"Bearer {api_key}"},
                json={"stealth": False},
            )
            resp.raise_for_status()
            data = resp.json()
            cdp_url = str(data.get("cdp_ws_url") or data.get("wsEndpoint") or "")
            ext_id = str(data.get("session_id") or data.get("id") or "") or None
            if not cdp_url:
                raise RuntimeError("Kernel browser response did not include cdp_ws_url.")
            parsed_cdp = urlparse(cdp_url)
            if not parsed_cdp.hostname or await is_blocked_host_or_ip(parsed_cdp.hostname):
                raise RuntimeError("Remote CDP endpoint failed SSRF validation.")
            return cdp_url, ext_id

    raise RuntimeError(f"Unsupported remote browser provider '{provider}'.")


async def execute_browser_session(
    db: AsyncSession,
    redis_client: Redis | None,
    session_id: str,
    *,
    max_duration_sec: int = 600,
) -> dict[str, Any]:
    """Execute a `BrowserSession` using whichever provider was selected (`docker_chromium`, `browserless`, `anchor`, `kernel`)."""
    session_row = (
        await db.execute(
            select(BrowserSession)
            .where(*owned(BrowserSession))
            .where(BrowserSession.id == session_id)
        )
    ).scalar_one_or_none()
    if session_row is None:
        return {"ok": False, "error": "BrowserSession not found"}

    provider = (session_row.provider or "docker_chromium").strip().lower()
    if provider in ("docker", "docker_chromium", "local", "local_indian_ip"):
        session_row.providerUsed = "docker_chromium"
        await db.commit()
        return await execute_local_browser_session(
            db, redis_client, session_id, max_duration_sec=max_duration_sec
        )

    # Cloud CDP providers: browserless, anchor, kernel
    try:
        from playwright.async_api import async_playwright
    except ImportError as exc:
        session_row.status = "failed"
        session_row.errorKind = "playwright_not_installed"
        session_row.endedAt = datetime.now(UTC)
        append_step_log(session_row, "Playwright is not installed in this container.")
        await db.commit()
        raise RuntimeError("Playwright is required for cloud CDP execution.") from exc

    obscura_token = None
    try:
        cdp_url, ext_id = await _resolve_remote_cdp_endpoint(db, provider)
        if provider == "obscura":
            obscura_token = ext_id
            ext_id = None
    except Exception as exc:
        if provider == "obscura":
            session_row.providerUsed = "docker_chromium"
            append_step_log(
                session_row,
                f"Obscura unavailable ({exc}); one Chromium retry for this read.",
            )
            await db.commit()
            return await execute_local_browser_session(
                db, redis_client, session_id, max_duration_sec=max_duration_sec
            )
        session_row.status = "failed"
        session_row.errorKind = "provider_config_error"
        session_row.endedAt = datetime.now(UTC)
        append_step_log(session_row, f"{provider} launch failed: {exc}")
        await db.commit()
        return {"ok": False, "error": str(exc)}

    target_url = (session_row.targetUrl or session_row.sourceUrl or "").strip()
    if not target_url:
        session_row.status = "failed"
        session_row.errorKind = "missing_target_url"
        session_row.stage = "rejected"
        session_row.endedAt = datetime.now(UTC)
        append_step_log(session_row, "Rejected: no target URL provided")
        await db.commit()
        return {"ok": False, "error": "No target URL specified for browser session."}

    session_row.providerUsed = provider
    session_row.externalSessionId = ext_id
    session_row.status = "running"
    session_row.stage = f"connecting_{provider}"
    append_step_log(session_row, f"Connecting {provider} CDP for {target_url}")
    await db.commit()

    throttle = ScreencastThrottle()
    idle_tracker = IdleReaperTracker(
        timeout_seconds=min(float(max_duration_sec), IDLE_REAPER_TIMEOUT_SEC)
    )
    stop_event = asyncio.Event()
    submit_approved_event = asyncio.Event()

    browser = None
    ctrl_task: asyncio.Task[None] | None = None
    obscura_fallback = False
    try:
        async with async_playwright() as p:
            connect_kwargs = (
                {"headers": {"Authorization": f"Bearer {obscura_token}"}} if obscura_token else {}
            )
            browser = await p.chromium.connect_over_cdp(cdp_url, **connect_kwargs)
            context = await browser.new_context(viewport={"width": 1280, "height": 720})
            await context.route("**/*", ssrf_route_guard)
            cookies = await load_vault_cookies_for_site(db, session_row.site)
            if cookies:
                with contextlib.suppress(Exception):
                    await context.add_cookies(cookies)  # type: ignore[arg-type]
                    append_step_log(
                        session_row,
                        f"Injected {len(cookies)} Session Vault cookies into {provider}",
                    )
                    await db.commit()

            page = context.pages[0] if context.pages else await context.new_page()
            cdp = await context.new_cdp_session(page)

            async def _on_frame(params: dict[str, Any]) -> None:
                frame_id = params.get("sessionId")
                data_b64 = str(params.get("data") or "")
                if frame_id is not None:
                    with contextlib.suppress(Exception):
                        await cdp.send("Page.screencastFrameAck", {"sessionId": frame_id})
                if data_b64 and throttle.should_emit():
                    await publish_screencast_frame(
                        redis_client,
                        session_id,
                        data_b64,
                        status=session_row.status,
                        stage=session_row.stage,
                    )

            cdp.on("Page.screencastFrame", lambda params: asyncio.create_task(_on_frame(params)))
            with contextlib.suppress(Exception):
                await cdp.send(
                    "Page.startScreencast",
                    {
                        "format": "jpeg",
                        "quality": 60,
                        "maxWidth": 1280,
                        "maxHeight": 720,
                        "everyNthFrame": 1,
                    },
                )

            async def _control_listener() -> None:
                if redis_client is None:
                    return
                pubsub = redis_client.pubsub()
                await pubsub.subscribe(browser_ctrl_channel(session_id))
                try:
                    async for raw_msg in pubsub.listen():
                        if stop_event.is_set():
                            break
                        if raw_msg.get("type") != "message":
                            continue
                        try:
                            cmd = json.loads(str(raw_msg.get("data") or "{}"))
                        except json.JSONDecodeError:
                            continue
                        act = str(cmd.get("action") or "").lower()
                        cmd_id = str(cmd.get("cmdId") or "").strip()
                        ack_res: dict[str, Any] = {"ok": True, "action": act}

                        if act == "ping":
                            ack_res = {"ok": True, "action": "ping", "url": str(page.url)}
                        elif (
                            act == "approve_submit"
                            and session_row.status == "review"
                            and cmd.get("proposalId")
                            and cmd["proposalId"] == session_row.submitProposalId
                        ):
                            idle_tracker.touch()
                            submit_approved_event.set()
                        elif act in ("kill", "stop"):
                            stop_event.set()
                            if cmd_id:
                                with contextlib.suppress(RedisError, OSError):
                                    await redis_client.publish(
                                        browser_ack_channel(cmd_id), json.dumps(ack_res)
                                    )
                            break
                        elif act == "capture_cookies":
                            from app.browser.local_runner import cookie_belongs_to_site

                            idle_tracker.touch()
                            live_cookies = await context.cookies()
                            domain = urlparse(str(page.url)).hostname or session_row.site
                            scoped_cookies = [
                                dict(c)
                                for c in live_cookies
                                if cookie_belongs_to_site(dict(c), domain)
                            ]
                            ack_res = await store_cookies_in_vault(
                                db,
                                site=session_row.site,
                                domain_filter=domain,
                                cookies=scoped_cookies,
                                provider_name=provider,
                            )
                            append_step_log(
                                session_row,
                                f"Captured {ack_res['cookieCount']} cookies into portable Vault",
                            )
                            await db.commit()
                        elif act == "input" and isinstance(cmd.get("input"), dict):
                            idle_tracker.touch()
                            await forward_takeover_input(page, cmd["input"])
                            await emit_screenshot_frame(
                                page,
                                redis_client,
                                session_id,
                                status=session_row.status,
                                stage=session_row.stage,
                            )
                        elif act == "browser_act":
                            lock_val = await redis_get_str(
                                redis_client, browser_lock_key(session_id)
                            )
                            await db.refresh(session_row)
                            if lock_val or session_row.status in ("takeover", "paused"):
                                ack_res = {"ok": False, "blockedByUserControl": True}
                            else:
                                idle_tracker.touch()
                                ack_res = await execute_page_action(
                                    page,
                                    action=str(cmd.get("act") or "extract_text"),
                                    target=str(cmd.get("target") or ""),
                                    value=str(cmd.get("value") or ""),
                                    submit=bool(cmd.get("submit")),
                                )
                                session_row.sourceUrl = str(page.url)
                                session_row.targetUrl = str(page.url)
                                append_step_log(
                                    session_row,
                                    f"{cmd.get('act')} -> {'ok' if ack_res.get('ok') else ack_res.get('error')}",
                                )
                                await db.commit()
                                await emit_screenshot_frame(
                                    page,
                                    redis_client,
                                    session_id,
                                    status=session_row.status,
                                    stage=session_row.stage,
                                )

                        if cmd_id:
                            with contextlib.suppress(RedisError, OSError):
                                await redis_client.publish(
                                    browser_ack_channel(cmd_id), json.dumps(ack_res)
                                )
                except (RedisError, asyncio.CancelledError, OSError):
                    pass
                finally:
                    with contextlib.suppress(Exception):
                        await pubsub.unsubscribe(browser_ctrl_channel(session_id))
                        await pubsub.aclose()

            ctrl_task = asyncio.create_task(_control_listener())
            await page.goto(target_url, wait_until="domcontentloaded", timeout=30000)
            session_row.sourceUrl = str(page.url)
            session_row.targetUrl = str(page.url)
            append_step_log(session_row, f"Opened {page.url} in {provider}")
            await db.commit()
            await emit_screenshot_frame(
                page,
                redis_client,
                session_id,
                status=session_row.status,
                stage=session_row.stage,
            )

            is_job = session_row.mode == "job_apply" or session_row.sessionKind == "job_apply"
            if not is_job:
                await execute_pending_goal_on_page(db, redis_client, session_row, page)
                session_row.stage = "ready"
                await db.commit()
                await stop_event.wait()
            else:
                profile = await get_or_create_candidate_profile(db)
                review_url = page.url
                summary = await prepare_application(page, profile)
                reviewed = await form_digest(page)
                session_row.fieldSummaryJson = {**(session_row.fieldSummaryJson or {}), **summary}
                session_row.targetUrl = review_url
                await emit_screenshot_frame(
                    page, redis_client, session_id, status="review", stage="prepared"
                )
                if (
                    not summary["answers"]
                    or summary["unknownQuestions"]
                    or session_row.site == "linkedin"
                    or session_row.site.endswith("linkedin.com")
                ):
                    session_row.status = "takeover"
                    session_row.stage = "manual_review"
                    append_step_log(
                        session_row, "Review the form manually. No automatic submission."
                    )
                    await db.commit()
                    await stop_event.wait()
                    return {"ok": False, "status": "stopped", "sessionId": session_id}
                submit_approved_event.clear()
                await ensure_submit_proposal(
                    db,
                    redis_client,
                    session_row,
                    action_description=f"Submit reviewed application on {session_row.site}",
                )
                approved = await wait_for_decision(
                    submit_approved_event, stop_event, max_duration_sec
                )
                if approved and not await claim_submission(
                    db, session_id, session_row.submitProposalId
                ):
                    return {"ok": False, "status": "review_unavailable", "sessionId": session_id}
                outcome = (
                    await submit_application(
                        page, review_url, reviewed=reviewed, stopped=stop_event
                    )
                    if approved
                    else "stopped"
                )
                session_row.stage = outcome
                session_row.status = "submitted" if outcome == "confirmed" else "stopped"
                session_row.endedAt = datetime.now(UTC)
                append_step_log(session_row, f"Application result: {outcome}")
                await db.commit()
                if outcome == "confirmed":
                    await save_session_proof_and_obsidian(
                        db,
                        redis_client,
                        session_row,
                        topic=f"Submission Proof - {session_row.site}",
                        screenshot_bytes=await page.screenshot(type="jpeg", quality=60),
                    )
    except Exception as exc:
        if provider == "obscura":
            obscura_fallback = True
            session_row.providerUsed = "docker_chromium"
            append_step_log(
                session_row,
                f"Obscura read failed ({str(exc)[:120]}); one Chromium retry.",
            )
            with contextlib.suppress(Exception):
                await db.commit()
        else:
            session_row.status = "failed"
            session_row.stage = "error"
            session_row.endedAt = datetime.now(UTC)
            append_step_log(session_row, f"{provider} session failed: {str(exc)[:180]}")
            with contextlib.suppress(Exception):
                await db.commit()
    finally:
        stop_event.set()
        if ctrl_task is not None:
            ctrl_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await ctrl_task
        if cdp is not None:
            with contextlib.suppress(Exception):
                await cdp.send("Page.stopScreencast")
        if browser is not None:
            with contextlib.suppress(Exception):
                await browser.close()
        await release_browser_lock(redis_client, session_id)
        await redis_delete(redis_client, browser_latest_frame_key(session_id))

    if obscura_fallback:
        return await execute_local_browser_session(
            db, redis_client, session_id, max_duration_sec=max_duration_sec
        )
    return {"ok": True, "sessionId": session_id, "provider": provider, "status": session_row.status}
