"""
File: session_context.py
Description: Persistent per-session conversational state & entity/reference resolver
             for JARVIS Neural Core across Chat and Voice turns.

Responsibilities:
    - Maintain strict per-session isolation for listed items, focused entity,
      pagination cursors, and shared media playback state in `JarvisChatSession.contextJson`
      plus warm Redis cache (`jarvis:session:ctx:{session_id}`).
    - Resolve ordinal ("second one", "2nd task", "doosra", "last") and pronominal
      ("it", "that one", "usko") references back to exact database IDs without
      hallucinating or leaking across sessions.

Dependencies:
    - sqlalchemy
    - redis.asyncio

Used by:
    - app.services.orchestrator
    - app.api.jarvis

Author: Divyesh
Created: 2026-12-17
"""

from __future__ import annotations

import contextlib
import json
import re
import time
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import redis_get_str, redis_set_str
from app.db.models.jarvis import JarvisChatSession

SESSION_CTX_TTL_SEC = 7200  # 2 hours warm cache; DB copy endures across restarts

_ORDINAL_WORDS: dict[str, int] = {
    "first": 1,
    "1st": 1,
    "one": 1,
    "pehla": 1,
    "pehle": 1,
    "pahla": 1,
    "second": 2,
    "2nd": 2,
    "two": 2,
    "doosra": 2,
    "doosre": 2,
    "dusra": 2,
    "dusre": 2,
    "third": 3,
    "3rd": 3,
    "three": 3,
    "teesra": 3,
    "teesre": 3,
    "tisra": 3,
    "fourth": 4,
    "4th": 4,
    "chautha": 4,
    "fifth": 5,
    "5th": 5,
    "panchva": 5,
    "sixth": 6,
    "6th": 6,
    "seventh": 7,
    "7th": 7,
    "eighth": 8,
    "8th": 8,
    "ninth": 9,
    "9th": 9,
    "tenth": 10,
    "10th": 10,
}

_ORDINAL_PATTERN = re.compile(
    r"\b(?:the\s+)?("
    + "|".join(sorted(_ORDINAL_WORDS, key=len, reverse=True))
    + r"|last|aakhiri|#[1-9]\d?)\b"
    r"(?:\s+(?:one|task|reminder|goal|habit|project|job|role|item|wale|wala|waale))?"
    r"|\b(?:task|item|reminder|goal|habit|project|job|role)\s+#?([1-9]\d?)\b",
    re.IGNORECASE,
)

_PRONOUN_REF_RE = re.compile(
    r"\b(?:it|its|that one|this one|that task|this task|that reminder|this reminder|"
    r"that goal|this goal|that project|this project|that job|this job|"
    r"usko|isko|iske|uske|ise|use|the selected|same one)\b",
    re.IGNORECASE,
)


def session_ctx_redis_key(session_id: str) -> str:
    """Return Redis key isolating entity context by `session_id`."""
    return f"jarvis:session:ctx:{session_id}"


async def load_session_context(
    db: AsyncSession | None,
    redis_client: Redis | None,
    session_id: str | None,
) -> dict[str, Any]:
    """Load isolated session entity context from Redis or DB `JarvisChatSession.contextJson`."""
    if not session_id:
        return {}

    raw = await redis_get_str(redis_client, session_ctx_redis_key(session_id))
    if raw:
        with contextlib.suppress(json.JSONDecodeError, TypeError):
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return parsed

    if db is not None:
        with contextlib.suppress(Exception):
            row = (
                await db.execute(
                    select(JarvisChatSession).where(JarvisChatSession.id == session_id)
                )
            ).scalar_one_or_none()
            if row is not None and isinstance(getattr(row, "contextJson", None), dict):
                ctx = dict(row.contextJson)
                await redis_set_str(
                    redis_client,
                    session_ctx_redis_key(session_id),
                    json.dumps(ctx, default=str),
                    ex=SESSION_CTX_TTL_SEC,
                )
                return ctx
    return {}


async def save_session_context(
    db: AsyncSession | None,
    redis_client: Redis | None,
    session_id: str | None,
    context: dict[str, Any],
) -> None:
    """Persist isolated session entity context to Redis and `JarvisChatSession.contextJson`."""
    if not session_id:
        return
    clean_ctx = {**context, "updatedAtEpoch": int(time.time())}
    await redis_set_str(
        redis_client,
        session_ctx_redis_key(session_id),
        json.dumps(clean_ctx, default=str),
        ex=SESSION_CTX_TTL_SEC,
    )
    if db is not None:
        with contextlib.suppress(Exception):
            row = (
                await db.execute(
                    select(JarvisChatSession).where(JarvisChatSession.id == session_id)
                )
            ).scalar_one_or_none()
            if row is not None:
                row.contextJson = clean_ctx
                await db.flush()


def extract_ordinal_index(prompt: str, total_items: int) -> int | None:
    """Extract 0-based index from ordinal phrases ('second one', '#2', 'last', 'task 3')."""
    if total_items <= 0:
        return None
    m = _ORDINAL_PATTERN.search((prompt or "").lower())
    if not m:
        return None
    tok = (m.group(1) or m.group(2) or "").strip().lower()
    if tok in ("last", "aakhiri"):
        return total_items - 1
    if tok.startswith("#"):
        idx = int(tok[1:]) - 1
        return idx if 0 <= idx < total_items else -1
    if tok.isdigit():
        idx = int(tok) - 1
        return idx if 0 <= idx < total_items else -1
    val = _ORDINAL_WORDS.get(tok)
    if val is None:
        return None
    idx = val - 1
    return idx if 0 <= idx < total_items else -1


def resolve_referenced_entity(
    prompt: str,
    session_ctx: dict[str, Any],
    *,
    preferred_kind: str | None = None,
) -> dict[str, Any]:
    """
    Resolve which entity item the user is referring to in the current session.

    Returns:
        - `{"status": "resolved", "item": dict, "kind": str}`
        - `{"status": "out_of_range", "count": int, "kind": str}`
        - `{"status": "none"}`
    """
    items_by_kind = session_ctx.get("lists")
    if not isinstance(items_by_kind, dict):
        items_by_kind = {}

    active_kind = preferred_kind or str(session_ctx.get("activeListKind") or "")
    items = list(items_by_kind.get(active_kind) or []) if active_kind else []
    focused = session_ctx.get("focusedEntity")
    if not isinstance(focused, dict):
        focused = None

    # 1. Explicit ordinal ("tell me about the second one", "task 3", "last")
    if items:
        idx = extract_ordinal_index(prompt, len(items))
        if idx is not None:
            if idx < 0 or idx >= len(items):
                return {"status": "out_of_range", "count": len(items), "kind": active_kind}
            chosen = items[idx]
            if isinstance(chosen, dict):
                return {"status": "resolved", "item": chosen, "kind": active_kind, "index": idx}

    # 2. Focused entity via pronoun ("reschedule it to tomorrow morning", "which project is it in?")
    if _PRONOUN_REF_RE.search(prompt or ""):
        if focused and (not preferred_kind or focused.get("kind") == preferred_kind):
            return {
                "status": "resolved",
                "item": focused,
                "kind": str(focused.get("kind") or active_kind),
            }
        if len(items) == 1 and isinstance(items[0], dict):
            return {"status": "resolved", "item": items[0], "kind": active_kind, "index": 0}

    # 3. Title substring match inside current active list
    clean_p = (prompt or "").lower().strip()
    if items and len(clean_p) >= 3:
        for idx, it in enumerate(items):
            if not isinstance(it, dict):
                continue
            title = str(it.get("title") or "").strip().lower()
            if title and len(title) >= 4 and title in clean_p:
                return {"status": "resolved", "item": it, "kind": active_kind, "index": idx}

    return {"status": "none"}


def record_listed_entities(
    session_ctx: dict[str, Any],
    *,
    kind: str,
    items: list[dict[str, Any]],
    filters: dict[str, Any] | None = None,
    total: int | None = None,
    offset: int = 0,
) -> dict[str, Any]:
    """Update session context with a freshly listed slice of entities."""
    updated = dict(session_ctx)
    lists = dict(updated.get("lists") or {})
    lists[kind] = items[:50]
    updated["lists"] = lists
    updated["activeListKind"] = kind
    updated["pagination"] = {
        "kind": kind,
        "offset": offset,
        "total": total if total is not None else len(items),
        "filters": filters or {},
    }
    if len(items) == 1:
        updated["focusedEntity"] = {**items[0], "kind": kind}
    return updated


def record_focused_entity(
    session_ctx: dict[str, Any],
    *,
    kind: str,
    item: dict[str, Any],
) -> dict[str, Any]:
    """Set the single active entity in session context for pronoun follow-ups."""
    updated = dict(session_ctx)
    updated["focusedEntity"] = {**item, "kind": kind}
    return updated


def update_media_state(
    session_ctx: dict[str, Any],
    patch: dict[str, Any],
) -> dict[str, Any]:
    """Merge playback state changes (`status`, `title`, `videoId`, `volume`, `queue`) into session."""
    updated = dict(session_ctx)
    current = dict(updated.get("activeMedia") or {})
    current.update(patch)
    updated["activeMedia"] = current
    return updated


def format_session_context_for_prompt(session_ctx: dict[str, Any]) -> str:
    """Render concise deterministic session entity bindings for LLM prompt grounding."""
    if not session_ctx:
        return ""
    lines: list[str] = []
    focused = session_ctx.get("focusedEntity")
    if isinstance(focused, dict) and focused.get("id"):
        lines.append(
            f"Currently focused {focused.get('kind', 'item')}: "
            f"[{focused.get('id')}] {focused.get('title', '')}"
        )
    active_kind = session_ctx.get("activeListKind")
    lists = session_ctx.get("lists")
    if active_kind and isinstance(lists, dict):
        items = lists.get(active_kind)
        if isinstance(items, list) and items:
            numbered = ", ".join(
                f"{idx + 1}. {it.get('title')} (id={it.get('id')})"
                for idx, it in enumerate(items[:10])
                if isinstance(it, dict)
            )
            lines.append(f"Last shown {active_kind} list: {numbered}")
    media = session_ctx.get("activeMedia")
    if isinstance(media, dict) and media.get("title"):
        lines.append(
            f"Media player state: {media.get('status', 'idle')} — {media.get('title')} "
            f"(vol {media.get('volume', 100)}%)"
        )
    return "\n".join(lines)


def build_stt_context_hint(
    session_ctx: dict[str, Any],
    *,
    explicit_hint: str | None = None,
    max_chars: int = 200,
) -> str | None:
    """Build compact vocabulary hints from recent session items for STT accuracy."""
    terms: list[str] = []
    if explicit_hint and explicit_hint.strip():
        terms.append(explicit_hint.strip())
    focused = session_ctx.get("focusedEntity")
    if isinstance(focused, dict) and focused.get("title"):
        terms.append(str(focused["title"]).strip())
    active_kind = session_ctx.get("activeListKind")
    lists = session_ctx.get("lists")
    if active_kind and isinstance(lists, dict):
        for item in (lists.get(active_kind) or [])[:5]:
            if isinstance(item, dict) and item.get("title"):
                title = str(item["title"]).strip()
                if title and title not in terms:
                    terms.append(title)
    media = session_ctx.get("activeMedia")
    if isinstance(media, dict) and media.get("title"):
        title = str(media["title"]).strip()
        if title and title not in terms:
            terms.append(title)
    joined = ", ".join(t for t in terms if t)
    return joined[:max_chars] if joined else None
