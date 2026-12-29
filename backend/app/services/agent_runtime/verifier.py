"""
File: verifier.py
Description: Unified fail-closed SpecialistResult verifier (AF-07).

Responsibilities:
    - Validate typed `SpecialistResult` schema, evidence ID provenance, and server-owned
      `ActionOperation` receipts for any claimed external write/send/apply action.
    - Detect cross-agent conflicts and enforce user prohibitions deterministically.
    - Optionally run a structured LLM judge via `llm_router.call_llm()`; if the judge
      raises or returns invalid JSON, fail closed to `unverified`/`partial` (never `complete`).

Dependencies:
    - pydantic
    - app.services.agent_runtime.{contracts,evidence}

Used by:
    - agent_runtime/{synthesizer,planning/executor}.py
    - tests/agent_v2/test_phase7_verify_and_synth.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import json
import re
from collections.abc import Awaitable, Callable
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.services.agent_runtime.contracts import EvidenceRef, WritePolicy
from app.services.agent_runtime.evidence import validate_response_claims


class SpecialistResult(BaseModel):
    """Canonical typed result contract emitted by every specialist execution (AF-07)."""

    model_config = ConfigDict(extra="forbid")

    task_id: str
    status: Literal["complete", "partial", "failed", "blocked"]
    summary: str = ""
    findings: list[dict[str, Any]] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    receipt_ids: list[str] = Field(default_factory=list)
    missing_fields: list[str] = Field(default_factory=list)
    conflicts: list[dict[str, Any]] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)
    retryable: bool = False


class VerificationVerdict(BaseModel):
    """Fail-closed verification result returned before synthesis accepts a claim."""

    model_config = ConfigDict(extra="forbid")

    task_id: str
    verified: bool
    status: Literal["verified", "partial", "unverified", "blocked"]
    issues: list[str] = Field(default_factory=list)
    missing_fields: list[str] = Field(default_factory=list)
    conflicts: list[dict[str, Any]] = Field(default_factory=list)
    valid_evidence_ids: list[str] = Field(default_factory=list)


JudgeLLMCallable = Callable[..., Awaitable[dict[str, Any]]]


async def verify_specialist_result(
    result: SpecialistResult,
    *,
    evidence_by_id: dict[str, EvidenceRef],
    executed_providers: set[str],
    valid_receipt_ids: set[str] | None = None,
    policy: WritePolicy | None = None,
    require_evidence: bool = True,
    claimed_write_effect: bool = False,
    done_when: str = "",
    judge_fn: JudgeLLMCallable | None = None,
) -> VerificationVerdict:
    """Run deterministic provenance/receipt checks first, then optional fail-closed judge."""
    issues: list[str] = []
    valid_ev = [eid for eid in result.evidence_ids if eid in evidence_by_id]
    unknown_ev = [eid for eid in result.evidence_ids if eid not in evidence_by_id]
    if unknown_ev:
        issues.append(f"UNKNOWN_EVIDENCE_IDS:{','.join(sorted(set(unknown_ev)))}")

    if require_evidence and not valid_ev:
        issues.append("MISSING_REQUIRED_EVIDENCE")

    if claimed_write_effect:
        known_receipts = valid_receipt_ids or set()
        matched_receipts = [rid for rid in result.receipt_ids if rid in known_receipts]
        if not matched_receipts:
            issues.append("MISSING_WRITE_RECEIPT")

    if result.missing_fields:
        issues.append(f"MISSING_FIELDS:{','.join(result.missing_fields[:6])}")

    if result.summary:
        _, claim_warnings = validate_response_claims(
            result.summary,
            evidence_by_id=evidence_by_id,
            executed_providers=executed_providers,
            has_send_receipt=bool(
                claimed_write_effect
                and valid_receipt_ids
                and any(r in valid_receipt_ids for r in result.receipt_ids)
            ),
        )
        issues.extend(claim_warnings)

    if policy is not None and policy.denied_capabilities:
        denied = {c.lower() for c in policy.denied_capabilities}
        if claimed_write_effect and (
            "external_write" in denied or "gmail.send" in denied or "local_crud" in denied
        ):
            issues.append("PROHIBITED_EFFECT_CLAIMED")

    # Deterministic failure always fails closed — never let an LLM judge override missing proof.
    hard_issues = [
        i
        for i in issues
        if i.startswith(
            (
                "UNKNOWN_EVIDENCE_IDS",
                "MISSING_REQUIRED_EVIDENCE",
                "MISSING_WRITE_RECEIPT",
                "PROHIBITED_EFFECT_CLAIMED",
                "UNVERIFIED_SEND_CLAIM",
                "UNVERIFIED_PLACES_CLAIM",
                "UNSUPPORTED_EMAIL",
                "UNSUPPORTED_PHONE",
            )
        )
    ]
    if hard_issues or result.status in {"failed", "blocked"}:
        return VerificationVerdict(
            task_id=result.task_id,
            verified=False,
            status="blocked" if result.status == "blocked" else "unverified",
            issues=sorted(set(issues)),
            missing_fields=list(result.missing_fields),
            conflicts=list(result.conflicts),
            valid_evidence_ids=valid_ev,
        )

    if judge_fn is not None and done_when.strip():
        try:
            raw = await judge_fn(
                system_prompt=(
                    "Verify whether the findings satisfy done_when using ONLY the cited evidence. "
                    'Return strict JSON: {"pass": true|false, "issues": ["..."]}.'
                ),
                user_prompt=json.dumps(
                    {
                        "doneWhen": done_when,
                        "summary": result.summary[:3_000],
                        "validEvidenceIds": valid_ev,
                    },
                    ensure_ascii=False,
                ),
                task_type="classification",
                temperature=0.0,
                max_tokens=300,
                free_only=True,
            )
            text = re.sub(
                r"^```(?:json)?\s*|\s*```$", "", str(raw.get("text") or "").strip(), flags=re.I
            )
            parsed = json.loads(text)
            if not isinstance(parsed, dict) or parsed.get("pass") is not True:
                extra = parsed.get("issues") if isinstance(parsed, dict) else []
                issues.extend(str(x) for x in (extra or ["JUDGE_REJECTED"]))
                return VerificationVerdict(
                    task_id=result.task_id,
                    verified=False,
                    status="partial",
                    issues=sorted(set(issues)),
                    missing_fields=list(result.missing_fields),
                    conflicts=list(result.conflicts),
                    valid_evidence_ids=valid_ev,
                )
        except Exception:
            # Fail closed: judge outage MUST NEVER mark evidence-required output verified.
            issues.append("JUDGE_UNAVAILABLE")
            return VerificationVerdict(
                task_id=result.task_id,
                verified=False,
                status="unverified",
                issues=sorted(set(issues)),
                missing_fields=list(result.missing_fields),
                conflicts=list(result.conflicts),
                valid_evidence_ids=valid_ev,
            )

    if result.status == "partial" or result.missing_fields or result.conflicts:
        return VerificationVerdict(
            task_id=result.task_id,
            verified=False,
            status="partial",
            issues=sorted(set(issues)),
            missing_fields=list(result.missing_fields),
            conflicts=list(result.conflicts),
            valid_evidence_ids=valid_ev,
        )

    return VerificationVerdict(
        task_id=result.task_id,
        verified=True,
        status="verified",
        issues=sorted(set(issues)),
        valid_evidence_ids=valid_ev,
    )


def detect_field_conflicts(
    findings: list[dict[str, Any]],
    *,
    key_field: str = "name",
    compare_fields: tuple[str, ...] = ("website", "address", "phone"),
) -> list[dict[str, Any]]:
    """Flag conflicting values reported for the same entity across specialists."""
    by_entity: dict[str, dict[str, set[str]]] = {}
    for row in findings:
        ent = str(row.get(key_field) or "").strip().lower()
        if not ent:
            continue
        bucket = by_entity.setdefault(ent, {})
        for field in compare_fields:
            val = row.get(field)
            if val is not None and str(val).strip():
                bucket.setdefault(field, set()).add(str(val).strip())
    conflicts: list[dict[str, Any]] = []
    for ent, fields in sorted(by_entity.items()):
        for field, values in sorted(fields.items()):
            if len(values) > 1:
                conflicts.append({"entity": ent, "field": field, "values": sorted(values)})
    return conflicts
