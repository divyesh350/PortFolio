"""
File: interpretation.py
Description: Typed prompt interpretation and optional degraded-input repair (AF-09).

Responsibilities:
    - Provide immutable-original `InterpretationRecord` (server always owns `original_text`).
    - Gate optional fast structured repair strictly to degraded voice STT or high-ambiguity turns
      so normal greetings, typos, and clear requests incur zero extra LLM calls.
    - Conservatively merge extracted prohibitions with deterministic policy extraction.

Dependencies:
    - pydantic
    - app.services.agent_runtime.{context,policy}
    - app.services.feature_flags

Used by:
    - agent_runtime/{react_subgraph,run_service,conversation}.py
    - tests/agent_v2/test_phase1_context_and_interp.py

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import json
import re
from collections.abc import Awaitable, Callable
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.services.agent_runtime.context import load_prompt, wrap_untrusted_data
from app.services.agent_runtime.policy import extract_turn_prohibitions
from app.services.feature_flags import interpretation_repair_enabled

_STT_DISFLUENCY_RE = re.compile(
    r"(?:\b(?:uh+|um+|er+|ah+)\b|\.{2,}\s*(?:uh|actually|wait|cancel)|"
    r"\bwait\s+no\b|\bactually\s+cancel\b)",
    re.I,
)
_AMBIGUOUS_PRONOUN_ONLY_RE = re.compile(
    r"^\s*(?:fix|send|do|continue|delete|run|share|move)\s+"
    r"(?:it|that|this)(?:\s+to\s+(?:him|her|them))?\s*[.!?]?\s*$",
    re.I,
)
_EXPLICIT_NEG_HINT_RE = re.compile(
    r"\b(?:no\s+(?:apply|outreach|contact|email|reminders?|writes?|save)|"
    r"don'?t\s+(?:save|send|contact|apply|delete|modify|touch|remember)|"
    r"do\s+not\s+(?:save|send|contact|apply|delete|modify|touch|remember)|"
    r"read[- ]only|mat\s+karna|na\s+karto|na\s+karvu)\b",
    re.I,
)
_URL_RE = re.compile(r"https?://\S+", re.I)
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")


class ClarificationRequest(BaseModel):
    """Structured clarification emitted only on material target/action/cost ambiguity."""

    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=1, max_length=400)
    options: list[str] = Field(default_factory=list, max_length=5)
    reason: str = Field(default="material_ambiguity", max_length=120)


class InterpretationRecord(BaseModel):
    """Typed request interpretation preserving authoritative raw user text."""

    model_config = ConfigDict(extra="forbid")

    original_text: str
    normalized_intent: str
    language: str = "auto"
    channel: Literal["chat", "voice", "today"] = "chat"
    entities: list[str] = Field(default_factory=list)
    references: list[str] = Field(default_factory=list)
    resolved_dates: list[str] = Field(default_factory=list)
    prohibitions: list[str] = Field(default_factory=list)
    preserved_tokens: list[str] = Field(default_factory=list)
    ambiguities: list[str] = Field(default_factory=list)
    needs_clarification: bool = False
    clarification: ClarificationRequest | None = None
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    used_repair_call: bool = False


def extract_preserved_tokens(text: str) -> list[str]:
    """Capture exact URLs, emails, and quoted strings that interpretation must not alter."""
    tokens: list[str] = []
    tokens.extend(_URL_RE.findall(text))
    tokens.extend(_EMAIL_RE.findall(text))
    tokens.extend(re.findall(r'"([^"\n]{1,120})"', text))
    return list(dict.fromkeys(tokens))


def extract_raw_prohibition_hints(text: str) -> list[str]:
    """Extract conservative prohibition phrases alongside deterministic WritePolicy denials."""
    hints = [m.group(0).strip().lower() for m in _EXPLICIT_NEG_HINT_RE.finditer(text or "")]
    policy = extract_turn_prohibitions(text or "")
    for cap in policy.denied_capabilities:
        hints.append(f"deny:{cap}")
    return sorted(set(hints))


def base_interpretation(
    original_text: str,
    *,
    channel: Literal["chat", "voice", "today"] = "chat",
    language: str = "auto",
) -> InterpretationRecord:
    """Create a zero-LLM baseline interpretation record for normal turns."""
    return InterpretationRecord(
        original_text=original_text,
        normalized_intent=original_text.strip(),
        language=language,
        channel=channel,
        prohibitions=extract_raw_prohibition_hints(original_text),
        preserved_tokens=extract_preserved_tokens(original_text),
        confidence=1.0,
        used_repair_call=False,
    )


def should_trigger_repair(
    original_text: str,
    *,
    channel: Literal["chat", "voice", "today"] = "chat",
    stt_confidence: float | None = None,
    lead_flagged_ambiguity: bool = False,
) -> bool:
    """Return True strictly when optional repair adds value over lead-integrated parsing."""
    if not interpretation_repair_enabled():
        return False
    text = (original_text or "").strip()
    if not text or len(text) <= 2:
        return False
    if lead_flagged_ambiguity:
        return True
    if channel == "voice" and stt_confidence is not None and stt_confidence < 0.72:
        return True
    if channel == "voice" and bool(_STT_DISFLUENCY_RE.search(text)):
        return True
    return bool(_AMBIGUOUS_PRONOUN_ONLY_RE.match(text))


def _parse_json_object(raw: str) -> dict[str, Any] | None:
    cleaned = (raw or "").strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.I).strip()
    try:
        parsed = json.loads(cleaned)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        return None


def apply_model_interpretation(
    original_text: str,
    payload: dict[str, Any],
    *,
    channel: Literal["chat", "voice", "today"] = "chat",
    language: str = "auto",
) -> InterpretationRecord:
    """Merge untrusted model JSON while keeping server `original_text` & prohibitions immutable."""
    raw_prohibitions = set(extract_raw_prohibition_hints(original_text))
    model_prohibitions = payload.get("prohibitions")
    if isinstance(model_prohibitions, list):
        raw_prohibitions.update(
            str(p).strip().lower() for p in model_prohibitions if str(p).strip()
        )
    preserved = extract_preserved_tokens(original_text)
    normalized = str(payload.get("normalized_intent") or "").strip() or original_text.strip()
    # Guard against accidental loss of explicit URLs/emails during repair.
    missing_preserved = [tok for tok in preserved if tok not in normalized]
    if missing_preserved:
        normalized = original_text.strip()

    clarification_obj: ClarificationRequest | None = None
    needs_clar = bool(payload.get("needs_clarification"))
    if needs_clar:
        q = str(payload.get("clarification_question") or "").strip()
        raw_opts = payload.get("clarification_options")
        opts = (
            [str(o).strip()[:120] for o in raw_opts if str(o).strip()][:5]
            if isinstance(raw_opts, list)
            else []
        )
        if q:
            clarification_obj = ClarificationRequest(question=q[:400], options=opts)
        else:
            needs_clar = False

    def _str_list(key: str) -> list[str]:
        val = payload.get(key)
        return (
            [str(x).strip()[:200] for x in val if str(x).strip()][:20]
            if isinstance(val, list)
            else []
        )

    raw_conf = payload.get("confidence")
    conf = float(raw_conf) if isinstance(raw_conf, (int, float)) else 0.7
    conf = max(0.0, min(1.0, conf))

    return InterpretationRecord(
        original_text=original_text,
        normalized_intent=normalized[:4_000],
        language=str(payload.get("language") or language or "auto")[:24],
        channel=channel,
        entities=_str_list("entities"),
        references=_str_list("references"),
        resolved_dates=_str_list("resolved_dates"),
        prohibitions=sorted(raw_prohibitions),
        preserved_tokens=preserved,
        ambiguities=_str_list("ambiguities"),
        needs_clarification=needs_clar,
        clarification=clarification_obj,
        confidence=conf,
        used_repair_call=True,
    )


RepairLLMCallable = Callable[..., Awaitable[dict[str, Any]]]


async def maybe_repair_degraded_input(
    original_text: str,
    *,
    channel: Literal["chat", "voice", "today"] = "chat",
    stt_confidence: float | None = None,
    lead_flagged_ambiguity: bool = False,
    timezone_name: str = "Asia/Kolkata",
    language: str = "auto",
    recent_references: list[str] | None = None,
    generate: RepairLLMCallable | None = None,
) -> InterpretationRecord:
    """Return baseline interpretation unless degraded STT or high ambiguity triggers repair."""
    baseline = base_interpretation(original_text, channel=channel, language=language)
    if generate is None or not should_trigger_repair(
        original_text,
        channel=channel,
        stt_confidence=stt_confidence,
        lead_flagged_ambiguity=lead_flagged_ambiguity,
    ):
        return baseline

    system_prompt = load_prompt("interpretation_v1")
    refs = json.dumps(recent_references or [], ensure_ascii=False)
    user_prompt = (
        f"Timezone: {timezone_name}\n"
        f"Channel: {channel}\n"
        f"Language hint: {language}\n"
        f"Recent scoped references: {refs}\n"
        + wrap_untrusted_data("raw_user_input", original_text, max_chars=4_000)
    )
    try:
        answer = await generate(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            task_type="classification",
            temperature=0.0,
            max_tokens=400,
            free_only=True,
        )
        parsed = _parse_json_object(str(answer.get("text") or ""))
        if parsed is None:
            return baseline
        return apply_model_interpretation(original_text, parsed, channel=channel, language=language)
    except Exception:
        # Fail safe: preserve raw user text and deterministic prohibitions.
        return baseline
