"""Bounded, read-only background specialists for the single-owner JARVIS workspace."""

import asyncio
import json
import re
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import enqueue_arq_job
from app.db.models.jarvis import JarvisMessage
from app.db.models.skills_artifacts import JarvisArtifact
from app.db.session import get_db_manager

ACTIVE = ("Queued", "Running")
TAG = "background-agent"


def route_task(prompt: str) -> tuple[str, str] | None:
    text = re.sub(r"^(?:hey jarvis[, ]+|please |can you )+", "", prompt.strip(), flags=re.I)
    match = re.match(
        r"^(?:/research|research in the background|do research on|research|"
        r"background research on|search the web for)\s+(.+)$",
        text,
        re.I | re.S,
    )
    if match:
        query = re.sub(r"\s+in the background[.!]?$", "", match[1], flags=re.I).strip()
        if query and not re.search(r"\b(send|submit|delete|email|apply|purchase)\b", query, re.I):
            return "Research", query
    if re.fullmatch(r"(?:run job scout|find jobs for me)(?: in the background)?[.!]?", text, re.I):
        return "Job Scout", "Search saved job preferences"
    return None


async def queue_task(db: AsyncSession, kind: str, query: str, session: str | None) -> str:
    item = JarvisArtifact(
        title=f"{kind} · {query[:100]}",
        kind="json",
        sourceType="agent_task",
        sourceRefId=session,
        tagsJson=[TAG, kind],
        summary="Queued",
        contentText=json.dumps({"query": query}),
    )
    db.add(item)
    await db.flush()
    task_id = item.id
    await db.commit()
    if not await enqueue_arq_job("run_specialist", task_id):
        item.summary = "Queue unavailable"
        await db.commit()
        return "The background queue is unavailable. Please retry when the worker is online."
    return f"{kind} queued. You can keep talking. Follow progress in Tasks."


async def run_specialist(ctx: dict[str, Any], task_id: str) -> None:
    from app.services.job_workflow import discover_and_rank_jobs
    from app.services.research_router import unified_research

    maker = get_db_manager().get_active_session_maker()
    async with maker() as db:
        item = await db.get(JarvisArtifact, task_id, with_for_update=True)
        if not item or item.sourceType != "agent_task" or item.summary != "Queued":
            return
        if item.isArchived or item.createdAt < datetime.now(UTC) - timedelta(minutes=15):
            item.summary = "Expired"
            await db.commit()
            return
        kind = item.tagsJson[1]
        query = json.loads(item.contentText or "{}")["query"]
        item.summary = "Running"
        await db.commit()

    state = "Failed"
    result = ""
    try:
        async with asyncio.timeout(240), maker() as db:
            if kind == "Research":
                data = await unified_research(db, query)
                if not data.get("error") and data.get("data"):
                    result = json.dumps([data], ensure_ascii=False, default=str, indent=2)
            else:
                data = await discover_and_rank_jobs(db, limit=5)
                if data.get("ok"):
                    result = json.dumps(data["jobs"], ensure_ascii=False, default=str, indent=2)
                elif data.get("needsInput"):
                    state = "Needs profile"
            if result:
                state = "Ready"
    except TimeoutError:
        state = "Timed out"
    except Exception:
        # Never publish provider exceptions or private request details.
        state = "Failed"

    async with maker() as db:
        item = await db.get(JarvisArtifact, task_id, with_for_update=True)
        if not item or item.summary != "Running" or item.isArchived:
            return
        item.summary = state
        if result:
            item.contentText = result
            item.sizeBytes = len(result.encode())
            if kind == "Research":
                item.sourceType = "chat_research"
        if item.sourceRefId:
            db.add(
                JarvisMessage(
                    sessionId=item.sourceRefId,
                    role="assistant",
                    content=f"{item.title} — {state}. See Tasks for details.",
                    metadataJson={"researchArtifactId": task_id} if result else {},
                )
            )
        await db.commit()


async def recent_tasks(db: AsyncSession) -> list[dict[str, Any]]:
    rows = await db.scalars(
        select(JarvisArtifact)
        .where(JarvisArtifact.tagsJson.contains([TAG]), JarvisArtifact.isArchived.is_(False))
        .order_by(JarvisArtifact.createdAt.desc())
        .limit(25)
    )
    return [
        {
            "id": row.id,
            "title": row.title,
            "state": (
                "Interrupted"
                if row.summary in ACTIVE
                and row.updatedAt < datetime.now(UTC) - timedelta(minutes=16)
                else row.summary
            ),
            "created": row.createdAt.isoformat(),
        }
        for row in rows
    ]
