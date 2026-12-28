"""
File: session_memory.py
Description: Per-chat session context distiller and cross-session Major Memory promoter.

Responsibilities:
    - Maintain isolated `chat_session` long-term context per `session_id` in `KnowledgeEmbedding`.
    - Detect and promote durable major context (preferences, decisions, goals, projects,
      research findings) into `major_memory` so all chats recall key facts without chat noise.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import logging
import re
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope
from app.db.models.jarvis import KnowledgeEmbedding
from app.rag.memory_service import (
    _is_tombstoned,
    is_secret_like,
    persist_turn_facts,
)
from app.services.resume_service import (
    LOCKED_EMBEDDING_DIMS,
    LOCKED_EMBEDDING_MODEL,
    generate_gemini_embedding,
)

logger = logging.getLogger(__name__)

_MAJOR_PREFERENCE_RE = re.compile(
    r"\b(remember|always|never|prefer|preference|my goal|i am building|we decided|decided to|"
    r"our stack|keep in mind|note that|important:|save to memory|don't forget)\b",
    re.IGNORECASE,
)


def _classify_major_context(
    user_prompt: str,
    assistant_reply: str,
    tool_outputs: dict[str, Any],
) -> tuple[str, str, str] | None:
    """Return `(category, title, content)` if the turn contains durable major context."""
    if "clarification" in tool_outputs:
        return None

    clean_prompt = user_prompt.strip()
    if len(clean_prompt) < 10:
        return None

    # 1. Explicit user preference, decision, goal, or memory directive
    if _MAJOR_PREFERENCE_RE.search(clean_prompt):
        title = f"Memory: {clean_prompt[:64]}"
        content = f"User directive/preference: {clean_prompt}\nOutcome: {assistant_reply[:400]}"
        return ("preference", title, content)

    # 2. Substantive research findings (non-error)
    if "research" in tool_outputs:
        res = tool_outputs["research"]
        if isinstance(res, dict) and not res.get("error"):
            title = f"Research: {clean_prompt[:64]}"
            content = f"Query: {clean_prompt}\nFindings:\n{assistant_reply[:1200]}"
            return ("research", title, content)

    # 3. Project / Life OS milestone or proposal
    if "life_os_proposal" in tool_outputs:
        prop = tool_outputs["life_os_proposal"]
        summary = str(prop.get("summary") or clean_prompt[:64]) if isinstance(prop, dict) else ""
        title = f"Project/Task: {summary[:64]}"
        content = f"Request: {clean_prompt}\nAction: {summary}"
        return ("project", title, content)

    return None


async def distill_turn_memory(
    db: AsyncSession,
    *,
    session_id: str | None,
    user_prompt: str,
    assistant_reply: str,
    tool_outputs: dict[str, Any],
    scope: AccountScope | None = None,
    message_id: str | None = None,
    source_seq: int | None = None,
    is_temporary: bool = False,
    memory_enabled: bool = True,
) -> dict[str, Any]:
    """Persist isolated session context, structured facts, and real write receipts."""
    active_scope = scope or AccountScope()
    from app.services.neural.intent import extract_prohibitions

    opted_out = "no_write" in extract_prohibitions(user_prompt)
    if is_temporary or not memory_enabled or opted_out:
        return {
            "sessionContextSaved": False,
            "majorMemorySaved": False,
            "status": "skipped",
            "reason": "user_opt_out"
            if opted_out
            else "temporary_chat"
            if is_temporary
            else "memory_disabled",
        }
    if await _is_tombstoned(
        db,
        scope=active_scope,
        source_message_id=message_id,
        session_id=session_id,
        topic=user_prompt,
        item_created_at=datetime.fromtimestamp(source_seq / 1000, UTC)
        if source_seq is not None
        else None,
    ):
        return {
            "sessionContextSaved": False,
            "majorMemorySaved": False,
            "status": "skipped",
            "reason": "tombstoned",
        }

    saved_session = False
    saved_major = False
    fact_receipt: dict[str, Any] | None = None

    # 1. Per-session isolated rolling context (`sourceType="chat_session"`, `sourceRef=session_id`)
    if (
        session_id
        and len(user_prompt.strip()) >= 4
        and "clarification" not in tool_outputs
        and not is_secret_like(user_prompt)
    ):
        try:
            existing = (
                await db.execute(
                    select(KnowledgeEmbedding)
                    .where(
                        KnowledgeEmbedding.tenantId == active_scope.tenant_id,
                        KnowledgeEmbedding.ownerId == active_scope.owner_id,
                        KnowledgeEmbedding.sourceType == "chat_session",
                        KnowledgeEmbedding.sourceRef == session_id,
                        KnowledgeEmbedding.isActive.is_(True),
                    )
                    .limit(1)
                )
            ).scalar_one_or_none()

            turn_snippet = (
                f"- User: {user_prompt.strip()[:1200]}\n  JARVIS: {assistant_reply.strip()[:400]}"
            )
            if existing:
                # Keep the most recent ~4000 chars of distilled session context
                merged = f"{existing.content}\n{turn_snippet}"[-4000:]
                existing.content = merged
                vec = await generate_gemini_embedding(db, merged)
                if vec is not None:
                    existing.embedding = vec
                    existing.ingestStatus = "ready"
                else:
                    existing.embedding = None
                    existing.ingestStatus = "embedding_failed"
            else:
                vec = await generate_gemini_embedding(db, turn_snippet)
                db.add(
                    KnowledgeEmbedding(
                        ownerId=active_scope.owner_id,
                        tenantId=active_scope.tenant_id,
                        title=f"Session {session_id[:8]} Context",
                        content=turn_snippet,
                        category="session",
                        kind="state",
                        factType="historical",
                        status="saved",
                        sourceType="chat_session",
                        sourceRef=session_id,
                        sourceMessageId=message_id,
                        sourceSeq=source_seq,
                        ingestStatus="ready" if vec is not None else "embedding_failed",
                        isPublic=False,
                        embeddingModel=LOCKED_EMBEDDING_MODEL,
                        dimensions=LOCKED_EMBEDDING_DIMS,
                        isActive=True,
                        embedding=vec,
                    )
                )
            await db.commit()
            saved_session = True
        except Exception as exc:
            await db.rollback()
            logger.debug("Session memory distillation skipped: %s", exc)

    # 2. Typed private fact extraction with tombstones, dedup, monotonic ordering & receipts
    if "clarification" not in tool_outputs:
        fact_receipt = await persist_turn_facts(
            db,
            scope=active_scope,
            session_id=session_id,
            message_id=message_id,
            user_prompt=user_prompt,
            source_seq=source_seq,
            is_temporary=is_temporary,
            memory_enabled=memory_enabled,
            source_type="private_fact",
            try_embedding=True,
        )

    # 3. Substantive research findings or proposals promoted as scoped major memory
    major = _classify_major_context(user_prompt, assistant_reply, tool_outputs)
    if major and major[0] in ("research", "project") and not is_secret_like(user_prompt):
        category, title, content = major
        try:
            await db.execute(
                update(KnowledgeEmbedding)
                .where(
                    KnowledgeEmbedding.tenantId == active_scope.tenant_id,
                    KnowledgeEmbedding.ownerId == active_scope.owner_id,
                    KnowledgeEmbedding.sourceType == "major_memory",
                    KnowledgeEmbedding.title == title[:140],
                    KnowledgeEmbedding.isActive.is_(True),
                )
                .values(isActive=False, status="superseded")
            )
            vec = await generate_gemini_embedding(db, f"{title}\n{content}")
            db.add(
                KnowledgeEmbedding(
                    ownerId=active_scope.owner_id,
                    tenantId=active_scope.tenant_id,
                    title=title[:140],
                    content=content,
                    category=category,
                    kind="fact",
                    factType="fact",
                    status="saved",
                    sourceType="major_memory",
                    sourceRef=session_id,
                    sourceMessageId=message_id,
                    sourceSeq=source_seq,
                    ingestStatus="ready" if vec is not None else "embedding_failed",
                    isPublic=False,
                    embeddingModel=LOCKED_EMBEDDING_MODEL,
                    dimensions=LOCKED_EMBEDDING_DIMS,
                    isActive=True,
                    embedding=vec,
                )
            )
            await db.commit()
            saved_major = True
        except Exception as exc:
            await db.rollback()
            logger.debug("Major memory promotion skipped: %s", exc)

    return {
        "sessionContextSaved": saved_session,
        "majorMemorySaved": saved_major or bool(fact_receipt and fact_receipt.get("savedCount")),
        "receipt": fact_receipt,
        "status": fact_receipt.get("status")
        if fact_receipt
        else ("saved" if saved_session else "skipped"),
    }
