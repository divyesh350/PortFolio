"""
File: verification.py
Description: Deterministic verification helpers for job listings, compensation separation,
             deduplication, and completion-claim grounding.

Responsibilities:
    - Separate job listings with verified disclosed compensation from undisclosed salaries.
    - Deduplicate job listings across sources while preserving source URL and retrieval date.
    - Detect contradictory location/work-mode claims and mark confidence honestly.
    - Verify arithmetic/salary thresholds deterministically (monthly vs annual/CTC distinct).
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlparse


def _normalize_url_key(url: str | None) -> str:
    if not url:
        return ""
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return ""
    host = (parsed.hostname or "").lower().removeprefix("www.")
    path = parsed.path.rstrip("/").lower()
    return f"{host}{path}" if host else ""


def _parse_monthly_salary_inr(raw: Any) -> int | None:
    """Return monthly INR integer only when clearly stated as monthly/per-month."""
    if isinstance(raw, (int, float)) and raw > 0:
        return int(raw)
    if not isinstance(raw, str) or not raw.strip():
        return None
    text = raw.strip().lower().replace(",", "")
    if any(
        u in text
        for u in ("undisclosed", "not disclosed", "not specified", "unknown", "negotiable")
    ):
        return None
    # Distinguish annual/CTC/LPA from monthly figures.
    m_lpa = re.search(r"(\d+(?:\.\d+)?)\s*(?:lpa|lakhs?\s*(?:per\s+annum|p\.?a\.?|/\s*y))", text)
    if m_lpa:
        return round(float(m_lpa.group(1)) * 100_000 / 12)
    m_month = re.search(
        r"(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*(k)?\s*(?:/\s*mo(?:nth)?|per\s+month|a\s+month|monthly|pm)?",
        text,
    )
    if m_month:
        val = float(m_month.group(1)) * (1000 if m_month.group(2) else 1)
        if any(a in text for a in ("per year", "per annum", "p.a.", "/yr", "/year", "annual")):
            return round(val / 12)
        if val >= 1000:
            return round(val)
    return None


def _detect_location_conflict(listing: dict[str, Any]) -> bool:
    """Flag listings whose location and description contradict each other on remote vs onsite."""
    loc = str(listing.get("location") or "").lower()
    mode = str(listing.get("workMode") or "").lower()
    desc = str(listing.get("snippet") or listing.get("description") or "").lower()
    says_remote = "remote" in loc or mode == "remote"
    says_onsite_only = bool(
        re.search(r"\b(?:onsite\s+only|on-site\s+only|in[- ]office\s+only|no\s+remote)\b", desc)
    )
    says_remote_in_desc = bool(
        re.search(r"\b(?:fully\s+remote|100%\s+remote|remote\s+only)\b", desc)
    )
    says_onsite_mode = mode in ("onsite", "on-site", "in-office")
    return (says_remote and says_onsite_only) or (says_onsite_mode and says_remote_in_desc)


def deduplicate_and_partition_jobs(
    listings: list[dict[str, Any]],
    *,
    min_monthly_salary_inr: int | None = None,
    remote_only: bool = False,
    retrieved_at: str | None = None,
) -> dict[str, Any]:
    """Deduplicate listings across sources and partition verified vs undisclosed salaries.

    Never invents compensation or upgrades an unverified/contradictory listing to verified.
    """
    stamp = retrieved_at or datetime.now(UTC).isoformat()
    seen_keys: set[str] = set()
    unique: list[dict[str, Any]] = []
    duplicates_removed = 0

    for idx, raw in enumerate(listings):
        if not isinstance(raw, dict):
            continue
        url = str(raw.get("url") or raw.get("applyUrl") or "").strip()
        company = str(raw.get("company") or "").strip()
        role = str(raw.get("role") or raw.get("title") or "").strip()
        key = _normalize_url_key(url) or f"{company.lower()}::{role.lower()}"
        if not key or key == "::":
            key = f"item-{idx}"
        if key in seen_keys:
            duplicates_removed += 1
            continue
        seen_keys.add(key)

        expired = bool(raw.get("expired") or raw.get("status") in ("expired", "closed"))
        location_conflict = _detect_location_conflict(raw)
        monthly_inr = raw.get("monthlySalaryInr")
        if monthly_inr is None:
            monthly_inr = _parse_monthly_salary_inr(
                raw.get("salary") or raw.get("compensation") or raw.get("salaryText")
            )
        else:
            monthly_inr = _parse_monthly_salary_inr(monthly_inr)

        mode = str(raw.get("workMode") or "").lower()
        loc = str(raw.get("location") or "").lower()
        is_remote = (mode == "remote" or "remote" in loc) and not location_conflict

        salary_status = "disclosed" if monthly_inr is not None else "undisclosed"
        meets_salary = (
            True
            if min_monthly_salary_inr is None
            else (monthly_inr is not None and monthly_inr >= min_monthly_salary_inr)
        )
        meets_location = (not remote_only) or is_remote

        enriched = {
            **raw,
            "id": str(raw.get("id") or f"job-{len(unique) + 1}"),
            "url": url,
            "retrievedAt": str(raw.get("retrievedAt") or stamp),
            "monthlySalaryInr": monthly_inr,
            "salaryStatus": salary_status,
            "locationConflict": location_conflict,
            "expired": expired,
            "meetsConstraints": bool(
                not expired and not location_conflict and meets_salary and meets_location
            ),
        }
        unique.append(enriched)

    verified_salary: list[dict[str, Any]] = []
    undisclosed_salary: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []

    for item in unique:
        if item["expired"]:
            excluded.append({**item, "excludeReason": "expired"})
            continue
        if item["locationConflict"]:
            excluded.append({**item, "excludeReason": "location_conflict"})
            continue
        if remote_only and not (
            str(item.get("workMode") or "").lower() == "remote"
            or "remote" in str(item.get("location") or "").lower()
        ):
            excluded.append({**item, "excludeReason": "not_remote"})
            continue
        if item["salaryStatus"] == "disclosed":
            if min_monthly_salary_inr is None or (
                item["monthlySalaryInr"] is not None
                and item["monthlySalaryInr"] >= min_monthly_salary_inr
            ):
                verified_salary.append(item)
            else:
                excluded.append({**item, "excludeReason": "below_salary_threshold"})
        else:
            undisclosed_salary.append(item)

    # Persist deterministic display order across verified first, then undisclosed.
    ordered: list[dict[str, Any]] = []
    for pos, item in enumerate([*verified_salary, *undisclosed_salary], start=1):
        ordered.append({**item, "displayPosition": pos})

    return {
        "verified": [x for x in ordered if x["salaryStatus"] == "disclosed"],
        "undisclosed": [x for x in ordered if x["salaryStatus"] == "undisclosed"],
        "excluded": excluded,
        "displayOrder": ordered,
        "duplicatesRemoved": duplicates_removed,
        "summaryLine": (
            f"{len(verified_salary)} role{'s' if len(verified_salary) != 1 else ''} verified · "
            f"{len(undisclosed_salary)} salar{'ies' if len(undisclosed_salary) != 1 else 'y'} unknown"
        ),
    }


def format_verification_badge(
    *,
    verified_count: int,
    undisclosed_count: int,
    excluded_count: int = 0,
) -> str:
    """Short user-facing verification line without provider IDs or internal jargon."""
    parts = [
        f"{verified_count} role{'s' if verified_count != 1 else ''} verified",
        f"{undisclosed_count} salar{'ies' if undisclosed_count != 1 else 'y'} unknown",
    ]
    if excluded_count:
        parts.append(f"{excluded_count} excluded")
    return " · ".join(parts)
