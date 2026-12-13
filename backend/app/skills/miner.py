"""Autonomous skill discovery from voice dumps and JarvisMessage logs."""

from __future__ import annotations

import re
from collections import Counter
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redaction import redact_secrets
from app.db.models.jarvis import JarvisMessage

_MAX_TURNS = 300


def _slugify(title: str) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")
    return base[:48] or "skill"


async def discover_skill_proposals(
    db: AsyncSession,
    *,
    tenant_id: str,
    voice_transcript: str | None = None,
    log_days: int = 30,
    hybrid: bool = False,
) -> list[dict[str, Any]]:
    since = datetime.now(UTC) - timedelta(days=log_days)
    rows = (
        (
            await db.execute(
                select(JarvisMessage)
                .where(JarvisMessage.createdAt >= since)
                .order_by(JarvisMessage.createdAt.desc())
                .limit(_MAX_TURNS)
            )
        )
        .scalars()
        .all()
    )
    corpus_parts: list[str] = []
    if voice_transcript:
        corpus_parts.append(redact_secrets(voice_transcript))
    for msg in rows:
        if msg.role != "user":
            continue
        corpus_parts.append(redact_secrets(str(msg.content or "")))
    corpus = "\n".join(corpus_parts)
    if not corpus.strip():
        return []

    verbs = Counter(
        m.group(0).lower()
        for m in re.finditer(
            r"\b(?:triage|sync|brief|scout|compile|review|log|remind|schedule)\b",
            corpus,
            re.I,
        )
    )
    proposals: list[dict[str, Any]] = []
    for verb, count in verbs.most_common(6):
        title = f"{verb.title()} Routine"
        slug = _slugify(title)
        skill_md = (
            f"---\nname: {title}\ndiscoveredFrom: "
            f"{'hybrid' if hybrid else 'log_miner'}\n---\n\n"
            f"# {title}\n\nRun when user mentions **{verb}** workflows.\n"
        )
        proposals.append(
            {
                "title": title,
                "slug": slug,
                "frequency": count,
                "triggerPhrase": f"run {verb}",
                "toolsNeeded": ["vault_read"],
                "estimatedMinutesSaved": min(30, count * 3),
                "draftSkillMd": skill_md,
                "lifecycleStage": "testing",
            }
        )
    return proposals[:10]
