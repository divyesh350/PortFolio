"""Honesty guard rewrites retrieval claims that have no tool receipt."""

from app.services.neural.verification import rewrite_unsubstantiated_retrieval_claims


def test_calendar_claim_without_receipt_is_rewritten() -> None:
    reply = rewrite_unsubstantiated_retrieval_claims(
        "I used workspace_read and your calendar has 6 events today.",
        tool_receipts={},
    )
    assert reply.startswith("Calendar was not retrieved.")


def test_calendar_claim_with_receipt_is_kept() -> None:
    original = "I used workspace_read and your calendar has 6 events today."
    reply = rewrite_unsubstantiated_retrieval_claims(
        original,
        tool_receipts={"workspace": {"events": [{}, {}, {}, {}, {}, {}]}},
    )
    assert reply == original
