"""Daily Brief cannot claim an empty calendar when Calendar returned events."""

from datetime import UTC, datetime, timedelta

from app.services.skill_run_guards import (
    apply_news_window_to_tool_results,
    compute_day_free_windows,
    ensure_gmail_section,
    filter_life_os_for_daily_brief,
    missing_skill_reads,
    news_search_query,
    required_skill_reads,
    rewrite_false_empty_calendar,
)


def test_daily_brief_requires_calendar_and_gmail() -> None:
    text = "Daily Brief: read Calendar events and Gmail attention for today."
    assert required_skill_reads(text) == (
        "workspace_read",
        "gmail_check_attention",
        "life_os_read",
    )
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


def test_free_windows_respect_morning_event() -> None:
    day_start = datetime(2026, 12, 24, 0, 0, tzinfo=UTC)
    windows = compute_day_free_windows(
        [
            {
                "summary": "Standup",
                "start": {"dateTime": "2026-12-24T09:00:00+00:00"},
                "end": {"dateTime": "2026-12-24T10:00:00+00:00"},
            }
        ],
        [],
        day_start=day_start,
        day_end=day_start + timedelta(days=1),
    )
    labels = [(start.strftime("%H:%M"), end.strftime("%H:%M")) for start, end in windows]
    assert ("09:30", "14:00") not in labels
    assert ("10:00", "18:00") in labels


def test_daily_brief_drops_paused_and_future_reminders() -> None:
    day_end = datetime(2026, 12, 24, 18, 30, tzinfo=UTC)
    filtered = filter_life_os_for_daily_brief(
        {
            "reminders": [
                {"title": "Paused 2027", "isPaused": True, "dueAt": "2027-12-31T04:30:00+00:00"},
                {
                    "title": "Today standup prep",
                    "isPaused": False,
                    "dueAt": "2026-12-24T04:00:00+00:00",
                },
            ],
            "tasks": [
                {"title": "Done", "status": "completed"},
                {"title": "Open", "status": "open"},
            ],
        },
        day_end=day_end,
    )
    assert [row["title"] for row in filtered["reminders"]] == ["Today standup prep"]
    assert [row["title"] for row in filtered["tasks"]] == ["Open"]


def test_gmail_section_is_appended_when_missing() -> None:
    output = ensure_gmail_section(
        "# Daily Brief\n\nCalendar looks busy.",
        [
            {
                "tool": "gmail_check_attention",
                "result": {
                    "ok": True,
                    "attentionCount": 1,
                    "items": [{"urgency": "high", "subject": "Invoice", "sender": "Alex"}],
                },
            }
        ],
    )
    assert "## Gmail" in output
    assert "Invoice" in output


def test_news_query_strips_firecrawl_provider_name() -> None:
    query = news_search_query("Tech News", "Use Firecrawl for broad tech news", "firecrawl_v2")
    assert "firecrawl" not in query.lower()
    assert "tech news" in query.lower()
