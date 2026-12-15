"""
File: settings.py
Description: App Settings endpoints (single-user).

Routes:
    - GET  /api/settings                    - Get all settings
    - PATCH /api/settings                   - Update settings
    - GET  /api/settings/assistant-name     - Get assistant name
    - PATCH /api/settings/assistant-name    - Update assistant name

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.security import AdminSessionPayload
from app.db.models.jarvis import JarvisSettings
from app.db.models.settings import AppSettings
from app.db.session import get_db_session

router = APIRouter(prefix="/api/settings", tags=["settings"])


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


class AssistantNameUpdate(BaseModel):
    name: str = Field(..., min_length=1, max_length=50)


@router.get("")
async def get_settings(
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Get all settings (both JarvisSettings and AppSettings)."""
    # JarvisSettings
    jarvis_settings = (await db.execute(select(JarvisSettings))).scalar_one_or_none()
    if not jarvis_settings:
        jarvis_settings = JarvisSettings()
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
        "appAssistantName": app_settings.assistantName,
    }


@router.patch("")
async def update_settings(
    payload: SettingsUpdate,
    _: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Update settings."""
    jarvis_settings = (await db.execute(select(JarvisSettings))).scalar_one_or_none()
    if not jarvis_settings:
        jarvis_settings = JarvisSettings()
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
    }
    for field, val in payload.model_dump(exclude_unset=True).items():
        if field in jarvis_fields:
            setattr(jarvis_settings, field, val)
        elif field == "assistantName":
            setattr(jarvis_settings, field, val)
            setattr(app_settings, field, val)

    await db.commit()
    return {"success": True}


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
    jarvis_settings = (await db.execute(select(JarvisSettings))).scalar_one_or_none()
    if jarvis_settings:
        jarvis_settings.assistantName = payload.name

    await db.commit()
    return {"name": payload.name}
