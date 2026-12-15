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
    search_news,
    web_search,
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


class FirecrawlTool(ResearchTool):
    """Firecrawl v2: Deep research, academic papers, code search, laws, agent."""

    category = "deep_research"

    def __init__(self, api_key: str):
        self.api_key = api_key
        self.base_url = "https://api.firecrawl.dev/v2"

    def can_handle(self, query: str) -> bool:
        # Firecrawl handles almost everything as fallback
        return True

    async def execute(
        self,
        db: AsyncSession,
        query: str,
        context: ResearchContext,
    ) -> ResearchResult:
        # Delegate to existing web_search (upgraded to v2 below)
        try:
            res = await web_search(db, query, limit=8)
            return ResearchResult(
                provider="firecrawl_v2",
                query=query,
                data=res,
                metadata={"tool": "web_search", "version": "v2"},
            )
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
        # Detect local business intent
        local_keywords = [
            "near me",
            "in ",
            " cafes",
            " restaurants",
            "dentists",
            "doctors",
            "gym",
            "coworking",
            "spa",
            "salon",
            "clinic",
            "hotel",
            "shop",
            "store",
            "business",
            "local",
            "nearby",
            "area",
            "city",
            "indiranagar",
            "koramangala",
            "bengaluru",
            "bangalore",
            "mumbai",
            "delhi",
            "pune",
        ]
        ql = query.lower()
        return any(kw in ql for kw in local_keywords)

    async def execute(
        self,
        db: AsyncSession,
        query: str,
        context: ResearchContext,
    ) -> ResearchResult:
        # Extract niche and location from query
        niche, location = self._parse_query(query)
        try:
            res = await find_businesses_without_website(
                db, niche=niche, location=location, limit=15
            )
            return ResearchResult(
                provider="google_places",
                query=query,
                data=res,
                metadata={"tool": "find_businesses", "niche": niche, "location": location},
            )
        except Exception as exc:
            raise ToolError(f"Google Places search failed: {exc}") from exc

    def _parse_query(self, query: str) -> tuple[str, str]:
        """Extract niche and location from natural language query."""
        # Simple heuristic: "X in Y" or "X near Y"
        q = query.lower()
        # Common patterns
        patterns = [
            r"(.+?)\s+(?:in|near|at)\s+(.+)",
            r"find\s+(.+?)\s+(?:in|near)\s+(.+)",
            r"best\s+(.+?)\s+(?:in|near)\s+(.+)",
        ]
        for pat in patterns:
            m = re.search(pat, q)
            if m:
                return m.group(1).strip(), m.group(2).strip()
        # Fallback: assume first part is niche, last part is location
        words = q.split()
        if len(words) >= 3:
            return " ".join(words[:-1]), words[-1]
        return query, "India"


class TavilyTool(ResearchTool):
    """Tavily: Fast news search and general web fallback."""

    category = "news"

    def __init__(self, api_key: str):
        self.api_key = api_key
        self.base_url = "https://api.tavily.com"

    def can_handle(self, query: str) -> bool:
        # Detect news intent
        news_keywords = [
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
        ]
        ql = query.lower()
        return any(kw in ql for kw in news_keywords)

    async def execute(
        self,
        db: AsyncSession,
        query: str,
        context: ResearchContext,
    ) -> ResearchResult:
        try:
            res = await search_news(db, query, limit=8)
            return ResearchResult(
                provider="tavily",
                query=query,
                data=res,
                metadata={"tool": "search_news"},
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
        "general_web": ["firecrawl", "tavily"],
    }

    # Keywords for each category
    CATEGORY_KEYWORDS: ClassVar[dict[str, list[str]]] = {
        "local_business": [
            "near me",
            " in ",
            " cafes",
            " restaurants",
            "dentists",
            "doctors",
            "gym",
            "coworking",
            "spa",
            "salon",
            "clinic",
            "hotel",
            "shop",
            "store",
            "business",
            "local",
            "nearby",
            "area",
            "city",
            "indiranagar",
            "koramangala",
            "bengaluru",
            "bangalore",
            "mumbai",
            "delhi",
            "pune",
            "chennai",
            "hyderabad",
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

    def classify(self, query: str) -> list[str]:
        """Returns ordered tool category preferences for this query."""
        ql = query.lower()
        scores: dict[str, int] = {}

        for category, keywords in self.CATEGORY_KEYWORDS.items():
            score = sum(1 for kw in keywords if kw in ql)
            if score > 0:
                scores[category] = score

        if not scores:
            return self.ROUTES["general_web"]

        # Sort by score descending
        sorted_cats = sorted(scores.keys(), key=lambda c: scores[c], reverse=True)
        # Flatten to tool preferences
        prefs: list[str] = []
        for cat in sorted_cats:
            prefs.extend(self.ROUTES.get(cat, []))
        # Deduplicate preserving order
        seen = set()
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
        clean_query = query.strip()[:500]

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
                except ToolError:
                    continue

        raise NoToolAvailableError(
            f"No configured tool could handle: {clean_query}. Last error: {last_error}"
        )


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
