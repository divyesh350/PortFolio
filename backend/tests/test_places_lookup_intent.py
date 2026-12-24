"""Named landmark address lookups should select Google Places."""

from app.services.neural.intent import _match_high_confidence_intent
from app.services.research_router import (
    GooglePlacesTool,
    _is_place_lookup_query,
)


def test_museum_address_is_place_lookup() -> None:
    query = "What is the address of the Museum of Modern Art in New York?"
    assert _is_place_lookup_query(query) is True
    assert GooglePlacesTool("test-key").can_handle(query) is True
    hit = _match_high_confidence_intent(query, requested_agent="auto", active_agents=["research"])
    assert hit is not None
    assert hit["tool"] == "research"
