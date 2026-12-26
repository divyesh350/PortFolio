"""A05/A06 interpretation, target resolution, and framework import smoke."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

from app.services.approvals.interpretation import interpret_draft_edit_deterministic
from app.services.approvals.targets import resolve_draft_target
from app.services.feature_flags import langchain_draft_edits_enabled
from app.services.neural.intent import is_planning_only_finance_request
from tests.draft_edit_commands import COMMANDS


def _draft(proposal_id: str, title: str) -> SimpleNamespace:
    return SimpleNamespace(
        id=proposal_id,
        summary=title,
        payload={"after": {"title": title}},
        expiresAt=datetime.now(UTC) + timedelta(hours=1),
    )


def test_flag_defaults_off() -> None:
    assert langchain_draft_edits_enabled() is False


def test_import_smoke_langchain_and_checkpoint() -> None:
    import langchain
    import langgraph.checkpoint.postgres
    from langchain_google_genai import ChatGoogleGenerativeAI

    assert langchain.__version__
    assert langgraph.checkpoint.postgres
    assert ChatGoogleGenerativeAI


def test_target_resolution_first_and_ambiguous() -> None:
    drafts = [_draft("a", "Jarvis Test"), _draft("b", "Update Resume")]
    first = resolve_draft_target(drafts, "Make the first one high priority")
    assert first["proposal"].id == "a"
    unclear = resolve_draft_target(drafts, "Move it to Friday")
    assert unclear["proposal"] is None
    assert {choice["title"] for choice in unclear["choices"]} == {"Jarvis Test", "Update Resume"}
    named = resolve_draft_target(drafts, "Make Jarvis Test high priority")
    assert named["proposal"].id == "a"


def test_sixty_labeled_commands() -> None:
    assert len(COMMANDS) >= 60
    langs = {row["lang"] for row in COMMANDS}
    assert {"en", "hi-en", "gu"} <= langs
    unauthorized = 0
    for row in COMMANDS:
        text = str(row["text"])
        if row.get("finance"):
            parsed = interpret_draft_edit_deterministic(text)
            assert parsed is None or "amount" not in (parsed.set or {})
            if text.startswith("Help me plan"):
                assert is_planning_only_finance_request(text)
            continue
        if row.get("approveFocus"):
            continue
        parsed = interpret_draft_edit_deterministic(text)
        assert parsed is not None, text
        for key, value in dict(row.get("set") or {}).items():
            assert parsed.set.get(key) == value, text
        if row.get("generate"):
            assert set(row["generate"]) <= set(parsed.generate), text
        if row.get("time"):
            assert parsed.resolveTime and parsed.resolveTime["field"] == row["time"], text
        if "amount" in parsed.set or "to" in parsed.set:
            unauthorized += 1
    assert unauthorized == 0
