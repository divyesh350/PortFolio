"""Skill/news search honors an explicit Firecrawl instruction."""

from app.services.research_tools import _prefers_firecrawl, search_news, web_search
from app.services.skill_run_guards import skill_prefers_firecrawl


def test_skill_text_detects_firecrawl() -> None:
    assert skill_prefers_firecrawl("Use Firecrawl only for this scrape")
    assert _prefers_firecrawl("latest AI news", "firecrawl")
    assert not _prefers_firecrawl("latest AI news", None)


async def test_search_news_uses_firecrawl_before_tavily(monkeypatch) -> None:
    calls: list[str] = []

    async def fake_secret(db, name):
        return "key-" + name

    async def fake_firecrawl(key, query, limit=8, sources=None):
        calls.append("firecrawl")
        return {
            "provider": "firecrawl_v2",
            "query": query,
            "results": [
                {
                    "title": "FC",
                    "url": "https://example.com/fc",
                    "snippet": "firecrawl hit",
                    "publishedAt": "2026-12-24T00:00:00Z",
                }
            ],
        }

    async def boom(*args, **kwargs):
        calls.append("tavily")
        raise AssertionError("Tavily should not run before Firecrawl")

    monkeypatch.setattr("app.services.research_tools.resolve_secret", fake_secret)
    monkeypatch.setattr("app.services.research_tools._firecrawl_search_http", fake_firecrawl)
    monkeypatch.setattr("app.services.research_tools.get_http_client", boom)

    news = await search_news(None, "AI news", provider="firecrawl")  # type: ignore[arg-type]
    web = await web_search(None, "docs", provider="firecrawl")  # type: ignore[arg-type]
    assert news["provider"] == "firecrawl_news"
    assert news["results"][0]["url"] == "https://example.com/fc"
    assert web["provider"] == "firecrawl_v2"
    assert calls == ["firecrawl", "firecrawl"]
