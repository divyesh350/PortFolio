"""
File: local_runner.py
Description: Local Indian-IP Playwright/Chromium browser runtime executed inside the
             ARQ `worker` container with CDP screencast streaming (`Page.startScreencast`),
             24h encrypted Session Vault cookie injection, CandidateApplyProfile form
             auto-filling, interactive Take Over input relay, and Obsidian/B2 proof capture.

Responsibilities:
    - Launch Chromium lazily via `playwright.async_api` (keeps API slim without Chromium).
    - Encode live A/V on demand and keep a lightweight JPEG fallback.
    - Relay interactive mouse clicks, scroll wheel, and keyboard input during `takeover`.
    - Run `web_research` autonomously (save findings into `02-Research/<slug>.md`) or
      prepare `job_apply` / `web_action` forms with `JarvisProposal` submit gating.

Dependencies:
    - playwright (optional/worker runtime)
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import os
import re
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlparse

from cryptography.exceptions import InvalidTag
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.application import (
    form_digest,
    prepare_application,
    submit_application,
    wait_for_decision,
)
from app.browser.live_media import LiveMedia
from app.browser.session_manager import (
    append_step_log,
    browser_ack_channel,
    browser_ctrl_channel,
    browser_frames_channel,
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
    validate_safe_target_url,
)
from app.core.config import get_settings
from app.core.security import decrypt_secret
from app.core.utils import redis_delete, redis_get_str
from app.db.models.jarvis import BrowserSession, SessionVaultEntry
from app.services.candidate_profile import (
    get_or_create_candidate_profile,
)

logger = logging.getLogger(__name__)

MIN_FRAME_INTERVAL_SEC = 0.25  # Caps CDP screencast to <= 4 FPS for CPU & tunnel efficiency
IDLE_REAPER_TIMEOUT_SEC = 600.0


class IdleReaperTracker:
    """Rolling inactivity tracker for 10-minute idle browser session reaping."""

    def __init__(
        self,
        *,
        timeout_seconds: float = IDLE_REAPER_TIMEOUT_SEC,
        now_fn: Callable[[], float] | None = None,
    ) -> None:
        self._timeout = max(1.0, float(timeout_seconds))
        self._now_fn = now_fn or time.monotonic
        self._last_activity = self._now_fn()

    def touch(self, now: float | None = None) -> None:
        """Record interactive user or AI activity."""
        self._last_activity = self._now_fn() if now is None else now

    def is_expired(self, now: float | None = None) -> bool:
        """Return True once inactivity meets or exceeds the configured timeout."""
        current = self._now_fn() if now is None else now
        return (current - self._last_activity) >= self._timeout


async def ssrf_route_guard(route: Any) -> None:
    """Playwright `page.route` SSRF interceptor blocking local/RFC1918/Docker targets."""
    raw_url = str(getattr(getattr(route, "request", None), "url", "") or "")
    try:
        cleaned = validate_safe_target_url(raw_url)
    except ValueError:
        await route.abort("blockedbyclient")
        return
    hostname = (urlparse(cleaned).hostname or "").strip().lower()
    if await is_blocked_host_or_ip(hostname):
        await route.abort("blockedbyclient")
        return
    await route.continue_()


async def _find_target_locator(page: Any, target: str) -> Any | None:
    clean = (target or "").strip()
    if not clean:
        return None
    if REF_PATTERN.match(clean):
        ref_loc = page.locator(f'[data-jarvis-ref="{clean}"]').first
        with contextlib.suppress(Exception):
            if await ref_loc.count() > 0:
                return ref_loc
    if clean.startswith(("#", ".", "[")) or ">" in clean or "=" in clean:
        loc = page.locator(clean).first
        if await loc.count() > 0:
            return loc
    candidates = [
        page.get_by_role("button", name=clean),
        page.get_by_role("link", name=clean),
        page.get_by_role("searchbox", name=clean),
        page.get_by_role("textbox", name=clean),
        page.get_by_label(clean),
        page.get_by_placeholder(clean),
        page.get_by_text(clean),
    ]
    for cand in candidates:
        with contextlib.suppress(Exception):
            if await cand.count() > 0:
                return cand.first
    return None


REF_PATTERN = re.compile(r"^e\d{1,3}$")
MAX_SNAPSHOT_ELEMENTS = 80

_SNAPSHOT_JS = """
(max) => {
  document.querySelectorAll('[data-jarvis-ref]').forEach((n) => n.removeAttribute('data-jarvis-ref'));
  const sel = 'a[href],button,input,textarea,select,[role="button"],[role="link"],' +
    '[role="textbox"],[role="searchbox"],[role="tab"],[contenteditable="true"]';
  const vh = window.innerHeight || 720;
  const out = [];
  for (const el of document.querySelectorAll(sel)) {
    if (out.length >= max) break;
    if (el.disabled || el.type === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < -vh || r.top > vh * 2) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none') continue;
    const idx = out.length + 1;
    el.setAttribute('data-jarvis-ref', 'e' + idx);
    const role = el.getAttribute('role') || (el.tagName === 'A' ? 'link' :
      el.tagName === 'BUTTON' ? 'button' : el.tagName === 'SELECT' ? 'select' :
      el.tagName === 'TEXTAREA' ? 'textbox' :
      el.type === 'search' ? 'searchbox' : el.tagName === 'INPUT' ? 'textbox' : 'element');
    const name = (el.getAttribute('aria-label') || el.innerText || el.placeholder ||
      el.getAttribute('title') || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    let line = '[e' + idx + '] ' + role + ' "' + name + '"';
    if (el.tagName === 'A') line += ' href="' + (el.getAttribute('href') || '').slice(0, 100) + '"';
    else if ('value' in el && el.tagName !== 'BUTTON') line += ' value="' + String(el.value || '').slice(0, 40) + '"';
    out.push(line);
  }
  return out;
}
"""


async def capture_interactive_snapshot(page: Any) -> list[str]:
    """Stamp up to 80 visible interactive elements with data-jarvis-ref and describe them."""
    try:
        lines = await page.evaluate(_SNAPSHOT_JS, MAX_SNAPSHOT_ELEMENTS)
    except Exception:
        return []
    return [str(x) for x in lines] if isinstance(lines, list) else []


async def _click_with_retry(loc: Any) -> None:
    try:
        await loc.scroll_into_view_if_needed(timeout=3000)
        await loc.click(timeout=6000)
    except Exception:
        await loc.click(timeout=4000, force=True)


async def execute_page_action(
    page: Any,
    *,
    action: str,
    target: str = "",
    value: str = "",
    submit: bool = False,
) -> dict[str, Any]:
    """Execute one bounded deterministic Playwright action without worker-side LLM calls."""
    act = action.strip().lower()
    previous_url = str(page.url)
    if act == "navigate":
        raw = (value or target or "").strip()
        try:
            safe_url = validate_safe_target_url(raw)
        except ValueError as exc:
            return {"ok": False, "action": act, "error": f"Blocked or invalid URL: {exc}"}
        if await is_blocked_host_or_ip((urlparse(safe_url).hostname or "").lower()):
            return {"ok": False, "action": act, "error": "Blocked private or internal host."}
        try:
            await page.goto(safe_url, wait_until="domcontentloaded", timeout=12000)
        except Exception:
            with contextlib.suppress(Exception):
                await page.goto(safe_url, wait_until="commit", timeout=8000)
        with contextlib.suppress(Exception):
            await page.wait_for_load_state("networkidle", timeout=1500)
    elif act == "back":
        await page.go_back(wait_until="domcontentloaded", timeout=10000)
    elif act == "snapshot":
        pass
    elif act == "click":
        loc = await _find_target_locator(page, target)
        if loc is None:
            return {"ok": False, "error": f'Could not locate clickable target "{target}".'}
        await _click_with_retry(loc)
        with contextlib.suppress(Exception):
            await page.wait_for_load_state("domcontentloaded", timeout=2500)
    elif act == "fill":
        loc = await _find_target_locator(page, target)
        if loc is None:
            return {"ok": False, "error": f'Could not locate input field "{target}".'}
        await loc.fill(value, timeout=8000)
        if submit:
            await loc.press("Enter")
            with contextlib.suppress(Exception):
                await page.wait_for_load_state("domcontentloaded", timeout=5000)
    elif act == "press":
        await page.keyboard.press((value or target or "Enter")[:40])
    elif act == "scroll":
        delta_y = -600 if "up" in f"{target} {value}".lower() else 600
        await page.mouse.wheel(0, delta_y)
    elif act == "wait":
        try:
            delay = min(5.0, max(0.2, float(value or target or "1.0")))
        except ValueError:
            delay = 1.0
        await asyncio.sleep(delay)
    elif act == "extract_text":
        pass
    else:
        return {"ok": False, "error": f'Unsupported browser action "{action}".'}

    title = await page.title()
    body_text = ""
    with contextlib.suppress(Exception):
        body_text = await page.inner_text("body")
    elements = await capture_interactive_snapshot(page)
    current_url = str(page.url)
    return {
        "ok": True,
        "action": act,
        "url": current_url,
        "previousUrl": previous_url,
        "currentUrl": current_url,
        "urlChanged": current_url != previous_url,
        "title": str(title),
        "textExcerpt": str(body_text)[:1500],
        "interactiveElements": elements,
    }


class ScreencastThrottle:
    """Rate-limiter enforcing 2-4 FPS cap on CDP screencast frame broadcasts."""

    def __init__(self, min_interval_sec: float = MIN_FRAME_INTERVAL_SEC) -> None:
        self._min_interval = max(0.2, min_interval_sec)
        self._last_sent = 0.0

    def should_emit(self, now_monotonic: float | None = None) -> bool:
        now = time.monotonic() if now_monotonic is None else now_monotonic
        if (now - self._last_sent) >= self._min_interval:
            self._last_sent = now
            return True
        return False


async def load_vault_cookies_for_site(
    db: AsyncSession,
    site: str,
) -> list[dict[str, Any]]:
    """Decrypt valid (unrevoked, unexpired) 24h Session Vault cookies for a site."""
    now = datetime.now(UTC)
    entry = (
        await db.execute(
            select(SessionVaultEntry)
            .where(
                SessionVaultEntry.site == site,
                SessionVaultEntry.revokedAt.is_(None),
                SessionVaultEntry.expiresAt > now,
            )
            .order_by(SessionVaultEntry.createdAt.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if entry is None:
        return []
    secret = get_settings().auth_secret or None
    if not secret:
        return []
    try:
        raw_json = decrypt_secret(
            entry.encryptedPayload,
            entry.iv,
            entry.authTag,
            secret_override=secret,
        )
        cookies = json.loads(raw_json)
        return [c for c in cookies if isinstance(c, dict)] if isinstance(cookies, list) else []
    except (InvalidTag, ValueError, json.JSONDecodeError):
        return []


async def forward_takeover_input(page: Any, input_event: dict[str, Any]) -> None:
    """Forward WebSocket `<canvas>` mouse/keyboard events into Playwright page."""
    ev_type = str(input_event.get("type") or "")
    if ev_type == "click":
        x = float(input_event.get("x", 0))
        y = float(input_event.get("y", 0))
        await page.mouse.click(x, y)
    elif ev_type == "wheel":
        dx = float(input_event.get("deltaX", 0))
        dy = float(input_event.get("deltaY", 0))
        await page.mouse.wheel(dx, dy)
    elif ev_type == "type":
        text = str(input_event.get("text") or "")
        if text:
            await page.keyboard.type(text[:500])
    elif ev_type == "keypress":
        key = str(input_event.get("key") or "")
        if key:
            await page.keyboard.press(key[:40])


async def execute_pending_goal_on_page(
    db: AsyncSession,
    redis_client: Redis | None,
    session_row: BrowserSession,
    page: Any,
) -> None:
    """Execute an initial follow-up goal stored in `stepLogJson.pendingGoal` after page load."""
    current_log = session_row.stepLogJson
    if not isinstance(current_log, dict):
        return
    pending_goal = str(current_log.get("pendingGoal") or "").strip()
    if not pending_goal:
        return

    cleaned_log = {k: v for k, v in current_log.items() if k != "pendingGoal"}
    session_row.stepLogJson = cleaned_log
    await db.commit()

    from app.browser.copilot import plan_page_instruction

    snap = await execute_page_action(page, action="snapshot")
    elements = list(snap.get("interactiveElements") or [])
    current_url = str(snap.get("currentUrl") or page.url)
    page_title = str(snap.get("title") or "")
    excerpt = str(snap.get("textExcerpt") or "")[:900]

    plan = await plan_page_instruction(
        db,
        redis_client,
        instruction=pending_goal,
        elements=elements,
        current_url=current_url,
        page_title=page_title,
        excerpt=excerpt,
    )
    act = str(plan.get("action") or "").lower()
    if act in ("ask_user", "done", "takeover", ""):
        if plan.get("reply"):
            append_step_log(session_row, f"Goal note: {str(plan['reply'])[:180]}")
            await db.commit()
        return

    raw_steps = plan.get("steps")
    steps_to_run: list[dict[str, Any]] = (
        [s for s in raw_steps if isinstance(s, dict) and s.get("action")][:4]
        if isinstance(raw_steps, list) and raw_steps
        else [
            {
                "action": act,
                "target": str(plan.get("target") or ""),
                "value": str(plan.get("value") or ""),
                "submit": bool(plan.get("submit")),
            }
        ]
    )
    for step in steps_to_run:
        step_act = str(step.get("action") or act).lower()
        res = await execute_page_action(
            page,
            action=step_act,
            target=str(step.get("target") or ""),
            value=str(step.get("value") or ""),
            submit=bool(step.get("submit")),
        )
        session_row.sourceUrl = str(page.url)
        session_row.targetUrl = str(page.url)
        append_step_log(
            session_row,
            f"Auto-step {step_act}: {'ok' if res.get('ok') else res.get('error', 'failed')}",
        )
        await db.commit()
        await emit_screenshot_frame(
            page,
            redis_client,
            session_row.id,
            status=session_row.status,
            stage=session_row.stage,
        )
        if not res.get("ok"):
            break


async def execute_local_browser_session(
    db: AsyncSession,
    redis_client: Redis | None,
    session_id: str,
    *,
    max_duration_sec: int = 600,
) -> dict[str, Any]:
    """Run one Playwright Chromium local Indian-IP session with live CDP screencast."""
    try:
        from playwright.async_api import async_playwright
    except ImportError as exc:
        session_row = (
            await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
        ).scalar_one_or_none()
        if session_row is not None:
            session_row.status = "failed"
            session_row.errorKind = "playwright_not_installed"
            session_row.endedAt = datetime.now(UTC)
            append_step_log(
                session_row, "Playwright Chromium binary is not installed in this container."
            )
            await db.commit()
        raise RuntimeError("Playwright is not installed in this runtime container.") from exc

    session_row = (
        await db.execute(select(BrowserSession).where(BrowserSession.id == session_id))
    ).scalar_one_or_none()
    if session_row is None:
        return {"ok": False, "error": "BrowserSession not found"}

    # Enforce concurrent-session cap inside worker
    from app.services.entitlements import check_tenant_entitlement, record_browser_minutes

    ent = await check_tenant_entitlement(db, "default", "docker_browser")
    max_conc = max(1, ent.max_concurrent_browsers) if ent.allowed else 0
    other_active = (
        await db.execute(
            select(func.count(BrowserSession.id)).where(
                BrowserSession.id != session_id,
                BrowserSession.providerUsed.in_(["local_indian_ip", "docker_chromium"]),
                BrowserSession.status.in_(["running", "paused", "takeover", "review"]),
            )
        )
    ).scalar_one() or 0
    if max_conc <= 0 or int(other_active) >= max_conc:
        session_row.status = "failed"
        session_row.errorKind = "concurrency_limit" if max_conc > 0 else "upgrade_required"
        session_row.stage = "rejected"
        session_row.endedAt = datetime.now(UTC)
        append_step_log(
            session_row,
            f"Rejected: concurrent local Docker browser cap ({max_conc}) reached",
        )
        await db.commit()
        return {"ok": False, "error": "Concurrent local Docker browser limit reached."}

    target_url = (getattr(session_row, "targetUrl", None) or session_row.sourceUrl or "").strip()
    if not target_url:
        session_row.status = "failed"
        session_row.errorKind = "missing_target_url"
        session_row.stage = "rejected"
        session_row.endedAt = datetime.now(UTC)
        append_step_log(session_row, "Rejected: no target URL provided")
        await db.commit()
        return {"ok": False, "error": "No target URL specified for browser session."}

    started_mono = time.monotonic()

    session_row.status = "running"
    session_row.stage = "launching_chromium"
    append_step_log(session_row, f"Launching local Indian-IP Chromium for {target_url}")
    await db.commit()

    throttle = ScreencastThrottle()
    idle_tracker = IdleReaperTracker(
        timeout_seconds=min(float(max_duration_sec), IDLE_REAPER_TIMEOUT_SEC)
    )
    stop_event = asyncio.Event()
    submit_approved_event = asyncio.Event()
    media = LiveMedia()

    async def _publish_status_snapshot() -> None:
        if redis_client is None:
            return
        with contextlib.suppress(RedisError, OSError):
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

    browser = None
    context = None
    cdp = None
    ctrl_task: asyncio.Task[None] | None = None
    idle_task: asyncio.Task[None] | None = None

    try:
        async with async_playwright() as p:
            if redis_client is not None:
                await media.prepare()
            browser = await p.chromium.launch(
                channel="chromium" if media.env else None,
                env={**os.environ, **media.env},
                ignore_default_args=["--mute-audio"] if media.env else [],
                headless=True,
                args=["--no-sandbox", "--disable-blink-features=AutomationControlled"],
            )
            context = await browser.new_context(
                viewport={"width": 1280, "height": 720},
                user_agent=(
                    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                ),
            )
            await context.route("**/*", ssrf_route_guard)
            cookies = await load_vault_cookies_for_site(db, session_row.site)
            if cookies:
                with contextlib.suppress(Exception):
                    await context.add_cookies(cookies)  # type: ignore[arg-type]

            page = await context.new_page()
            cdp = await context.new_cdp_session(page)

            async def _on_frame(params: dict[str, Any]) -> None:
                frame_id = params.get("sessionId")
                data_b64 = str(params.get("data") or "")
                if frame_id is not None:
                    with contextlib.suppress(Exception):
                        await cdp.send("Page.screencastFrameAck", {"sessionId": frame_id})
                if data_b64 and (media.broadcasting or throttle.should_emit()):
                    with contextlib.suppress(ValueError):
                        media.frame = base64.b64decode(data_b64)
                    if media.broadcasting:
                        return
                    await publish_screencast_frame(
                        redis_client,
                        session_id,
                        data_b64,
                        status=session_row.status,
                        stage=session_row.stage,
                    )

            cdp.on("Page.screencastFrame", lambda params: asyncio.create_task(_on_frame(params)))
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

            media.start(redis_client, session_id)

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
                        if not isinstance(cmd, dict):
                            continue
                        act = str(cmd.get("action") or "").lower()
                        cmd_id = str(cmd.get("cmdId") or "").strip()
                        if act == "ping":
                            if cmd_id:
                                with contextlib.suppress(RedisError, OSError):
                                    await redis_client.publish(
                                        browser_ack_channel(cmd_id),
                                        json.dumps(
                                            {"ok": True, "action": "ping", "url": str(page.url)}
                                        ),
                                    )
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
                                        browser_ack_channel(cmd_id),
                                        json.dumps({"ok": True, "action": "kill"}),
                                    )
                            break
                        elif act in ("pause", "takeover", "resume", "human_done"):
                            idle_tracker.touch()
                        elif act == "capture_cookies":
                            idle_tracker.touch()
                            live_cookies = await context.cookies()
                            domain = urlparse(str(page.url)).hostname or session_row.site
                            ack_cap = await store_cookies_in_vault(
                                db,
                                site=session_row.site,
                                domain_filter=domain,
                                cookies=[dict(c) for c in live_cookies],
                                provider_name="docker_chromium",
                            )
                            append_step_log(
                                session_row,
                                f"Captured {ack_cap['cookieCount']} cookies into portable Session Vault",
                            )
                            await db.commit()
                            await _publish_status_snapshot()
                            if cmd_id:
                                with contextlib.suppress(RedisError, OSError):
                                    await redis_client.publish(
                                        browser_ack_channel(cmd_id), json.dumps(ack_cap)
                                    )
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
                                ack_res: dict[str, Any] = {
                                    "ok": False,
                                    "blockedByUserControl": True,
                                    "status": lock_val or session_row.status,
                                    "message": "Session is under user Take Over or Pause control.",
                                }
                            else:
                                idle_tracker.touch()
                                sub_act = str(cmd.get("act") or "extract_text")
                                sub_target = str(cmd.get("target") or "")
                                sub_value = str(cmd.get("value") or "")
                                try:
                                    ack_res = await execute_page_action(
                                        page,
                                        action=sub_act,
                                        target=sub_target,
                                        value=sub_value,
                                        submit=bool(cmd.get("submit")),
                                    )
                                except Exception as exc:
                                    ack_res = {"ok": False, "error": str(exc)[:300]}
                                append_step_log(
                                    session_row,
                                    f"{sub_act} ({sub_target or 'page'}): {'ok' if ack_res.get('ok') else ack_res.get('error', 'failed')}",
                                )
                                session_row.sourceUrl = str(page.url)
                                session_row.targetUrl = str(page.url)
                                session_row.stage = "interactive"
                                await db.commit()
                                await _publish_status_snapshot()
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
                    with contextlib.suppress(RedisError, OSError):
                        await pubsub.unsubscribe(browser_ctrl_channel(session_id))
                        if hasattr(pubsub, "aclose"):
                            await pubsub.aclose()

            async def _idle_watchdog() -> None:
                while not stop_event.is_set():
                    await asyncio.sleep(5.0)
                    if idle_tracker.is_expired():
                        session_row.status = "idle_expired"
                        session_row.stage = "idle_timeout"
                        session_row.endedAt = datetime.now(UTC)
                        append_step_log(session_row, "Closed automatically after 10 minutes idle")
                        with contextlib.suppress(Exception):
                            await db.commit()
                        await _publish_status_snapshot()
                        stop_event.set()
                        break

            ctrl_task = asyncio.create_task(_control_listener())
            idle_task = asyncio.create_task(_idle_watchdog())
            try:
                await page.goto(target_url, wait_until="domcontentloaded", timeout=12000)
                title = await page.title()
                session_row.sourceUrl = str(page.url)
                session_row.targetUrl = str(page.url)
                append_step_log(session_row, f"Opened {page.url} ({title[:80]})")
            except Exception as nav_exc:
                # Fallback to commit-level navigation so slow/bot-protected SPAs still render a live viewport
                with contextlib.suppress(Exception):
                    await page.goto(target_url, wait_until="commit", timeout=8000)
                session_row.sourceUrl = str(page.url)
                session_row.targetUrl = str(page.url)
                append_step_log(
                    session_row,
                    f"Partial load for {target_url} ({str(nav_exc)[:100]}); live viewport ready",
                )
            await db.commit()
            await _publish_status_snapshot()
            shot = await emit_screenshot_frame(
                page,
                redis_client,
                session_id,
                status=session_row.status,
                stage=session_row.stage,
            )
            if shot:
                media.frame = shot

            session_kind = getattr(session_row, "sessionKind", None) or "general"
            is_job_apply = session_row.mode == "job_apply" or session_kind == "job_apply"

            if not is_job_apply:
                await execute_pending_goal_on_page(db, redis_client, session_row, page)
                session_row.stage = "ready"
                await db.commit()
                await _publish_status_snapshot()
                await stop_event.wait()
            else:
                profile = await get_or_create_candidate_profile(db)
                review_url = page.url
                reviewed = await form_digest(page)
                summary = await prepare_application(page, profile)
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
        session_row.status = "failed"
        session_row.stage = "error"
        session_row.endedAt = datetime.now(UTC)
        append_step_log(session_row, f"Browser session failed: {str(exc)[:180]}")
        with contextlib.suppress(Exception):
            await db.commit()
        await _publish_status_snapshot()
    finally:
        stop_event.set()
        if ctrl_task is not None:
            ctrl_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await ctrl_task
        if idle_task is not None:
            idle_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await idle_task
        if cdp is not None:
            with contextlib.suppress(Exception):
                await cdp.send("Page.stopScreencast")
        if context is not None:
            with contextlib.suppress(Exception):
                await context.close()
        if browser is not None:
            with contextlib.suppress(Exception):
                await browser.close()
        await media.close()
        await release_browser_lock(redis_client, session_id)
        await redis_delete(redis_client, browser_latest_frame_key(session_id))
        elapsed_mins = max(1, int((time.monotonic() - started_mono) // 60))
        with contextlib.suppress(Exception):
            await record_browser_minutes(db, "default", elapsed_mins, provider="docker_chromium")

    return {"ok": True, "sessionId": session_id, "status": session_row.status}
