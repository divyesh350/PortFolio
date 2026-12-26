"""
File: settings.py
Description: App Settings endpoints (single-user).

Routes:
    - GET  /api/settings                    - Get all settings
    - PATCH /api/settings                   - Update settings
    - GET  /api/settings/assistant-name     - Get assistant name
    - PATCH /api/settings/assistant-name    - Update assistant name
    - GET  /api/settings/data/preview       - Count deletable personal data
    - POST /api/settings/data/delete        - Selectively delete personal data

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from typing import Annotated, Any
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.core.utils import get_redis, owned, resolve_account_scope
from app.db.models.jarvis import JarvisSettings
from app.db.models.settings import AppSettings
from app.db.session import get_db_session
from app.services.data_delete import (
    CONFIRMATION_PHRASE,
    delete_personal_data,
    is_owner_session,
    preview_personal_data,
)
from app.services.decision.telemetry import decision_provider_health
from app.services.decision.types import DecisionSettings
from app.services.secrets import (
    delete_secret,
    get_secret_catalog,
    get_secret_status_map,
    test_secret,
    upsert_secret,
)
from app.services.swarm.types import SwarmSettings
from app.services.voice import VoiceService
from app.services.voice.types import merge_voice_fallback_config

router = APIRouter(prefix="/api/settings", tags=["settings"])


class DataDeleteRequest(BaseModel):
    categories: list[str] = Field(min_length=1)
    confirmationPhrase: str = Field(min_length=1)


def _require_owner_session(admin: AdminSessionPayload) -> AdminSessionPayload:
    if not is_owner_session(admin):
        raise HTTPException(status_code=403, detail="Owner session required")
    return admin


class SettingsUpdate(BaseModel):
    assistantName: str | None = None
    activeVoiceProvider: str | None = None
    activeVoiceId: str | None = None
    voiceCallAutoSend: bool | None = None
    modelPreferences: dict[str, Any] | None = None
    orchestrationMode: str | None = None
    maxParallelAgents: int | None = None
    ragTopK: int | None = None
    murfMonthlyCharCap: int | None = None
    reserveMurfForLiveCall: bool | None = None
    pairedEdgeVoiceId: str | None = None
    behaviorStyleTone: str | None = None
    behaviorWarmth: str | None = None
    behaviorEnthusiasm: str | None = None
    behaviorEmoji: str | None = None
    behaviorVisualAnswers: str | None = None
    behaviorHeadersLists: str | None = None
    voiceEngineMode: str | None = None
    liveVoiceStandbySec: int | None = None
    runtimePreset: str | None = None
    wikiAutoCompileEnabled: bool | None = None
    tier1FastReadsEnabled: bool | None = None
    llmRotationPolicy: str | None = None
    agentModelOverrides: dict[str, Any] | None = None
    gmailMonitorEnabled: bool | None = None
    gmailPollMinutes: int | None = None
    requireApprovalForCrud: bool | None = None
    defaultBrowserProvider: str | None = None
    primaryTimezone: str | None = None
    quietHoursEnabled: bool | None = None
    quietHoursStart: str | None = None
    quietHoursEnd: str | None = None
    proactiveBriefingEnabled: bool | None = None
    proactiveBriefingTime: str | None = None
    proactiveOverdueNudgeEnabled: bool | None = None
    proactiveJobFollowupEnabled: bool | None = None
    proactiveTelegramEnabled: bool | None = None
    skillLearningEnabled: bool | None = None
    editableApprovalsEnabled: bool | None = None
    voiceFallbackConfig: dict[str, Any] | None = None
    decisionIntelligence: dict[str, Any] | None = None
    swarm: dict[str, Any] | None = None


class AssistantNameUpdate(BaseModel):
    name: str = Field(..., min_length=1, max_length=50)


class SecretUpsertRequest(BaseModel):
    value: str = Field(..., min_length=1, max_length=4096)


@router.get("")
async def get_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Get all settings (both JarvisSettings and AppSettings)."""
    # JarvisSettings
    jarvis_settings = (
        await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
    ).scalar_one_or_none()
    if not jarvis_settings:
        jarvis_settings = JarvisSettings(
            id=uuid4().hex,
            tenantId=resolve_account_scope().tenant_id,
            ownerId=resolve_account_scope().owner_id,
        )
        db.add(jarvis_settings)
        await db.commit()
        await db.refresh(jarvis_settings)

    # AppSettings
    app_settings = (await db.execute(select(AppSettings))).scalar_one_or_none()
    if not app_settings:
        app_settings = AppSettings()
        db.add(app_settings)
        await db.commit()
        await db.refresh(app_settings)

    return {
        "assistantName": jarvis_settings.assistantName,
        "activeVoiceProvider": jarvis_settings.activeVoiceProvider,
        "activeVoiceId": jarvis_settings.activeVoiceId,
        "voiceCallAutoSend": jarvis_settings.voiceCallAutoSend,
        "modelPreferences": jarvis_settings.modelPreferences,
        "orchestrationMode": jarvis_settings.orchestrationMode,
        "maxParallelAgents": jarvis_settings.maxParallelAgents,
        "ragTopK": jarvis_settings.ragTopK,
        "murfMonthlyCharCap": jarvis_settings.murfMonthlyCharCap,
        "reserveMurfForLiveCall": jarvis_settings.reserveMurfForLiveCall,
        "pairedEdgeVoiceId": jarvis_settings.pairedEdgeVoiceId,
        "behaviorStyleTone": jarvis_settings.behaviorStyleTone,
        "behaviorWarmth": jarvis_settings.behaviorWarmth,
        "behaviorEnthusiasm": jarvis_settings.behaviorEnthusiasm,
        "behaviorEmoji": jarvis_settings.behaviorEmoji,
        "behaviorVisualAnswers": jarvis_settings.behaviorVisualAnswers,
        "behaviorHeadersLists": jarvis_settings.behaviorHeadersLists,
        "voiceEngineMode": jarvis_settings.voiceEngineMode,
        "liveVoiceStandbySec": jarvis_settings.liveVoiceStandbySec,
        "runtimePreset": jarvis_settings.runtimePreset,
        "wikiAutoCompileEnabled": jarvis_settings.wikiAutoCompileEnabled,
        "tier1FastReadsEnabled": jarvis_settings.tier1FastReadsEnabled,
        "llmRotationPolicy": jarvis_settings.llmRotationPolicy,
        "agentModelOverrides": jarvis_settings.agentModelOverrides,
        "gmailMonitorEnabled": jarvis_settings.gmailMonitorEnabled,
        "gmailPollMinutes": jarvis_settings.gmailPollMinutes,
        "requireApprovalForCrud": jarvis_settings.requireApprovalForCrud,
        "defaultBrowserProvider": jarvis_settings.defaultBrowserProvider,
        "primaryTimezone": getattr(jarvis_settings, "primaryTimezone", "Asia/Kolkata"),
        "quietHoursEnabled": getattr(jarvis_settings, "quietHoursEnabled", False),
        "quietHoursStart": getattr(jarvis_settings, "quietHoursStart", "22:00"),
        "quietHoursEnd": getattr(jarvis_settings, "quietHoursEnd", "08:00"),
        "proactiveBriefingEnabled": getattr(jarvis_settings, "proactiveBriefingEnabled", True),
        "proactiveBriefingTime": getattr(jarvis_settings, "proactiveBriefingTime", "08:30"),
        "proactiveOverdueNudgeEnabled": getattr(
            jarvis_settings, "proactiveOverdueNudgeEnabled", True
        ),
        "proactiveJobFollowupEnabled": getattr(
            jarvis_settings, "proactiveJobFollowupEnabled", True
        ),
        "proactiveTelegramEnabled": getattr(jarvis_settings, "proactiveTelegramEnabled", False),
        "skillLearningEnabled": getattr(jarvis_settings, "skillLearningEnabled", False),
        "editableApprovalsEnabled": getattr(jarvis_settings, "editableApprovalsEnabled", False),
        "voiceFallbackConfig": merge_voice_fallback_config(
            (jarvis_settings.modelPreferences or {}).get("voice")
        ),
        "decisionIntelligence": DecisionSettings.from_preferences(
            jarvis_settings.modelPreferences
            if isinstance(jarvis_settings.modelPreferences, dict)
            else None
        ).to_preferences_fragment(),
        "swarm": SwarmSettings.from_preferences(
            jarvis_settings.modelPreferences
            if isinstance(jarvis_settings.modelPreferences, dict)
            else None
        ).to_preferences_fragment(),
        "appAssistantName": app_settings.assistantName,
    }


@router.patch("")
async def update_settings(
    payload: SettingsUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Update settings."""
    jarvis_settings = (
        await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
    ).scalar_one_or_none()
    if not jarvis_settings:
        jarvis_settings = JarvisSettings(
            id=uuid4().hex,
            tenantId=resolve_account_scope().tenant_id,
            ownerId=resolve_account_scope().owner_id,
        )
        db.add(jarvis_settings)

    app_settings = (await db.execute(select(AppSettings))).scalar_one_or_none()
    if not app_settings:
        app_settings = AppSettings()
        db.add(app_settings)

    # Update JarvisSettings
    jarvis_fields = {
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
        "skillLearningEnabled",
        "editableApprovalsEnabled",
    }
    for field, val in payload.model_dump(exclude_unset=True).items():
        if field in jarvis_fields:
            setattr(jarvis_settings, field, val)
        elif field == "voiceFallbackConfig" and isinstance(val, dict):
            existing_prefs = (
                dict(jarvis_settings.modelPreferences)
                if isinstance(jarvis_settings.modelPreferences, dict)
                else {}
            )
            existing_prefs["voice"] = merge_voice_fallback_config(val)
            jarvis_settings.modelPreferences = existing_prefs
        elif field == "decisionIntelligence" and isinstance(val, dict):
            existing_prefs = (
                dict(jarvis_settings.modelPreferences)
                if isinstance(jarvis_settings.modelPreferences, dict)
                else {}
            )
            merged = {
                **DecisionSettings.from_preferences(existing_prefs).to_preferences_fragment(),
                **val,
            }
            existing_prefs["decision"] = merged
            jarvis_settings.modelPreferences = existing_prefs
        elif field == "swarm" and isinstance(val, dict):
            existing_prefs = (
                dict(jarvis_settings.modelPreferences)
                if isinstance(jarvis_settings.modelPreferences, dict)
                else {}
            )
            merged = {
                **SwarmSettings.from_preferences(existing_prefs).to_preferences_fragment(),
                **val,
            }
            existing_prefs["swarm"] = SwarmSettings.from_preferences(
                {"swarm": merged}
            ).to_preferences_fragment()
            jarvis_settings.modelPreferences = existing_prefs
        elif field == "assistantName":
            setattr(jarvis_settings, field, val)
            setattr(app_settings, field, val)

    await db.commit()
    return {"success": True}


@router.get("/llm-health")
async def get_llm_health(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Prompt-free LLM provider health from persisted usage rows."""
    from app.services.llm_usage import load_usage_metrics, summarize_provider_health

    usage = await load_usage_metrics(db)
    return {"providers": summarize_provider_health(usage)}


@router.get("/decision-health")
async def get_decision_health(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Reachability for decision provider chain."""
    return {"providers": await decision_provider_health(db)}


@router.get("/assistant-name")
async def get_assistant_name(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, str]:
    """Get the assistant name."""
    app_settings = (await db.execute(select(AppSettings))).scalar_one_or_none()
    if not app_settings:
        app_settings = AppSettings()
        db.add(app_settings)
        await db.commit()
        await db.refresh(app_settings)
    return {"name": app_settings.assistantName}


@router.patch("/assistant-name")
async def update_assistant_name(
    payload: AssistantNameUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, str]:
    """Update the assistant name."""
    app_settings = (await db.execute(select(AppSettings))).scalar_one_or_none()
    if not app_settings:
        app_settings = AppSettings()
        db.add(app_settings)

    app_settings.assistantName = payload.name

    # Also update JarvisSettings
    jarvis_settings = (
        await db.execute(select(JarvisSettings).where(*owned(JarvisSettings)))
    ).scalar_one_or_none()
    if jarvis_settings:
        jarvis_settings.assistantName = payload.name

    await db.commit()
    return {"name": payload.name}


@router.get("/secrets")
async def list_secrets_vault(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """List all configurable platform API keys with masked status (`db` | `env` | `none`)."""
    catalog = get_secret_catalog()
    statuses = await get_secret_status_map(db, [item["keyName"] for item in catalog])
    return {
        "keys": [
            {
                **item,
                **(statuses.get(item["keyName"]) or {}),
            }
            for item in catalog
        ]
    }


@router.put("/secrets/{key_name}")
async def save_secret_key(
    key_name: str,
    payload: SecretUpsertRequest,
    request: Request,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Encrypt and store an API key in the DB vault, auto-configuring voice agent IDs."""
    try:
        saved = await upsert_secret(db, key_name, payload.value)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    norm_key = str(saved.get("keyName") or key_name).lower()
    provider_for_key = {
        "elevenlabs": "elevenlabs",
        "fish_audio_agents": "fish-audio",
        "fish_audio_tts": "fish-audio",
    }.get(norm_key)

    if provider_for_key:
        try:
            svc = VoiceService(db, get_redis(request))
            auto_agent = await svc.ensure_provider_agent_id(provider_for_key, force_refresh=True)
            saved["autoConfiguredAgent"] = auto_agent
        except Exception as exc:  # fail-open so saving the API key never fails
            saved["autoConfiguredAgent"] = {
                "ok": False,
                "provider": provider_for_key,
                "action": "error",
                "detail": str(exc),
            }

    return saved


@router.delete("/secrets/{key_name}")
async def remove_secret_key(
    key_name: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Remove a DB-stored API key override (reverts to .env if set)."""
    return await delete_secret(db, key_name)


@router.post("/secrets/{key_name}/test")
async def test_secret_key(
    key_name: str,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Verify connectivity of a configured API key."""
    return await test_secret(db, key_name)


@router.get("/data/preview")
async def preview_data_delete(
    admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Return live counts for personal data categories the owner can delete."""
    _require_owner_session(admin)
    return await preview_personal_data(db, admin)


@router.post("/data/delete")
async def delete_selected_data(
    payload: DataDeleteRequest,
    request: Request,
    admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Delete selected personal JARVIS data after typed confirmation."""
    _require_owner_session(admin)
    if payload.confirmationPhrase != CONFIRMATION_PHRASE:
        raise HTTPException(status_code=400, detail="Type DELETE MY DATA to confirm.")
    try:
        return await delete_personal_data(
            db,
            categories=payload.categories,
            confirmation_phrase=payload.confirmationPhrase,
            admin=admin,
            redis_client=get_redis(request),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Could not delete selected data.",
        ) from exc
