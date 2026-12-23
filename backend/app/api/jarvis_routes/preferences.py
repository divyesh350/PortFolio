"""JARVIS preferences."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from fastapi import APIRouter
from sqlalchemy import desc, select

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import owned, resolve_account_scope
from app.db.models.jarvis import (
    JarvisSettings,
    PersonaConfig,
)
from app.db.models.settings import AppSettings
from app.services.decision.types import DecisionSettings
from app.services.swarm.types import SwarmSettings
from app.services.voice.types import merge_voice_fallback_config

router = APIRouter()


@router.get("/settings")
async def get_settings(
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    settings = (
        await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
    ).scalar_one_or_none()
    if not settings:
        settings = JarvisSettings(
            id=uuid4().hex,
            tenantId=resolve_account_scope().tenant_id,
            ownerId=resolve_account_scope().owner_id,
        )
        db.add(settings)
        await db.commit()
        await db.refresh(settings)
    return {
        "assistantName": settings.assistantName,
        "activeVoiceProvider": settings.activeVoiceProvider,
        "activeVoiceId": settings.activeVoiceId,
        "voiceCallAutoSend": settings.voiceCallAutoSend,
        "modelPreferences": settings.modelPreferences,
        "orchestrationMode": settings.orchestrationMode,
        "maxParallelAgents": settings.maxParallelAgents,
        "ragTopK": settings.ragTopK,
        "murfMonthlyCharCap": settings.murfMonthlyCharCap,
        "reserveMurfForLiveCall": settings.reserveMurfForLiveCall,
        "pairedEdgeVoiceId": settings.pairedEdgeVoiceId,
        "behaviorStyleTone": settings.behaviorStyleTone,
        "behaviorWarmth": settings.behaviorWarmth,
        "behaviorEnthusiasm": settings.behaviorEnthusiasm,
        "behaviorEmoji": settings.behaviorEmoji,
        "behaviorVisualAnswers": settings.behaviorVisualAnswers,
        "behaviorHeadersLists": settings.behaviorHeadersLists,
        "voiceEngineMode": settings.voiceEngineMode,
        "liveVoiceStandbySec": settings.liveVoiceStandbySec,
        "runtimePreset": settings.runtimePreset,
        "wikiAutoCompileEnabled": settings.wikiAutoCompileEnabled,
        "tier1FastReadsEnabled": settings.tier1FastReadsEnabled,
        "llmRotationPolicy": settings.llmRotationPolicy,
        "agentModelOverrides": settings.agentModelOverrides,
        "gmailMonitorEnabled": settings.gmailMonitorEnabled,
        "gmailPollMinutes": settings.gmailPollMinutes,
        "requireApprovalForCrud": settings.requireApprovalForCrud,
        "defaultBrowserProvider": settings.defaultBrowserProvider,
        "primaryTimezone": getattr(settings, "primaryTimezone", "Asia/Kolkata"),
        "quietHoursEnabled": getattr(settings, "quietHoursEnabled", False),
        "quietHoursStart": getattr(settings, "quietHoursStart", "22:00"),
        "quietHoursEnd": getattr(settings, "quietHoursEnd", "08:00"),
        "proactiveBriefingEnabled": getattr(settings, "proactiveBriefingEnabled", True),
        "proactiveBriefingTime": getattr(settings, "proactiveBriefingTime", "08:30"),
        "proactiveOverdueNudgeEnabled": getattr(settings, "proactiveOverdueNudgeEnabled", True),
        "proactiveJobFollowupEnabled": getattr(settings, "proactiveJobFollowupEnabled", True),
        "proactiveTelegramEnabled": getattr(settings, "proactiveTelegramEnabled", False),
        "googleConnectedEmail": settings.googleConnectedEmail,
        "voiceFallbackConfig": merge_voice_fallback_config(
            (settings.modelPreferences or {}).get("voice")
        ),
        "decisionIntelligence": DecisionSettings.from_preferences(
            settings.modelPreferences if isinstance(settings.modelPreferences, dict) else None
        ).to_preferences_fragment(),
        "swarm": SwarmSettings.from_preferences(
            settings.modelPreferences if isinstance(settings.modelPreferences, dict) else None
        ).to_preferences_fragment(),
    }


@router.patch("/settings")
async def update_settings(
    payload: dict[str, Any],
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    settings = (
        await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
    ).scalar_one_or_none()
    if not settings:
        settings = JarvisSettings(
            id=uuid4().hex,
            tenantId=resolve_account_scope().tenant_id,
            ownerId=resolve_account_scope().owner_id,
        )
        db.add(settings)

    allowed_fields = {
        "assistantName",
        "activeVoiceProvider",
        "activeVoiceId",
        "voiceCallAutoSend",
        "modelPreferences",
        "orchestrationMode",
        "maxParallelAgents",
        "ragTopK",
        "murfMonthlyCharCap",
        "reserveMurfForLiveCall",
        "pairedEdgeVoiceId",
        "behaviorStyleTone",
        "behaviorWarmth",
        "behaviorEnthusiasm",
        "behaviorEmoji",
        "behaviorVisualAnswers",
        "behaviorHeadersLists",
        "voiceEngineMode",
        "liveVoiceStandbySec",
        "runtimePreset",
        "wikiAutoCompileEnabled",
        "tier1FastReadsEnabled",
        "llmRotationPolicy",
        "agentModelOverrides",
        "gmailMonitorEnabled",
        "gmailPollMinutes",
        "requireApprovalForCrud",
        "defaultBrowserProvider",
        "primaryTimezone",
        "quietHoursEnabled",
        "quietHoursStart",
        "quietHoursEnd",
        "proactiveBriefingEnabled",
        "proactiveBriefingTime",
        "proactiveOverdueNudgeEnabled",
        "proactiveJobFollowupEnabled",
        "proactiveTelegramEnabled",
    }
    assistant_name_updated: str | None = None
    for field, val in payload.items():
        if field in allowed_fields:
            setattr(settings, field, val)
            if field == "assistantName" and isinstance(val, str) and val.strip():
                assistant_name_updated = val.strip()
        elif field == "voiceFallbackConfig" and isinstance(val, dict):
            existing_prefs = (
                dict(settings.modelPreferences)
                if isinstance(settings.modelPreferences, dict)
                else {}
            )
            existing_prefs["voice"] = merge_voice_fallback_config(val)
            settings.modelPreferences = existing_prefs
        elif field == "decisionIntelligence" and isinstance(val, dict):
            existing_prefs = (
                dict(settings.modelPreferences)
                if isinstance(settings.modelPreferences, dict)
                else {}
            )
            merged = {
                **DecisionSettings.from_preferences(existing_prefs).to_preferences_fragment(),
                **val,
            }
            existing_prefs["decision"] = merged
            settings.modelPreferences = existing_prefs
        elif field == "swarm" and isinstance(val, dict):
            existing_prefs = (
                dict(settings.modelPreferences)
                if isinstance(settings.modelPreferences, dict)
                else {}
            )
            merged = {
                **SwarmSettings.from_preferences(existing_prefs).to_preferences_fragment(),
                **val,
            }
            existing_prefs["swarm"] = SwarmSettings.from_preferences(
                {"swarm": merged}
            ).to_preferences_fragment()
            settings.modelPreferences = existing_prefs

    if assistant_name_updated is not None:
        app_settings = (await db.execute(select(AppSettings))).scalar_one_or_none()
        if not app_settings:
            app_settings = AppSettings()
            db.add(app_settings)
        app_settings.assistantName = assistant_name_updated

    await db.commit()
    await db.refresh(settings)
    return {"success": True, "settings": await get_settings(None, db)}


@router.get("/persona")
async def get_persona(
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    persona = (
        await db.execute(
            select(PersonaConfig)
            .where(*owned(PersonaConfig))
            .order_by(desc(PersonaConfig.version))
            .limit(1)
        )
    ).scalar_one_or_none()
    if not persona:
        return {"systemPrompt": "", "changeSummary": "", "isActive": True, "version": 0}
    return {
        "id": persona.id,
        "version": persona.version,
        "systemPrompt": persona.systemPrompt,
        "changeSummary": persona.changeSummary,
        "isActive": persona.isActive,
        "createdAt": persona.createdAt.isoformat(),
    }


@router.post("/persona", status_code=201)
async def create_persona(
    payload: dict[str, Any],
    _: SignedInAdmin,
    db: DatabaseSession,
) -> dict[str, Any]:
    latest = (
        await db.execute(
            select(PersonaConfig)
            .where(*owned(PersonaConfig))
            .order_by(desc(PersonaConfig.version))
            .limit(1)
        )
    ).scalar_one_or_none()
    next_version = (latest.version + 1) if latest else 1

    # Deactivate previous
    if latest:
        latest.isActive = False

    persona = PersonaConfig(
        tenantId=resolve_account_scope().tenant_id,
        ownerId=resolve_account_scope().owner_id,
        version=next_version,
        systemPrompt=payload.get("systemPrompt", ""),
        changeSummary=payload.get("changeSummary", ""),
        isActive=True,
    )
    db.add(persona)
    await db.commit()
    await db.refresh(persona)
    return {"id": persona.id, "version": persona.version}
