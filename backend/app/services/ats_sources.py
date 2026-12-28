"""Bounded, read-only enrichment of canonical listings. Never send profile data."""

import asyncio
import html
import re
from datetime import UTC, datetime
from urllib.parse import urlsplit

import httpx

from app.core.utils import get_http_client


async def enrich_listings(entries):
    """Resolve only the selected boards and IDs. Preserve provider outages as unverified."""
    semaphore = asyncio.Semaphore(4)
    cache = {}

    async def fetch(url):
        async with semaphore:
            try:
                response = await get_http_client().get(url, timeout=4, follow_redirects=False)
                if response.status_code in (404, 410):
                    return {"closed": True}
                if response.is_success and len(response.content) <= 8_000_000:
                    return response.json()
            except (httpx.HTTPError, ValueError):
                pass
        return None

    async def one(item, canon, source):
        parts = urlsplit(canon).path.strip("/").split("/")
        board = parts[0]
        posting = parts[1] if source == "lever" else parts[-1]
        if not all(re.fullmatch("[a-zA-Z0-9_-]+", k) for k in (board, posting)):
            return None
        urls = {
            "lever": f"https://api.lever.co/v0/postings/{board}/{posting}?mode=json",
            "greenhouse": f"https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{posting}",
            "ashby": f"https://api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true",
        }
        url = urls[source]
        if url not in cache:
            cache[url] = asyncio.create_task(fetch(url))
        data = await cache[url]
        if not isinstance(data, dict) or not data:
            return item
        if data.get("closed"):
            return None
        if source == "ashby":
            if not isinstance(data.get("jobs"), list):
                return item
            data = next(
                (
                    r
                    for r in data["jobs"]
                    if isinstance(r, dict) and str(r.get("jobUrl", "")).rstrip("/") == canon
                ),
                None,
            )
            if not data or data.get("isListed") is False:
                return None
        elif str(data.get("id")) != posting:
            return item
        loc = data.get("location") or (data.get("categories") or {}).get("location")
        if isinstance(loc, dict):
            loc = loc.get("name")
        desc = data.get("descriptionPlain") or data.get("content") or data.get("description") or ""
        plain = " ".join(re.sub("<[^>]+>", " ", html.unescape(str(desc))).split())
        posted = data.get("publishedAt") or data.get("first_published") or data.get("createdAt")
        try:
            timestamp = (
                datetime.fromtimestamp(posted / 1000, UTC)
                if isinstance(posted, int)
                else datetime.fromisoformat(str(posted)).astimezone(UTC)
            )
        except (TypeError, ValueError, OverflowError, OSError):
            timestamp = None
        salary = data.get("salaryRange") or {}
        pay = (data.get("compensation") or {}).get("compensationTierSummary")
        salary_norm = None
        if isinstance(salary, dict) and salary.get("min"):
            currency = str(salary.get("currency") or "").upper()
            interval = str(salary.get("interval") or "").lower().replace("-", " ")
            if currency in {"INR", "USD", "EUR", "GBP"}:
                smin = salary.get("min")
                smax = salary.get("max")
                rng = f"{smin}-{smax}" if smax and smax != smin else f"{smin}"
                pay = pay or f"{currency} {rng} {interval}".strip()
                salary_norm = {
                    "min": smin,
                    "max": smax,
                    "currency": currency,
                    "interval": interval,
                }
        return {
            **item,
            "location": loc or item.get("location"),
            "snippet": plain or item.get("snippet"),
            "company": data.get("company_name") or item.get("company"),
            "role": data.get("title") or data.get("text"),
            "salaryRange": pay or item.get("salaryRange"),
            "salaryNormalized": salary_norm,
            "workMode": data.get("workplaceType")
            or ("remote" if data.get("isRemote") else item.get("workMode")),
            "postingDate": timestamp,
            "lastCheckedAt": datetime.now(UTC),
        }

    unique = {}
    for item, canon, source in entries:
        if canon:
            unique.setdefault(canon, (item, canon, source))
    rows = list(unique.values())[:15]
    results = await asyncio.gather(*(one(*r) for r in rows), return_exceptions=True)
    return [
        original[0] if isinstance(result, Exception) else result
        for original, result in zip(rows, results, strict=True)
        if result is not None
    ]
