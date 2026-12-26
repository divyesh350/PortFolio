"""Structured natural-language draft interpretation."""

from __future__ import annotations

import re
from datetime import UTC
from typing import Any

from pydantic import BaseModel, Field

from app.services.approval_fields import allowed_edit_fields
from app.services.datetime_parser import DEFAULT_TIMEZONE, parse_natural_datetime
from app.services.feature_flags import langchain_draft_edits_enabled

_ADD_DESCRIPTION_RE = re.compile(
    r"(?:\b(?:add(?: a)? description(?: too| also)?|description add(?: karo)?|"
    r"add description)\b|વર્ણન ઉમેરો)",
    re.IGNORECASE,
)
_SET_DESCRIPTION_RE = re.compile(
    r"\b(?:set (?:the )?description to|description(?: is|:))\s+(.+)$",
    re.IGNORECASE,
)
_PRIORITY_RE = re.compile(
    r"\b(?:high|medium|low)(?:\s+priority)?\b|\b(?:ucch|high)\s+priority\b|"
    r"હાઈ પ્રાયોરિટી",
    re.IGNORECASE,
)
_DUE_RE = re.compile(
    r"\b(?:due|deadline|tomorrow|friday|kal)\b.*|કાલે",
    re.IGNORECASE,
)
_ESTIMATE_RE = re.compile(
    r"\b(?:effort|estimate)\s*(?:to|=)?\s*(\d+)\s*(?:min|minutes)?\b",
    re.IGNORECASE,
)


class DraftEditInterpretation(BaseModel):
    intent: str = "edit_current_draft"
    set: dict[str, Any] = Field(default_factory=dict)
    resolveTime: dict[str, str] | None = None
    generate: list[str] = Field(default_factory=list)
    clear: list[str] = Field(default_factory=list)
    unresolved: list[str] = Field(default_factory=list)
    literalDescription: str | None = None


def interpret_draft_edit_deterministic(prompt: str) -> DraftEditInterpretation | None:
    text = (prompt or "").strip()
    if not text:
        return None
    result = DraftEditInterpretation()
    set_m = _SET_DESCRIPTION_RE.search(text)
    if set_m:
        literal = set_m.group(1).strip(" .")
        result.set["description"] = literal
        result.literalDescription = literal
    elif _ADD_DESCRIPTION_RE.search(text):
        result.generate.append("description")
    pri = _PRIORITY_RE.search(text)
    if pri:
        token = pri.group(0).lower()
        if "high" in token or "ucch" in token or "હાઈ" in pri.group(0):
            result.set["priority"] = "high"
        elif "low" in token:
            result.set["priority"] = "low"
        elif "medium" in token:
            result.set["priority"] = "medium"
    due = _DUE_RE.search(text)
    if due:
        result.resolveTime = {"field": "dueDate", "expression": due.group(0)}
    est = _ESTIMATE_RE.search(text)
    if est:
        result.set["estimatedMinutes"] = int(est.group(1))
    if "shorten the description" in text.lower():
        result.generate.append("description")
    if not result.set and not result.generate and not result.clear and result.resolveTime is None:
        return None
    if result.literalDescription and "description" in result.generate:
        result.unresolved.append("Choose either generated or literal description.")
    return result


def resolve_interpretation_times(
    interpretation: DraftEditInterpretation,
    *,
    tz_name: str = DEFAULT_TIMEZONE,
) -> DraftEditInterpretation:
    if not interpretation.resolveTime:
        return interpretation
    field = interpretation.resolveTime.get("field") or "dueDate"
    expression = interpretation.resolveTime.get("expression") or ""
    parsed = parse_natural_datetime(expression, tz_name=tz_name)
    if parsed is None:
        interpretation.unresolved.append(f"Clarify the {field}.")
        return interpretation
    interpretation.set[field] = parsed.dt_utc.astimezone(UTC).isoformat().replace("+00:00", "Z")
    interpretation.resolveTime = None
    return interpretation


def validate_interpretation_fields(
    interpretation: DraftEditInterpretation, entity: str, kind: str
) -> DraftEditInterpretation:
    allowed = allowed_edit_fields(entity, kind)
    unknown = [key for key in list(interpretation.set) + interpretation.clear if key not in allowed]
    if unknown:
        interpretation.unresolved.extend(unknown)
        for key in unknown:
            interpretation.set.pop(key, None)
    return interpretation


async def interpret_draft_edit(
    prompt: str,
    *,
    entity: str,
    kind: str,
    db: Any = None,
    redis_client: Any = None,
) -> DraftEditInterpretation | None:
    parsed = interpret_draft_edit_deterministic(prompt)
    if langchain_draft_edits_enabled():
        modeled = await _interpret_with_langchain(prompt, db=db, redis_client=redis_client)
        if modeled is not None:
            parsed = modeled
        elif parsed is None:
            return DraftEditInterpretation(
                unresolved=["I could not read that edit. Please rephrase one field."]
            )
    if parsed is None:
        return None
    parsed = resolve_interpretation_times(parsed)
    return validate_interpretation_fields(parsed, entity, kind)


async def _interpret_with_langchain(
    prompt: str, *, db: Any, redis_client: Any
) -> DraftEditInterpretation | None:
    try:
        from app.services.approvals.chat_model import RouterChatModel

        model = RouterChatModel(db=db, redis_client=redis_client)
        structured = model.with_structured_output(DraftEditInterpretation)
        result = await structured.ainvoke(
            "Interpret this draft edit. Null means unspecified. "
            "Do not invent money, recipients, or credentials.\n"
            f"Utterance: {prompt}"
        )
        if isinstance(result, DraftEditInterpretation):
            return result
        if isinstance(result, dict):
            return DraftEditInterpretation.model_validate(result)
    except Exception:
        return None
    return None
