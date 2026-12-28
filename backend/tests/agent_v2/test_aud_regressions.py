"""Regression tests capturing AUD-01/02/04/05/06/07 defects from the 28 Dec 2026 audit.

These tests assert the desired JARVIS 2.0 behavior directly against existing modules.
Defects not yet fixed in a given ticket are marked `xfail(strict=True)` and flipped to
strict passes in the corresponding fix ticket (T03-T08).
"""

from __future__ import annotations

from app.services.neural.projection import _project_tool_result
from app.services.neural.verification import rewrite_unsubstantiated_retrieval_claims
from app.services.research_router import _is_local_business_query
from app.services.research_tools import classify_listing


def test_AUD04_no_places_prefix_on_honest_unconfigured_reply() -> None:
    honest = "Google Places is not configured, so I could not check local listings."
    out = rewrite_unsubstantiated_retrieval_claims(honest, tool_receipts={})
    assert not out.startswith("Places was not retrieved.")


def test_AUD01_duckduckgo_fallback_must_not_pass_as_places_receipt() -> None:
    claim = "From Google Places lookup, I found 3 cafés in Hoodi."
    out = rewrite_unsubstantiated_retrieval_claims(
        claim,
        tool_receipts={"research_1": {"ok": True, "provider": "duckduckgo_fallback", "data": {}}},
    )
    assert out != claim


def test_AUD01_projection_preserves_google_places_payload() -> None:
    projected = _project_tool_result(
        "research",
        {
            "ok": True,
            "provider": "google_places",
            "data": {
                "places": [
                    {
                        "name": "Hoodi Roast",
                        "address": "Hoodi, Bengaluru",
                        "rating": 4.6,
                    }
                ]
            },
        },
    )
    assert "Hoodi Roast" in str(projected)


def test_AUD02_aggregator_url_is_not_classified_as_dedicated_website() -> None:
    assert classify_listing("https://www.zomato.com/bangalore/some-cafe") == "social_or_directory"
    assert classify_listing("https://www.swiggy.com/restaurants/some-cafe") == "social_or_directory"


def test_AUD02_local_ai_agency_query_stays_local() -> None:
    assert _is_local_business_query("AI agencies in Bengaluru without websites") is True


def test_AUD07_no_write_constraint_blocks_skill_and_memory_sinks() -> None:
    from app.services.agent_runtime.contracts import WritePolicy
    from app.services.agent_runtime.policy import resolve_effective_policy, side_effect_allowed

    policy = resolve_effective_policy(
        server_default=WritePolicy(),
        user_text=(
            "Research FastAPI in the background. Meanwhile prioritize Mezudion; "
            "don't create skills, don't save memory, and don't modify other data."
        ),
    )
    assert not side_effect_allowed(policy, "memory")
    assert not side_effect_allowed(policy, "skill_suggestion")
    assert not side_effect_allowed(policy, "artifact")
    assert side_effect_allowed(policy, "background")
