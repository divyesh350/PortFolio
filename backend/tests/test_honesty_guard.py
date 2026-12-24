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


def test_calendar_claim_with_suffixed_receipt_is_kept() -> None:
    original = "Your calendar has 6 events today."
    reply = rewrite_unsubstantiated_retrieval_claims(
        original,
        tool_receipts={"workspace_read_1": {"events": [{}, {}, {}, {}, {}, {}]}},
    )
    assert reply == original


def test_workspace_read_projection_keeps_event_titles() -> None:
    from app.services.neural.projection import _project_tool_result

    projected = _project_tool_result(
        "workspace_read",
        {
            "ok": True,
            "account": "owner@example.com",
            "events": [
                {
                    "id": "evt-1",
                    "summary": "Standup",
                    "start": {"dateTime": "2026-12-24T09:00:00+05:30"},
                    "end": {"dateTime": "2026-12-24T10:00:00+05:30"},
                    "status": "confirmed",
                    "description": "secret notes",
                }
            ],
        },
    )
    assert projected["status"] == "ok"
    assert projected["events"][0]["summary"] == "Standup"
    assert "description" not in projected["events"][0]
