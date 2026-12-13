"""Headless JarvisSkill runner with Glass-Box SSE events."""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redaction import redact_secrets
from app.core.utils import (
    get_current_tenant_id,
    redis_delete,
    redis_get_str,
    redis_set_str,
)
from app.db.models.skills_artifacts import JarvisSkill, JarvisSkillRun
from app.router.model_factory import run_routed_completion
from app.services.artifact_service import create_artifact
from app.services.job_orb_events import publish_job_event
from app.skills.path_jail import resolve_jailed_path

EmitFn = Callable[[str, Any], Awaitable[None]]

EFFORT_LEVELS = frozenset({"low", "medium", "high", "xhigh"})
LOCK_TTL_SEC = 120


def resolve_skill_profile(model_requested: str, effort: str) -> str:
    model = (model_requested or "auto").strip().lower()
    if model in ("fast", "planner"):
        return "planner"
    if model in ("gemini-4-hydrogen", "hydrogen"):
        return "finance"
    if model in ("openai/gpt-oss-120b", "groq-120b", "120b"):
        return "ops"
    if effort in ("high", "xhigh"):
        return "brain"
    return "ops"


def skill_lock_key(tenant_id: str, slug: str) -> str:
    return f"t:{tenant_id}:jarvis:skill:lock:{slug}"


async def acquire_skill_lock(
    tenant_id: str, slug: str, *, redis_client: Redis | None
) -> str | None:
    token = uuid.uuid4().hex
    key = skill_lock_key(tenant_id, slug)
    existing = await redis_get_str(redis_client, key)
    if existing:
        return None
    await redis_set_str(redis_client, key, token, ex=LOCK_TTL_SEC)
    if redis_client is None:
        return token
    return token


async def release_skill_lock(
    tenant_id: str, slug: str, token: str, *, redis_client: Redis | None
) -> None:
    key = skill_lock_key(tenant_id, slug)
    if redis_client is None:
        return
    current = await redis_get_str(redis_client, key)
    if current == token:
        await redis_delete(redis_client, key)


async def stream_skill_run(
    db: AsyncSession,
    *,
    slug: str,
    model_override: str | None,
    effort_level: str,
    trigger_source: str,
    input_params: dict[str, Any] | None,
    emit: EmitFn,
    redis_client: Redis | None = None,
) -> None:
    tid = get_current_tenant_id()
    effort = effort_level if effort_level in EFFORT_LEVELS else "medium"

    skill = (
        await db.execute(
            select(JarvisSkill).where(JarvisSkill.tenantId == tid, JarvisSkill.slug == slug)
        )
    ).scalar_one_or_none()
    if not skill:
        await emit("error_diagnostic", {"message": "Skill not found.", "code": "skill_missing"})
        return

    lock = await acquire_skill_lock(tid, slug, redis_client=redis_client)
    if not lock:
        await emit(
            "error_diagnostic",
            {"message": "Skill already running.", "code": "skill_locked"},
        )
        return

    model_requested = model_override or skill.defaultModel or "auto"
    started = time.perf_counter()
    step_id = f"skill-{uuid.uuid4().hex[:8]}"

    run = JarvisSkillRun(
        tenantId=tid,
        skillId=skill.id,
        triggerSource=trigger_source,
        modelRequested=model_requested,
        effortLevel=effort,
        inputParamsJson=input_params or {},
        status="running",
        executionTrace={"steps": []},
    )
    db.add(run)
    await db.flush()

    await publish_job_event(
        redis_client,
        tid,
        {
            "jobId": run.id,
            "name": skill.name,
            "slug": slug,
            "status": "running",
            "kind": "skill",
            "startedAt": int(datetime.now(UTC).timestamp()),
        },
    )

    try:
        await emit(
            "step_start", {"stepId": step_id, "phase": "thinking", "title": f"Running /{slug}"}
        )

        skill_path = resolve_jailed_path(skill.vaultPath, tenant_id=tid, must_exist=True)
        skill_text = skill_path.read_text(encoding="utf-8")
        refs_hint = ""
        if skill.referenceFilesJson:
            refs_hint = "\nReferences:\n" + "\n".join(
                f"- {r.get('path')}" for r in skill.referenceFilesJson[:8]
            )

        user_prompt = (
            f"Execute this SKILL SOP headlessly.\n\n{skill_text}{refs_hint}\n\n"
            f"Input params: {json.dumps(input_params or {})}\n"
            "Output a concise operator report in Markdown. Never send email or submit forms."
        )

        await emit("thinking_delta", {"stepId": step_id, "summaryChunk": "Loading skill SOP…"})

        profile = resolve_skill_profile(model_requested, effort)
        result = await run_routed_completion(
            db=db,
            redis_client=redis_client,
            profile=profile,
            messages=[{"role": "user", "content": user_prompt}],
            surface="chat",
        )
        text = redact_secrets(str(result.text or "")).strip()
        model_used = str(result.model or model_requested)
        provider_used = str(result.provider or "")
        tokens = int(result.input_tokens or 0) + int(result.output_tokens or 0)

        await emit("step_complete", {"stepId": step_id, "title": f"Skill /{slug} finished"})
        await emit("token", {"text": text[:800]})

        kind = skill.outputKind if skill.outputKind != "json" else "markdown"
        artifact = await create_artifact(
            db,
            title=f"{skill.name} — {datetime.now(UTC).date().isoformat()}",
            kind=kind if kind in ("html", "micro_app", "markdown", "report") else "report",
            source_type="skill_run",
            content=text,
            source_ref_id=run.id,
            tags=[slug, "skill_run"],
            summary=text[:280],
            tenant_id=tid,
        )

        latency = int((time.perf_counter() - started) * 1000)
        run.status = "completed"
        run.modelUsed = model_used
        run.providerUsed = provider_used
        run.summaryText = text[:1200]
        run.artifactId = artifact.id
        run.latencyMs = latency
        run.totalTokens = tokens
        run.completedAt = datetime.now(UTC)
        skill.lastRunAt = run.completedAt
        skill.lastRunStatus = "completed"
        await db.commit()

        await emit(
            "done",
            {
                "runId": run.id,
                "artifactId": artifact.id,
                "summary": run.summaryText,
                "latencyMs": latency,
            },
        )
        await publish_job_event(
            redis_client,
            tid,
            {
                "jobId": run.id,
                "name": skill.name,
                "slug": slug,
                "status": "completed",
                "kind": "skill",
                "artifactId": artifact.id,
            },
        )
    except Exception as exc:
        await db.rollback()
        run.status = "failed"
        run.errorDiagnostic = {"message": str(exc)[:500]}
        run.completedAt = datetime.now(UTC)
        skill.lastRunStatus = "failed"
        await db.commit()
        await emit("error_diagnostic", {"message": str(exc)[:500], "code": "skill_failed"})
        await publish_job_event(
            redis_client,
            tid,
            {
                "jobId": run.id,
                "name": skill.name,
                "slug": slug,
                "status": "failed",
                "kind": "skill",
            },
        )
    finally:
        await release_skill_lock(tid, slug, lock, redis_client=redis_client)


async def sse_skill_run(
    db: AsyncSession, *, redis_client: Redis | None = None, **kwargs: Any
) -> AsyncIterator[str]:
    queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()

    async def emit(event: str, payload: Any) -> None:
        await queue.put((event, payload))

    async def producer() -> None:
        await stream_skill_run(db, emit=emit, redis_client=redis_client, **kwargs)

    task = asyncio.create_task(producer())
    try:
        while True:
            try:
                event, payload = await asyncio.wait_for(queue.get(), timeout=120.0)
            except TimeoutError:
                yield f"event: error_diagnostic\ndata: {json.dumps({'message': 'Skill run timed out.'})}\n\n"
                break
            yield f"event: {event}\ndata: {json.dumps(payload)}\n\n"
            if event in ("done", "error_diagnostic"):
                break
    finally:
        if not task.done():
            task.cancel()
        else:
            await task
