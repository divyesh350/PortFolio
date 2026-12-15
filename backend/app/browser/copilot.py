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
    r"\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|io|ai|co|in|org|net|dev|app|xyz|tech|so|me|tv|fm|gg|edu|gov)(?:/[^\s<>\"']*)?)\b",
    re.IGNORECASE,
)

_ACTIVE_STATUSES = ("queued", "running", "paused", "takeover", "review")

_OPEN_CMD_RE = re.compile(
    r"^(?:open|launch|go\s+to|visit|navigate\s+to|start)\s+(?:the\s+|this\s+)?(.+)$",
    re.IGNORECASE,
)


def _extract_explicit_url(text: str) -> str | None:
    """Extract an explicit URL or domain name if present in text."""
    m = _URL_RE.search(text)
    if m:
        return m.group(0).rstrip(".,;)")
    dm = _DOMAIN_RE.search(text)
    if dm:
        return f"https://{dm.group(1)}"
    return None


def _extract_followup_instruction(text: str) -> str | None:
    """Extract a post-navigation instruction from compound prompts like 'open spotify and play lover'."""
    m = re.match(
        r"^(?:open|launch|go\s+to|visit|navigate\s+to|start)\s+.+?\s+(?:and|then|,)\s+(.+)$",
        text.strip(),
        re.IGNORECASE,
    )
    if m:
        followup = m.group(1).strip()
        if len(followup) >= 3:
            return followup
    return None


async def _resolve_dynamic_open_target(
    db: AsyncSession,
    redis_client: Redis | None,
    message: str,
    *,
    has_active_session: bool,
) -> tuple[str | None, str | None]:
    """Dynamically resolve a target URL and optional follow-up action for any site name."""
    explicit = _extract_explicit_url(message)
    followup = _extract_followup_instruction(message)
    if explicit:
        return explicit, followup

    open_m = _OPEN_CMD_RE.match(message.strip())
    if not open_m:
        return None, None

    # Extract the site phrase before any 'and/then/,'
    raw_target = re.split(r"\s+(?:and|then|,)\s+", open_m.group(1).strip(), maxsplit=1)[0].strip()
    if not raw_target:
        return None, None

    # Ask the LLM to resolve any dynamic site/app name to its canonical HTTPS URL
    llm_res = await call_llm(
        db,
        redis_client,
        system_prompt=(
            "Resolve the user's browser request into a canonical HTTPS URL and optional follow-up action. "
            'Respond with ONLY valid JSON: {"url": "https://...", "followup": "..." or null}. '
            "If the user is referring to a button/link on the current page rather than a website, "
            'return {"url": null, "followup": null}.'
        ),
        user_prompt=f"Has active page: {has_active_session}\nInstruction: {message}",
        history=[],
        tools=None,
        agent_id="browser",
    )
    raw_txt = str(llm_res.get("text") or "").strip()
    if raw_txt:
        json_m = re.search(r"\{.*\}", raw_txt, re.DOTALL)
        if json_m:
            try:
                parsed = json.loads(json_m.group(0))
                if isinstance(parsed, dict) and parsed.get("url"):
                    resolved_url = str(parsed["url"]).strip()
                    if resolved_url.startswith(("http://", "https://")):
                        llm_followup = parsed.get("followup")
                        return resolved_url, (
                            str(llm_followup).strip() if llm_followup else followup
                        )
            except json.JSONDecodeError:
                pass

    # Deterministic dynamic fallback when LLM is unavailable:
    # Single-word site name -> https://www.<name>.com/ (or Google search for multi-word phrases)
    clean_slug = re.sub(r"[^a-z0-9-]", "", raw_target.lower())
    if " " not in raw_target and clean_slug:
        return f"https://www.{clean_slug}.com/", followup
    if not has_active_session and raw_target:
        from urllib.parse import quote_plus

        return f"https://www.google.com/search?q={quote_plus(raw_target)}", followup
    return None, None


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
    url = _extract_explicit_url(message)

    if any(k in low for k in ("scroll down", "page down", "down")):
        return {"action": "scroll", "target": "down", "value": "down", "reply": "Scrolled down."}
    if any(k in low for k in ("scroll up", "page up")):
        return {"action": "scroll", "target": "up", "value": "up", "reply": "Scrolled up."}
    if low in ("back", "go back", "previous page"):
        return {"action": "back", "reply": "Navigated back."}
    if low.startswith(("go to ", "open ", "navigate to ", "visit ")) and url:
        return {"action": "navigate", "value": url, "reply": f"Navigating to {url}."}

    search_m = re.match(
        r"^(?:search(?:\s+for)?|look\s+up|find|play)\s+(.+)$", message.strip(), re.IGNORECASE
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


def _detect_provider_choice(
    text: str,
    opts: dict[str, Any],
) -> tuple[str | None, str | None]:
    """Detect whether the user explicitly chose Local Docker or a Cloud browser."""
    low = text.strip().lower()
    options = {str(o.get("id")): o for o in (opts.get("options") or [])}

    if any(
        k in low for k in ("local docker", "docker chromium", "docker_chromium", "docker", "local")
    ):
        return "docker_chromium", None

    for pid in ("browserless", "anchor", "kernel"):
        if pid in low:
            opt = options.get(pid)
            if opt and not opt.get("configured"):
                missing = opt.get("missingKey") or f"{pid.upper()}_API_KEY"
                return None, (
                    f"{opt.get('name', pid)} is not configured yet (missing `{missing}`). "
                    "Add the key in the Providers tab, or choose Local Docker."
                )
            return pid, None

    if "cloud" in low:
        for pid in ("anchor", "browserless", "kernel"):
            opt = options.get(pid)
            if opt and opt.get("configured"):
                return pid, None
        return None, (
            "No cloud browser API key is configured yet (Browserless, Anchor, or Kernel). "
            "Add a key in the Providers tab, or choose Local Docker."
        )

    return None, None


def _build_browser_choice_response(
    target_url: str,
    instruction: str,
    opts: dict[str, Any],
    *,
    prefix_note: str | None = None,
    session_id: str | None = None,
) -> dict[str, Any]:
    """Build an in-chat prompt asking the user to pick Local Docker or Cloud Browser."""
    prompt = (
        f"Which browser should I use to open {target_url} — **Local Docker** or **Cloud Browser**?"
    )
    if prefix_note:
        prompt = f"{prefix_note}\n\n{prompt}"
    return {
        "reply": prompt,
        "needsInput": True,
        "missingFields": ["browserProvider"],
        "pendingUrl": target_url,
        "pendingInstruction": instruction,
        "browserOptions": [
            {
                "id": opt["id"],
                "name": opt["name"],
                "kind": "local" if opt["id"] == "docker_chromium" else "cloud",
                "configured": bool(opt.get("configured")),
                "cost": opt.get("cost"),
                "recommended": bool(opt.get("recommended")),
                "missingKey": opt.get("missingKey"),
            }
            for opt in (opts.get("options") or [])
        ],
        "sessionId": session_id,
    }


async def run_browser_copilot_turn(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    message: str,
    session_id: str | None = None,
    provider: str | None = None,
    pending_url: str | None = None,
    pending_instruction: str | None = None,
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

    # Recover pending URL from explicit param or recent assistant browser-choice message
    recovered_pending_url = (pending_url or "").strip() or None
    if not recovered_pending_url and history:
        for item in reversed(history[-4:]):
            if (
                item.get("role") == "assistant"
                and "which browser" in (item.get("content") or "").lower()
            ):
                recovered_pending_url = _extract_explicit_url(item.get("content") or "")
                if recovered_pending_url:
                    break

    # Dynamically resolve any site name, domain, or URL + optional follow-up action
    explicit_url, followup_instruction = await _resolve_dynamic_open_target(
        db,
        redis_client,
        pending_instruction or clean_msg,
        has_active_session=active_session is not None,
    )
    if not explicit_url and recovered_pending_url:
        explicit_url = recovered_pending_url
        if pending_instruction:
            followup_instruction = _extract_followup_instruction(pending_instruction)

    wants_new_open = bool(
        explicit_url
        and (
            active_session is None
            or recovered_pending_url is not None
            or re.match(r"^(?:open|launch|go\s+to|visit|navigate\s+to|start)\b", low)
        )
    )

    if active_session is None or wants_new_open:
        is_job = any(
            k in (pending_instruction or clean_msg).lower()
            for k in ("apply", "job application", "job apply")
        )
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
                    '"Open GitHub", "Go to linkedin.com/jobs", or "Open Spotify".'
                ),
                "needsInput": True,
                "missingFields": ["targetUrl"],
            }

        if (
            active_session is not None
            and wants_new_open
            and not provider
            and not recovered_pending_url
        ):
            # Navigate the existing live session directly instead of spawning a duplicate
            nav_res = await send_session_command(
                db,
                redis_client,
                active_session.id,
                "browser_act",
                {"act": "navigate", "value": explicit_url},
                wait_for_ack=True,
                timeout_sec=25.0,
            )
            ok = bool(nav_res.get("ok"))
            err_msg = str(nav_res.get("error") or "")
            if not ok and "timed out" in err_msg.lower():
                # Existing session's worker is stale/unresponsive; close it and ask which browser to launch fresh
                active_session.status = "stopped"
                await db.commit()
                opts = await list_browser_provider_options(
                    db, site=explicit_url, session_kind="job_apply" if is_job else "general"
                )
                return _build_browser_choice_response(
                    explicit_url,
                    pending_instruction or clean_msg,
                    opts,
                    prefix_note="The previous browser session was unresponsive and has been closed.",
                )
            if not ok or not followup_instruction:
                return {
                    "reply": (
                        f"Navigated to {nav_res.get('currentUrl') or explicit_url}."
                        if ok
                        else f"Could not navigate: {err_msg or 'session busy'}."
                    ),
                    "sessionId": active_session.id,
                    "sessionStatus": active_session.status,
                    "url": nav_res.get("currentUrl") or explicit_url,
                    "title": nav_res.get("title"),
                    "actionExecuted": "navigate" if ok else None,
                    "needsInput": not ok,
                }
            # Continue into the live snapshot + planner for the follow-up instruction
            clean_msg = followup_instruction
            low = clean_msg.lower()

        opts = await list_browser_provider_options(
            db, site=explicit_url, session_kind="job_apply" if is_job else "general"
        )
        chosen_provider = (provider or "").strip() or None
        if not chosen_provider:
            chosen_provider, choice_err = _detect_provider_choice(clean_msg, opts)
            if choice_err:
                return _build_browser_choice_response(
                    explicit_url,
                    pending_instruction or clean_msg,
                    opts,
                    prefix_note=choice_err,
                    session_id=active_session.id if active_session else None,
                )

        if not chosen_provider:
            return _build_browser_choice_response(
                explicit_url,
                pending_instruction or clean_msg,
                opts,
                session_id=active_session.id if active_session else None,
            )

        launched = await create_browser_session(
            db,
            redis_client,
            url=explicit_url,
            provider=chosen_provider,
            mode="job_apply" if is_job else "general",
            session_kind="job_apply" if is_job else "general",
            goal_prompt=pending_instruction or clean_msg,
        )
        return {
            "reply": (
                f"Launched {launched['provider']} for {launched['url']}. "
                "Live preview is streaming on the left — tell me what to click, search, or fill."
            ),
            "launched": True,
            "sessionId": launched["sessionId"],
            "sessionStatus": launched.get("status", "queued"),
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
    if not snap.get("ok") and snap.get("error"):
        return {
            "reply": (
                f"The live browser session is not responding ({snap['error']}). "
                "Click Stop or Launch a new session to reconnect."
            ),
            "sessionId": active_session.id,
            "sessionStatus": active_session.status,
            "url": active_session.targetUrl or active_session.sourceUrl or "",
            "needsInput": True,
        }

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
                '"steps":[{"action":"fill|click|press|navigate|scroll","target":"...","value":"...","submit":false}],'
                '"missingFields":[],"reply":"concise response to user"}\n'
                "Use `steps` (up to 3 sequential actions) when the instruction needs multiple steps "
                "(e.g. fill a search box and press Enter, or click Search then type). "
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

    raw_steps = plan.get("steps")
    steps_to_run: list[dict[str, Any]] = (
        [s for s in raw_steps if isinstance(s, dict) and s.get("action")][:3]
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

    last_res: dict[str, Any] = {"ok": False}
    last_act = act
    for step in steps_to_run:
        step_act = str(step.get("action") or act).lower()
        last_act = step_act
        last_res = await send_session_command(
            db,
            redis_client,
            active_session.id,
            "browser_act",
            {
                "act": step_act,
                "target": str(step.get("target") or ""),
                "value": str(step.get("value") or ""),
                "submit": bool(step.get("submit")),
            },
            wait_for_ack=True,
            timeout_sec=15.0,
        )
        if not last_res.get("ok"):
            break

    ok = bool(last_res.get("ok"))
    return {
        "reply": (
            str(
                plan.get("reply")
                or f"Executed {last_act} on {last_res.get('currentUrl') or current_url}."
            )
            if ok
            else f"Could not complete '{last_act}': {last_res.get('error') or 'element not found'}. Try clarifying the target or click Take Over."
        ),
        "sessionId": active_session.id,
        "sessionStatus": active_session.status,
        "url": last_res.get("currentUrl") or current_url,
        "title": last_res.get("title") or page_title,
        "actionExecuted": last_act if ok else None,
        "needsInput": not ok,
    }
