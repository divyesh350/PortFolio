"""PR3 extraction: orchestrator remains the public decide facade."""

from __future__ import annotations

from app.services import orchestrator
from app.services.approval_drafts import evaluate_draft
from app.services.approvals.decision import decide_proposal_with_side_effect as extracted_decide
from app.services.approvals.suggestions import grounded_suggestion as extracted_suggestion
from app.services.approvals.validation import evaluate_draft as extracted_validate


def test_orchestrator_reexports_extracted_decision() -> None:
    assert orchestrator.decide_proposal_with_side_effect is extracted_decide


def test_suggestion_and_validation_modules_match_current_helpers() -> None:
    assert extracted_validate is evaluate_draft
    result = extracted_suggestion(
        "task", "description", {"title": "Jarvis Test"}, "Add a description"
    )
    assert "Jarvis Test" in str(result)
    assert "Template:" in str(result)
