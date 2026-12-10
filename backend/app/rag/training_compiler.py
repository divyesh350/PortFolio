"""
File: training_compiler.py
Description: Living Self-Training Vault compiler incorporating Obsidian 04-Decisions,
             06-Projects, and 03-Study notes alongside PersonaRules, Resume, and Feedback.

Responsibilities:
    - Compile redacted `jarvis-master-dossier.md` including Obsidian knowledge digests.
    - Mirror dossier to `/vault/99-JARVIS/Dossier/jarvis-master-dossier.md` (read-only mirror)
      and cache in Redis (`jarvis:hot:dossier:v1`).
    - Build ChatML SFT (`jarvis-sft-dataset.jsonl`) and DPO (`jarvis-dpo-pairs.jsonl`) datasets.
    - Upload snapshots + latest files to Backblaze B2 and persist `TrainingArtifact` + `CronRunLog`.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from redis.asyncio import Redis
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.redaction import redact_secrets
from app.core.utils import (
    format_assistant_identity_directive,
    get_jarvis_settings,
    interpolate_assistant_name,
    resolve_assistant_name,
)
from app.db.models.cms import ResumeDocument
from app.db.models.jarvis import (
    AgentFeedback,
    CronRunLog,
    JarvisMessage,
    PersonaConfig,
    PersonaRule,
    TrainingArtifact,
    TurnFailure,
)
from app.db.models.v11 import ObsidianNoteIndex
from app.rag.gmail_training_guard import filter_gmail_jarvis_messages, is_gmail_derived
from app.router.semantic_cache import set_hot_dossier
from app.services.b2_storage import resolve_b2_settings, upload_b2_bytes

TRAINING_OBSIDIAN_FOLDERS: tuple[str, ...] = ("04-Decisions", "06-Projects", "03-Study")


def _read_obsidian_training_sections(
    vault_root: str | Path,
    indexed_notes: list[ObsidianNoteIndex],
) -> list[str]:
    root = Path(vault_root)
    digests: list[str] = []
    for note in indexed_notes:
        if not any(note.folder.startswith(prefix) for prefix in TRAINING_OBSIDIAN_FOLDERS):
            continue
        file_path = root / note.relativePath
        if not file_path.exists():
            continue
        raw = redact_secrets(file_path.read_text(encoding="utf-8", errors="replace")).strip()
        digests.append(f"### [[{file_path.stem}]] ({note.relativePath})\n{raw[:1200]}")
    return digests[:25]


async def run_training_compiler(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    vault_path: str | None = None,
) -> dict[str, Any]:
    """Compile Master Dossier + SFT/DPO JSONL, mirror to Obsidian, B2, Redis & TrainingArtifact."""
    resolved_vault = vault_path or get_settings().obsidian_vault_path

    settings = await get_jarvis_settings(db)
    salutation = (
        settings.preferredAddress if settings and settings.preferredAddress else None
    ) or "Divyesh"
    assistant_name = resolve_assistant_name(settings)
    identity_directive = format_assistant_identity_directive(assistant_name)

    persona = (
        await db.execute(select(PersonaConfig).where(PersonaConfig.isActive.is_(True)).limit(1))
    ).scalar_one_or_none()
    rules = (
        (await db.execute(select(PersonaRule).where(PersonaRule.isActive.is_(True))))
        .scalars()
        .all()
    )
    resume = (
        await db.execute(select(ResumeDocument).where(ResumeDocument.isActive.is_(True)).limit(1))
    ).scalar_one_or_none()
    feedback_rows = (
        (await db.execute(select(AgentFeedback).order_by(AgentFeedback.createdAt.desc()).limit(80)))
        .scalars()
        .all()
    )
    failure_rows = [
        row
        for row in (
            await db.execute(
                select(TurnFailure)
                .where(TurnFailure.correction.is_not(None))
                .order_by(TurnFailure.createdAt.desc())
                .limit(80)
            )
        )
        .scalars()
        .all()
        if not is_gmail_derived(
            None,
            content=f"{row.userInput or ''}\n{row.assistantReply or ''}",
        )
    ]
    indexed_notes = (
        (
            await db.execute(
                select(ObsidianNoteIndex)
                .order_by(ObsidianNoteIndex.lastIndexedAt.desc())
                .limit(100)
            )
        )
        .scalars()
        .all()
    )

    obsidian_digests = _read_obsidian_training_sections(resolved_vault, list(indexed_notes))
    rules_md = "\n".join(f"- [{r.scope}] {redact_secrets(r.ruleText)}" for r in rules) or "- None"
    resume_md = (
        redact_secrets(resume.summaryText[:1500]) if resume else "No active resume published."
    )
    feedback_md = (
        "\n".join(
            f"- [{f.agentName} | rating={f.rating}] {redact_secrets(f.correction or '')}"
            for f in feedback_rows
            if f.correction
        )
        or "- No corrections recorded yet."
    )

    raw_persona_prompt = (
        persona.systemPrompt
        if persona
        else "You are {{ASSISTANT_NAME}}, Sovereign AI OS for Divyesh Bakaraniya."
    )
    hydrated_persona_prompt = interpolate_assistant_name(raw_persona_prompt, assistant_name)

    dossier_text = redact_secrets(
        "\n".join(
            [
                "# Identity & Operating Rules",
                identity_directive,
                f"Assistant Display Name: {assistant_name}",
                f"Primary Operator: {salutation}",
                hydrated_persona_prompt,
                "",
                "## Active PersonaRules",
                rules_md,
                "",
                "# Career, Stack & Verified Metrics",
                resume_md,
                "",
                "# Active Projects & Ventures",
                "\n\n".join(obsidian_digests)
                or "No indexed Obsidian decision/project/study notes yet.",
                "",
                "# Habits, Routines & Guardrails",
                "- Email send (`gmail.send`) strictly blocked; draft-only.",
                "- Financial mutations and browser final submissions require proposal approval.",
                "",
                "# Learned Do's and Don'ts",
                feedback_md,
            ]
        )
    )

    # Mirror dossier cleanly into Obsidian 99-JARVIS/Dossier/
    dossier_dir = Path(resolved_vault) / "99-JARVIS" / "Dossier"
    dossier_dir.mkdir(parents=True, exist_ok=True)
    (dossier_dir / "jarvis-master-dossier.md").write_text(dossier_text + "\n", encoding="utf-8")

    # Cache in Redis jarvis:hot:dossier:v1
    await set_hot_dossier(redis_client, dossier_text)

    # Build ChatML SFT and DPO JSONL datasets
    sft_lines: list[str] = []
    for r in rules:
        sft_lines.append(
            json.dumps(
                {
                    "messages": [
                        {"role": "system", "content": f"Follow rule: {redact_secrets(r.ruleText)}"},
                        {"role": "user", "content": "How should you respond to me?"},
                        {
                            "role": "assistant",
                            "content": f"Understood, {salutation}. I will apply: {redact_secrets(r.ruleText)}",
                        },
                    ]
                }
            )
        )
    for digest in obsidian_digests[:15]:
        sft_lines.append(
            json.dumps(
                {
                    "messages": [
                        {
                            "role": "system",
                            "content": "Answer using Divyesh's Obsidian Second Brain.",
                        },
                        {"role": "user", "content": "Summarize this engineering note."},
                        {"role": "assistant", "content": digest[:800]},
                    ]
                }
            )
        )

    dpo_lines: list[str] = []
    msg_ids = [f.messageId for f in feedback_rows if f.messageId]
    msg_map: dict[str, JarvisMessage] = {}
    if msg_ids:
        msgs = (
            (await db.execute(select(JarvisMessage).where(JarvisMessage.id.in_(msg_ids))))
            .scalars()
            .all()
        )
        msg_map = {m.id: m for m in filter_gmail_jarvis_messages(list(msgs))}

    for fb in feedback_rows:
        if fb.rating < 0 and fb.correction:
            rejected_msg = msg_map.get(fb.messageId)
            rejected_meta = getattr(rejected_msg, "metadataJson", None)
            if rejected_msg and is_gmail_derived(
                rejected_meta if isinstance(rejected_meta, dict) else None,
                content=getattr(rejected_msg, "content", "")[:600],
            ):
                continue
            dpo_lines.append(
                json.dumps(
                    {
                        "prompt": f"Respond cleanly according to {assistant_name} operating rules.",
                        "chosen": redact_secrets(fb.correction),
                        "rejected": redact_secrets(rejected_msg.content[:600])
                        if rejected_msg
                        else "Unverified reply",
                    }
                )
            )
    for tf in failure_rows:
        if tf.correction:
            dpo_lines.append(
                json.dumps(
                    {
                        "prompt": redact_secrets(tf.userInput),
                        "chosen": redact_secrets(tf.correction),
                        "rejected": redact_secrets(tf.assistantReply or "Failed turn"),
                    }
                )
            )

    sft_payload = "\n".join(sft_lines) + ("\n" if sft_lines else "")
    dpo_payload = "\n".join(dpo_lines) + ("\n" if dpo_lines else "")

    max_ver = (await db.execute(select(func.max(TrainingArtifact.version)))).scalar_one() or 0
    next_ver = int(max_ver) + 1

    dossier_b2_key = f"training/snapshots/v{next_ver}/jarvis-master-dossier.md"
    sft_b2_key = f"training/snapshots/v{next_ver}/jarvis-sft-dataset.jsonl"
    dpo_b2_key = f"training/snapshots/v{next_ver}/jarvis-dpo-pairs.jsonl"

    b2_cfg = await resolve_b2_settings(db)
    if b2_cfg is not None:
        await upload_b2_bytes(b2_cfg, dossier_b2_key, dossier_text.encode("utf-8"), "text/markdown")
        await upload_b2_bytes(
            b2_cfg, sft_b2_key, sft_payload.encode("utf-8"), "application/x-ndjson"
        )
        await upload_b2_bytes(
            b2_cfg, dpo_b2_key, dpo_payload.encode("utf-8"), "application/x-ndjson"
        )
        await upload_b2_bytes(
            b2_cfg,
            "training/latest/jarvis-master-dossier.md",
            dossier_text.encode("utf-8"),
            "text/markdown",
        )
        await upload_b2_bytes(
            b2_cfg,
            "training/latest/jarvis-sft-dataset.jsonl",
            sft_payload.encode("utf-8"),
            "application/x-ndjson",
        )
        await upload_b2_bytes(
            b2_cfg,
            "training/latest/jarvis-dpo-pairs.jsonl",
            dpo_payload.encode("utf-8"),
            "application/x-ndjson",
        )
    else:
        dossier_b2_key = None
        sft_b2_key = None
        dpo_b2_key = None

    await db.execute(update(TrainingArtifact).values(isLatest=False))
    artifact = TrainingArtifact(
        version=next_ver,
        dossierB2Key=dossier_b2_key,
        sftB2Key=sft_b2_key,
        dpoB2Key=dpo_b2_key,
        dossierTokenCount=max(1, len(dossier_text) // 4),
        sftExampleCount=len(sft_lines),
        dpoPairCount=len(dpo_lines),
        dossierText=dossier_text,
        isLatest=True,
    )
    db.add(artifact)
    db.add(
        CronRunLog(
            jobKey="self_trainer_nightly",
            jobKind="training",
            engine="arq",
            status="ok",
            summary=f"Compiled v{next_ver} (SFT={len(sft_lines)}, DPO={len(dpo_lines)}, Obsidian={len(obsidian_digests)})",
        )
    )
    await db.commit()

    return {
        "version": next_ver,
        "dossierTokenCount": artifact.dossierTokenCount,
        "sftExampleCount": len(sft_lines),
        "dpoPairCount": len(dpo_lines),
        "obsidianNotesIncluded": len(obsidian_digests),
    }
