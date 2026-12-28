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
from urllib.parse import parse_qsl, urlparse


def _normalize_url_key(url: str | None) -> str:
    if not url:
        return ""
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return ""
    host = (parsed.hostname or "").lower().removeprefix("www.")
    path = parsed.path.rstrip("/").lower()
    # Some boards identify a role in the query rather than the path.
    identity = sorted(
        (k, v)
        for k, v in parse_qsl(parsed.query)
        if k.lower() in {"id", "gh_jid", "jobid", "job_id", "jk"}
    )
    return f"{host}{path}{identity}" if host else ""


_PAY_RE = re.compile(
    r"(?<![\d.])(?P<currency>₹|rs\.?|inr)?\s*(?P<low>\d[\d,]*(?:\.\d+)?)\s*(?P<scale>k)?"
    r"(?:\s*(?:-|\u2013|\u2014|to)\s*(?:₹|rs\.?|inr)?\s*\d[\d,]*(?:\.\d+)?\s*(?P<high_scale>k)?)?"
    r"\s*(?P<period>lpa|lakhs?\s+(?:per\s+annum|p\.?a\.?)|monthly|annually|pm|(?:/|per\s+|a\s+)(?:mo(?:nth)?|yr|year|annum))\b",
    re.I,
)


def _salary_inr(raw: dict[str, Any], annual: bool) -> int | None:
    """Require evidence of both period and currency. Use a range's lower bound."""
    explicit = raw.get("annualSalaryInr" if annual else "monthlySalaryInr")
    if explicit is not None:
        number = str(explicit).replace(",", "").strip()
        if re.fullmatch(r"\d{1,10}(?:\.\d+)?", number) and float(number) > 0:
            return int(float(number))
    pay = (
        raw.get("salaryRange")
        or raw.get("salary")
        or raw.get("compensation")
        or raw.get("salaryText")
    )
    text = str(
        pay or raw.get("descriptionSnippet") or raw.get("snippet") or raw.get("description") or ""
    ).lower()
    if re.search(r"[$€£]|\b(?:usd|eur|gbp|negotiable|undisclosed|not disclosed|up to)\b", text):
        return None
    for match in _PAY_RE.finditer(text):
        period = match["period"]
        lpa = period.startswith(("lpa", "lakh"))
        if not lpa and not match["currency"]:
            continue
        if annual != (lpa or any(t in period for t in ("annual", "annum", "year", "yr"))):
            continue
        amount = match["low"].replace(",", "")
        if len(amount) > 12:
            continue
        scale = 100000 if lpa else 1000 if match["scale"] or match["high_scale"] else 1
        value = int(float(amount) * scale)
        if value > 0:
            return value
    return None


def _matches(value: str, evidence: str) -> bool:
    aliases = {
        "bengaluru": ("bengaluru", "bangalore"),
        "bangalore": ("bengaluru", "bangalore"),
        "nodejs": ("node.js", "nodejs"),
        "nextjs": ("next.js", "nextjs"),
        "fullstack": ("full stack", "full-stack", "fullstack"),
    }
    options = aliases.get(re.sub(r"[. -]", "", value.lower()), (value,))
    return any(
        re.search(rf"(?<!\w){re.escape(option)}(?!\w)", evidence, re.I) for option in options
    )


def _detect_location_conflict(listing: dict[str, Any]) -> bool:
    """Flag listings whose location and description contradict each other on remote vs onsite."""
    loc = str(listing.get("location") or "").lower()
    mode = str(listing.get("workMode") or "").lower()
    desc = str(
        listing.get("descriptionSnippet")
        or listing.get("snippet")
        or listing.get("description")
        or ""
    ).lower()
    says_remote = "remote" in loc or mode == "remote"
    says_onsite_only = bool(
        re.search(
            r"\b(?:onsite\s+only|on-site\s+only|in[- ]office\s+only|no\s+remote|not\s+remote|hybrid\s+only)\b",
            desc,
        )
    )
    says_remote_in_desc = bool(
        re.search(r"\b(?:fully\s+remote|100%\s+remote|remote\s+only)\b", desc)
    )
    says_onsite_mode = mode in ("onsite", "on-site", "in-office")
    return (says_remote and (says_onsite_only or says_onsite_mode or mode == "hybrid")) or (
        says_onsite_mode and says_remote_in_desc
    )


def deduplicate_and_partition_jobs(
    listings: list[dict[str, Any]],
    *,
    min_monthly_salary_inr: int | None = None,
    min_annual_salary_inr: int | None = None,
    strict_salary: bool = False,
    stack: str = "",
    city: str = "",
    limit: int | None = None,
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
        url = str(
            raw.get("canonicalUrl")
            or raw.get("jobUrl")
            or raw.get("url")
            or raw.get("applyUrl")
            or ""
        ).strip()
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
        annual = min_annual_salary_inr is not None
        threshold = min_annual_salary_inr if annual else min_monthly_salary_inr
        salary = _salary_inr(raw, annual)
        mode = str(raw.get("workMode") or "").lower()
        loc = str(raw.get("location") or "").lower()
        snippet = str(
            raw.get("descriptionSnippet") or raw.get("snippet") or raw.get("description") or ""
        )
        evidence = f"{role} {snippet}"
        is_remote = mode == "remote" or _matches("remote", loc)
        salary_status = "disclosed" if salary is not None else "undisclosed"
        meets_salary = threshold is None or (
            salary is not None and (salary > threshold if strict_salary else salary >= threshold)
        )
        meets_location = (not remote_only or is_remote) and (
            not city or _matches(city, loc or evidence)
        )

        enriched = {
            **raw,
            "id": str(raw.get("id") or f"job-{len(unique) + 1}"),
            "url": url,
            "retrievedAt": str(raw.get("retrievedAt") or stamp),
            ("annualSalaryInr" if annual else "monthlySalaryInr"): salary,
            "matchesStack": not stack or _matches(stack, evidence),
            "matchesLocation": meets_location,
            "salaryStatus": salary_status,
            "locationConflict": location_conflict,
            "expired": expired,
            "meetsConstraints": bool(
                not expired
                and not location_conflict
                and meets_salary
                and meets_location
                and (not stack or _matches(stack, evidence))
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
        if not item["matchesLocation"] or not item["matchesStack"]:
            excluded.append(
                {
                    **item,
                    "excludeReason": "stack_mismatch"
                    if not item["matchesStack"]
                    else "location_mismatch",
                }
            )
            continue
        if item["salaryStatus"] == "disclosed":
            if item["meetsConstraints"]:
                verified_salary.append(item)
            else:
                excluded.append({**item, "excludeReason": "below_salary_threshold"})
        else:
            undisclosed_salary.append(item)

    # Persist deterministic display order across verified first, then undisclosed.
    ordered: list[dict[str, Any]] = []
    for pos, item in enumerate([*verified_salary, *undisclosed_salary][:limit], start=1):
        ordered.append({**item, "displayPosition": pos})

    return {
        "verified": [x for x in ordered if x["salaryStatus"] == "disclosed"],
        "undisclosed": [x for x in ordered if x["salaryStatus"] == "undisclosed"],
        "excluded": excluded,
        "displayOrder": ordered,
        "duplicatesRemoved": duplicates_removed,
        "summaryLine": format_verification_badge(
            verified_count=min(len(verified_salary), len(ordered)),
            undisclosed_count=max(0, len(ordered) - len(verified_salary)),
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


_FRESH = re.compile(
    r"\b(latest|today|tonight|this (week|month|year)|current(ly)?|news|price|score|released?|as of|who is the)\b",
    re.I,
)
_PRIVATE = re.compile(
    r"@|\d{8,}|\b(my|mine|our|me|inbox|gmail|calendar|habits?|tasks?|password|secret|token|otp|vault|salary|bank|balance|finances?|personal|private|offline|without searching|don.t search|do not search|no search)\b",
    re.I,
)
_ACTION = re.compile(
    r"(?im)(?:^|[.!?]\s+)(?:\*\*)?(?:done\b|(?:(?:i|we)(?:['\u2019]ve| have| just)?\s+)?(?:successfully\s+)?(?:sent|created|deleted|archived|scheduled|submitted|paid|updated|cancelled|booked)\b|(?:the |your )?(?:email|message|task|event|appointment|payment|application) (?:has been |was |is )?(?:sent|created|scheduled|deleted|submitted|updated|paid)\b)"
)


def needs_live_search(prompt: str) -> bool:
    return bool(
        len(prompt) <= 240
        and _FRESH.search(prompt)
        and not _PRIVATE.search(prompt)
        and re.search(
            r"\b(what|who|when|where|how|news|price|score|weather|latest|current)\b", prompt, re.I
        )
    )


_HONEST_UNAVAILABLE_RE = re.compile(
    r"\b(?:not\s+configured|unavailable|not\s+retrieved|couldn'?t\s+(?:retrieve|reach|fetch|check)"
    r"|failed\s+to\s+(?:retrieve|fetch|check)|no\s+api\s+key|missing\s+key)\b",
    re.I,
)


def rewrite_unsubstantiated_retrieval_claims(
    reply: str,
    *,
    tool_receipts: dict[str, Any],
) -> str:
    """Guard affirmative retrieval claims against matching provider-verified ok receipts.

    Evaluates per provider clause so an honest unavailable notice for one provider
    does not bypass verification for another provider claimed affirmatively.
    """
    rewritten = reply
    checks: tuple[tuple[str, tuple[str, ...], tuple[str, ...] | None, str], ...] = (
        (
            r"\b(?:calendar|workspace_read|today'?s events?)\b",
            ("workspace_read", "workspace", "calendar"),
            None,
            "Calendar was not retrieved.",
        ),
        (
            r"\b(?:google places|places lookup|formatted address)\b",
            ("research", "places", "google_places"),
            ("google_places",),
            "Places was not retrieved.",
        ),
        (
            r"\b(?:firecrawl|scraped the (?:url|page)|fetched the url)\b",
            ("research", "scrape_website", "firecrawl"),
            ("firecrawl",),
            "The URL was not retrieved.",
        ),
        (
            r"\b(?:vault|obsidian note|obsidian_read_note|obsidian_search_vault)\b",
            ("obsidian_read_note", "obsidian_search_vault", "rag", "obsidian"),
            None,
            "The vault note was not retrieved.",
        ),
        (
            r"\b(?:life os|life_os_read)\b",
            ("life_os", "life_os_read"),
            None,
            "Life OS was not retrieved.",
        ),
        (
            r"\b(?:gmail|inbox|unread emails?)\b",
            ("gmail", "gmail_check_attention"),
            None,
            "Gmail was not retrieved.",
        ),
    )

    def _receipt_ok(value: Any, required_providers: tuple[str, ...] | None) -> bool:
        if not value:
            return False
        if isinstance(value, dict):
            if value.get("ok") is False or value.get("error"):
                return False
            nested = value.get("receipt")
            if isinstance(nested, dict) and nested.get("status") not in {
                None,
                "succeeded",
                "empty",
            }:
                return False
            if required_providers is not None:
                provider = str(value.get("provider") or "").strip().lower()
                if not provider and isinstance(value.get("data"), dict):
                    provider = str(value["data"].get("source") or "").strip().lower()
                if provider not in required_providers:
                    return False
        return True

    def _has_receipt(keys: tuple[str, ...], required_providers: tuple[str, ...] | None) -> bool:
        items = tool_receipts or {}
        for raw_key, raw_value in items.items():
            lowered = str(raw_key).lower()
            for key in keys:
                if (lowered == key or lowered.startswith(f"{key}_")) and _receipt_ok(
                    raw_value, required_providers
                ):
                    return True
        return False

    clauses = re.split(r"(?<=[.!?;\n])\s+", rewritten)
    for pattern, keys, required_providers, replacement in checks:
        affirmative = any(
            re.search(pattern, clause, re.I) and not _HONEST_UNAVAILABLE_RE.search(clause)
            for clause in clauses
        )
        if affirmative and not _has_receipt(keys, required_providers):
            rewritten = replacement + " " + rewritten
            break
    return rewritten


def verify_reply(reply: str, *, pending: bool) -> str:
    """Ordinary chat proposes external writes. Only the approval executor may attest them."""
    if not _ACTION.search(reply):
        return reply
    if pending:
        return "The request is awaiting approval. No action has been confirmed."
    return "I can't confirm that action. I have no execution receipt for it."
