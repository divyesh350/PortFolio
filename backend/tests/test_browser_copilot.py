"""Unit tests for dynamic Browser Copilot URL resolution and deterministic planning."""

from __future__ import annotations

from app.browser.copilot import (
    _deterministic_plan,
    _extract_explicit_url,
    _extract_followup_instruction,
)


def test_extract_explicit_url_handles_urls_and_domains() -> None:
    assert _extract_explicit_url("open this https://www.spotify.com/") == "https://www.spotify.com/"
    assert _extract_explicit_url("go to console.neon.tech") == "https://console.neon.tech"
    assert _extract_explicit_url("open any random site") is None


def test_extract_followup_instruction_splits_compound_open_commands() -> None:
    assert (
        _extract_followup_instruction("open the spotify and play lover song") == "play lover song"
    )
    assert _extract_followup_instruction("open perplexity and search fastapi") == "search fastapi"
    assert _extract_followup_instruction("open github") is None


def test_deterministic_plan_handles_play_and_search_with_searchbox() -> None:
    plan = _deterministic_plan(
        "play lover song",
        ['[e1] searchbox "What do you want to play?"'],
        current_url="https://open.spotify.com/",
    )
    assert plan["action"] == "fill"
    assert plan["target"] == "e1"
    assert plan["value"] == "lover song"
    assert plan["submit"] is True
