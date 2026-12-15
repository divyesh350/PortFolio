"""
File: research_tools.py
Description: Deep Web Research, Website Teardown, Brainstorming & Local Business Lead-Gen
             (e.g. finding businesses without websites) with automatic Obsidian saving
             and WorkspaceProject linking.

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
from typing import Any
from urllib.parse import quote_plus, urljoin, urlparse
from xml.etree import ElementTree as ET

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.secrets import resolve_secret

logger = logging.getLogger(__name__)

_TAG_RE = re.compile(r"<(script|style|noscript)[^>]*>.*?</\1>", re.DOTALL | re.IGNORECASE)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.DOTALL | re.IGNORECASE)
_HREF_RE = re.compile(r'href=["\']([^"\']+)["\']', re.IGNORECASE)


def _strip_html(raw_html: str, max_chars: int = 4500) -> tuple[str, str]:
    title_m = _TITLE_RE.search(raw_html)
    title = html.unescape(re.sub(r"\s+", " ", title_m.group(1))).strip() if title_m else ""
    cleaned = _TAG_RE.sub(" ", raw_html)
    cleaned = _HTML_TAG_RE.sub(" ", cleaned)
    cleaned = html.unescape(re.sub(r"\s+", " ", cleaned)).strip()
    return title, cleaned[:max_chars]


async def web_search(
    db: AsyncSession,
    query: str,
    *,
    limit: int = 6,
) -> dict[str, Any]:
    """Search the web via Firecrawl, Tavily, or DuckDuckGo HTML fallback."""
    clean_q = query.strip()[:240]
    firecrawl_key = await resolve_secret(db, "firecrawl")
    if firecrawl_key:
        try:
            async with httpx.AsyncClient(timeout=20.0) as client:
                resp = await client.post(
                    "https://api.firecrawl.dev/v1/search",
                    headers={"Authorization": f"Bearer {firecrawl_key}"},
                    json={"query": clean_q, "limit": limit},
                )
                if resp.is_success:
                    items = [
                        {
                            "title": str(it.get("title") or "Result"),
                            "url": str(it.get("url") or ""),
                            "snippet": str(it.get("description") or "")[:320],
                        }
                        for it in resp.json().get("data", [])[:limit]
                    ]
                    return {"provider": "firecrawl", "query": clean_q, "results": items}
        except httpx.HTTPError as exc:
            logger.warning("Firecrawl search error: %s", exc)

    tavily_key = await resolve_secret(db, "tavily")
    if tavily_key:
        try:
            async with httpx.AsyncClient(timeout=20.0) as client:
                resp = await client.post(
                    "https://api.tavily.com/search",
                    json={"api_key": tavily_key, "query": clean_q, "max_results": limit},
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
                    return {"provider": "tavily", "query": clean_q, "results": items}
        except httpx.HTTPError as exc:
            logger.warning("Tavily search error: %s", exc)

    # Lightweight DuckDuckGo HTML fallback (zero API key needed)
    results: list[dict[str, str]] = []
    try:
        async with httpx.AsyncClient(
            timeout=15.0,
            follow_redirects=True,
            headers={"User-Agent": "Mozilla/5.0 (compatible; JARVIS-Research/1.0)"},
        ) as client:
            resp = await client.post(
                "https://html.duckduckgo.com/html/",
                data={"q": clean_q},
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

    if not results:
        news_res = await search_news(db, clean_q, limit=limit)
        if news_res.get("results"):
            return news_res

    return {"provider": "duckduckgo_fallback", "query": clean_q, "results": results}


async def search_news(
    db: AsyncSession,
    query: str,
    *,
    limit: int = 8,
) -> dict[str, Any]:
    """Search latest news via Tavily News, Firecrawl, or zero-key Google News RSS."""
    clean_q = query.strip()[:240] or "technology AI India world news"
    tavily_key = await resolve_secret(db, "tavily")
    if tavily_key:
        try:
            async with httpx.AsyncClient(timeout=20.0) as client:
                resp = await client.post(
                    "https://api.tavily.com/search",
                    json={
                        "api_key": tavily_key,
                        "query": clean_q,
                        "topic": "news",
                        "max_results": limit,
                    },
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
        try:
            async with httpx.AsyncClient(timeout=20.0) as client:
                resp = await client.post(
                    "https://api.firecrawl.dev/v1/search",
                    headers={"Authorization": f"Bearer {firecrawl_key}"},
                    json={"query": f"{clean_q} news", "limit": limit},
                )
                if resp.is_success:
                    items = [
                        {
                            "title": str(it.get("title") or "News"),
                            "url": str(it.get("url") or ""),
                            "snippet": str(it.get("description") or "")[:320],
                            "publishedAt": "",
                            "source": urlparse(str(it.get("url") or "")).netloc,
                        }
                        for it in resp.json().get("data", [])[:limit]
                    ]
                    if items:
                        return {"provider": "firecrawl_news", "query": clean_q, "results": items}
        except httpx.HTTPError as exc:
            logger.warning("Firecrawl news search error: %s", exc)

    # Zero-key Google News RSS fallback
    items: list[dict[str, str]] = []
    rss_url = (
        f"https://news.google.com/rss/search?q={quote_plus(clean_q)}&hl=en-IN&gl=IN&ceid=IN:en"
    )
    try:
        async with httpx.AsyncClient(
            timeout=15.0,
            follow_redirects=True,
            headers={"User-Agent": "Mozilla/5.0 (compatible; JARVIS-Research/1.0)"},
        ) as client:
            resp = await client.get(rss_url)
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
            async with httpx.AsyncClient(timeout=25.0) as client:
                resp = await client.post(
                    "https://api.firecrawl.dev/v1/scrape",
                    headers={"Authorization": f"Bearer {firecrawl_key}"},
                    json={"url": normalized, "formats": ["markdown"]},
                )
                if resp.is_success:
                    d = resp.json().get("data") or {}
                    md = str(d.get("markdown") or "")[:5000]
                    meta = d.get("metadata") or {}
                    pages.append(
                        {
                            "url": normalized,
                            "title": str(meta.get("title") or parsed.netloc),
                            "content": md,
                        }
                    )
        except httpx.HTTPError as exc:
            logger.warning("Firecrawl scrape failed: %s", exc)

    if not pages:
        try:
            async with httpx.AsyncClient(
                timeout=15.0,
                follow_redirects=True,
                headers={"User-Agent": "Mozilla/5.0 (compatible; JARVIS-Analyzer/1.0)"},
            ) as client:
                r = await client.get(normalized)
                if r.is_success and "text/html" in r.headers.get("content-type", ""):
                    title, text = _strip_html(r.text, max_chars=4000)
                    pages.append(
                        {"url": str(r.url), "title": title or parsed.netloc, "content": text}
                    )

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
                                sr = await client.get(sub_url)
                                if sr.is_success and "text/html" in sr.headers.get(
                                    "content-type", ""
                                ):
                                    stitle, stext = _strip_html(sr.text, max_chars=2200)
                                    pages.append(
                                        {"url": sub_url, "title": stitle, "content": stext}
                                    )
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

    if places_key:
        try:
            async with httpx.AsyncClient(timeout=20.0) as client:
                resp = await client.post(
                    "https://places.googleapis.com/v1/places:searchText",
                    headers={
                        "X-Goog-Api-Key": places_key,
                        "X-Goog-FieldMask": (
                            "places.id,places.displayName,places.formattedAddress,"
                            "places.nationalPhoneNumber,places.websiteUri,places.rating,"
                            "places.userRatingCount,places.googleMapsUri,places.primaryTypeDisplayName"
                        ),
                    },
                    json={"textQuery": query, "maxResultCount": min(20, max(5, limit))},
                )
                if resp.is_success:
                    for place in resp.json().get("places", []):
                        item = {
                            "name": (place.get("displayName") or {}).get("text") or "Unknown",
                            "category": (place.get("primaryTypeDisplayName") or {}).get("text")
                            or niche,
                            "address": place.get("formattedAddress") or "",
                            "phone": place.get("nationalPhoneNumber") or "",
                            "rating": place.get("rating"),
                            "reviews": place.get("userRatingCount"),
                            "mapsUrl": place.get("googleMapsUri") or "",
                            "websiteUri": place.get("websiteUri") or None,
                        }
                        if not item["websiteUri"]:
                            leads_without_site.append(item)
                        else:
                            leads_with_site.append(item)
                    return {
                        "source": "google_places",
                        "query": query,
                        "withoutWebsiteCount": len(leads_without_site),
                        "withWebsiteCount": len(leads_with_site),
                        "leadsWithoutWebsite": leads_without_site[:limit],
                        "sampleWithWebsite": leads_with_site[:3],
                    }
        except httpx.HTTPError as exc:
            logger.warning("Google Places search failed: %s", exc)

    # Fallback: web directory search when GOOGLE_PLACES_API_KEY is not configured
    search_res = await web_search(
        db,
        f'"{niche}" "{location}" contact phone address -site:facebook.com',
        limit=min(10, limit),
    )
    return {
        "source": search_res["provider"],
        "query": query,
        "googlePlacesConfigured": False,
        "note": (
            "Add GOOGLE_PLACES_API_KEY in Settings -> API Keys Vault for direct verified "
            "Google Maps businesses with missing-website filtering."
        ),
        "webLeads": search_res["results"],
    }
