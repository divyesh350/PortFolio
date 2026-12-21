"""
File: listening.py
Description: Deep module managing multi-turn listening mode ("acknowledge until I say done")
             with durable scoped session state, pending-question preservation, explicit memory
             status reporting, and grounded deterministic synthesis (PRD §4.2a).

Responsibilities:
    - Persist and reload `ListeningState` in `JarvisChatSession.listeningStateJson` (mirrored to
      `contextJson["listeningState"]` + legacy `ackOnlyMode` for backward compatibility and
      pre-0021 snapshot fixtures) strictly scoped by `(tenant_id, owner_id)`.
    - Respect temporary-chat retention by skipping Redis caching and saved-memory reads/writes.
    - Detect start, continue, not-done, quoted-"done", cancel, "answer that now", and completion
      events (with optional override instructions) across English, Hindi/Hinglish, and Gujarati.
    - Wrap memory lookup behind `MemoryFactReader` returning explicit status
      (`ok | empty | disabled | lookup_failed`) so failures never masquerade as empty accounts.
    - Synthesize profile-agnostic answers from verified in-chat notes (honoring latest
      corrections) plus permitted account facts, with zero invented details.
    - Mark pending requests answered strictly after the response commits, keeping retry
      idempotency and a second "done" completely safe.

Dependencies:
    - sqlalchemy.ext.asyncio
    - redis.asyncio
    - app.core.utils (AccountScope, redis_get_str, redis_set_str, scope_redis_key)
    - app.db.models.jarvis (JarvisChatSession)
    - app.services.neural.intent

Used by:
    - app.services.orchestrator
    - app.api.jarvis_routes.chats

Author: w1-listening
Created: 2026-12-21
"""

from __future__ import annotations

import contextlib
import json
import logging
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Literal

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import (
    AccountScope,
    redis_get_str,
    redis_set_str,
    scope_redis_key,
)
from app.db.models.jarvis import JarvisChatSession
from app.services.neural.intent import (
    extract_done_override,
    extract_prohibitions,
    is_ack_only_request,
    is_answer_now_signal,
    is_cancel_listening_signal,
    is_done_signal,
    is_not_done_signal,
    is_pending_question,
    is_profile_recall_question,
    is_send_or_submit_action_request,
)

logger = logging.getLogger(__name__)

LISTENING_STATE_VERSION = 1
LISTENING_CACHE_TTL_SEC = 7200
MAX_PENDING_QUESTIONS = 20
MAX_LISTENING_NOTES = 20
MAX_NOTE_CHARS = 1200

MemoryLookupStatus = Literal["ok", "empty", "disabled", "lookup_failed"]
ListeningEventKind = Literal[
    "none",
    "start",
    "continue",
    "not_done",
    "answer_now",
    "complete",
    "cancel",
]

MemoryFactReader = Callable[..., Awaitable[list[dict[str, Any]]]]

_HI_GU_DONE_RE = re.compile(
    r"^\s*(?:ho\s+gaya|hogaya|bas\s+(?:ho\s+gaya|itna\s+hi)|thayu|thai\s+gayu|patyu|chale\s+ab\s+batao)\s*[.!]*\s*$",
    re.IGNORECASE,
)
_CORRECTION_MARKER_RE = re.compile(
    r"\b(?:actually|correction|instead\s+of|not\s+anymore|now\s+i\s+(?:work|live|am)|updated?\s+my)\b",
    re.IGNORECASE,
)
_NEGATED_OLD_TOKEN_RE = re.compile(r"\bnot\s+([a-z0-9][a-z0-9_-]{2,})\b", re.IGNORECASE)
_QUESTION_CLAUSE_SPLIT_RE = re.compile(r"\s*(?:\u2014|\u2013|--|(?<=[.!;])\s+)\s*")
_META_WAIT_PREFIX_RE = re.compile(
    r"^(?:wait[, ]+)?(?:i(?:'m|\s+am)\s+not\s+(?:done|finished)(?:\s+yet)?|"
    r"not\s+(?:done|finished)(?:\s+yet)?|abhi\s+done\s+nahi|"
    r"done\s+nahi\s+hua|don'?t\s+stop\s+yet)[, .:\-\u2014]*",
    re.IGNORECASE,
)
_CAREER_FILTER_RE = re.compile(
    r"\b(?:career|work|job|role|company|engineer|designer|developer|goal|resume|résumé)\b",
    re.IGNORECASE,
)
_ANSWER_NOW_ORDINAL_RE = re.compile(
    r"\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|\d+)\b",
    re.IGNORECASE,
)
_ORDINAL_INDEX = {
    "first": 1,
    "1st": 1,
    "second": 2,
    "2nd": 2,
    "third": 3,
    "3rd": 3,
    "fourth": 4,
    "4th": 4,
    "fifth": 5,
    "5th": 5,
}
_CAREER_SCOPE_KEYWORDS = frozenset(
    {
        "career",
        "work",
        "job",
        "role",
        "roles",
        "company",
        "engineer",
        "designer",
        "developer",
        "goal",
        "goals",
        "experience",
    }
)
_STOPWORDS = frozenset(
    {
        "the",
        "and",
        "for",
        "with",
        "that",
        "this",
        "what",
        "when",
        "where",
        "who",
        "how",
        "why",
        "are",
        "was",
        "were",
        "have",
        "has",
        "had",
        "you",
        "your",
        "about",
        "from",
        "into",
        "does",
        "did",
        "can",
        "could",
        "should",
        "would",
        "tell",
        "show",
        "give",
        "please",
        "also",
        "know",
        "self",
        "myself",
        "abt",
        "saved",
        "mera",
        "mere",
        "profile",
        "baare",
        "mein",
        "kya",
        "pata",
        "hai",
        "jaante",
    }
)


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _listening_redis_key(scope: AccountScope, session_id: str) -> str:
    return scope_redis_key(scope, f"session:listening:{session_id}")


@dataclass(frozen=True, slots=True)
class PendingQuestion:
    """Single deferred question or request captured during a listening period."""

    id: str
    message_id: str | None
    text: str
    created_at: str
    is_action_request: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "messageId": self.message_id,
            "text": self.text,
            "createdAt": self.created_at,
            "isActionRequest": self.is_action_request,
        }

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> PendingQuestion | None:
        text = str(raw.get("text") or "").strip()
        if not text:
            return None
        return cls(
            id=str(raw.get("id") or "q1"),
            message_id=str(raw["messageId"]) if raw.get("messageId") else None,
            text=text[:MAX_NOTE_CHARS],
            created_at=str(raw.get("createdAt") or _utc_now_iso()),
            is_action_request=bool(raw.get("isActionRequest")),
        )


@dataclass(frozen=True, slots=True)
class ListeningNote:
    """Bounded reference to a context statement shared during listening."""

    message_id: str | None
    text: str
    created_at: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "messageId": self.message_id,
            "text": self.text,
            "createdAt": self.created_at,
        }

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> ListeningNote | None:
        text = str(raw.get("text") or "").strip()
        if not text:
            return None
        return cls(
            message_id=str(raw["messageId"]) if raw.get("messageId") else None,
            text=text[:MAX_NOTE_CHARS],
            created_at=str(raw.get("createdAt") or _utc_now_iso()),
        )


@dataclass(frozen=True, slots=True)
class ListeningState:
    """Durable per-session listening mode state stored in `listeningStateJson`."""

    active: bool = False
    status: str = "idle"  # idle | listening | completed | cancelled
    opening_message_id: str | None = None
    opening_text: str = ""
    pending_questions: tuple[PendingQuestion, ...] = ()
    notes: tuple[ListeningNote, ...] = ()
    constraints: tuple[str, ...] = ()
    privacy_limits: tuple[str, ...] = ()
    action_limits: tuple[str, ...] = ()
    last_answered_turn_key: str | None = None
    completed_at: str | None = None
    updated_at: str = field(default_factory=_utc_now_iso)

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": LISTENING_STATE_VERSION,
            "active": self.active,
            "status": self.status,
            "openingMessageId": self.opening_message_id,
            "openingText": self.opening_text[:MAX_NOTE_CHARS],
            "pendingQuestions": [q.to_dict() for q in self.pending_questions],
            "notes": [n.to_dict() for n in self.notes],
            "constraints": list(self.constraints),
            "privacyLimits": list(self.privacy_limits),
            "actionLimits": list(self.action_limits),
            "lastAnsweredTurnKey": self.last_answered_turn_key,
            "completedAt": self.completed_at,
            "updatedAt": self.updated_at,
        }

    def to_public_dict(self) -> dict[str, Any] | None:
        """Compact UI payload for composer indicator and session listings."""
        if not self.active and not self.pending_questions and self.status == "idle":
            return None
        return {
            "active": self.active,
            "status": self.status,
            "pendingCount": len(self.pending_questions),
            "pendingQuestions": [
                {
                    "id": q.id,
                    "messageId": q.message_id,
                    "text": q.text,
                    "createdAt": q.created_at,
                }
                for q in self.pending_questions
            ],
            "constraints": list(self.constraints),
            "privacyLimits": list(self.privacy_limits),
            "actionLimits": list(self.action_limits),
        }

    @classmethod
    def from_dict(cls, raw: dict[str, Any] | None) -> ListeningState:
        if not isinstance(raw, dict):
            return cls()
        questions = tuple(
            q
            for item in (raw.get("pendingQuestions") or [])
            if isinstance(item, dict) and (q := PendingQuestion.from_dict(item)) is not None
        )
        notes = tuple(
            n
            for item in (raw.get("notes") or [])
            if isinstance(item, dict) and (n := ListeningNote.from_dict(item)) is not None
        )
        return cls(
            active=bool(raw.get("active")),
            status=str(raw.get("status") or ("listening" if raw.get("active") else "idle")),
            opening_message_id=str(raw["openingMessageId"])
            if raw.get("openingMessageId")
            else None,
            opening_text=str(raw.get("openingText") or ""),
            pending_questions=questions,
            notes=notes,
            constraints=tuple(str(c) for c in (raw.get("constraints") or []) if c),
            privacy_limits=tuple(str(c) for c in (raw.get("privacyLimits") or []) if c),
            action_limits=tuple(str(c) for c in (raw.get("actionLimits") or []) if c),
            last_answered_turn_key=str(raw["lastAnsweredTurnKey"])
            if raw.get("lastAnsweredTurnKey")
            else None,
            completed_at=str(raw["completedAt"]) if raw.get("completedAt") else None,
            updated_at=str(raw.get("updatedAt") or _utc_now_iso()),
        )


@dataclass(frozen=True, slots=True)
class ListeningEvent:
    """Parsed control event produced from one user utterance."""

    kind: ListeningEventKind
    override_instruction: str | None = None
    captured_question: str | None = None
    is_action_request: bool = False
    target_ordinal: int | None = None


@dataclass(frozen=True, slots=True)
class MemoryLookupResult:
    """Explicit result from `MemoryFactReader` preserving failure vs empty distinction."""

    status: MemoryLookupStatus
    facts: tuple[dict[str, Any], ...] = ()
    error: str | None = None


def serialize_listening_state_from_session(session: JarvisChatSession) -> dict[str, Any] | None:
    """Extract public UI `listeningState` payload from a loaded `JarvisChatSession` row."""
    raw = getattr(session, "listeningStateJson", None)
    if not isinstance(raw, dict):
        ctx = getattr(session, "contextJson", None)
        if isinstance(ctx, dict) and isinstance(ctx.get("listeningState"), dict):
            raw = ctx["listeningState"]
        elif isinstance(ctx, dict) and ctx.get("ackOnlyMode"):
            return ListeningState(active=True, status="listening").to_public_dict()
        else:
            return None
    return ListeningState.from_dict(raw).to_public_dict()


def _extract_embedded_question(prompt: str) -> str | None:
    """Extract an actionable question clause from a mixed meta/question turn."""
    clean = (prompt or "").strip()
    if not clean:
        return None
    # Handle "Wait, I am not done yet — also what do you know about my profile?"
    parts = [p.strip() for p in _QUESTION_CLAUSE_SPLIT_RE.split(clean) if p.strip()]
    for part in reversed(parts):
        stripped = _META_WAIT_PREFIX_RE.sub("", part).strip(" ,:-")
        if not stripped:
            continue
        if is_send_or_submit_action_request(stripped):
            return stripped
        if is_pending_question(stripped):
            return stripped
    # Fallback when meta text and question are joined without a separator.
    stripped_full = _META_WAIT_PREFIX_RE.sub("", clean).strip(" ,:-")
    if stripped_full and is_pending_question(stripped_full):
        return stripped_full
    if is_send_or_submit_action_request(clean):
        return clean
    if is_pending_question(clean):
        return clean
    return None


def detect_listening_event(prompt: str, *, active: bool) -> ListeningEvent:
    """Classify one user message relative to whether listening mode is currently active."""
    clean = (prompt or "").strip()
    if not clean:
        return ListeningEvent(kind="none")

    if not active:
        if is_ack_only_request(clean):
            embedded = _extract_embedded_question(clean)
            # Only treat an embedded clause as a pending question if it isn't the wait instruction itself.
            if embedded and is_ack_only_request(embedded) and "?" not in embedded:
                embedded = None
            return ListeningEvent(
                kind="start",
                captured_question=embedded,
                is_action_request=bool(embedded and is_send_or_submit_action_request(embedded)),
            )
        return ListeningEvent(kind="none")

    if is_cancel_listening_signal(clean):
        return ListeningEvent(kind="cancel")

    if is_answer_now_signal(clean):
        ord_m = _ANSWER_NOW_ORDINAL_RE.search(clean)
        target_ord: int | None = None
        if ord_m:
            tok = ord_m.group(1).lower()
            target_ord = int(tok) if tok.isdigit() else _ORDINAL_INDEX.get(tok)
        return ListeningEvent(kind="answer_now", target_ordinal=target_ord)

    if is_not_done_signal(clean):
        embedded = _extract_embedded_question(clean)
        return ListeningEvent(
            kind="not_done",
            captured_question=embedded,
            is_action_request=bool(embedded and is_send_or_submit_action_request(embedded)),
        )

    if is_done_signal(clean) or _HI_GU_DONE_RE.match(clean):
        return ListeningEvent(kind="complete", override_instruction=extract_done_override(clean))

    # Reject quoted "done" examples as completion; keep listening active.
    if re.search(r"""["'\u2018\u2019\u201c\u201d]done["'\u2018\u2019\u201c\u201d]""", clean, re.I):
        embedded = _extract_embedded_question(clean)
        return ListeningEvent(
            kind="not_done",
            captured_question=embedded,
            is_action_request=bool(embedded and is_send_or_submit_action_request(embedded)),
        )

    if is_send_or_submit_action_request(clean):
        return ListeningEvent(kind="continue", captured_question=clean, is_action_request=True)

    if is_pending_question(clean):
        return ListeningEvent(kind="continue", captured_question=clean, is_action_request=False)

    return ListeningEvent(kind="continue")


def _merge_limits(existing: tuple[str, ...], added: list[str]) -> tuple[str, ...]:
    merged = list(existing)
    for item in added:
        if item and item not in merged:
            merged.append(item)
    return tuple(merged)


def _derive_limits_from_prompt(
    prompt: str,
    *,
    is_temporary: bool,
    memory_enabled: bool,
) -> tuple[list[str], list[str], list[str]]:
    prohibitions = extract_prohibitions(prompt)
    constraints = [p for p in prohibitions if p != "ack_only"]
    privacy_limits: list[str] = []
    action_limits: list[str] = []
    if "no_write" in prohibitions:
        privacy_limits.append("no_memory_write")
        action_limits.append("no_write")
    if is_temporary:
        privacy_limits.append("temporary_chat")
    if not memory_enabled:
        privacy_limits.append("memory_disabled")
    if "no_apply" in prohibitions:
        action_limits.append("no_apply")
    if "no_send_email" in prohibitions:
        action_limits.append("no_send_email")
    return constraints, privacy_limits, action_limits


def _strip_superseded_notes(notes: tuple[ListeningNote, ...]) -> list[ListeningNote]:
    """Drop earlier in-chat notes explicitly superseded by a later correction note."""
    if len(notes) <= 1:
        return list(notes)
    superseded_indices: set[int] = set()
    for later_idx, later in enumerate(notes):
        if not _CORRECTION_MARKER_RE.search(later.text):
            continue
        negated = {m.group(1).lower() for m in _NEGATED_OLD_TOKEN_RE.finditer(later.text)}
        later_words = {
            w
            for w in re.findall(r"[a-z0-9]+", later.text.lower())
            if len(w) >= 4 and w not in _STOPWORDS
        }
        for prev_idx in range(later_idx):
            prev_low = notes[prev_idx].text.lower()
            prev_words = {
                w for w in re.findall(r"[a-z0-9]+", prev_low) if len(w) >= 4 and w not in _STOPWORDS
            }
            if (negated and any(tok in prev_low for tok in negated)) or (
                len(prev_words & later_words) >= 2
            ):
                superseded_indices.add(prev_idx)
    return [n for idx, n in enumerate(notes) if idx not in superseded_indices]


def resolve_listening_request(
    state: ListeningState,
    *,
    override_instruction: str | None = None,
    target_ordinal: int | None = None,
) -> tuple[str | None, list[PendingQuestion], bool]:
    """Resolve the active question(s) to answer upon completion or `answer_now`.

    Returns `(effective_prompt, selected_questions, is_action_only)`.
    """
    override = (override_instruction or "").strip()
    if override:
        return override, list(state.pending_questions), False

    if not state.pending_questions:
        return None, [], False

    if target_ordinal is not None and 1 <= target_ordinal <= len(state.pending_questions):
        selected = [state.pending_questions[target_ordinal - 1]]
    else:
        selected = list(state.pending_questions)

    info_questions = [q for q in selected if not q.is_action_request]
    action_questions = [q for q in selected if q.is_action_request]
    if not info_questions and action_questions:
        return None, selected, True

    combined = "\n".join(q.text for q in info_questions)
    return combined, selected, False


async def read_memory_facts(
    reader: MemoryFactReader,
    db: AsyncSession,
    *,
    scope: AccountScope,
    query: str,
    memory_enabled: bool,
    is_temporary: bool,
    limit: int = 40,
) -> MemoryLookupResult:
    """Invoke `MemoryFactReader` while preserving explicit `ok | empty | disabled | lookup_failed`."""
    if is_temporary or not memory_enabled:
        return MemoryLookupResult(status="disabled", facts=())
    try:
        rows = await reader(db, scope=scope, query=query, limit=limit)
    except Exception as exc:
        logger.warning("Structured memory lookup failed: %s", type(exc).__name__)
        return MemoryLookupResult(status="lookup_failed", facts=(), error=type(exc).__name__)
    clean_rows = tuple(rows or ())
    if not clean_rows:
        return MemoryLookupResult(status="empty", facts=())
    return MemoryLookupResult(status="ok", facts=clean_rows)


def filter_facts_for_query(
    facts: tuple[dict[str, Any], ...] | list[dict[str, Any]],
    query: str,
) -> list[dict[str, Any]]:
    """Keep facts matching an explicit narrow query (e.g. career/goal), else return all."""
    if not facts:
        return []
    low = (query or "").lower()
    if not low or is_profile_recall_question(low):
        # Narrow only if the prompt explicitly names a focused topic like "design goal".
        if re.search(r"\b(?:only\s+summarize|career|goal)\b", low) and not re.search(
            r"\b(?:my\s+self|myself|about\s+me|profile|everything)\b", low
        ):
            narrowed = [
                f
                for f in facts
                if _CAREER_FILTER_RE.search(
                    f"{f.get('subjectKey') or ''} {f.get('category') or ''} {f.get('title') or ''} {f.get('content') or ''}"
                )
            ]
            if narrowed:
                return narrowed
        return list(facts)
    q_tokens = {w for w in re.findall(r"[a-z0-9]+", low) if len(w) >= 3 and w not in _STOPWORDS}
    if not q_tokens:
        return list(facts)
    if q_tokens & _CAREER_SCOPE_KEYWORDS and ("only" in low or "career" in low or "goal" in low):
        hits = [
            f
            for f in facts
            if (
                q_tokens
                & set(
                    re.findall(
                        r"[a-z0-9]+",
                        f"{f.get('subjectKey') or ''} {f.get('category') or ''} {f.get('title') or ''} {f.get('content') or ''}".lower(),
                    )
                )
            )
            or (
                "career" in q_tokens
                and _CAREER_FILTER_RE.search(f"{f.get('category') or ''} {f.get('content') or ''}")
            )
        ]
        if hits:
            return hits
    return list(facts)


def synthesize_listening_answer(
    *,
    effective_prompt: str,
    memory_result: MemoryLookupResult,
    chat_notes: list[ListeningNote],
    is_temporary: bool,
    memory_enabled: bool,
    is_action_only: bool = False,
) -> str:
    """Build a truthful, profile-agnostic answer for deterministic completion turns."""
    if is_action_only:
        return (
            "Done listening. I didn't send any email, submit any form, or save anything to memory. "
            "Pending actions still require your explicit approval in the UI."
        )

    verified_facts = (
        filter_facts_for_query(memory_result.facts, effective_prompt)
        if memory_result.status == "ok"
        else []
    )
    fact_texts = [
        str(f.get("content") or "").strip()
        for f in verified_facts
        if str(f.get("content") or "").strip()
    ]
    note_texts = [n.text.strip() for n in chat_notes if n.text.strip()]

    parts: list[str] = []
    if memory_result.status == "disabled":
        if is_temporary:
            parts.append("This is a temporary chat, so saved memory is off and nothing is stored.")
        elif not memory_enabled:
            parts.append("Memory is off for this chat, so I didn't check or save profile memory.")
        if note_texts:
            parts.append("From what you shared in this chat: " + " ".join(note_texts))
        else:
            parts.append("You haven't shared any profile details in this chat yet.")
        return " ".join(parts)

    if memory_result.status == "lookup_failed":
        parts.append(
            "I couldn't check your saved memory right now, so I'm only using what you shared in this chat."
        )
        if note_texts:
            parts.append("From what you shared in this chat: " + " ".join(note_texts))
        return " ".join(parts)

    if memory_result.status == "empty" and not note_texts:
        return (
            "You haven't shared any profile details in this chat yet, "
            "and I don't have a saved profile available here."
        )

    if fact_texts:
        parts.append("Based on your saved profile: " + " ".join(fact_texts))
    if note_texts:
        parts.append("From what you shared in this chat: " + " ".join(note_texts))
    if memory_result.status == "empty" and note_texts:
        parts.append("I don't have a saved profile available here yet.")
    return " ".join(parts)


class ListeningSession:
    """Scoped manager for `JarvisChatSession.listeningStateJson` and turn transitions."""

    def __init__(
        self,
        db: AsyncSession,
        redis_client: Redis | None,
        *,
        scope: AccountScope,
        session_id: str | None,
        is_temporary: bool = False,
        memory_enabled: bool = True,
    ) -> None:
        self.db = db
        self.redis_client = redis_client
        self.scope = scope
        self.session_id = session_id
        self.is_temporary = is_temporary
        self.memory_enabled = memory_enabled

    async def _fetch_scoped_row(self) -> JarvisChatSession | None:
        if not self.session_id:
            return None
        row = (
            await self.db.execute(
                select(JarvisChatSession).where(
                    JarvisChatSession.id == self.session_id,
                    JarvisChatSession.tenantId == self.scope.tenant_id,
                    JarvisChatSession.ownerId == self.scope.owner_id,
                )
            )
        ).scalar_one_or_none()
        return row

    async def load(self) -> ListeningState:
        """Load scoped listening state, preferring DB on cold cache and skipping Redis if temp."""
        if not self.session_id:
            return ListeningState()
        if not self.is_temporary and self.redis_client is not None:
            cached = await redis_get_str(
                self.redis_client, _listening_redis_key(self.scope, self.session_id)
            )
            if cached:
                with contextlib.suppress(json.JSONDecodeError, TypeError):
                    parsed = json.loads(cached)
                    if isinstance(parsed, dict):
                        return ListeningState.from_dict(parsed)

        row = await self._fetch_scoped_row()
        if row is None:
            return ListeningState()
        raw = getattr(row, "listeningStateJson", None)
        if not isinstance(raw, dict):
            ctx = getattr(row, "contextJson", None)
            if isinstance(ctx, dict) and isinstance(ctx.get("listeningState"), dict):
                raw = ctx["listeningState"]
            elif isinstance(ctx, dict) and ctx.get("ackOnlyMode"):
                return ListeningState(active=True, status="listening")
            else:
                return ListeningState()
        state = ListeningState.from_dict(raw)
        if not self.is_temporary and self.redis_client is not None:
            await redis_set_str(
                self.redis_client,
                _listening_redis_key(self.scope, self.session_id),
                json.dumps(state.to_dict(), default=str),
                ex=LISTENING_CACHE_TTL_SEC,
            )
        return state

    async def save(
        self,
        state: ListeningState,
        *,
        session_ctx: dict[str, Any] | None = None,
        commit: bool = False,
    ) -> dict[str, Any]:
        """Persist `ListeningState` to `listeningStateJson`, `contextJson`, and scoped Redis."""
        payload = state.to_dict()
        updated_ctx = dict(session_ctx) if session_ctx is not None else {}
        updated_ctx["ackOnlyMode"] = state.active
        updated_ctx["listeningState"] = payload

        if not self.session_id:
            return updated_ctx

        row = await self._fetch_scoped_row()
        if row is not None:
            row.listeningStateJson = payload
            existing_ctx = dict(row.contextJson) if isinstance(row.contextJson, dict) else {}
            merged_ctx = {**existing_ctx, **updated_ctx}
            row.contextJson = merged_ctx
            updated_ctx = merged_ctx
            await self.db.flush()
            if commit:
                await self.db.commit()

        if not self.is_temporary and self.redis_client is not None:
            await redis_set_str(
                self.redis_client,
                _listening_redis_key(self.scope, self.session_id),
                json.dumps(payload, default=str),
                ex=LISTENING_CACHE_TTL_SEC,
            )
        return updated_ctx

    def apply_start(
        self,
        state: ListeningState,
        *,
        prompt: str,
        message_id: str | None,
        event: ListeningEvent,
    ) -> ListeningState:
        """Start or refresh listening mode while preserving any prior explicit prohibitions."""
        now = _utc_now_iso()
        c_add, p_add, a_add = _derive_limits_from_prompt(
            prompt, is_temporary=self.is_temporary, memory_enabled=self.memory_enabled
        )
        pending = list(state.pending_questions) if state.active else []
        if event.captured_question:
            q_id = message_id or f"q{len(pending) + 1}"
            pending.append(
                PendingQuestion(
                    id=q_id,
                    message_id=message_id,
                    text=event.captured_question[:MAX_NOTE_CHARS],
                    created_at=now,
                    is_action_request=event.is_action_request,
                )
            )
        notes = list(state.notes) if state.active else []
        return ListeningState(
            active=True,
            status="listening",
            opening_message_id=message_id or state.opening_message_id,
            opening_text=prompt[:MAX_NOTE_CHARS],
            pending_questions=tuple(pending[-MAX_PENDING_QUESTIONS:]),
            notes=tuple(notes[-MAX_LISTENING_NOTES:]),
            constraints=_merge_limits(state.constraints if state.active else (), c_add),
            privacy_limits=_merge_limits(state.privacy_limits if state.active else (), p_add),
            action_limits=_merge_limits(state.action_limits if state.active else (), a_add),
            last_answered_turn_key=state.last_answered_turn_key,
            completed_at=None,
            updated_at=now,
        )

    def apply_listening_turn(
        self,
        state: ListeningState,
        *,
        prompt: str,
        message_id: str | None,
        event: ListeningEvent,
    ) -> ListeningState:
        """Record a pending question or bounded note without leaving listening mode."""
        now = _utc_now_iso()
        c_add, p_add, a_add = _derive_limits_from_prompt(
            prompt, is_temporary=self.is_temporary, memory_enabled=self.memory_enabled
        )
        pending = list(state.pending_questions)
        notes = list(state.notes)
        if event.captured_question:
            q_id = message_id or f"q{len(pending) + 1}"
            pending.append(
                PendingQuestion(
                    id=q_id,
                    message_id=message_id,
                    text=event.captured_question[:MAX_NOTE_CHARS],
                    created_at=now,
                    is_action_request=event.is_action_request,
                )
            )
        elif event.kind == "continue" and not re.search(
            r"\bno\s+question(?:\s+yet)?\b", prompt, re.IGNORECASE
        ):
            notes.append(
                ListeningNote(
                    message_id=message_id,
                    text=prompt[:MAX_NOTE_CHARS],
                    created_at=now,
                )
            )
        return ListeningState(
            active=True,
            status="listening",
            opening_message_id=state.opening_message_id,
            opening_text=state.opening_text,
            pending_questions=tuple(pending[-MAX_PENDING_QUESTIONS:]),
            notes=tuple(notes[-MAX_LISTENING_NOTES:]),
            constraints=_merge_limits(state.constraints, c_add),
            privacy_limits=_merge_limits(state.privacy_limits, p_add),
            action_limits=_merge_limits(state.action_limits, a_add),
            last_answered_turn_key=state.last_answered_turn_key,
            completed_at=None,
            updated_at=now,
        )

    def mark_answered(
        self,
        state: ListeningState,
        *,
        answered_questions: list[PendingQuestion],
        turn_key: str | None,
        close_listening: bool = True,
    ) -> ListeningState:
        """Build the post-commit state marking resolved question(s) answered."""
        now = _utc_now_iso()
        answered_ids = {q.id for q in answered_questions}
        remaining = (
            ()
            if close_listening
            else tuple(q for q in state.pending_questions if q.id not in answered_ids)
        )
        still_active = bool(remaining) if not close_listening else False
        return ListeningState(
            active=still_active,
            status="listening" if still_active else "completed",
            opening_message_id=state.opening_message_id if still_active else None,
            opening_text=state.opening_text if still_active else "",
            pending_questions=remaining,
            notes=state.notes if still_active else (),
            constraints=state.constraints if still_active else (),
            privacy_limits=state.privacy_limits if still_active else (),
            action_limits=state.action_limits if still_active else (),
            last_answered_turn_key=turn_key,
            completed_at=None if still_active else now,
            updated_at=now,
        )

    def build_cancelled(self, state: ListeningState) -> ListeningState:
        """Clear pending questions and close listening mode cleanly."""
        return ListeningState(
            active=False,
            status="cancelled",
            opening_message_id=None,
            opening_text="",
            pending_questions=(),
            notes=(),
            constraints=(),
            privacy_limits=(),
            action_limits=(),
            last_answered_turn_key=state.last_answered_turn_key,
            completed_at=_utc_now_iso(),
            updated_at=_utc_now_iso(),
        )

    def active_notes(self, state: ListeningState) -> list[ListeningNote]:
        """Return in-chat notes with earlier superseded statements removed."""
        return _strip_superseded_notes(state.notes)
