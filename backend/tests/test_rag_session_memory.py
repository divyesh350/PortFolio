"""Unit tests for research clarification, Obsidian title suggestion, and RAG major memory."""

from __future__ import annotations

from app.rag.session_memory import _classify_major_context
from app.services.obsidian_tools import suggest_note_metadata
from app.services.research_router import check_research_clarification


def test_research_clarification_asks_on_vague_business_query() -> None:
    q = check_research_clarification("Can your research on the businesses")
    assert q is not None
    assert "type of businesses" in q["question"].lower()
    assert len(q["options"]) >= 2


def test_research_clarification_allows_specific_query() -> None:
    assert check_research_clarification("Find dental clinics in Bengaluru") is None


def test_classify_major_context_promotes_preferences_and_skips_clarification() -> None:
    assert (
        _classify_major_context(
            "Can your research on the businesses",
            "What type of businesses?",
            {"clarification": {"question": "What type?"}},
        )
        is None
    )

    pref = _classify_major_context(
        "Remember I always prefer TypeScript and FastAPI for backend APIs",
        "Noted.",
        {},
    )
    assert pref is not None
    assert pref[0] == "preference"
    assert "TypeScript" in pref[2]


def test_suggest_note_metadata_extracts_clean_title() -> None:
    meta = suggest_note_metadata(
        "# **Agency Leads** in Indiranagar\n\n| Name | Phone |\n|---|---|\n",
        prompt="Find cafes in Indiranagar",
    )
    assert meta["title"] == "Agency Leads in Indiranagar"
    assert meta["folder"] == "02-Research"
