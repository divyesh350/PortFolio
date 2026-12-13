"""Unified JarvisArtifact writer/reader with inline <=128KB and B2 offload."""

from __future__ import annotations

import json

from sqlalchemy import and_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_current_tenant_id
from app.db.models.jarvis import JobApplication, TrainingArtifact
from app.db.models.skills_artifacts import JarvisArtifact
from app.services.arms_entitlements import check_artifact_quota
from app.services.b2_storage import resolve_b2_settings, tenant_b2_key, upload_b2_bytes

INLINE_MAX_UTF8_BYTES = 131_072

HTML_PREVIEW_CSP = (
    "default-src 'none'; "
    "script-src 'unsafe-inline'; "
    "style-src 'unsafe-inline'; "
    "img-src data: https:; "
    "frame-ancestors 'self'; "
    "connect-src 'none'; "
    "form-action 'none'; "
    "base-uri 'none'"
)


def preview_security_headers() -> dict[str, str]:
    return {
        "Content-Security-Policy": HTML_PREVIEW_CSP,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "private, no-store",
    }


def _utf8_len(text: str) -> int:
    return len(text.encode("utf-8"))


async def create_artifact(
    db: AsyncSession,
    *,
    title: str,
    kind: str,
    source_type: str,
    content: str | bytes | None = None,
    content_type: str = "text/plain; charset=utf-8",
    source_ref_id: str | None = None,
    tags: list[str] | None = None,
    summary: str | None = None,
    obsidian_path: str | None = None,
    tenant_id: str | None = None,
    dedupe_key: str | None = None,
) -> JarvisArtifact:
    """Persist artifact inline or to B2. Rolls back row if B2 upload fails."""
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"

    if dedupe_key:
        existing = (
            await db.execute(
                select(JarvisArtifact).where(
                    JarvisArtifact.tenantId == tid,
                    JarvisArtifact.sourceType == source_type,
                    JarvisArtifact.sourceRefId == dedupe_key,
                    JarvisArtifact.isArchived.is_(False),
                )
            )
        ).scalar_one_or_none()
        if existing:
            return existing

    row = JarvisArtifact(
        tenantId=tid,
        title=title.strip()[:240] or "Artifact",
        kind=kind,
        sourceType=source_type,
        sourceRefId=source_ref_id or dedupe_key,
        tagsJson=tags or [],
        summary=(summary or "")[:2000] or None,
        obsidianPath=obsidian_path,
    )

    inline_text: str | None = None
    b2_key: str | None = None

    planned_bytes = 0
    if isinstance(content, bytes):
        planned_bytes = len(content)
    elif isinstance(content, str) and content:
        planned_bytes = _utf8_len(content)

    gate = await check_artifact_quota(db, tid, additional_bytes=planned_bytes)
    if not gate.allowed:
        raise RuntimeError(gate.reason)

    if isinstance(content, bytes):
        cfg = await resolve_b2_settings(db)
        if not cfg:
            raise RuntimeError("Binary artifact requires B2 configuration.")
        b2_key = tenant_b2_key(f"artifacts/{row.id}.bin", tenant_id=tid)
        await upload_b2_bytes(cfg, b2_key, content, content_type=content_type)
        row.b2ObjectKey = b2_key
    elif isinstance(content, str) and content:
        if _utf8_len(content) <= INLINE_MAX_UTF8_BYTES:
            inline_text = content
        else:
            cfg = await resolve_b2_settings(db)
            if not cfg:
                raise RuntimeError("Large text artifact requires B2 configuration.")
            ext = "html" if kind in ("html", "micro_app") else "md"
            b2_key = tenant_b2_key(f"artifacts/{row.id}.{ext}", tenant_id=tid)
            await upload_b2_bytes(
                cfg,
                b2_key,
                content.encode("utf-8"),
                content_type=content_type,
            )
            row.b2ObjectKey = b2_key

    row.contentText = inline_text
    if inline_text is not None:
        row.sizeBytes = _utf8_len(inline_text)
    elif isinstance(content, bytes):
        row.sizeBytes = len(content)
    elif b2_key and isinstance(content, str):
        row.sizeBytes = _utf8_len(content)
    db.add(row)
    await db.flush()
    return row


async def recalc_artifact_size(row: JarvisArtifact) -> None:
    if row.contentText:
        row.sizeBytes = _utf8_len(row.contentText)
    elif row.b2ObjectKey:
        row.sizeBytes = max(row.sizeBytes, 1)


async def backfill_tenant_artifacts(db: AsyncSession, *, tenant_id: str) -> int:
    """Register existing training / career outputs into JarvisArtifact."""
    tid = tenant_id.strip() or "default"
    created = 0

    training_rows = (
        (
            await db.execute(
                select(TrainingArtifact)
                .where(TrainingArtifact.tenantId == tid)
                .order_by(TrainingArtifact.version.desc())
                .limit(5)
            )
        )
        .scalars()
        .all()
    )

    for tr in training_rows:
        excerpt = (tr.dossierText or "")[:4000]
        if not excerpt:
            continue
        await create_artifact(
            db,
            title=f"Living Dossier v{tr.version}",
            kind="dossier",
            source_type="self_trainer",
            content=excerpt,
            source_ref_id=tr.id,
            dedupe_key=f"training:{tr.id}",
            summary=f"SFT {tr.sftExampleCount} · DPO {tr.dpoPairCount}",
            tenant_id=tid,
        )
        created += 1

    jobs = (
        (
            await db.execute(
                select(JobApplication)
                .where(
                    and_(
                        JobApplication.tenantId == tid,
                        JobApplication.prepKitJson.isnot(None),
                    )
                )
                .limit(20)
            )
        )
        .scalars()
        .all()
    )

    for job in jobs:
        kit = job.prepKitJson
        if not kit:
            continue
        text = json.dumps(kit, indent=2) if isinstance(kit, dict) else str(kit)
        title = f"{job.role} @ {job.company}" if job.role else "Prep Kit"
        await create_artifact(
            db,
            title=f"Interview Prep — {title}",
            kind="prep_kit",
            source_type="job_scout",
            content=text,
            source_ref_id=job.id,
            dedupe_key=f"prep:{job.id}",
            tenant_id=tid,
        )
        created += 1

    return created


async def archive_artifact(db: AsyncSession, artifact_id: str) -> None:
    tid = get_current_tenant_id()
    await db.execute(
        update(JarvisArtifact)
        .where(JarvisArtifact.id == artifact_id, JarvisArtifact.tenantId == tid)
        .values(isArchived=True, isPinnedApp=False)
    )


async def set_pin_artifact(
    db: AsyncSession, artifact_id: str, *, pinned: bool
) -> JarvisArtifact | None:
    tid = get_current_tenant_id()
    row = (
        await db.execute(
            select(JarvisArtifact).where(
                JarvisArtifact.id == artifact_id,
                JarvisArtifact.tenantId == tid,
                JarvisArtifact.isArchived.is_(False),
            )
        )
    ).scalar_one_or_none()
    if not row:
        return None
    if pinned and row.kind not in ("html", "micro_app"):
        return None
    row.isPinnedApp = pinned
    await db.flush()
    return row
