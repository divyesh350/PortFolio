"""Shared serialization helpers for Decisions API payloads."""

from __future__ import annotations

from typing import Any

from app.services.decision.types import DecisionAnswer, DecisionQuestion


def questions_to_api_map(questions: tuple[DecisionQuestion, ...]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for q in questions:
        body: dict[str, Any] = {"type": q.qtype}
        if q.instructions:
            body["instructions"] = q.instructions
        if q.criteria is not None:
            body["criteria"] = q.criteria
        out[q.question_id] = body
    return out


def normalize_answers(raw_answers: dict[str, Any]) -> dict[str, DecisionAnswer]:
    """Map provider answer objects into DecisionAnswer-friendly dicts."""
    normalized: dict[str, DecisionAnswer] = {}
    for qid, ans in raw_answers.items():
        if not isinstance(ans, dict):
            continue
        if ans.get("type") == "refusal":
            continue
        qtype = str(ans.get("type") or "")
        normalized[qid] = DecisionAnswer(
            question_id=qid,
            qtype=qtype,
            noul=_as_float(ans.get("noul")),
            choice=ans.get("choice") if isinstance(ans.get("choice"), str) else None,
            score=_as_float(ans.get("score")),
            confidence=_as_float(ans.get("confidence")),
            probabilities=ans.get("probabilities")
            if isinstance(ans.get("probabilities"), dict)
            else None,
            value=ans.get("value"),
            spans=ans.get("spans") if isinstance(ans.get("spans"), list) else None,
            raw=ans,
        )
    return normalized


def _as_float(val: Any) -> float | None:
    if val is None:
        return None
    try:
        return float(val)
    except (TypeError, ValueError):
        return None
