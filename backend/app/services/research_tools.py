"""
File: research_tools.py
Description: Deep Web Research, Website Teardown, Brainstorming & Local Business Lead-Gen
             (e.g. finding businesses without websites) with automatic Obsidian saving
             and WorkspaceProject linking.
             NOW WITH: Firecrawl v2 (Research Index, Developer Index, Gov Index,
             Alexandria, Agent), multi-provider routing.

Dependencies:
    - httpx
    - sqlalchemy

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import html
import logging
import re
from datetime import UTC, datetime
from typing import Any
from urllib.parse import quote_plus, urljoin, urlparse
from xml.etree import ElementTree as ET

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_http_client
from app.services.secrets import resolve_secret

logger = logging.getLogger(__name__)

_TAG_RE = re.compile(r"<(script|style|noscript)[^>]*>.*?</\1>", re.DOTALL | re.IGNORECASE)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.DOTALL | re.IGNORECASE)
_HREF_RE = re.compile(r'href=["\']([^"\']+)["\']', re.IGNORECASE)

# Firecrawl v2 API base
FIRECRAWL_V2_BASE = "https://api.firecrawl.dev/v2"


def _strip_html(raw_html: str, max_chars: int = 4500) -> tuple[str, str]:
    title_m = _TITLE_RE.search(raw_html)
    title = html.unescape(re.sub(r"\s+", " ", title_m.group(1))).strip() if title_m else ""
    cleaned = _TAG_RE.sub(" ", raw_html)
    cleaned = _HTML_TAG_RE.sub(" ", cleaned)
    cleaned = html.unescape(re.sub(r"\s+", " ", cleaned)).strip()
    return title, cleaned[:max_chars]


def _extract_firecrawl_v2_items(
    payload: dict[str, Any], source_key: str = "web"
) -> list[dict[str, Any]]:
    """Normalize Firecrawl v2 `/v2/search` response `data` (dict or list) into item dicts."""
    raw_data = payload.get("data")
    if isinstance(raw_data, list):
        return [it for it in raw_data if isinstance(it, dict)]
    if isinstance(raw_data, dict):
        items = (
            raw_data.get(source_key)
            or raw_data.get("web")
            or raw_data.get("news")
            or raw_data.get("results")
            or []
        )
        if isinstance(items, list):
            return [it for it in items if isinstance(it, dict)]
    return []


async def _firecrawl_search_http(
    firecrawl_key: str,
    query: str,
    *,
    limit: int = 8,
    sources: list[str] | None = None,
    categories: list[str] | None = None,
    location: str | None = None,
    tbs: str | None = None,
    include_domains: list[str] | None = None,
    exclude_domains: list[str] | None = None,
    scrape_formats: list[str] | None = None,
) -> dict[str, Any] | None:
    """Execute Firecrawl v2 `/v2/search` with v1 fallback, returning normalized result or None."""
    clean_q = query.strip()[:500]
    payload: dict[str, Any] = {
        "query": clean_q,
        "limit": min(limit, 20),
        "sources": sources or ["web"],
    }
    if categories:
        payload["categories"] = categories
    if location:
        payload["location"] = {"country": location.upper()}
    if tbs:
        payload["tbs"] = tbs
    if include_domains:
        payload["includeDomains"] = include_domains
    if exclude_domains:
        payload["excludeDomains"] = exclude_domains
    if scrape_formats:
        payload["scrapeOptions"] = {"formats": scrape_formats}

    client = get_http_client()
    try:
        resp = await client.post(
            f"{FIRECRAWL_V2_BASE}/search",
            headers={
                "Authorization": f"Bearer {firecrawl_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=30.0,
        )
        if resp.is_success:
            data = resp.json()
            source_key = "news" if sources == ["news"] else "web"
            raw_items = _extract_firecrawl_v2_items(data, source_key=source_key)
            normalized = [
                {
                    "title": str(item.get("title") or "Result"),
                    "url": str(item.get("url") or ""),
                    "snippet": str(
                        item.get("description") or item.get("snippet") or item.get("markdown") or ""
                    )[:320],
                    "category": item.get("category"),
                    "publishedAt": str(
                        item.get("publishedAt")
                        or item.get("published_date")
                        or item.get("date")
                        or ""
                    ),
                    **({"markdown": str(item["markdown"])[:2000]} if item.get("markdown") else {}),
                }
                for item in raw_items[:limit]
            ]
            if normalized:
                return {
                    "provider": "firecrawl_v2",
                    "query": clean_q,
                    "results": normalized,
                    "raw": data.get("data", {}),
                }
        else:
            logger.warning("Firecrawl v2 search error: %s %s", resp.status_code, resp.text[:200])
    except httpx.HTTPError as exc:
        logger.warning("Firecrawl v2 search request failed: %s", exc)

    # Fallback to Firecrawl v1 search only if no v2-exclusive filters were required
    if not categories and sources in (None, ["web"]) and not tbs and not scrape_formats:
        try:
            resp_v1 = await client.post(
                "https://api.firecrawl.dev/v1/search",
                headers={"Authorization": f"Bearer {firecrawl_key}"},
                json={"query": clean_q[:240], "limit": limit},
                timeout=20.0,
            )
            if resp_v1.is_success:
                items = [
                    {
                        "title": str(it.get("title") or "Result"),
                        "url": str(it.get("url") or ""),
                        "snippet": str(it.get("description") or "")[:320],
                    }
                    for it in (resp_v1.json().get("data") or [])[:limit]
                    if isinstance(it, dict)
                ]
                if items:
                    return {"provider": "firecrawl", "query": clean_q, "results": items}
            else:
                logger.warning(
                    "Firecrawl v1 search error: %s %s", resp_v1.status_code, resp_v1.text[:200]
                )
        except httpx.HTTPError as exc:
            logger.warning("Firecrawl v1 search error: %s", exc)
    return None


def _prefers_firecrawl(query: str, provider: str | None) -> bool:
    return (provider or "").strip().lower() == "firecrawl" or bool(
        re.search(r"\bfirecrawl\b", query, re.I)
    )


async def web_search(
    db: AsyncSession,
    query: str,
    *,
    limit: int = 6,
    provider: str | None = None,
    free_only: bool = False,
) -> dict[str, Any]:
    """Search the web via Firecrawl v2/v1, Tavily, or DuckDuckGo HTML fallback."""
    clean_q = query.strip()[:240]
    if not free_only and _prefers_firecrawl(clean_q, provider):
        firecrawl_key = None if free_only else await resolve_secret(db, "firecrawl")
        if firecrawl_key:
            fc_res = await _firecrawl_search_http(firecrawl_key, clean_q, limit=limit)
            if fc_res is not None:
                return fc_res
    tavily_key = None if free_only else await resolve_secret(db, "tavily")
    if tavily_key:
        try:
            client = get_http_client()
            resp = await client.post(
                "https://api.tavily.com/search",
                json={
                    "api_key": tavily_key,
                    "query": clean_q,
                    "max_results": limit,
                    "search_depth": "basic",
                },
                timeout=20.0,
            )
            if resp.is_success:
                items = [
                    {
                        "title": str(it.get("title") or "Result"),
                        "url": str(it.get("url") or ""),
                        "snippet": str(it.get("content") or "")[:320],
                    }
                    for it in resp.json().get("results", [])[:limit]
                ]
                if items:
                    return {"provider": "tavily", "query": clean_q, "results": items}
        except httpx.HTTPError as exc:
            logger.warning("Tavily search error: %s", exc)

    firecrawl_key = None if free_only else await resolve_secret(db, "firecrawl")
    if firecrawl_key:
        fc_res = await _firecrawl_search_http(firecrawl_key, clean_q, limit=limit)
        if fc_res is not None:
            return fc_res

    # Lightweight DuckDuckGo HTML fallback (zero API key needed)
    results: list[dict[str, str]] = []
    try:
        client = get_http_client()
        resp = await client.post(
            "https://html.duckduckgo.com/html/",
            data={"q": clean_q},
            headers={"User-Agent": "Mozilla/5.0 (compatible; JARVIS-Research/1.0)"},
            follow_redirects=True,
            timeout=15.0,
        )
        if resp.is_success:
            links = re.findall(
                r'<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>(.*?)</a>',
                resp.text,
                re.DOTALL,
            )
            snippets = re.findall(
                r'<a[^>]+class="result__snippet"[^>]*>(.*?)</a>',
                resp.text,
                re.DOTALL,
            )
            for idx, (href, raw_title) in enumerate(links[:limit]):
                snip = snippets[idx] if idx < len(snippets) else ""
                results.append(
                    {
                        "title": html.unescape(_HTML_TAG_RE.sub("", raw_title)).strip(),
                        "url": href,
                        "snippet": html.unescape(_HTML_TAG_RE.sub("", snip)).strip()[:280],
                    }
                )
    except httpx.HTTPError as exc:
        logger.warning("DuckDuckGo fallback search failed: %s", exc)

    if not results and not free_only:
        news_res = await search_news(db, clean_q, limit=limit)
        if news_res.get("results"):
            return news_res

    return {"provider": "duckduckgo_fallback", "query": clean_q, "results": results}


async def search_news(
    db: AsyncSession,
    query: str,
    *,
    limit: int = 8,
    provider: str | None = None,
) -> dict[str, Any]:
    """Search latest news via Tavily News, Firecrawl, or zero-key Google News RSS."""
    clean_q = query.strip()[:240] or "technology AI India world news"
    prefer_firecrawl = _prefers_firecrawl(clean_q, provider)
    if prefer_firecrawl:
        firecrawl_key = await resolve_secret(db, "firecrawl")
        if firecrawl_key:
            fc_news = await _firecrawl_search_http(
                firecrawl_key, clean_q, limit=limit, sources=["news"]
            )
            if fc_news is not None and fc_news.get("results"):
                items = [
                    {
                        "title": it.get("title", "News"),
                        "url": it.get("url", ""),
                        "snippet": it.get("snippet", ""),
                        "publishedAt": str(it.get("publishedAt") or ""),
                        "source": urlparse(str(it.get("url") or "")).netloc,
                    }
                    for it in fc_news["results"][:limit]
                ]
                return {"provider": "firecrawl_news", "query": clean_q, "results": items}
    tavily_key = await resolve_secret(db, "tavily")
    if tavily_key:
        try:
            client = get_http_client()
            resp = await client.post(
                "https://api.tavily.com/search",
                json={
                    "api_key": tavily_key,
                    "query": clean_q,
                    "topic": "news",
                    "search_depth": "basic",
                    "max_results": limit,
                },
                timeout=20.0,
            )
            if resp.is_success:
                items = [
                    {
                        "title": str(it.get("title") or "News"),
                        "url": str(it.get("url") or ""),
                        "snippet": str(it.get("content") or "")[:320],
                        "publishedAt": str(it.get("published_date") or ""),
                        "source": urlparse(str(it.get("url") or "")).netloc,
                    }
                    for it in resp.json().get("results", [])[:limit]
                ]
                if items:
                    return {"provider": "tavily_news", "query": clean_q, "results": items}
        except httpx.HTTPError as exc:
            logger.warning("Tavily news search error: %s", exc)

    firecrawl_key = await resolve_secret(db, "firecrawl")
    if firecrawl_key:
        fc_news = await _firecrawl_search_http(
            firecrawl_key, clean_q, limit=limit, sources=["news"]
        )
        if fc_news is not None and fc_news.get("results"):
            items = [
                {
                    "title": it.get("title", "News"),
                    "url": it.get("url", ""),
                    "snippet": it.get("snippet", ""),
                    "publishedAt": it.get("publishedAt") or it.get("date") or "",
                    "source": urlparse(str(it.get("url") or "")).netloc,
                }
                for it in fc_news["results"][:limit]
            ]
            return {"provider": "firecrawl_news", "query": clean_q, "results": items}

    # Zero-key Google News RSS fallback
    items: list[dict[str, str]] = []
    rss_url = (
        f"https://news.google.com/rss/search?q={quote_plus(clean_q)}&hl=en-IN&gl=IN&ceid=IN:en"
    )
    try:
        client = get_http_client()
        resp = await client.get(
            rss_url,
            headers={"User-Agent": "Mozilla/5.0 (compatible; JARVIS-Research/1.0)"},
            follow_redirects=True,
            timeout=15.0,
        )
        if resp.is_success and resp.text:
            root = ET.fromstring(resp.text)
            for item in root.findall("./channel/item")[:limit]:
                raw_title = item.findtext("title") or "News"
                link = item.findtext("link") or ""
                pub_date = item.findtext("pubDate") or ""
                source_el = item.find("source")
                source_name = (
                    source_el.text.strip() if source_el is not None and source_el.text else ""
                )
                raw_desc = item.findtext("description") or ""
                clean_desc = html.unescape(_HTML_TAG_RE.sub(" ", raw_desc))
                clean_desc = re.sub(r"\s+", " ", clean_desc).strip()[:280]
                items.append(
                    {
                        "title": html.unescape(raw_title).strip(),
                        "url": link.strip(),
                        "snippet": clean_desc,
                        "publishedAt": pub_date.strip(),
                        "source": source_name,
                    }
                )
    except (httpx.HTTPError, ET.ParseError) as exc:
        logger.warning("Google News RSS fallback failed: %s", exc)

    return {"provider": "google_news_rss", "query": clean_q, "results": items}


async def scrape_website_deep(
    db: AsyncSession,
    url: str,
    *,
    include_subpages: bool = True,
) -> dict[str, Any]:
    """Deeply inspect a website (homepage + /about, /pricing, /features) via Firecrawl or HTTP."""
    normalized = url.strip()
    if not normalized.startswith(("http://", "https://")):
        normalized = f"https://{normalized}"

    parsed = urlparse(normalized)
    if not parsed.netloc:
        return {"ok": False, "error": "Invalid URL."}

    firecrawl_key = await resolve_secret(db, "firecrawl")
    pages: list[dict[str, str]] = []

    if firecrawl_key:
        try:
            client = get_http_client()
            resp = await client.post(
                f"{FIRECRAWL_V2_BASE}/scrape",
                headers={
                    "Authorization": f"Bearer {firecrawl_key}",
                    "Content-Type": "application/json",
                },
                json={"url": normalized, "formats": ["markdown"]},
                timeout=30.0,
            )
            if not resp.is_success:
                logger.warning(
                    "Firecrawl v2 scrape failed (%s), trying v1: %s",
                    resp.status_code,
                    resp.text[:200],
                )
                resp = await client.post(
                    "https://api.firecrawl.dev/v1/scrape",
                    headers={"Authorization": f"Bearer {firecrawl_key}"},
                    json={"url": normalized, "formats": ["markdown"]},
                    timeout=25.0,
                )
            if resp.is_success:
                d = resp.json().get("data") or {}
                md = str(d.get("markdown") or "")[:5000]
                meta = d.get("metadata") or {}
                if md:
                    pages.append(
                        {
                            "url": normalized,
                            "title": str(meta.get("title") or parsed.netloc),
                            "content": md,
                        }
                    )
            else:
                logger.warning("Firecrawl scrape failed: %s %s", resp.status_code, resp.text[:200])
        except httpx.HTTPError as exc:
            logger.warning("Firecrawl scrape failed: %s", exc)

    if not pages:
        try:
            client = get_http_client()
            req_headers = {"User-Agent": "Mozilla/5.0 (compatible; JARVIS-Analyzer/1.0)"}
            r = await client.get(
                normalized, headers=req_headers, follow_redirects=True, timeout=15.0
            )
            if r.is_success and "text/html" in r.headers.get("content-type", ""):
                title, text = _strip_html(r.text, max_chars=4000)
                pages.append({"url": str(r.url), "title": title or parsed.netloc, "content": text})

                if include_subpages:
                    candidate_paths = []
                    for href in _HREF_RE.findall(r.text):
                        low = href.lower()
                        if any(
                            k in low
                            for k in (
                                "/about",
                                "/pricing",
                                "/features",
                                "/product",
                                "/services",
                            )
                        ):
                            full = urljoin(str(r.url), href)
                            if (
                                urlparse(full).netloc == parsed.netloc
                                and full not in candidate_paths
                            ):
                                candidate_paths.append(full)
                        if len(candidate_paths) >= 3:
                            break
                    for sub_url in candidate_paths:
                        try:
                            sr = await client.get(
                                sub_url,
                                headers=req_headers,
                                follow_redirects=True,
                                timeout=15.0,
                            )
                            if sr.is_success and "text/html" in sr.headers.get("content-type", ""):
                                stitle, stext = _strip_html(sr.text, max_chars=2200)
                                pages.append({"url": sub_url, "title": stitle, "content": stext})
                        except httpx.HTTPError:
                            continue
        except httpx.HTTPError as exc:
            return {"ok": False, "url": normalized, "error": f"Failed to fetch website: {exc}"}

    return {
        "ok": bool(pages),
        "url": normalized,
        "domain": parsed.netloc,
        "pageCount": len(pages),
        "pages": pages,
    }


_DIRECTORY_AND_SOCIAL_DOMAINS: tuple[str, ...] = (
    "facebook.com",
    "instagram.com",
    "justdial.com",
    "indiamart.com",
    "wa.me",
    "linktr.ee",
    "linkedin.com",
    "zomato.com",
    "swiggy.com",
    "magicpin.in",
    "sulekha.com",
    "practo.com",
    "yelp.com",
    "tripadvisor.com",
    "tripadvisor.in",
    "x.com",
    "twitter.com",
    "youtube.com",
    "urbancompany.com",
    "bookmyshow.com",
    "eazydiner.com",
    "dineout.co.in",
    "google.com",
    "goo.gl",
)

_NON_BUSINESS_PLACE_TYPES: frozenset[str] = frozenset(
    {
        "locality",
        "sublocality",
        "sublocality_level_1",
        "sublocality_level_2",
        "political",
        "neighborhood",
        "route",
        "postal_code",
        "country",
        "administrative_area_level_1",
        "administrative_area_level_2",
        "administrative_area_level_3",
    }
)


def classify_listing(url: str | None) -> str:
    try:
        parsed = urlparse(url or "")
        host = (parsed.hostname or "").lower().rstrip(".")
    except ValueError:
        return "unknown"
    if not host or parsed.scheme not in ("http", "https"):
        return "unknown"
    if any(host == d or host.endswith("." + d) for d in _DIRECTORY_AND_SOCIAL_DOMAINS):
        return "social_or_directory"
    return "website_listed"


def _is_valid_business_place(place: dict[str, Any]) -> bool:
    """Reject closed businesses and pure geographic localities (AUD-02)."""
    status = str(place.get("businessStatus") or "").upper()
    if status in {"CLOSED_PERMANENTLY", "CLOSED_TEMPORARILY"}:
        return False
    types = {str(t).lower() for t in (place.get("types") or []) if t}
    primary = str(place.get("primaryType") or "").lower()
    if primary in _NON_BUSINESS_PLACE_TYPES:
        return False
    return not (types and types.issubset(_NON_BUSINESS_PLACE_TYPES))


async def find_businesses_without_website(
    db: AsyncSession,
    *,
    niche: str,
    location: str,
    limit: int = 15,
) -> dict[str, Any]:
    """Find local businesses without websites using Google Places API or web directory search."""
    places_key = await resolve_secret(db, "google_places")
    query = f"{niche.strip()} in {location.strip()}".strip()
    leads_without_site: list[dict[str, Any]] = []
    leads_with_site: list[dict[str, Any]] = []

    problem = "missing_key"
    if places_key:
        try:
            problem = ""
            seen = set()
            client = get_http_client()
            page_token: str | None = None
            for _page in range(3):
                body: dict[str, Any] = {
                    "textQuery": query,
                    "pageSize": 20,
                }
                if page_token:
                    body["pageToken"] = page_token
                resp = await client.post(
                    "https://places.googleapis.com/v1/places:searchText",
                    headers={
                        "X-Goog-Api-Key": places_key,
                        "X-Goog-FieldMask": (
                            "places.id,places.displayName,places.formattedAddress,"
                            "places.nationalPhoneNumber,places.websiteUri,places.rating,"
                            "places.userRatingCount,places.googleMapsUri,"
                            "places.primaryTypeDisplayName,places.primaryType,"
                            "places.types,places.businessStatus,nextPageToken"
                        ),
                    },
                    json=body,
                    timeout=25.0,
                )
                if not resp.is_success:
                    problem = "quota" if resp.status_code == 429 else f"http_{resp.status_code}"
                    logger.warning("Places failed: %s", problem)
                    break
                payload = resp.json()
                for place in payload.get("places", []):
                    if place.get("id") and place["id"] in seen:
                        continue
                    if not _is_valid_business_place(place):
                        continue
                    addr = place.get("formattedAddress") or ""
                    loc_tokens = [
                        tok.lower()
                        for tok in re.split(r"[\s,]+", location.strip())
                        if len(tok) >= 3
                    ]
                    location_match = (
                        any(tok in addr.lower() for tok in loc_tokens)
                        if (loc_tokens and addr)
                        else True
                    )
                    seen.add(place.get("id"))
                    website_uri = place.get("websiteUri") or None
                    site_status = classify_listing(website_uri)
                    item = {
                        "name": (place.get("displayName") or {}).get("text") or "Unknown",
                        "category": (place.get("primaryTypeDisplayName") or {}).get("text")
                        or niche,
                        "address": addr,
                        "phone": place.get("nationalPhoneNumber") or "",
                        "rating": place.get("rating"),
                        "reviews": place.get("userRatingCount"),
                        "mapsUrl": place.get("googleMapsUri") or "",
                        "websiteUri": website_uri,
                        "locationMatch": location_match,
                        "observed_at": datetime.now(UTC).isoformat(),
                    }
                    item["websiteStatus"] = site_status
                    item["websiteVerificationStatus"] = (
                        "confirmed_site"
                        if site_status == "website_listed"
                        else "not_listed"
                        if not website_uri
                        else "unverified"
                    )
                    if not location_match:
                        continue
                    if item["websiteStatus"] != "website_listed":
                        leads_without_site.append(item)
                    else:
                        leads_with_site.append(item)
                page_token = payload.get("nextPageToken")
                if not page_token or len(leads_without_site) >= limit:
                    break
            if leads_without_site or leads_with_site or not problem:
                return {
                    "source": "google_places",
                    "query": query,
                    "reviewCount": len(leads_without_site),
                    "partial": bool(problem),
                    "errorCode": problem or None,
                    "note": "Candidates require independent verification. A missing URL is not evidence of no site. Do not export Maps content.",
                    "withWebsiteCount": len(leads_with_site),
                    "leadsWithoutWebsite": leads_without_site[:limit],
                    "sampleWithWebsite": leads_with_site[:3],
                }
        except (httpx.HTTPError, ValueError) as exc:
            problem = type(exc).__name__
            logger.warning("Google Places search failed: %s", problem)

    # Fallback: web directory search when GOOGLE_PLACES_API_KEY is not configured
    search_res = await web_search(
        db,
        f'"{niche}" "{location}" contact phone address -site:facebook.com',
        limit=min(10, limit),
    )
    return {
        "source": search_res["provider"],
        "query": query,
        "googlePlacesConfigured": bool(places_key),
        "errorCode": problem,
        "note": (
            "Places request failed. Web results need review."
            if places_key
            else "Configure Google Places in Settings. Web results need review."
        ),
        "webLeads": search_res["results"],
    }


# =============================================================================
# Firecrawl v2 — Advanced Research Features
# =============================================================================


async def _firecrawl_v2_request(
    db: AsyncSession,
    endpoint: str,
    payload: dict[str, Any],
    *,
    request_timeout: float = 30.0,
) -> dict[str, Any] | None:
    """Internal helper for Firecrawl v2 API calls."""
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if not firecrawl_key:
        return None
    try:
        client = get_http_client()
        resp = await client.post(
            f"{FIRECRAWL_V2_BASE}{endpoint}",
            headers={
                "Authorization": f"Bearer {firecrawl_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=request_timeout,
        )
        if resp.is_success:
            return resp.json()
        logger.warning("Firecrawl v2 %s error: %s %s", endpoint, resp.status_code, resp.text[:200])
    except (httpx.HTTPError, TimeoutError) as exc:
        logger.warning("Firecrawl v2 %s request failed: %s", endpoint, exc)
    return None


async def research_papers(
    db: AsyncSession,
    query: str,
    *,
    limit: int = 10,
    authors: str | None = None,
    categories: str | None = None,
    from_date: str | None = None,
    to_date: str | None = None,
    sort: str = "relevance",
) -> dict[str, Any]:
    """
    Search 43M+ academic papers (PubMed, bioRxiv, medRxiv, arXiv) via Firecrawl Research Index.
    Returns ranked papers with canonical IDs, abstracts, and source IDs (pmid, arxiv, doi).
    """
    params = {"query": query.strip()[:500], "k": min(limit, 20)}
    if authors:
        params["authors"] = authors
    if categories:
        params["categories"] = categories
    if from_date:
        params["from"] = from_date
    if to_date:
        params["to"] = to_date
    if sort in ("relevance", "date_desc"):
        params["sort"] = sort

    # Build query string for GET request
    query_string = "&".join(f"{k}={quote_plus(str(v))}" for k, v in params.items())
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if not firecrawl_key:
        return {
            "ok": False,
            "error": "FIRECRAWL_API_KEY not configured",
            "provider": "firecrawl_research",
        }

    try:
        client = get_http_client()
        resp = await client.get(
            f"{FIRECRAWL_V2_BASE}/search/research/papers?{query_string}",
            headers={"Authorization": f"Bearer {firecrawl_key}"},
            timeout=20.0,
        )
        if resp.is_success:
            data = resp.json()
            papers = data.get("data", [])
            return {
                "ok": True,
                "provider": "firecrawl_research_index",
                "query": query,
                "count": len(papers),
                "papers": papers[:limit],
            }
        logger.warning("Research papers search failed: %s %s", resp.status_code, resp.text[:200])
    except httpx.HTTPError as exc:
        logger.warning("Research papers request failed: %s", exc)

    return {"ok": False, "error": "Research Index unavailable", "provider": "firecrawl_research"}


async def read_paper_passages(
    db: AsyncSession,
    paper_id: str,
    question: str,
    *,
    limit: int = 4,
) -> dict[str, Any]:
    """
    Read full-text passages from a paper that answer a specific question.
    paper_id: arxiv:1706.03762 | pmid:12345 | pmcid:PMC12345 | doi:10.xxxx/xxxx
    """
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if not firecrawl_key:
        return {
            "ok": False,
            "error": "FIRECRAWL_API_KEY not configured",
            "provider": "firecrawl_research",
        }

    query_string = f"query={quote_plus(question)}&k={min(limit, 10)}"
    try:
        client = get_http_client()
        resp = await client.get(
            f"{FIRECRAWL_V2_BASE}/search/research/papers/{quote_plus(paper_id)}?{query_string}",
            headers={"Authorization": f"Bearer {firecrawl_key}"},
            timeout=20.0,
        )
        if resp.is_success:
            return {
                "ok": True,
                "provider": "firecrawl_research_read",
                "paperId": paper_id,
                "data": resp.json(),
            }
        logger.warning("Read paper passages failed: %s %s", resp.status_code, resp.text[:200])
    except httpx.HTTPError as exc:
        logger.warning("Read paper passages request failed: %s", exc)

    return {"ok": False, "error": "Passage reading unavailable", "provider": "firecrawl_research"}


async def find_related_papers(
    db: AsyncSession,
    paper_id: str,
    intent: str,
    *,
    mode: str = "similar",
    limit: int = 10,
) -> dict[str, Any]:
    """
    Find related papers via citation graph expansion.
    mode: "similar" (co-citation), "citers" (papers citing), "references" (papers cited by)
    """
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if not firecrawl_key:
        return {
            "ok": False,
            "error": "FIRECRAWL_API_KEY not configured",
            "provider": "firecrawl_research",
        }

    query_string = f"intent={quote_plus(intent)}&mode={mode}&k={min(limit, 20)}"
    try:
        client = get_http_client()
        resp = await client.get(
            f"{FIRECRAWL_V2_BASE}/search/research/papers/{quote_plus(paper_id)}/similar?{query_string}",
            headers={"Authorization": f"Bearer {firecrawl_key}"},
            timeout=20.0,
        )
        if resp.is_success:
            return {
                "ok": True,
                "provider": "firecrawl_research_related",
                "paperId": paper_id,
                "data": resp.json(),
            }
        logger.warning("Related papers failed: %s %s", resp.status_code, resp.text[:200])
    except httpx.HTTPError as exc:
        logger.warning("Related papers request failed: %s", exc)

    return {"ok": False, "error": "Related papers unavailable", "provider": "firecrawl_research"}


async def lookup_protein(
    db: AsyncSession,
    protein: str,
    organism: str = "9606",
) -> dict[str, Any]:
    """
    Look up protein data from UniProtKB/Swiss-Prot (location, function, GO terms, evidence, papers).
    protein: UniProt accession (Q6P087), entry name (RUSD3_HUMAN), gene symbol (RPUSD3), or protein name.
    organism: NCBI taxon ID (9606=Human) or scientific name.
    """
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if not firecrawl_key:
        return {
            "ok": False,
            "error": "FIRECRAWL_API_KEY not configured",
            "provider": "firecrawl_research",
        }

    params = {"protein": protein, "organism": organism}
    query_string = "&".join(f"{k}={quote_plus(str(v))}" for k, v in params.items())
    try:
        client = get_http_client()
        resp = await client.get(
            f"{FIRECRAWL_V2_BASE}/search/research/proteins?{query_string}",
            headers={"Authorization": f"Bearer {firecrawl_key}"},
            timeout=15.0,
        )
        if resp.is_success:
            return {"ok": True, "provider": "firecrawl_protein", "data": resp.json()}
        logger.warning("Protein lookup failed: %s %s", resp.status_code, resp.text[:200])
    except httpx.HTTPError as exc:
        logger.warning("Protein lookup request failed: %s", exc)

    return {"ok": False, "error": "Protein lookup unavailable", "provider": "firecrawl_research"}


async def search_developer(
    db: AsyncSession,
    query: str,
    *,
    limit: int = 10,
) -> dict[str, Any]:
    """
    Search Developer Index (GitHub issues, PRs, READMEs, curated docs) via Firecrawl.
    """
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if not firecrawl_key:
        return {
            "ok": False,
            "error": "FIRECRAWL_API_KEY not configured",
            "provider": "firecrawl_developer",
        }

    payload = {
        "query": query.strip()[:500],
        "categories": ["developer"],
        "limit": min(limit, 10),
    }
    try:
        client = get_http_client()
        resp = await client.post(
            f"{FIRECRAWL_V2_BASE}/search",
            headers={
                "Authorization": f"Bearer {firecrawl_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=20.0,
        )
        if resp.is_success:
            data = resp.json()
            results = data.get("data", {}).get("web", [])
            return {
                "ok": True,
                "provider": "firecrawl_developer",
                "query": query,
                "results": results[:limit],
            }
        logger.warning("Developer search failed: %s %s", resp.status_code, resp.text[:200])
    except httpx.HTTPError as exc:
        logger.warning("Developer search request failed: %s", exc)

    return {"ok": False, "error": "Developer Index unavailable", "provider": "firecrawl_developer"}


async def search_gov(
    db: AsyncSession,
    query: str,
    *,
    limit: int = 10,
) -> dict[str, Any]:
    """
    Search Government Index (statutes, regulations, court opinions, codes) via Firecrawl.
    """
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if not firecrawl_key:
        return {
            "ok": False,
            "error": "FIRECRAWL_API_KEY not configured",
            "provider": "firecrawl_gov",
        }

    payload = {
        "query": query.strip()[:500],
        "categories": ["gov"],
        "limit": min(limit, 10),
    }
    try:
        client = get_http_client()
        resp = await client.post(
            f"{FIRECRAWL_V2_BASE}/search",
            headers={
                "Authorization": f"Bearer {firecrawl_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=20.0,
        )
        if resp.is_success:
            data = resp.json()
            results = data.get("data", {}).get("web", [])
            return {
                "ok": True,
                "provider": "firecrawl_gov",
                "query": query,
                "results": results[:limit],
            }
        logger.warning("Gov search failed: %s %s", resp.status_code, resp.text[:200])
    except httpx.HTTPError as exc:
        logger.warning("Gov search request failed: %s", exc)

    return {"ok": False, "error": "Government Index unavailable", "provider": "firecrawl_gov"}


# =============================================================================
# Alexandria — Firecrawl's 113M+ Source Data Provider Library
# =============================================================================


async def find_alexandria_tools(
    db: AsyncSession,
    query: str,
    *,
    providers: list[str] | None = None,
    limit: int = 10,
) -> dict[str, Any]:
    """
    Discover available Alexandria data tools (free discovery).
    Returns tools with provider, capability, description, and pricing info.
    """
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if not firecrawl_key:
        return {"ok": False, "error": "FIRECRAWL_API_KEY not configured", "provider": "alexandria"}

    payload = {
        "query": query.strip()[:500],
        "sources": ["alexandria"],
        "limit": min(limit, 10),
    }
    if providers:
        payload["toolDetail"] = "summary"  # Get more metadata

    try:
        client = get_http_client()
        resp = await client.post(
            f"{FIRECRAWL_V2_BASE}/search",
            headers={
                "Authorization": f"Bearer {firecrawl_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=15.0,
        )
        if resp.is_success:
            data = resp.json()
            tools = data.get("data", {}).get("tools", [])
            return {
                "ok": True,
                "provider": "alexandria_discovery",
                "query": query,
                "tools": tools,
            }
        logger.warning("Alexandria tool discovery failed: %s %s", resp.status_code, resp.text[:200])
    except httpx.HTTPError as exc:
        logger.warning("Alexandria discovery request failed: %s", exc)

    return {"ok": False, "error": "Alexandria discovery unavailable", "provider": "alexandria"}


async def run_alexandria_tool(
    db: AsyncSession,
    provider: str,
    capability: str,
    options: dict[str, Any],
) -> dict[str, Any]:
    """
    Execute an Alexandria data tool (paid per provider pricing).
    Use find_alexandria_tools first to discover available providers/capabilities.
    """
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if not firecrawl_key:
        return {"ok": False, "error": "FIRECRAWL_API_KEY not configured", "provider": "alexandria"}

    payload = {
        "alexandria": {
            "provider": provider,
            "capability": capability,
            "options": options,
        }
    }
    try:
        client = get_http_client()
        resp = await client.post(
            f"{FIRECRAWL_V2_BASE}/scrape",
            headers={
                "Authorization": f"Bearer {firecrawl_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=30.0,
        )
        if resp.is_success:
            data = resp.json()
            alexandria_results = data.get("data", {}).get("alexandria", [])
            return {
                "ok": True,
                "provider": f"alexandria_{provider}",
                "data": alexandria_results,
            }
        logger.warning("Alexandria tool execution failed: %s %s", resp.status_code, resp.text[:200])
        return {
            "ok": False,
            "error": f"HTTP {resp.status_code}",
            "provider": f"alexandria_{provider}",
        }
    except httpx.HTTPError as exc:
        logger.warning("Alexandria tool execution failed: %s", exc)
        return {"ok": False, "error": str(exc), "provider": f"alexandria_{provider}"}


# =============================================================================
# Firecrawl Agent — Autonomous Deep Research
# =============================================================================


async def run_firecrawl_agent(
    db: AsyncSession,
    prompt: str,
    *,
    schema: dict[str, Any] | None = None,
    urls: list[str] | None = None,
    model: str = "spark-2",
    max_credits: int = 100,
    exchange_enabled: bool = False,
    exchange_toolkits: list[str] | None = None,
) -> dict[str, Any]:
    """
    Run Firecrawl Agent for autonomous multi-source deep research.
    - prompt: Natural language description of what to research
    - schema: Optional JSON schema for structured output
    - urls: Optional URLs to focus on
    - model: spark-2 (default, only model)
    - max_credits: Budget cap
    - exchange_enabled: Allow agent to use Alexandria data providers
    - exchange_toolkits: Limit to specific Alexandria providers (max 5)
    """
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if not firecrawl_key:
        return {
            "ok": False,
            "error": "FIRECRAWL_API_KEY not configured",
            "provider": "firecrawl_agent",
        }

    payload: dict[str, Any] = {
        "prompt": prompt.strip()[:10000],
        "model": model,
        "maxCredits": max_credits,
    }
    if schema:
        payload["schema"] = schema
    if urls:
        payload["urls"] = urls[:10]
    if exchange_enabled:
        payload["exchange"] = {"enabled": True}
        if exchange_toolkits:
            payload["exchange"]["toolkits"] = exchange_toolkits[:5]

    try:
        client = get_http_client()
        resp = await client.post(
            f"{FIRECRAWL_V2_BASE}/agent",
            headers={
                "Authorization": f"Bearer {firecrawl_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=120.0,
        )
        if resp.is_success:
            data = resp.json()
            return {"ok": True, "provider": "firecrawl_agent", "data": data}
        logger.warning("Firecrawl Agent failed: %s %s", resp.status_code, resp.text[:500])
        return {
            "ok": False,
            "error": f"HTTP {resp.status_code}: {resp.text[:300]}",
            "provider": "firecrawl_agent",
        }
    except httpx.HTTPError as exc:
        logger.warning("Firecrawl Agent request failed: %s", exc)
        return {"ok": False, "error": str(exc), "provider": "firecrawl_agent"}


async def check_agent_status(
    db: AsyncSession,
    job_id: str,
) -> dict[str, Any]:
    """Poll Firecrawl Agent job status."""
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if not firecrawl_key:
        return {"ok": False, "error": "FIRECRAWL_API_KEY not configured"}

    try:
        client = get_http_client()
        resp = await client.get(
            f"{FIRECRAWL_V2_BASE}/agent/{job_id}",
            headers={"Authorization": f"Bearer {firecrawl_key}"},
            timeout=15.0,
        )
        if resp.is_success:
            return {"ok": True, "provider": "firecrawl_agent_status", "data": resp.json()}
        return {
            "ok": False,
            "error": f"HTTP {resp.status_code}",
            "provider": "firecrawl_agent_status",
        }
    except httpx.HTTPError as exc:
        return {"ok": False, "error": str(exc), "provider": "firecrawl_agent_status"}


# =============================================================================
# Firecrawl v2 — Enhanced Scrape (JSON schema, branding, product, question, highlights)
# =============================================================================


async def scrape_url_structured(
    db: AsyncSession,
    url: str,
    *,
    schema: dict[str, Any] | None = None,
    prompt: str | None = None,
    formats: list[str] | None = None,
    actions: list[dict[str, Any]] | None = None,
    max_age: int = 172800000,  # 2 days default cache
) -> dict[str, Any]:
    """
    Enhanced scrape with Firecrawl v2 formats:
    - markdown, html, json (with schema/prompt), branding, product, question, highlights, screenshot, links
    - actions: for interactive pages (click, write, wait, screenshot)
    - max_age: cache freshness in ms (0 = force fresh)
    """
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if not firecrawl_key:
        return {
            "ok": False,
            "error": "FIRECRAWL_API_KEY not configured",
            "provider": "firecrawl_scrape",
        }

    fmt = formats or ["markdown"]
    # Build formats array with objects for advanced formats
    format_objects: list[Any] = []
    for f in fmt:
        if f == "json":
            if schema:
                format_objects.append({"type": "json", "schema": schema})
            elif prompt:
                format_objects.append({"type": "json", "prompt": prompt})
            else:
                format_objects.append("json")
        elif f == "question" and prompt:
            format_objects.append({"type": "question", "question": prompt})
        elif f == "highlights" and prompt:
            format_objects.append({"type": "highlights", "query": prompt})
        elif f == "video":
            format_objects.append({"type": "video", "maxResolution": "720p"})
        else:
            format_objects.append(f)

    payload = {
        "url": url,
        "formats": format_objects,
        "maxAge": max_age,
    }
    if actions:
        payload["actions"] = actions

    try:
        client = get_http_client()
        resp = await client.post(
            f"{FIRECRAWL_V2_BASE}/scrape",
            headers={
                "Authorization": f"Bearer {firecrawl_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=60.0,
        )
        if resp.is_success:
            data = resp.json()
            return {
                "ok": True,
                "provider": "firecrawl_scrape_v2",
                "url": url,
                "data": data.get("data", {}),
            }
        logger.warning("Enhanced scrape failed: %s %s", resp.status_code, resp.text[:200])
    except httpx.HTTPError as exc:
        logger.warning("Enhanced scrape request failed: %s", exc)

    # Fallback to v1 scrape_website_deep
    return await scrape_website_deep(db, url)


# =============================================================================
# Upgraded web_search to Firecrawl v2
# =============================================================================


async def web_search_v2(
    db: AsyncSession,
    query: str,
    *,
    limit: int = 8,
    sources: list[str] | None = None,
    categories: list[str] | None = None,
    location: str | None = None,
    tbs: str | None = None,
    include_domains: list[str] | None = None,
    exclude_domains: list[str] | None = None,
    scrape_formats: list[str] | None = None,
) -> dict[str, Any]:
    """
    Firecrawl v2 search with all advanced options:
    - sources: ["web", "news", "images", "alexandria"]
    - categories: ["research", "pdf", "developer", "gov"]
    - location: country for localized results
    - tbs: time-based search (qdr:h/d/w/m/y, sbd:1)
    - include_domains / exclude_domains: domain filters
    - scrape_formats: if provided, also scrapes each result (markdown, etc.)
    """
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if firecrawl_key:
        fc_res = await _firecrawl_search_http(
            firecrawl_key,
            query,
            limit=limit,
            sources=sources,
            categories=categories,
            location=location,
            tbs=tbs,
            include_domains=include_domains,
            exclude_domains=exclude_domains,
            scrape_formats=scrape_formats,
        )
        if fc_res is not None:
            return fc_res

    # Fallback to web_search (which tries Tavily, DuckDuckGo)
    return await web_search(db, query, limit=limit)


# Backward compatibility: upgrade the original web_search to use v2
# (The original web_search function is kept for fallback chain)
