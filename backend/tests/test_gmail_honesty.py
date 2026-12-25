"""Failed Gmail reads cannot become empty-inbox assertions."""

from __future__ import annotations

from app.services.neural.verification import rewrite_unsubstantiated_retrieval_claims
from app.services.skill_run_guards import ensure_gmail_section, rewrite_false_empty_gmail


def test_failed_gmail_read_cannot_claim_empty_inbox() -> None:
    rewritten = rewrite_false_empty_gmail(
        "Your inbox is empty. 0 unread emails require attention.",
        [
            {
                "tool": "gmail_check_attention",
                "result": {"ok": False, "error": "Gmail timeout", "items": []},
            }
        ],
    )
    assert "inbox is empty" not in rewritten.lower()
    assert "0 unread" not in rewritten.lower()
    assert "gmail" in rewritten.lower()
    assert "could not" in rewritten.lower() or "unavailable" in rewritten.lower()


def test_successful_empty_gmail_may_report_zero() -> None:
    original = "Your inbox is empty. 0 unread emails require attention."
    rewritten = rewrite_false_empty_gmail(
        original,
        [
            {
                "tool": "gmail_check_attention",
                "result": {"ok": True, "attentionCount": 0, "items": []},
            }
        ],
    )
    assert rewritten == original


def test_gmail_section_reports_failure_instead_of_zero() -> None:
    output = ensure_gmail_section(
        "# Daily Brief\n\nCalendar looks busy.",
        [
            {
                "tool": "gmail_check_attention",
                "result": {"ok": False, "error": "Gmail timeout", "items": []},
            }
        ],
    )
    assert "## Gmail" in output
    assert "Gmail timeout" in output
    assert "0 unread" not in output


def test_honesty_guard_rewrites_gmail_claim_without_successful_receipt() -> None:
    reply = rewrite_unsubstantiated_retrieval_claims(
        "I checked Gmail and your inbox is empty.",
        tool_receipts={"gmail": {"ok": False, "error": "timeout", "items": []}},
    )
    assert reply.startswith("Gmail was not retrieved.")
    kept = rewrite_unsubstantiated_retrieval_claims(
        "I checked Gmail and your inbox is empty.",
        tool_receipts={"gmail": {"ok": True, "attentionCount": 0, "items": []}},
    )
    assert kept == "I checked Gmail and your inbox is empty."
    chat = rewrite_false_empty_gmail(
        "Gmail was not retrieved. Your inbox is empty.",
        [
            {
                "tool": "gmail_check_attention",
                "result": {"ok": False, "error": "timeout", "items": []},
            }
        ],
    )
    assert "inbox is empty" not in chat.lower()
