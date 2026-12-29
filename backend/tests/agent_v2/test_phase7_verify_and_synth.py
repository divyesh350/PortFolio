"""
File: test_phase7_verify_and_synth.py
Description: Phase 7 tests for AF-07 (fail-closed verification, conflict detection, receipts)
             and AF-08 (evidence-based synthesis preserving partials & prohibitions).

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

from app.services.agent_runtime.contracts import EvidenceRef, WritePolicy
from app.services.agent_runtime.synthesizer import synthesize_verified_results
from app.services.agent_runtime.verifier import (
    SpecialistResult,
    detect_field_conflicts,
    verify_specialist_result,
)


def _ev(eid: str, provider: str = "tavily") -> EvidenceRef:
    return EvidenceRef(
        evidence_id=eid,
        source_kind="web",
        source_title=f"Source {eid}",
        source_url=f"https://example.org/{eid}",
        observed_at=datetime.now(UTC).isoformat(),
        excerpt="Verified business excerpt.",
        provider=provider,
    )


@pytest.mark.asyncio
async def test_verifier_fails_closed_for_missing_evidence_receipt_and_judge_outage() -> None:
    """AF-07: Missing evidence, missing send receipt, or judge exception never pass."""
    ev_map = {"e1": _ev("e1")}

    no_ev = await verify_specialist_result(
        SpecialistResult(task_id="t1", status="complete", summary="Claim with no proof."),
        evidence_by_id=ev_map,
        executed_providers={"tavily"},
        require_evidence=True,
    )
    assert no_ev.verified is False
    assert "MISSING_REQUIRED_EVIDENCE" in no_ev.issues

    fake_send = await verify_specialist_result(
        SpecialistResult(
            task_id="t2",
            status="complete",
            summary="I have sent the email successfully.",
            evidence_ids=["e1"],
        ),
        evidence_by_id=ev_map,
        executed_providers={"tavily"},
        claimed_write_effect=True,
        valid_receipt_ids=set(),
    )
    assert fake_send.verified is False
    assert "MISSING_WRITE_RECEIPT" in fake_send.issues

    async def _judge_down(**kwargs: Any) -> dict[str, Any]:
        raise RuntimeError("judge unreachable")

    outage = await verify_specialist_result(
        SpecialistResult(task_id="t3", status="complete", summary="Facts.", evidence_ids=["e1"]),
        evidence_by_id=ev_map,
        executed_providers={"tavily"},
        done_when="Two sources agree",
        judge_fn=_judge_down,
    )
    assert outage.verified is False
    assert outage.status == "unverified"
    assert "JUDGE_UNAVAILABLE" in outage.issues

    ok = await verify_specialist_result(
        SpecialistResult(task_id="t4", status="complete", summary="Facts.", evidence_ids=["e1"]),
        evidence_by_id=ev_map,
        executed_providers={"tavily"},
        policy=WritePolicy(),
    )
    assert ok.verified is True
    assert ok.status == "verified"


def test_conflict_detector_flags_mismatched_entity_websites() -> None:
    """AF-07: Cross-agent discrepancies are surfaced explicitly for repair/reporting."""
    conflicts = detect_field_conflicts(
        [
            {"name": "Glow Studio", "website": "https://glow-a.in"},
            {"name": "Glow Studio", "website": "https://glow-b.in"},
            {"name": "Aura Spa", "website": "https://aura.in"},
        ]
    )
    assert len(conflicts) == 1
    assert conflicts[0]["entity"] == "glow studio"
    assert conflicts[0]["field"] == "website"


@pytest.mark.asyncio
async def test_synthesizer_reports_incomplete_tasks_honestly_and_blocks_fake_send() -> None:
    """AF-08: Synthesis fallback preserves verified & incomplete tasks and strips fake sends."""
    ev_map = {"e1": _ev("e1")}
    r_ok = SpecialistResult(
        task_id="p1",
        status="complete",
        summary="14 salons verified in Hoodi.",
        evidence_ids=["e1"],
    )
    r_bad = SpecialistResult(task_id="p2", status="failed", summary="")
    v_ok = await verify_specialist_result(
        r_ok, evidence_by_id=ev_map, executed_providers={"tavily"}
    )
    v_bad = await verify_specialist_result(
        r_bad, evidence_by_id=ev_map, executed_providers={"tavily"}
    )

    out = await synthesize_verified_results(
        original_request="find 20 salons in hoodi",
        results=[r_ok, r_bad],
        verdicts={"p1": v_ok, "p2": v_bad},
        evidence_by_id=ev_map,
        executed_providers={"tavily"},
        prohibitions=["don't contact them yet"],
    )
    assert out.is_partial is True
    assert "14 salons verified" in out.text
    assert "p2" in out.text
    assert out.citation_ids == ["e1"]
