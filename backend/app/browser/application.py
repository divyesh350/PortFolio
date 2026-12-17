"""Shared application form preparation and confirmation checks."""

import asyncio
import re
from typing import Any
from urllib.parse import urlparse

from app.services.candidate_profile import (
    missing_profile_fields,
    resolve_deterministic_field_answer,
)


async def prepare_application(page: Any, profile: Any) -> dict:
    if missing_profile_fields(profile):
        raise ValueError("Save a complete Job Applier Profile first.")
    filled = {}
    unknown = []
    for field in (await page.query_selector_all("input, textarea, select"))[:100]:
        if not await field.is_visible() or not await field.is_enabled():
            continue
        label = (
            await field.evaluate("el => el.labels?.[0]?.innerText")
            or await field.get_attribute("aria-label")
            or await field.get_attribute("placeholder")
            or await field.get_attribute("name")
            or ""
        ).strip()
        if await field.evaluate(
            "el => el.readOnly || el.matches(':checked') || (!el.matches('[type=checkbox],[type=radio]') && !!el.value)"
        ):
            continue
        answer = resolve_deterministic_field_answer(profile, label)
        if answer and await field.evaluate(
            "el => ['text','email','tel','url','textarea','number'].includes(el.type)"
        ):
            await field.fill(answer)
            filled[label] = answer
        elif await field.evaluate(
            "el => el.required || el.getAttribute('aria-required') === 'true'"
        ):
            unknown.append(label or "Required field")
    return {"answers": filled, "unknownQuestions": unknown}


async def submit_application(page: Any, review_url: str) -> str:
    if page.url != review_url:
        return "page_changed"
    host = urlparse(page.url).hostname or ""
    if host == "linkedin.com" or host.endswith(".linkedin.com"):
        return "manual_only"
    buttons = page.get_by_role(
        "button",
        name=re.compile(
            r"^\s*(?:submit (?:my |your )?application|apply now|send application)\s*$", re.I
        ),
    )
    if await buttons.count() != 1 or not await buttons.first.is_enabled():
        return "manual_only"
    if await page.locator("form :invalid:visible").count():
        return "missing_fields"
    receipt = page.get_by_text(
        re.compile(
            r"application (?:has been |was )?(?:successfully )?(?:received|submitted)|thank you for applying|thanks for applying",
            re.I,
        )
    )
    if await receipt.first.is_visible():
        return "already_applied"
    try:
        await buttons.first.click(timeout=5000)
        await receipt.first.wait_for(state="visible", timeout=8000)
    except Exception:
        return "unconfirmed"
    return "confirmed"


async def wait_for_decision(
    approved: asyncio.Event, stopped: asyncio.Event, seconds: float
) -> bool:
    tasks = [asyncio.create_task(event.wait()) for event in (approved, stopped)]
    try:
        await asyncio.wait(tasks, timeout=seconds, return_when=asyncio.FIRST_COMPLETED)
        return approved.is_set() and not stopped.is_set()
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
