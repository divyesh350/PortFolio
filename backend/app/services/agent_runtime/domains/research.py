"""
File: research.py
Description: Domain capability adapter for web search, extraction, and local businesses (AF-17).

Responsibilities:
    - Route search/extract/local-business calls via `select_providers()` instead of
      keyword-first ordering.
    - Preserve semantic provenance: missing `website` field stays `"not_listed"`, never
      inferred as `"no_site_found"` without independent cross-checks.
    - Wrap existing `research_tools.py` / `research_router.py` without duplicating API clients.

Dependencies:
    - app.services.agent_runtime.{broker,catalog.provider_selector,contracts,evidence}

Used by:
    - agent_runtime/{specialist,react_subgraph}.py
    - tests/agent_v2/test_phase2_catalog.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from app.services.agent_runtime.broker import BrokerContext
from app.services.agent_runtime.catalog.provider_selector import (
    ProviderCandidate,
    ProviderCircuitBreaker,
    select_providers,
)
from app.services.agent_runtime.contracts import EvidenceRef, ToolErrorCode, ToolResult
from app.services.agent_runtime.evidence import compute_evidence_hash

RESEARCH_PROVIDERS: tuple[ProviderCandidate, ...] = (
    ProviderCandidate(
        provider_id="google_places",
        capability="local_business.search",
        supported_fields=frozenset(
            {"name", "address", "rating", "review_count", "website", "phone"}
        ),
        cost_tier="metered",
        avg_latency_ms=450.0,
        reliability_score=0.95,
        preserves_exact_schema=True,
    ),
    ProviderCandidate(
        provider_id="permitted_public_web_fallback",
        capability="local_business.search",
        supported_fields=frozenset({"name", "url", "snippet"}),
        cost_tier="free",
        avg_latency_ms=900.0,
        reliability_score=0.72,
        preserves_exact_schema=False,
    ),
    ProviderCandidate(
        provider_id="tavily",
        capability="web.search",
        supported_fields=frozenset({"title", "url", "snippet", "published_at"}),
        cost_tier="metered",
        avg_latency_ms=550.0,
        reliability_score=0.92,
    ),
    ProviderCandidate(
        provider_id="firecrawl_search",
        capability="web.search",
        supported_fields=frozenset({"title", "url", "snippet"}),
        cost_tier="metered",
        avg_latency_ms=700.0,
        reliability_score=0.88,
    ),
    ProviderCandidate(
        provider_id="free_web_fallback",
        capability="web.search",
        supported_fields=frozenset({"title", "url", "snippet"}),
        cost_tier="free",
        avg_latency_ms=1_100.0,
        reliability_score=0.70,
    ),
    ProviderCandidate(
        provider_id="firecrawl",
        capability="web.extract",
        supported_fields=frozenset({"markdown", "url", "metadata"}),
        cost_tier="metered",
        avg_latency_ms=1_200.0,
        reliability_score=0.90,
    ),
)


def normalize_local_business_item(raw: dict[str, Any], *, provider: str) -> dict[str, Any]:
    """Normalize local business listing while keeping absent websites strictly `not_listed`."""
    raw_site = raw.get("website") or raw.get("websiteUri")
    website = str(raw_site).strip() if isinstance(raw_site, str) and raw_site.strip() else None
    return {
        "name": str(raw.get("name") or raw.get("displayName") or "").strip(),
        "address": str(raw.get("address") or raw.get("formattedAddress") or "").strip() or None,
        "rating": raw.get("rating") if provider == "google_places" else None,
        "website": website,
        "website_status": "confirmed_site" if website else "not_listed",
        "provider": provider,
    }


def _rows_to_evidence(rows: list[dict[str, Any]], *, provider: str) -> list[EvidenceRef]:
    now_iso = datetime.now(UTC).isoformat()
    refs: list[EvidenceRef] = []
    for row in rows:
        url = str(row.get("url") or "").strip()
        if url.startswith("//"):
            url = "https:" + url
        snippet = str(row.get("snippet") or row.get("description") or "").strip()[:500]
        if not url.startswith(("https://", "http://")) or not snippet:
            continue
        refs.append(
            EvidenceRef(
                evidence_id=compute_evidence_hash(url, snippet, now_iso),
                source_kind="web",
                source_title=str(row.get("title") or url)[:200],
                source_url=url,
                observed_at=str(row.get("observed_at") or now_iso),
                excerpt=snippet,
                provider=provider,
            )
        )
    return refs


async def execute_web_search_tool(
    ctx: BrokerContext,
    args: Any,
    *,
    search_fn: Any | None = None,
    configured_providers: frozenset[str] | None = None,
    breaker: ProviderCircuitBreaker | None = None,
) -> ToolResult:
    """Execute capability-selected web search reusing `research_tools.web_search`."""
    cands = [
        ProviderCandidate(
            **{
                **p.__dict__,
                "configured": (
                    configured_providers is None or p.provider_id in configured_providers
                ),
            }
        )
        for p in RESEARCH_PROVIDERS
        if p.capability == "web.search"
    ]
    selection = select_providers(
        cands,
        capability="web.search",
        free_only=ctx.free_only,
        breaker=breaker,
    )
    if selection.primary is None:
        return ToolResult(
            call_id=ctx.operation_key or "web_search",
            tool="web_search",
            status="error",
            error_code=ToolErrorCode.PROVIDER_UNAVAILABLE,
            user_message="No eligible search provider is currently available.",
        )

    if search_fn is None:
        from app.services.research_tools import web_search

        search_fn = web_search

    response = await search_fn(
        ctx.db,
        args.query,
        free_only=ctx.free_only or selection.primary.cost_tier == "free",
    )
    prov = str(response.get("provider") or selection.primary.provider_id)
    rows = list(response.get("results") or [])[: int(getattr(args, "limit", 6))]
    evidence = _rows_to_evidence(rows, provider=prov)
    return ToolResult(
        call_id=ctx.operation_key or "web_search",
        tool="web_search",
        status="ok" if evidence else "empty",
        data={"results": rows, "provider": prov},
        evidence=evidence,
        provider=prov,
    )
