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
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.jarvis import KnowledgeEmbedding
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
) -> dict[str, bool]:
    """Persist isolated session context and promote major context to global RAG memory."""
    saved_session = False
    saved_major = False

    # 1. Per-session isolated rolling context (`sourceType="chat_session"`, `sourceRef=session_id`)
    if session_id and len(user_prompt.strip()) >= 4 and "clarification" not in tool_outputs:
        try:
            existing = (
                await db.execute(
                    select(KnowledgeEmbedding)
                    .where(
                        KnowledgeEmbedding.sourceType == "chat_session",
                        KnowledgeEmbedding.sourceRef == session_id,
                        KnowledgeEmbedding.isActive.is_(True),
                    )
                    .limit(1)
                )
            ).scalar_one_or_none()

            turn_snippet = (
                f"- User: {user_prompt.strip()[:220]}\n  JARVIS: {assistant_reply.strip()[:280]}"
            )
            if existing:
                # Keep the most recent ~2800 chars of distilled session context
                merged = f"{existing.content}\n{turn_snippet}"[-2800:]
                existing.content = merged
                vec = await generate_gemini_embedding(db, merged)
                if vec is not None:
                    existing.embedding = vec
            else:
                vec = await generate_gemini_embedding(db, turn_snippet)
                db.add(
                    KnowledgeEmbedding(
                        title=f"Session {session_id[:8]} Context",
                        content=turn_snippet,
                        category="session",
                        kind="state",
                        sourceType="chat_session",
                        sourceRef=session_id,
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

    # 2. Global Major Memory (`sourceType="major_memory"`) shared across all chat sessions
    major = _classify_major_context(user_prompt, assistant_reply, tool_outputs)
    if major:
        category, title, content = major
        try:
            await db.execute(
                update(KnowledgeEmbedding)
                .where(
                    KnowledgeEmbedding.sourceType == "major_memory",
                    KnowledgeEmbedding.title == title[:140],
                    KnowledgeEmbedding.isActive.is_(True),
                )
                .values(isActive=False)
            )
            vec = await generate_gemini_embedding(db, f"{title}\n{content}")
            db.add(
                KnowledgeEmbedding(
                    title=title[:140],
                    content=content,
                    category=category,
                    kind="preference" if category == "preference" else "fact",
                    sourceType="major_memory",
                    sourceRef=session_id,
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

    return {"sessionContextSaved": saved_session, "majorMemorySaved": saved_major}
