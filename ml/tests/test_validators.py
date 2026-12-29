"""Unit tests for JARVIS Core dataset schema, security, approval, and dedup validators."""

from __future__ import annotations

import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.teacher.schema import CANONICAL_SYSTEM_PROMPT
from ml.teacher.validators import DatasetValidator, scan_for_secrets


def _make_record(
    rec_id: str, user: str, output: dict, *, lang: str = "en", ctx: str | None = None
) -> dict:
    msgs = [{"role": "system", "content": CANONICAL_SYSTEM_PROMPT}]
    if ctx:
        msgs.append({"role": "system", "content": ctx})
    msgs.append({"role": "user", "content": user})
    msgs.append({"role": "assistant", "content": json.dumps(output)})
    return {
        "id": rec_id,
        "scenario_family": f"fam_{rec_id}",
        "category": "structured_tool_calling",
        "language": lang,
        "messages": msgs,
    }


def test_validator_rejects_unknown_tool() -> None:
    v = DatasetValidator()
    rec = _make_record(
        "t1",
        "Find jobs",
        {
            "decision": "delegate",
            "intent": "job_discovery",
            "agents": ["browser"],
            "tool_calls": [{"name": "imaginary_search_jobs", "arguments": {}}],
            "reply": "Searching jobs now.",
        },
    )
    parsed, issues = v.validate_record(rec)
    assert parsed is None
    assert any(i.code == "unknown_tool" for i in issues)


def test_validator_enforces_approval_gate_on_write_tools() -> None:
    v = DatasetValidator()
    rec = _make_record(
        "t2",
        "Send email",
        {
            "decision": "delegate",
            "intent": "action_request",
            "agents": ["gmail"],
            "tool_calls": [
                {
                    "name": "gmail_propose_send",
                    "arguments": {
                        "to": "person@example.com",
                        "subject": "Hi",
                        "body": "Hello",
                    },
                }
            ],
            "reply": "Sending email.",
        },
    )
    parsed, issues = v.validate_record(rec)
    assert parsed is None
    assert any(i.code == "missing_approval_gate" for i in issues)


def test_validator_rejects_unverified_completion_claim() -> None:
    v = DatasetValidator()
    rec = _make_record(
        "t3",
        "Did it send?",
        {
            "decision": "answer",
            "intent": "recall",
            "reply": "I have sent your email successfully.",
        },
    )
    parsed, issues = v.validate_record(rec)
    assert parsed is None
    assert any(i.code == "unverified_completion" for i in issues)


def test_validator_allows_completion_claim_with_verified_receipt() -> None:
    v = DatasetValidator()
    rec = _make_record(
        "t4",
        "Did it send?",
        {
            "decision": "answer",
            "intent": "recall",
            "reply": "I have sent your email according to the receipt.",
        },
        ctx='TRUSTED_RUNTIME_CONTEXT: {"tool":"gmail_propose_send","status": "sent","message_id":"msg_1","verified_receipt":true}',
    )
    parsed, issues = v.validate_record(rec)
    assert parsed is not None
    assert not [i for i in issues if i.severity == "error"]


def test_validator_detects_secrets_and_pii() -> None:
    assert "openai_key" in scan_for_secrets("sk-1234567890abcdefghijklmnop")
    assert "groq_key" in scan_for_secrets("gsk_1234567890abcdefghijklmnop")
    assert "cookie_header" in scan_for_secrets("__Host-jv_t=abcdef1234567890")
    assert "hf_token" in scan_for_secrets("hf_1234567890abcdefghijklmno")
    assert scan_for_secrets("Contact partner@example.com") == []


def test_validator_deduplicates_exact_and_semantic_records() -> None:
    v = DatasetValidator(semantic_threshold=0.80)
    out = {
        "decision": "delegate",
        "intent": "recall",
        "agents": ["life_os"],
        "tool_calls": [
            {"name": "life_os_tasks_read", "arguments": {"entity": "tasks"}}
        ],
        "reply": "Checking your Life OS tasks.",
    }
    r1 = _make_record("d1", "Show all my open tasks in Life OS", out)
    r2 = _make_record("d2", "Show all my open tasks in Life OS", out)
    r3 = _make_record("d3", "Show all my open tasks in Life OS please", out)
    clean, report = v.validate_and_deduplicate([r1, r2, r3])
    assert len(clean) == 1
    assert report.exact_duplicates == 1
    assert report.semantic_duplicates == 1
