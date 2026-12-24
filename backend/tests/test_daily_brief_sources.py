"""Daily Brief cannot claim an empty calendar when Calendar returned events."""

from datetime import UTC, datetime

from app.services.skill_run_guards import (
    apply_news_window_to_tool_results,
    missing_skill_reads,
    required_skill_reads,
    rewrite_false_empty_calendar,
)


def test_daily_brief_requires_calendar_and_gmail() -> None:
    text = "Daily Brief: read Calendar events and Gmail attention for today."
    assert required_skill_reads(text) == ("workspace_read", "gmail_check_attention")
    assert missing_skill_reads(
        ("workspace_read", "gmail_check_attention"),
        [{"tool": "life_os_read", "result": {}}],
    ) == ["workspace_read", "gmail_check_attention"]


def test_calendar_fixture_rewrites_no_scheduled_events() -> None:
    output = rewrite_false_empty_calendar(
        "No scheduled events today.",
        [
            {
                "tool": "workspace_read",
                "result": {"events": [{"summary": "Standup"}, {"summary": "Review"}]},
            }
        ],
    )
    assert "Standup" in output
    assert "Review" in output
    assert "No scheduled events" not in output


def test_news_window_drops_stale_items() -> None:
    now = datetime(2026, 12, 24, 12, 0, tzinfo=UTC)
    rows = apply_news_window_to_tool_results(
        [
            {
                "tool": "search_news",
                "result": {
                    "results": [
                        {
                            "title": "Fresh",
                            "url": "https://example.com/fresh",
                            "publishedAt": "2026-12-24T08:00:00Z",
                        },
                        {
                            "title": "Stale",
                            "url": "https://example.com/stale",
                            "publishedAt": "2026-12-20T08:00:00Z",
                        },
                    ]
                },
            }
        ],
        window_hours=24,
        now=now,
    )
    titles = [item["title"] for item in rows[0]["result"]["results"]]
    assert titles == ["Fresh"]
