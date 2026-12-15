"""
File: copilot.py
Description: JARVIS Browser Copilot — translates natural-language chat instructions
             into direct browser launches and live Playwright actions, asking the
             user whenever required details (URL, login/takeover, or form fields)
             are missing.

Dependencies:
    - app.browser.session_manager
    - app.services.candidate_profile
    - app.services.llm_router

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import json
import re
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.providers import list_browser_provider_options
from app.browser.session_manager import (
    create_browser_session,
    send_session_command,
)
from app.db.models.jarvis import BrowserSession
from app.services.candidate_profile import get_or_create_candidate_profile
from app.services.llm_router import call_llm

_URL_RE = re.compile(r"https?://[^\s<>\"']+", re.IGNORECASE)
_DOMAIN_RE = re.compile(
    r"\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|io|ai|co|in|org|net|dev|app|xyz))\b",
    re.IGNORECASE,
)

_SITE_SHORTCUTS: dict[str, str] = {
    "linkedin jobs": "https://www.linkedin.com/jobs/",
    "linkedin": "https://www.linkedin.com/",
    "github": "https://github.com/",
    "google": "https://www.google.com/",
    "youtube": "https://www.youtube.com/",
    "gmail": "https://mail.google.com/",
    "twitter": "https://x.com/",
    "x.com": "https://x.com/",
    "reddit": "https://www.reddit.com/",
    "hacker news": "https://news.ycombinator.com/",
    "hn": "https://news.ycombinator.com/",
    "vercel": "https://vercel.com/",
    "neon": "https://console.neon.tech/",
}

_ACTIVE_STATUSES = ("queued", "running", "paused", "takeover", "review")


def _extract_target_url(text: str) -> str | None:
    m = _URL_RE.search(text)
    if m:
        return m.group(0).rstrip(".,;)")
    low = text.lower()
    for name, url in _SITE_SHORTCUTS.items():
        if re.search(rf"\b{re.escape(name)}\b", low):
            return url
    dm = _DOMAIN_RE.search(text)
    if dm:
        return f"https://{dm.group(1)}"
    return None


def _pick_search_ref(elements: list[str]) -> str | None:
    for line in elements:
        low = line.lower()
        if "searchbox" in low or "search" in low or 'textbox ""' in low:
            m = re.match(r"\[(e\d+)\]", line)
            if m:
                return m.group(1)
    for line in elements:
        if "textbox" in line.lower():
            m = re.match(r"\[(e\d+)\]", line)
            if m:
                return m.group(1)
    return None


def _deterministic_plan(
    message: str,
    elements: list[str],
    *,
    current_url: str,
) -> dict[str, Any]:
    low = message.strip().lower()
    url = _extract_target_url(message)

    if any(k in low for k in ("scroll down", "page down", "down")):
        return {"action": "scroll", "target": "down", "value": "down", "reply": "Scrolled down."}
    if any(k in low for k in ("scroll up", "page up")):
        return {"action": "scroll", "target": "up", "value": "up", "reply": "Scrolled up."}
    if low in ("back", "go back", "previous page"):
        return {"action": "back", "reply": "Navigated back."}
    if low.startswith(("go to ", "open ", "navigate to ", "visit ")) and url:
        return {"action": "navigate", "value": url, "reply": f"Navigating to {url}."}

    search_m = re.match(
        r"^(?:search(?:\s+for)?|look\s+up|find)\s+(.+)$", message.strip(), re.IGNORECASE
    )
    if search_m:
        q = search_m.group(1).strip()
        ref = _pick_search_ref(elements)
        if ref:
            return {
                "action": "fill",
                "target": ref,
                "value": q,
                "submit": True,
                "reply": f'Searched for "{q}" on {current_url}.',
            }
        return {
            "action": "ask_user",
            "missingInfo": ["search input or Take Over"],
            "reply": (
                f"I could not find a search box on {current_url}. "
                "You can click Take Over to interact directly, or tell me the exact field label."
            ),
        }

    click_m = re.match(r"^(?:click|press|tap|open)\s+(.+)$", message.strip(), re.IGNORECASE)
    if click_m:
        tgt = click_m.group(1).strip().strip("\"'")
        return {"action": "click", "target": tgt, "reply": f'Clicked "{tgt}".'}

    fill_m = re.match(
        r"^(?:type|enter|fill)\s+[\"']?(.+?)[\"']?\s+(?:in|into|on)\s+(.+)$",
        message.strip(),
        re.IGNORECASE,
    )
    if fill_m:
        val, tgt = fill_m.group(1).strip(), fill_m.group(2).strip()
        return {
            "action": "fill",
            "target": tgt,
            "value": val,
            "submit": False,
            "reply": f'Filled "{tgt}".',
        }

    return {
        "action": "snapshot",
        "reply": f"Inspected {current_url}. Tell me what to click, search, fill, or navigate to.",
    }


async def run_browser_copilot_turn(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    message: str,
    session_id: str | None = None,
    provider: str | None = None,
    history: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    """Execute a natural-language browser instruction or ask for missing details."""
    clean_msg = message.strip()
    if not clean_msg:
        return {
            "reply": "Tell me which site to open or what to do in the browser.",
            "needsInput": True,
            "missingFields": ["instruction"],
        }

    low = clean_msg.lower()
    active_session: BrowserSession | None = None
    if session_id:
        active_session = (
            await db.execute(
                select(BrowserSession).where(
                    BrowserSession.id == session_id,
                    BrowserSession.status.in_(_ACTIVE_STATUSES),
                )
            )
        ).scalar_one_or_none()

    # Check if user wants to launch a brand-new site/session
    explicit_url = _extract_target_url(clean_msg)
    wants_new_open = bool(
        explicit_url
        and (
            active_session is None
            or low.startswith(("open ", "launch ", "go to ", "visit ", "start "))
        )
    )

    if active_session is None or wants_new_open:
        is_job = any(k in low for k in ("apply", "job application", "job apply"))
        if is_job:
            profile = await get_or_create_candidate_profile(db)
            missing: list[str] = []
            if not (profile.fullName or "").strip():
                missing.append("Full Name")
            if not (profile.email or "").strip():
                missing.append("Email")
            if not (profile.phone or "").strip():
                missing.append("Phone")
            if not explicit_url:
                missing.append("Job URL")
            if missing:
                return {
                    "reply": (
                        "Before I launch Job Applier, I am missing: "
                        f"{', '.join(missing)}. Please provide them here or update the Job Applier Profile tab."
                    ),
                    "needsInput": True,
                    "missingFields": missing,
                    "sessionId": active_session.id if active_session else None,
                }

        if not explicit_url:
            return {
                "reply": (
                    "Which website or URL should I open? For example: "
                    '"Open GitHub", "Go to linkedin.com/jobs", or paste any https:// URL.'
                ),
                "needsInput": True,
                "missingFields": ["targetUrl"],
            }

        if active_session is not None and wants_new_open:
            # Navigate the existing live session directly instead of spawning a duplicate
            nav_res = await send_session_command(
                db,
                redis_client,
                active_session.id,
                "browser_act",
                {"act": "navigate", "value": explicit_url},
                wait_for_ack=True,
                timeout_sec=15.0,
            )
            ok = bool(nav_res.get("ok"))
            return {
                "reply": (
                    f"Navigated to {nav_res.get('currentUrl') or explicit_url}."
                    if ok
                    else f"Could not navigate: {nav_res.get('error') or 'session busy'}."
                ),
                "sessionId": active_session.id,
                "sessionStatus": active_session.status,
                "url": nav_res.get("currentUrl") or explicit_url,
                "title": nav_res.get("title"),
                "actionExecuted": "navigate" if ok else None,
                "needsInput": not ok,
            }

        # Pick best configured provider if none supplied
        chosen_provider = (provider or "").strip()
        if not chosen_provider:
            opts = await list_browser_provider_options(db, site=explicit_url)
            chosen_provider = str(opts.get("recommended") or "docker_chromium")

        launched = await create_browser_session(
            db,
            redis_client,
            url=explicit_url,
            provider=chosen_provider,
            mode="job_apply" if is_job else "general",
            session_kind="job_apply" if is_job else "general",
            goal_prompt=clean_msg,
        )
        return {
            "reply": (
                f"Launched {launched['provider']} for {launched['url']}. "
                "Live preview is streaming on the left — tell me what to click, search, or fill."
            ),
            "launched": True,
            "sessionId": launched["sessionId"],
            "sessionStatus": launched["status"],
            "url": launched["url"],
            "needsInput": False,
        }

    # Active session control shortcuts
    if any(k in low for k in ("take over", "let me login", "i will login", "manual control")):
        await send_session_command(db, redis_client, active_session.id, "takeover")
        return {
            "reply": "Switched to Take Over mode. Click or type directly in the live viewport to log in, then say 'Resume' when done.",
            "sessionId": active_session.id,
            "sessionStatus": "takeover",
            "actionExecuted": "takeover",
            "needsInput": False,
        }
    if any(k in low for k in ("resume", "continue ai", "i am done", "done logging in")):
        await send_session_command(db, redis_client, active_session.id, "resume")
        return {
            "reply": "Resumed AI control on the live browser session.",
            "sessionId": active_session.id,
            "sessionStatus": "running",
            "actionExecuted": "resume",
            "needsInput": False,
        }
    if any(k in low for k in ("save cookies", "catch cookies", "capture cookies")):
        cap = await send_session_command(
            db, redis_client, active_session.id, "capture_cookies", wait_for_ack=True
        )
        cnt = cap.get("cookieCount", 0)
        return {
            "reply": (
                f"Saved {cnt} cookies for {cap.get('site', active_session.site)} to the encrypted Vault."
                if cap.get("ok")
                else f"Cookie capture failed: {cap.get('error', 'unknown error')}"
            ),
            "sessionId": active_session.id,
            "actionExecuted": "capture_cookies",
            "needsInput": False,
        }
    if any(k in low for k in ("stop browser", "close browser", "kill session")):
        await send_session_command(db, redis_client, active_session.id, "kill")
        return {
            "reply": "Stopped the browser session.",
            "sessionId": active_session.id,
            "sessionStatus": "completed",
            "actionExecuted": "kill",
            "needsInput": False,
        }

    if active_session.status in ("takeover", "paused"):
        return {
            "reply": (
                "The browser is currently in Take Over / Paused mode. "
                "Say 'Resume' to hand control back to JARVIS, or interact directly in the viewport."
            ),
            "sessionId": active_session.id,
            "sessionStatus": active_session.status,
            "needsInput": True,
            "missingFields": ["resume"],
        }

    # Capture live interactive snapshot
    snap = await send_session_command(
        db,
        redis_client,
        active_session.id,
        "browser_act",
        {"act": "snapshot"},
        wait_for_ack=True,
        timeout_sec=10.0,
    )
    elements: list[str] = list(snap.get("interactiveElements") or [])
    current_url = str(
        snap.get("currentUrl") or active_session.targetUrl or active_session.sourceUrl or ""
    )
    page_title = str(snap.get("title") or "")
    excerpt = str(snap.get("textExcerpt") or "")[:900]

    plan: dict[str, Any] | None = None
    if elements or snap.get("ok"):
        llm_res = await call_llm(
            db,
            redis_client,
            system_prompt=(
                "You are JARVIS Browser Copilot controlling a live Playwright browser. "
                "Given the current page snapshot and the user's instruction, respond with ONLY valid JSON:\n"
                '{"action":"click|fill|navigate|scroll|press|back|ask_user|takeover|done",'
                '"target":"ref like e1 or visible label","value":"text or URL","submit":false,'
                '"missingFields":[],"reply":"concise response to user"}\n'
                "If login/OTP/CAPTCHA or missing user info is required, use action='ask_user' or 'takeover' and ask clearly."
            ),
            user_prompt=(
                f"Current URL: {current_url}\nTitle: {page_title}\n"
                f"Interactive elements:\n" + "\n".join(elements[:35]) + "\n\n"
                f"Page text excerpt:\n{excerpt}\n\n"
                f"User instruction: {clean_msg}"
            ),
            history=history or [],
            tools=None,
            agent_id="browser",
        )
        raw_txt = str(llm_res.get("text") or "").strip()
        if raw_txt:
            json_m = re.search(r"\{.*\}", raw_txt, re.DOTALL)
            if json_m:
                try:
                    parsed = json.loads(json_m.group(0))
                    if isinstance(parsed, dict) and parsed.get("action"):
                        plan = parsed
                except json.JSONDecodeError:
                    plan = None

    if plan is None:
        plan = _deterministic_plan(clean_msg, elements, current_url=current_url)

    act = str(plan.get("action") or "ask_user").lower()
    if act in ("ask_user", "done"):
        return {
            "reply": str(plan.get("reply") or "What should I do next in the browser?"),
            "sessionId": active_session.id,
            "sessionStatus": active_session.status,
            "url": current_url,
            "title": page_title,
            "needsInput": act == "ask_user",
            "missingFields": list(plan.get("missingFields") or []),
        }

    if act == "takeover":
        await send_session_command(db, redis_client, active_session.id, "takeover")
        return {
            "reply": str(
                plan.get("reply")
                or "Login or verification is needed. Switched to Take Over mode — please complete it in the viewport, then say 'Resume'."
            ),
            "sessionId": active_session.id,
            "sessionStatus": "takeover",
            "actionExecuted": "takeover",
            "needsInput": True,
        }

    exec_res = await send_session_command(
        db,
        redis_client,
        active_session.id,
        "browser_act",
        {
            "act": act,
            "target": str(plan.get("target") or ""),
            "value": str(plan.get("value") or ""),
            "submit": bool(plan.get("submit")),
        },
        wait_for_ack=True,
        timeout_sec=15.0,
    )
    ok = bool(exec_res.get("ok"))
    return {
        "reply": (
            str(
                plan.get("reply")
                or f"Executed {act} on {exec_res.get('currentUrl') or current_url}."
            )
            if ok
            else f"Could not complete '{act}': {exec_res.get('error') or 'element not found'}. Try clarifying the target or click Take Over."
        ),
        "sessionId": active_session.id,
        "sessionStatus": active_session.status,
        "url": exec_res.get("currentUrl") or current_url,
        "title": exec_res.get("title") or page_title,
        "actionExecuted": act if ok else None,
        "needsInput": not ok,
    }
