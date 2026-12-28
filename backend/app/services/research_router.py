"""
File: research_router.py
Description: Unified Multi-Tool Research Router — Deep Module Design.
             Single `research()` entry point that automatically routes to the best
             available tool (Firecrawl, Google Places, Tavily) based on query intent
             and configured API keys. Zero decision burden on the AI.

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import logging
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any, ClassVar

from sqlalchemy.ext.asyncio import AsyncSession

from app.services.research_tools import (
    find_businesses_without_website,
    research_papers,
    run_firecrawl_agent,
    scrape_url_structured,
    search_developer,
    search_gov,
    search_news,
    web_search,
    web_search_v2,
)
from app.services.secrets import resolve_secret

logger = logging.getLogger(__name__)


# =============================================================================
# Data Structures
# =============================================================================


@dataclass(frozen=True, slots=True)
class ResearchContext:
    """Context passed to research tools for richer results."""

    user_id: str | None = None
    session_id: str | None = None
    project_ref: str | None = None
    save_to_obsidian: bool = False


@dataclass(frozen=True, slots=True)
class ResearchResult:
    """Standardized result from any research tool."""

    provider: str
    query: str
    data: dict[str, Any]
    metadata: dict[str, Any] | None = None
    error: str | None = None

    @property
    def ok(self) -> bool:
        return self.error is None

    def to_dict(self) -> dict[str, Any]:
        return {
            "provider": self.provider,
            "query": self.query,
            "data": self.data,
            "metadata": self.metadata,
            "error": self.error,
        }


class ToolError(Exception):
    """Raised when a research tool fails and should try fallback."""


class NoToolAvailableError(Exception):
    """Raised when no configured tool can handle the query."""


# =============================================================================
# Tool Interface (Adapter Pattern)
# =============================================================================


class ResearchTool(ABC):
    """Base interface for all research tools. Deep module = small interface."""

    category: str  # Query category this tool handles best

    @abstractmethod
    def can_handle(self, query: str) -> bool:
        """Quick check if this tool is suitable for the query."""

    @abstractmethod
    async def execute(
        self,
        db: AsyncSession,
        query: str,
        context: ResearchContext,
    ) -> ResearchResult:
        """Execute the research and return standardized result."""


# =============================================================================
# Concrete Tool Implementations
# =============================================================================


_URL_IN_QUERY_RE = re.compile(r"https?://[^\s<>\"']+", re.IGNORECASE)
_LOCAL_PLACE_NOUN_RE = re.compile(
    r"\b(?:cafes?|restaurants?|dentists?|doctors?|gyms?|coworking|spas?|salons?|"
    r"clinics?|hotels?|shops?|stores?|real\s+estate|realtors?|builders?|plumbers?|"
    r"baker(?:y|ies)|businesses?|companies|agencies)\b",
    re.IGNORECASE,
)
_LOCAL_DISCOVERY_RE = re.compile(
    r"\b(?:without\s+(?:a\s+)?website|no\s+website|near\s+me|nearby|local\s+business(?:es)?)\b",
    re.IGNORECASE,
)
_LOCATION_PREP_RE = re.compile(r"\b(?:in|near|at|around)\s+[a-z]{2,}", re.IGNORECASE)


def _is_place_lookup_query(query: str) -> bool:
    """True for named landmark/address lookups such as 'Museum of Modern Art in New York'."""
    return bool(
        re.search(
            r"\b(?:address of|where is|located at|location of)\b.+\b(?:in|near|at)\b",
            query,
            re.I,
        )
        or re.search(
            r"\b(?:museum|landmark|monument|gallery|cathedral|temple|airport)\b.+\b(?:in|near|at)\b",
            query,
            re.I,
        )
    )


def _is_local_business_query(query: str) -> bool:
    """Return True for genuine local business / lead-gen queries (incl. AI agencies in a city)."""
    if _LOCAL_DISCOVERY_RE.search(query):
        return True
    if _LOCAL_PLACE_NOUN_RE.search(query) and (
        _LOCATION_PREP_RE.search(query) or "local" in query.lower()
    ):
        # Reject temporal/macro queries ("companies in 2026", "trends in SaaS") while allowing
        # concrete local service niches ("AI agencies in Bengaluru").
        return not re.search(
            r"\bin\s+(?:20\d{2}|fintech|saas|tech|market|trends?|industry)\b",
            query,
            re.I,
        )
    return bool(
        re.search(
            r"\b(?:agenc(?:y|ies)|cafes?|restaurants?|clinics?|salons?|gyms?|baker(?:y|ies)|"
            r"plumbers?|electricians?|studios?)\b.+\b(?:in|near|at|around)\b",
            query,
            re.I,
        )
    )


class FirecrawlTool(ResearchTool):
    """Firecrawl v2: Deep research, URL scrape, academic papers, developer docs, gov/laws, agent."""

    category = "deep_research"

    def __init__(self, api_key: str):
        self.api_key = api_key
        self.base_url = "https://api.firecrawl.dev/v2"

    def can_handle(self, query: str) -> bool:
        return True

    async def execute(
        self,
        db: AsyncSession,
        query: str,
        context: ResearchContext,
    ) -> ResearchResult:
        del context
        ql = query.lower()
        try:
            url_m = _URL_IN_QUERY_RE.search(query)
            if url_m:
                target_url = url_m.group(0).rstrip(".,);")
                scraped = await scrape_url_structured(db, target_url, formats=["markdown"])
                if scraped.get("ok") and str(scraped.get("provider", "")).startswith("firecrawl"):
                    payload = scraped.get("data") or {}
                    md = str(payload.get("markdown") or "")[:5000]
                    meta = payload.get("metadata") or {}
                    return ResearchResult(
                        provider=str(scraped.get("provider") or "firecrawl_scrape_v2"),
                        query=query,
                        data={
                            "url": target_url,
                            "pages": [
                                {
                                    "url": target_url,
                                    "title": str(meta.get("title") or target_url),
                                    "content": md,
                                }
                            ],
                            "data": payload,
                        },
                        metadata={"tool": "scrape_url_structured", "version": "v2"},
                    )

            if "firecrawl agent" in ql:
                agent_res = await run_firecrawl_agent(db, query)
                if agent_res.get("ok"):
                    return ResearchResult(
                        provider="firecrawl_agent",
                        query=query,
                        data=agent_res.get("data") or {},
                        metadata={"tool": "run_firecrawl_agent", "version": "v2"},
                    )

            # Route specialized Firecrawl v2 indices when keywords match
            classifier = IntentClassifier()
            cats = classifier.matched_categories(query)
            primary_cat = cats[0] if cats else "general_web"

            if primary_cat == "academic_papers":
                papers_res = await research_papers(db, query, limit=8)
                if papers_res.get("ok") and papers_res.get("papers"):
                    return ResearchResult(
                        provider=str(papers_res.get("provider") or "firecrawl_research_index"),
                        query=query,
                        data=papers_res,
                        metadata={"tool": "research_papers", "version": "v2"},
                    )

            if primary_cat == "github_code":
                dev_res = await search_developer(db, query, limit=8)
                if dev_res.get("ok") and dev_res.get("results"):
                    return ResearchResult(
                        provider=str(dev_res.get("provider") or "firecrawl_developer"),
                        query=query,
                        data=dev_res,
                        metadata={"tool": "search_developer", "version": "v2"},
                    )

            if primary_cat == "laws_regulations":
                gov_res = await search_gov(db, query, limit=8)
                if gov_res.get("ok") and gov_res.get("results"):
                    return ResearchResult(
                        provider=str(gov_res.get("provider") or "firecrawl_gov"),
                        query=query,
                        data=gov_res,
                        metadata={"tool": "search_gov", "version": "v2"},
                    )

            res = await web_search_v2(db, query, limit=8, sources=["web"])
            actual_provider = str(res.get("provider") or "")
            if not actual_provider.startswith("firecrawl"):
                raise ToolError(
                    f"Firecrawl v2 did not produce results (fell back to '{actual_provider or 'none'}')"
                )
            return ResearchResult(
                provider=actual_provider,
                query=query,
                data=res,
                metadata={"tool": "web_search_v2", "version": "v2"},
            )
        except ToolError:
            raise
        except Exception as exc:
            raise ToolError(f"Firecrawl search failed: {exc}") from exc


_RESEARCH_FILLER_WORDS = {
    "a",
    "about",
    "an",
    "any",
    "can",
    "could",
    "do",
    "find",
    "for",
    "help",
    "i",
    "in",
    "local",
    "look",
    "me",
    "my",
    "of",
    "on",
    "please",
    "research",
    "search",
    "some",
    "the",
    "to",
    "up",
    "want",
    "would",
    "you",
    "your",
}

_GENERIC_BUSINESS_NOUNS = {
    "business",
    "businesses",
    "company",
    "companies",
    "lead",
    "leads",
    "cafe",
    "cafes",
    "restaurant",
    "restaurants",
    "clinic",
    "clinics",
    "salon",
    "salons",
    "gym",
    "gyms",
    "shop",
    "shops",
    "store",
    "stores",
}


def check_research_clarification(query: str) -> dict[str, Any] | None:
    """Return a clarifying question + selectable answer options if a research query is too vague."""
    cleaned = re.sub(r"[^\w\s]", " ", query.lower()).strip()
    tokens = [t for t in cleaned.split() if t and t not in _RESEARCH_FILLER_WORDS]
    if not tokens:
        return {
            "question": "What topic, company, or question would you like me to research?",
            "options": [
                "Find cafes without websites in Indiranagar, Bengaluru",
                "Latest AI & developer tools news today",
                "Analyze competitor landscape for SaaS",
            ],
        }

    has_location_preposition = bool(re.search(r"\b(?:in|near|at|around)\s+\w+", cleaned))
    non_generic = [t for t in tokens if t not in _GENERIC_BUSINESS_NOUNS]

    if any(t in _GENERIC_BUSINESS_NOUNS for t in tokens) and (
        not non_generic or not has_location_preposition
    ):
        if not non_generic:
            return {
                "question": (
                    "What type of businesses would you like me to research, "
                    "and in which city or area?"
                ),
                "options": [
                    "Cafes without websites in Indiranagar, Bengaluru",
                    "Dental clinics without websites in Bengaluru",
                    "Gyms without websites in Mumbai",
                    "Salons without websites in Pune",
                ],
            }
        niche = " ".join(non_generic)
        return {
            "question": f"Got it — which city or area should I search for {niche}?",
            "options": [
                f"{niche} in Indiranagar, Bengaluru",
                f"{niche} in Koramangala, Bengaluru",
                f"{niche} in Mumbai",
                f"{niche} in Pune",
            ],
        }
    return None


class GooglePlacesTool(ResearchTool):
    """Google Places API: Local business search, leads without websites."""

    category = "local_business"

    def __init__(self, api_key: str):
        self.api_key = api_key

    def can_handle(self, query: str) -> bool:
        return _is_local_business_query(query) or _is_place_lookup_query(query)

    async def execute(
        self,
        db: AsyncSession,
        query: str,
        context: ResearchContext,
    ) -> ResearchResult:
        del context
        if _is_place_lookup_query(query) and not _is_local_business_query(query):
            return await self._lookup_place(db, query)
        niche, location = self._parse_query(query)
        try:
            res = await find_businesses_without_website(
                db, niche=niche, location=location, limit=15
            )
            source = str(res.get("source") or "google_places")
            if source != "google_places":
                raise ToolError(f"Google Places returned no direct results (fallback: {source})")
            return ResearchResult(
                provider="google_places",
                query=query,
                data=res,
                metadata={"tool": "find_businesses", "niche": niche, "location": location},
            )
        except ToolError:
            raise
        except Exception as exc:
            raise ToolError(f"Google Places search failed: {exc}") from exc

    def _parse_query(self, query: str) -> tuple[str, str]:
        """Extract niche and location from natural language query."""
        q = re.sub(
            r"\b(?:without\s+(?:a\s+)?website|no\s+website|find(?:\s+me)?)\b",
            " ",
            query.lower(),
        )
        q = re.sub(r"\s+", " ", q).strip()
        patterns = [
            r"(.+?)\s+(?:in|near|at|around)\s+(.+)",
            r"best\s+(.+?)\s+(?:in|near)\s+(.+)",
        ]
        for pat in patterns:
            m = re.search(pat, q)
            if m:
                return m.group(1).strip() or "local business", m.group(2).strip()
        words = q.split()
        if len(words) >= 3:
            return " ".join(words[:-1]), words[-1]
        return q or query, ""

    async def _lookup_place(self, db: AsyncSession, query: str) -> ResearchResult:
        places_key = await resolve_secret(db, "google_places")
        if not places_key:
            raise ToolError("Google Places key is not configured")
        from app.core.utils import get_http_client

        client = get_http_client()
        resp = await client.post(
            "https://places.googleapis.com/v1/places:searchText",
            headers={
                "X-Goog-Api-Key": places_key,
                "X-Goog-FieldMask": (
                    "places.id,places.displayName,places.formattedAddress,places.googleMapsUri"
                ),
            },
            json={"textQuery": query, "pageSize": 5},
            timeout=25.0,
        )
        if not resp.is_success:
            raise ToolError(f"Google Places lookup failed: HTTP {resp.status_code}")
        places = []
        for place in resp.json().get("places", []):
            places.append(
                {
                    "name": (place.get("displayName") or {}).get("text") or "Unknown",
                    "address": place.get("formattedAddress") or "",
                    "mapsUrl": place.get("googleMapsUri") or "",
                }
            )
        if not places:
            raise ToolError("Google Places returned no matches")
        return ResearchResult(
            provider="google_places",
            query=query,
            data={"places": places},
            metadata={"tool": "place_lookup"},
        )


class TavilyTool(ResearchTool):
    """Tavily: Fast news search and general web fallback."""

    category = "news"

    def __init__(self, api_key: str):
        self.api_key = api_key
        self.base_url = "https://api.tavily.com"

    def can_handle(self, query: str) -> bool:
        return bool(query.strip()) and not bool(_URL_IN_QUERY_RE.search(query))

    async def execute(
        self,
        db: AsyncSession,
        query: str,
        context: ResearchContext,
    ) -> ResearchResult:
        try:
            is_news = "news_breaking" in IntentClassifier().matched_categories(query)
            res = await (
                search_news(db, query, limit=8) if is_news else web_search(db, query, limit=8)
            )
            if not res.get("results"):
                raise ToolError("No search results")
            return ResearchResult(
                provider=str(res.get("provider") or "tavily"),
                query=query,
                data=res,
                metadata={"tool": "search_news" if is_news else "web_search"},
            )
        except Exception as exc:
            raise ToolError(f"Tavily search failed: {exc}") from exc


# =============================================================================
# Intent Classifier (Routes to Right Tool)
# =============================================================================


class IntentClassifier:
    """
    Classifies query intent and returns ordered tool preferences.
    Pure logic, no external dependencies = fully testable.
    """

    # Query patterns → preferred tool categories (in order)
    ROUTES: ClassVar[dict[str, list[str]]] = {
        "local_business": ["places", "firecrawl"],
        "news_breaking": ["tavily", "firecrawl"],
        "deep_research": ["firecrawl"],
        "academic_papers": ["firecrawl"],
        "github_code": ["firecrawl"],
        "laws_regulations": ["firecrawl"],
        "general_web": ["tavily", "firecrawl"],
    }

    # Keywords for each category
    CATEGORY_KEYWORDS: ClassVar[dict[str, list[str]]] = {
        "local_business": [
            "near me",
            "without website",
            "without a website",
            "no website",
            "local business",
            "local businesses",
            "nearby",
            "indiranagar",
            "koramangala",
        ],
        "news_breaking": [
            "news",
            "headline",
            "headlines",
            "breaking",
            "trending",
            "latest",
            "what happened",
            "happening",
            "current events",
            "updates",
            "today",
            "this week",
            "just in",
        ],
        "academic_papers": [
            "paper",
            "papers",
            "research paper",
            "arxiv",
            "pubmed",
            "doi",
            "citation",
            "literature review",
            "academic",
        ],
        "github_code": [
            "github",
            "repository",
            "repo",
            "pull request",
            "issue",
            "readme",
            "documentation",
            "how to use",
            "example code",
        ],
        "laws_regulations": [
            "law",
            "regulation",
            "compliance",
            "gdpr",
            "statute",
            "court",
            "legal",
            "policy",
            "mandate",
        ],
    }

    def matched_categories(self, query: str) -> list[str]:
        """Return matched intent categories ordered by match score descending."""
        ql = query.lower()
        scores: dict[str, int] = {}

        if _is_local_business_query(query) or _is_place_lookup_query(query):
            scores["local_business"] = 2

        for category, keywords in self.CATEGORY_KEYWORDS.items():
            score = sum(1 for kw in keywords if kw in ql)
            if score > 0:
                scores[category] = scores.get(category, 0) + score

        return sorted(scores.keys(), key=lambda c: scores[c], reverse=True)

    def classify(self, query: str) -> list[str]:
        """Returns ordered tool category preferences for this query."""
        sorted_cats = self.matched_categories(query)
        if not sorted_cats:
            return self.ROUTES["general_web"]

        prefs: list[str] = []
        for cat in sorted_cats:
            prefs.extend(self.ROUTES.get(cat, []))
        seen: set[str] = set()
        return [p for p in prefs if not (p in seen or seen.add(p))]


# =============================================================================
# Tool Registry (Availability-Aware)
# =============================================================================


@dataclass(frozen=True, slots=True)
class ToolConfig:
    """Configuration for available research tools."""

    firecrawl_key: str | None = None
    google_places_key: str | None = None
    tavily_key: str | None = None

    @property
    def capabilities(self) -> list[str]:
        caps = []
        if self.firecrawl_key:
            caps += ["deep_research", "academic_papers", "github_code", "laws", "alexandria"]
        if self.google_places_key:
            caps += ["local_business"]
        if self.tavily_key:
            caps += ["news", "fast_web"]
        return caps


class ToolRegistry:
    """Loads only configured tools. Hidden complexity, simple interface."""

    def __init__(self, config: ToolConfig):
        self._tools: dict[str, ResearchTool] = {}
        self._load_tools(config)

    def _load_tools(self, config: ToolConfig) -> None:
        if config.firecrawl_key:
            self._tools["firecrawl"] = FirecrawlTool(config.firecrawl_key)
        if config.google_places_key:
            self._tools["places"] = GooglePlacesTool(config.google_places_key)
        if config.tavily_key:
            self._tools["tavily"] = TavilyTool(config.tavily_key)

    def get_tool(self, name: str) -> ResearchTool | None:
        return self._tools.get(name)

    def available_categories(self) -> list[str]:
        """What query types CAN we handle right now?"""
        return [t.category for t in self._tools.values()]

    def has_tool(self, name: str) -> bool:
        return name in self._tools


# =============================================================================
# Research Router (Main Entry Point — Deep Module)
# =============================================================================

RESEARCH_TOOL_DESCRIPTION = """
research(query: string, context?: object) -> ResearchResult

One tool for ALL research. I automatically route to the best available source:

📍 Local businesses, places, ratings → Google Places (if configured)
📰 Breaking news, recent events → Tavily (if configured)  
🔬 Deep research, papers, code, laws → Firecrawl v2 (if configured)
🌐 General web fallback → Firecrawl/Tavily

Just describe what you need. I'll pick the right source.
""".strip()


class ResearchRouter:
    """
    Single entry point for all research. Deep module = small interface,
    large implementation hidden behind it.
    """

    def __init__(
        self,
        registry: ToolRegistry | None = None,
        classifier: IntentClassifier | None = None,
    ):
        self.registry = registry
        self.classifier = classifier or IntentClassifier()

    @classmethod
    async def from_db(cls, db: AsyncSession) -> ResearchRouter:
        """Factory: builds router from DB-resolved secrets."""
        config = ToolConfig(
            firecrawl_key=await resolve_secret(db, "firecrawl"),
            google_places_key=await resolve_secret(db, "google_places"),
            tavily_key=await resolve_secret(db, "tavily"),
        )
        return cls(registry=ToolRegistry(config))

    async def research(
        self,
        db: AsyncSession,
        query: str,
        context: ResearchContext | None = None,
    ) -> ResearchResult:
        """
        Main entry point. AI calls this. Router picks the right tool(s).
        """
        ctx = context or ResearchContext()
        clean_query = query.strip()[:1000]

        if not clean_query:
            return ResearchResult(
                provider="none",
                query=clean_query,
                data={},
                error="Empty query",
            )

        if self.registry is None:
            # Lazy init from DB
            config = ToolConfig(
                firecrawl_key=await resolve_secret(db, "firecrawl"),
                google_places_key=await resolve_secret(db, "google_places"),
                tavily_key=await resolve_secret(db, "tavily"),
            )
            self.registry = ToolRegistry(config)

        if not self.registry._tools:
            return ResearchResult(
                provider="none",
                query=clean_query,
                data={},
                error="No research API keys configured. Add FIRECRAWL_API_KEY, GOOGLE_PLACES_API_KEY, or TAVILY_API_KEY in Settings.",
            )

        # Classify intent → get ordered tool preferences
        preferred = self.classifier.classify(clean_query)
        if re.search(r"\bfirecrawl\b", clean_query, re.I):
            preferred = ["firecrawl", *[name for name in preferred if name != "firecrawl"]]

        # Try each preferred tool until one succeeds
        last_error: Exception | None = None
        for tool_name in preferred:
            tool = self.registry.get_tool(tool_name)
            if tool and tool.can_handle(clean_query):
                try:
                    logger.info(
                        "ResearchRouter: using %s for query: %s", tool_name, clean_query[:80]
                    )
                    return await tool.execute(db, clean_query, ctx)
                except ToolError as exc:
                    logger.warning("ResearchRouter: %s failed: %s", tool_name, exc)
                    last_error = exc
                    continue

        # Fallback: try any available tool
        for tool_name, tool in self.registry._tools.items():
            if tool_name not in preferred:
                try:
                    return await tool.execute(db, clean_query, ctx)
                except ToolError as exc:
                    last_error = exc
                    continue

        # Final zero-key web fallback so chat never crashes when configured providers fail
        try:
            fallback_res = await web_search(db, clean_query, limit=8)
            return ResearchResult(
                provider=str(fallback_res.get("provider") or "duckduckgo_fallback"),
                query=clean_query,
                data=fallback_res,
                metadata={"fallback": True, "reason": str(last_error) if last_error else None},
            )
        except Exception as exc:
            raise NoToolAvailableError(
                f"No configured tool could handle: {clean_query}. Last error: {last_error or exc}"
            ) from exc


# =============================================================================
# Convenience Function for Orchestrator Integration
# =============================================================================


async def unified_research(
    db: AsyncSession,
    query: str,
    context: ResearchContext | None = None,
) -> dict[str, Any]:
    """
    Convenience function matching orchestrator tool signature.
    Returns dict for direct use in _execute_tool_call.
    """
    router = await ResearchRouter.from_db(db)
    result = await router.research(db, query, context)
    return result.to_dict()
