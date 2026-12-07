"""
File: local_runner.py
Description: Local Indian-IP Playwright/Chromium browser runtime executed inside the
             ARQ `worker` container with CDP screencast streaming (`Page.startScreencast`),
             24h encrypted Session Vault cookie injection, CandidateApplyProfile form
             auto-filling, interactive Take Over input relay, and Obsidian/B2 proof capture.

Responsibilities:
    - Launch Chromium lazily via `playwright.async_api` (keeps API slim without Chromium).
    - Stream JPEG frames (`quality=60`, `maxWidth=1280`, `2-4 FPS`) to Redis Pub/Sub.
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
import time
from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.session_manager import (
    append_step_log,
    browser_ctrl_channel,
    ensure_submit_proposal,
    publish_screencast_frame,
    save_session_proof_and_obsidian,
)
from app.core.config import get_settings
from app.core.security import decrypt_secret
from app.db.models.jarvis import BrowserSession, SessionVaultEntry
from app.services.candidate_profile import (
    get_or_create_candidate_profile,
    resolve_deterministic_field_answer,
)

logger = logging.getLogger(__name__)

MIN_FRAME_INTERVAL_SEC = 0.25  # Caps CDP screencast to <= 4 FPS for CPU & tunnel efficiency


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
    except (ValueError, json.JSONDecodeError):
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


async def execute_local_browser_session(
    db: AsyncSession,
    redis_client: Redis | None,
    session_id: str,
    *,
    max_duration_sec: int = 300,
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

    session_row.status = "running"
    session_row.stage = "launching_chromium"
    append_step_log(session_row, f"Launching local Indian-IP Chromium for {session_row.sourceUrl}")
    await db.commit()

    throttle = ScreencastThrottle()
    stop_event = asyncio.Event()
    submit_approved_event = asyncio.Event()
    latest_frame_bytes: bytes | None = None

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        context = await browser.new_context(viewport={"width": 1280, "height": 720})
        cookies = await load_vault_cookies_for_site(db, session_row.site)
        if cookies:
            await context.add_cookies(cookies)  # type: ignore[arg-type]

        page = await context.new_page()
        cdp = await context.new_cdp_session(page)

        async def _on_frame(params: dict[str, Any]) -> None:
            nonlocal latest_frame_bytes
            frame_id = params.get("sessionId")
            data_b64 = str(params.get("data") or "")
            if frame_id is not None:
                await cdp.send("Page.screencastFrameAck", {"sessionId": frame_id})
            if data_b64 and throttle.should_emit():
                with contextlib.suppress(ValueError):
                    latest_frame_bytes = base64.b64decode(data_b64)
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
                    act = str(cmd.get("action") or "")
                    if act in ("submit", "approve_submit"):
                        submit_approved_event.set()
                    elif act in ("kill", "stop"):
                        stop_event.set()
                        break
                    elif act == "input" and isinstance(cmd.get("input"), dict):
                        await forward_takeover_input(page, cmd["input"])
            except (RedisError, asyncio.CancelledError, OSError):
                pass
            finally:
                await pubsub.unsubscribe(browser_ctrl_channel(session_id))

        ctrl_task = asyncio.create_task(_control_listener())
        try:
            target_url = session_row.sourceUrl or "https://example.com"
            await page.goto(target_url, wait_until="domcontentloaded", timeout=30000)
            title = await page.title()
            append_step_log(session_row, f"Opened {target_url} ({title[:80]})")

            if session_row.mode == "web_research":
                body_text = await page.inner_text("body")
                latest_frame_bytes = await page.screenshot(type="jpeg", quality=60)
                await save_session_proof_and_obsidian(
                    db,
                    redis_client,
                    session_row,
                    topic=title or f"Research {session_row.site}",
                    summary=f"Extracted research from {target_url}:\n\n{body_text[:2500]}",
                    screenshot_bytes=latest_frame_bytes,
                )
                session_row.status = "completed"
                session_row.stage = "completed"
                session_row.endedAt = datetime.now(UTC)
                await db.commit()
            else:
                profile = await get_or_create_candidate_profile(db)
                inputs = await page.query_selector_all("input, textarea")
                filled: dict[str, str] = {}
                unknown: list[str] = []
                for elem in inputs[:25]:
                    label = (
                        (await elem.get_attribute("aria-label"))
                        or (await elem.get_attribute("placeholder"))
                        or (await elem.get_attribute("name"))
                        or ""
                    ).strip()
                    if not label:
                        continue
                    ans = resolve_deterministic_field_answer(profile, label)
                    if ans:
                        await elem.fill(ans)
                        filled[label] = ans
                    elif await elem.get_attribute("required") is not None:
                        unknown.append(label)

                session_row.fieldSummaryJson = {
                    **(session_row.fieldSummaryJson or {}),
                    "answers": filled,
                    "unknownQuestions": unknown[:10],
                }
                append_step_log(session_row, f"Filled {len(filled)} profile fields")
                latest_frame_bytes = await page.screenshot(type="jpeg", quality=60)

                await ensure_submit_proposal(
                    db,
                    redis_client,
                    session_row,
                    action_description=f"Submit prepared form on {session_row.site} ({target_url})",
                )
                stop_waiter = asyncio.create_task(stop_event.wait())
                submit_waiter = asyncio.create_task(submit_approved_event.wait())
                try:
                    _done, pending = await asyncio.wait(
                        {stop_waiter, submit_waiter},
                        timeout=max_duration_sec,
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    for waiter in pending:
                        waiter.cancel()
                finally:
                    for waiter in (stop_waiter, submit_waiter):
                        if not waiter.done():
                            waiter.cancel()

                if submit_approved_event.is_set() and not stop_event.is_set():
                    if session_row.site != "linkedin":
                        submit_btn = await page.query_selector(
                            "button[type='submit'], input[type='submit']"
                        )
                        if submit_btn:
                            await submit_btn.click()
                    latest_frame_bytes = await page.screenshot(type="jpeg", quality=60)
                    await save_session_proof_and_obsidian(
                        db,
                        redis_client,
                        session_row,
                        topic=f"Submission Proof - {session_row.site}",
                        screenshot_bytes=latest_frame_bytes,
                    )
                    session_row.status = "submitted"
                    session_row.stage = "completed"
                    session_row.endedAt = datetime.now(UTC)
                    await db.commit()
        finally:
            stop_event.set()
            ctrl_task.cancel()
            await cdp.send("Page.stopScreencast")
            await context.close()
            await browser.close()

    return {"ok": True, "sessionId": session_id, "status": session_row.status}
