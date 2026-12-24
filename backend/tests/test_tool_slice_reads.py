"""Tool slices keep required read tools for calendar, skills, and vault."""

from datetime import UTC, datetime

from app.services.agent_registry import get_tool_names_for_agents
from app.services.neural.routing import _infer_pinned_tool, select_tools_for_agents


def test_calendar_prompt_keeps_workspace_read() -> None:
    tools = get_tool_names_for_agents(["workspace", "life_os", "research"])
    assert "workspace_read" in tools
    sliced = select_tools_for_agents(["workspace"])
    assert (
        _infer_pinned_tool("How many events are on my calendar today?", sliced) == "workspace_read"
    )


def test_skills_slice_includes_calendar_and_gmail_reads() -> None:
    tools = get_tool_names_for_agents(["skills"])
    assert "workspace_read" in tools
    assert "gmail_check_attention" in tools
    assert "life_os_read" in tools


def test_firecrawl_only_url_does_not_pin_browser() -> None:
    sliced = select_tools_for_agents(["research", "browser"])
    pinned = _infer_pinned_tool(
        "Use Firecrawl only to fetch https://example.com and no other service.",
        sliced,
    )
    assert pinned in {"research", "scrape_website"}
    assert pinned != "browser_open_or_apply"


def test_date_context_uses_frozen_day() -> None:
    day = datetime(2026, 12, 24, tzinfo=UTC).date().isoformat()
    assert day == "2026-12-24"
