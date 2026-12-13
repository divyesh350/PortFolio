"""Headless Owner Ops skill runner (markdown artifact output)."""

from __future__ import annotations

import json
import time
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime

from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redaction import redact_secrets
from app.core.storage_guard import check_and_enforce_storage_budget
from app.core.utils import redis_delete, redis_get_str, redis_set_str
from app.db.models.base import new_id
from app.db.models.owner_ops import OwnerOpsArtifact, OwnerOpsSkill
from app.owner.skills_registry import resolve_owner_vault_root
from app.services.billing import get_saas_founder_metrics

LOCK_TTL = 120


def owner_skill_lock_key(slug: str) -> str:
    return f"owner:hq:skills:lock:{slug}"


async def _run_owner_skill_body(db: AsyncSession, slug: str) -> str:
    if slug == "pg17-storage-report":
        report = await check_and_enforce_storage_budget(enforce=False)
        return json.dumps(report, indent=2, default=str)[:12000]
    if slug == "waitlist-digest":
        metrics = await get_saas_founder_metrics(db)
        return json.dumps(metrics, indent=2)[:12000]
    if slug == "fleet-audit":
        from app.browser.session_manager import TERMINAL_SESSION_STATUSES
        from app.db.models.jarvis import BrowserSession

        rows = (
            (
                await db.execute(
                    select(BrowserSession)
                    .where(BrowserSession.status.not_in(tuple(TERMINAL_SESSION_STATUSES)))
                    .limit(20)
                )
            )
            .scalars()
            .all()
        )
        return "\n".join(f"- {s.site} tenant={s.tenantId[:8]} status={s.status}" for s in rows)
    root = resolve_owner_vault_root()
    skill_md = root / "90-Skills" / slug / "SKILL.md"
    if skill_md.is_file():
        return skill_md.read_text(encoding="utf-8")[:8000]
    return f"# Owner skill {slug}\n\nNo vault body found.\n"


async def stream_owner_skill_run(
    db: AsyncSession,
    *,
    slug: str,
    effort_level: str = "medium",
    redis_client: Redis | None = None,
) -> AsyncIterator[str]:
    skill = (
        await db.execute(select(OwnerOpsSkill).where(OwnerOpsSkill.slug == slug))
    ).scalar_one_or_none()
    if not skill:
        yield f"event: error_diagnostic\ndata: {json.dumps({'message': 'Unknown owner skill'})}\n\n"
        return

    token = uuid.uuid4().hex
    lock_key = owner_skill_lock_key(slug)
    if await redis_get_str(redis_client, lock_key):
        yield f"event: error_diagnostic\ndata: {json.dumps({'message': 'Skill already running'})}\n\n"
        return
    await redis_set_str(redis_client, lock_key, token, ex=LOCK_TTL)

    started = time.perf_counter()
    yield f"event: step_start\ndata: {json.dumps({'step': 'owner_skill', 'slug': slug})}\n\n"

    try:
        body = redact_secrets(await _run_owner_skill_body(db, slug))
        artifact = OwnerOpsArtifact(
            id=new_id(),
            title=f"{skill.name} — {datetime.now(UTC).strftime('%Y-%m-%d %H:%M')} UTC",
            kind="report",
            sourceSlug=slug,
            summary=body[:240],
            contentText=body,
        )
        db.add(artifact)
        skill.lastRunAt = datetime.now(UTC)
        skill.lastRunStatus = "completed"
        await db.commit()
        latency = int((time.perf_counter() - started) * 1000)
        yield (
            f"event: done\ndata: {json.dumps({'artifactId': artifact.id, 'latencyMs': latency, 'effort': effort_level})}\n\n"
        )
    except Exception as exc:
        skill.lastRunStatus = "failed"
        await db.commit()
        yield f"event: error_diagnostic\ndata: {json.dumps({'message': str(exc)[:200]})}\n\n"
    finally:
        if await redis_get_str(redis_client, lock_key) == token:
            await redis_delete(redis_client, lock_key)
