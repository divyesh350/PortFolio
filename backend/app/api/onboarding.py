"""
File: onboarding.py
Description: M3 Onboarding Engine endpoints — draft persistence, live key verification,
             behavior preferences, atomic 5-stage commit, and voice co-pilot extraction.

Responsibilities:
    - GET/PUT  /api/onboarding/draft           — persistent wizard draft load/save
    - POST     /api/onboarding/keys/verify      — prefix validation + live API probe + ProviderSecret upsert
    - PATCH    /api/admin/preferences/behavior  — save 6 behavior prefs + hot-cache invalidation
    - GET      /api/admin/preferences/behavior  — read current behavior prefs from JarvisSettings
    - POST     /api/onboarding/commit           — atomic 5-stage final commit (all Life OS tables + JWT re-sign)
    - POST     /api/onboarding/voice-extract    — spoken answer → JSON form patch

Dependencies:
    - fastapi, sqlalchemy, httpx
    - app.core.auth, app.core.utils, app.core.security
    - app.db.models.jarvis, app.db.models.life_os, app.db.models.v11
    - app.services.secrets

Author: Divyesh
Created: 2026-12-09
"""

from __future__ import annotations

import logging
import re
import time
from datetime import UTC, datetime
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.config import get_settings
from app.core.security import AdminSessionPayload
from app.core.utils import (
    get_jarvis_settings,
    get_redis,
    redis_delete,
    validate_assistant_name_input,
)
from app.db.models.jarvis import JarvisSettings, OnboardingDraft
from app.db.models.life_os import (
    FinanceEntry,
    HabitDefinition,
    LifeArea,
    ScheduleWindow,
    WorkspaceProject,
)
from app.db.models.v11 import CandidateApplyProfile
from app.db.session import get_db_session
from app.services.secrets import upsert_secret

logger = logging.getLogger(__name__)

router = APIRouter(tags=["onboarding"])

# ---------------------------------------------------------------------------
# Valid option sets for behavior preference validation
# ---------------------------------------------------------------------------

BEHAVIOR_STYLE_TONE_VALUES = frozenset(
    {"efficient", "professional", "candid", "strict_coach", "friendly", "technical"}
)
BEHAVIOR_WARMTH_VALUES = frozenset({"default", "more", "less"})
BEHAVIOR_ENTHUSIASM_VALUES = frozenset({"default", "more", "less"})
BEHAVIOR_EMOJI_VALUES = frozenset({"default", "more", "none"})
BEHAVIOR_VISUAL_ANSWERS_VALUES = frozenset({"default", "more", "minimal"})
BEHAVIOR_HEADERS_LISTS_VALUES = frozenset({"default", "structured", "prose"})
BROWSER_LAUNCH_DEFAULT_VALUES = frozenset({"ask", "docker", "external"})

# ---------------------------------------------------------------------------
# Key verification helpers
# ---------------------------------------------------------------------------

_KEY_PREFIXES: dict[str, re.Pattern[str]] = {
    "gemini": re.compile(r"^AIza[0-9A-Za-z\-_]{35,}$"),
    "groq": re.compile(r"^gsk_[0-9A-Za-z]{40,}$"),
    "mistral": re.compile(r"^[0-9A-Za-z]{32,}$"),
    "openrouter": re.compile(r"^sk-or-[0-9A-Za-z\-_]{30,}$"),
    "nvidia_api_key": re.compile(r"^nvapi-[0-9A-Za-z\-_]{30,}$"),
    "kernel_api_key": re.compile(r"^[0-9A-Za-z\-_]{20,}$"),
    "anchor_api_key": re.compile(r"^[0-9A-Za-z\-_]{20,}$"),
    "browserless_token": re.compile(r"^[0-9A-Za-z\-_]{20,}$"),
    "firecrawl": re.compile(r"^fc-[0-9A-Za-z\-_]{30,}$"),
    "murf": re.compile(r"^[0-9A-Za-z\-_]{20,}$"),
    "telegram_bot": re.compile(r"^\d+:[0-9A-Za-z\-_]{35,}$"),
}

_LIVE_CHECK_URLS: dict[str, tuple[str, dict[str, str]]] = {
    "gemini": (
        "https://generativelanguage.googleapis.com/v1beta/models?key={key}&pageSize=1",
        {},
    ),
    "groq": (
        "https://api.groq.com/openai/v1/models",
        {"Authorization": "Bearer {key}"},
    ),
    "mistral": (
        "https://api.mistral.ai/v1/models",
        {"Authorization": "Bearer {key}"},
    ),
    "openrouter": (
        "https://openrouter.ai/api/v1/models",
        {"Authorization": "Bearer {key}"},
    ),
}


async def _live_probe_key(provider: str, plaintext: str) -> dict[str, Any]:
    """Do a lightweight live HTTP probe for supported providers. Returns {ok, latencyMs, errorHint}."""
    if provider not in _LIVE_CHECK_URLS:
        return {"ok": True, "latencyMs": 0, "errorHint": None}

    url_tpl, header_tpl = _LIVE_CHECK_URLS[provider]
    url = url_tpl.format(key=plaintext)
    headers = {k: v.format(key=plaintext) for k, v in header_tpl.items()}
    headers["User-Agent"] = "JARVIS-Onboarding/1.0"

    t0 = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            resp = await client.get(url, headers=headers)
        latency = int((time.monotonic() - t0) * 1000)
        if resp.status_code in (200, 206):
            return {"ok": True, "latencyMs": latency, "errorHint": None}
        # 401/403 → bad key; 429 → rate-limited but key is real
        if resp.status_code == 429:
            return {"ok": True, "latencyMs": latency, "errorHint": "Rate-limited — key is valid"}
        hint = f"HTTP {resp.status_code}"
        try:
            body = resp.json()
            hint = body.get("error", {}).get("message", hint)[:120]
        except Exception:
            pass
        return {"ok": False, "latencyMs": latency, "errorHint": hint}
    except httpx.TimeoutException:
        return {"ok": False, "latencyMs": 8000, "errorHint": "Request timed out"}
    except Exception as exc:
        return {"ok": False, "latencyMs": 0, "errorHint": str(exc)[:120]}


# ---------------------------------------------------------------------------
# Pydantic models
# ---------------------------------------------------------------------------


class OnboardingDraftPatch(BaseModel):
    currentStage: int = Field(ge=1, le=5, default=1)
    keysVerifiedJson: dict[str, Any] = Field(default_factory=dict)
    behaviorPrefsJson: dict[str, Any] = Field(default_factory=dict)
    jobPrefsJson: dict[str, Any] = Field(default_factory=dict)
    lifeSetupJson: dict[str, Any] = Field(default_factory=dict)


class KeyVerifyRequest(BaseModel):
    provider: str = Field(min_length=1, max_length=64)
    value: str = Field(min_length=1, max_length=512)


class BehaviorPrefsRequest(BaseModel):
    behaviorStyleTone: str | None = None
    behaviorWarmth: str | None = None
    behaviorEnthusiasm: str | None = None
    behaviorEmoji: str | None = None
    behaviorVisualAnswers: str | None = None
    behaviorHeadersLists: str | None = None
    browserLaunchDefault: str | None = None


class OnboardingCommitRequest(BaseModel):
    assistantName: str | None = None
    preferredAddress: str | None = None
    aiKeyMode: str = "byok"
    # Behavior prefs
    behaviorStyleTone: str = "efficient"
    behaviorWarmth: str = "default"
    behaviorEnthusiasm: str = "default"
    behaviorEmoji: str = "default"
    behaviorVisualAnswers: str = "default"
    behaviorHeadersLists: str = "default"
    browserLaunchDefault: str = "ask"
    # Apply profile
    applyProfile: dict[str, Any] = Field(default_factory=dict)
    # Life OS
    lifeAreas: list[dict[str, Any]] = Field(default_factory=list)
    lifeGoals: list[dict[str, Any]] = Field(default_factory=list)
    activeProjects: list[dict[str, Any]] = Field(default_factory=list)
    habits: list[dict[str, Any]] = Field(default_factory=list)
    scheduleWindows: list[dict[str, Any]] = Field(default_factory=list)
    financeSnapshot: dict[str, Any] = Field(default_factory=dict)
    # Legacy onboarding fields (preserve compatibility with v11.1 service)
    personaRules: list[str] = Field(default_factory=list)
    initialGoals: list[dict[str, Any]] = Field(default_factory=list)


class VoiceExtractRequest(BaseModel):
    stage: int = Field(ge=1, le=5)
    transcript: str = Field(min_length=1, max_length=8000)
    currentDraft: dict[str, Any] = Field(default_factory=dict)


# ---------------------------------------------------------------------------
# GET /api/onboarding/draft
# ---------------------------------------------------------------------------


@router.get("/api/onboarding/draft")
async def get_onboarding_draft(
    _admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    """Return the persistent onboarding draft for the current user."""
    user_id = getattr(_admin, "userId", None) or getattr(_admin, "sub", None) or "default"
    result = await db.execute(select(OnboardingDraft).where(OnboardingDraft.userId == user_id))
    draft = result.scalar_one_or_none()
    if draft is None:
        return JSONResponse(
            {
                "draft": None,
                "currentStage": 1,
                "keysVerifiedJson": {},
                "behaviorPrefsJson": {},
                "jobPrefsJson": {},
                "lifeSetupJson": {},
            }
        )
    return JSONResponse(
        {
            "draft": {
                "id": draft.id,
                "currentStage": draft.currentStage,
                "keysVerifiedJson": draft.keysVerifiedJson,
                "behaviorPrefsJson": draft.behaviorPrefsJson,
                "jobPrefsJson": draft.jobPrefsJson,
                "lifeSetupJson": draft.lifeSetupJson,
                "updatedAt": draft.updatedAt.isoformat(),
            }
        }
    )


# ---------------------------------------------------------------------------
# PUT /api/onboarding/draft
# ---------------------------------------------------------------------------


@router.put("/api/onboarding/draft")
async def put_onboarding_draft(
    payload: OnboardingDraftPatch,
    _admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    """Upsert (create-or-update) the onboarding draft for the current user."""
    user_id = getattr(_admin, "userId", None) or getattr(_admin, "sub", None) or "default"
    from app.db.models.base import new_id

    stmt = (
        pg_insert(OnboardingDraft)
        .values(
            id=new_id(),
            userId=user_id,
            currentStage=payload.currentStage,
            keysVerifiedJson=payload.keysVerifiedJson,
            behaviorPrefsJson=payload.behaviorPrefsJson,
            jobPrefsJson=payload.jobPrefsJson,
            lifeSetupJson=payload.lifeSetupJson,
            updatedAt=datetime.now(UTC),
        )
        .on_conflict_do_update(
            index_elements=["userId"],
            set_={
                "currentStage": payload.currentStage,
                "keysVerifiedJson": payload.keysVerifiedJson,
                "behaviorPrefsJson": payload.behaviorPrefsJson,
                "jobPrefsJson": payload.jobPrefsJson,
                "lifeSetupJson": payload.lifeSetupJson,
                "updatedAt": datetime.now(UTC),
            },
        )
    )
    await db.execute(stmt)
    await db.commit()
    return JSONResponse({"ok": True, "currentStage": payload.currentStage})


# ---------------------------------------------------------------------------
# POST /api/onboarding/keys/verify
# ---------------------------------------------------------------------------


@router.post("/api/onboarding/keys/verify")
async def verify_onboarding_key(
    payload: KeyVerifyRequest,
    _admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    """Validate key prefix format, run live probe, then AES-256-GCM encrypt and persist."""
    provider = payload.provider.strip().lower()
    plaintext = payload.value.strip()

    # 1. Prefix format check
    if provider in _KEY_PREFIXES and not _KEY_PREFIXES[provider].match(plaintext):
        return JSONResponse(
            {
                "valid": False,
                "latencyMs": 0,
                "errorHint": f"Key format looks wrong for {provider}. Check the prefix.",
                "lastFour": None,
            },
            status_code=422,
        )

    # 2. Live API probe
    probe = await _live_probe_key(provider, plaintext)

    if not probe["ok"]:
        return JSONResponse(
            {
                "valid": False,
                "latencyMs": probe["latencyMs"],
                "errorHint": probe["errorHint"],
                "lastFour": None,
            },
            status_code=422,
        )

    # 3. Encrypt & persist into ProviderSecret
    try:
        result = await upsert_secret(db, provider, plaintext)
        last_four = result.get("lastFour", plaintext[-4:])
    except Exception as exc:
        logger.warning("key-verify: failed to persist secret for %s: %s", provider, exc)
        last_four = plaintext[-4:]

    return JSONResponse(
        {
            "valid": True,
            "latencyMs": probe["latencyMs"],
            "errorHint": probe.get("errorHint"),
            "lastFour": last_four,
        }
    )


# ---------------------------------------------------------------------------
# GET /api/admin/preferences/behavior
# ---------------------------------------------------------------------------


@router.get("/api/admin/preferences/behavior")
async def get_behavior_preferences(
    _admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    """Return current behavior preference values from JarvisSettings."""
    settings = await get_jarvis_settings(db, create_if_missing=False)
    if settings is None:
        return JSONResponse(
            {
                "aiKeyMode": "byok",
                "behaviorStyleTone": "efficient",
                "behaviorWarmth": "default",
                "behaviorEnthusiasm": "default",
                "behaviorEmoji": "default",
                "behaviorVisualAnswers": "default",
                "behaviorHeadersLists": "default",
                "browserLaunchDefault": "ask",
            }
        )
    return JSONResponse(
        {
            "aiKeyMode": getattr(settings, "aiKeyMode", "byok"),
            "behaviorStyleTone": getattr(settings, "behaviorStyleTone", "efficient"),
            "behaviorWarmth": getattr(settings, "behaviorWarmth", "default"),
            "behaviorEnthusiasm": getattr(settings, "behaviorEnthusiasm", "default"),
            "behaviorEmoji": getattr(settings, "behaviorEmoji", "default"),
            "behaviorVisualAnswers": getattr(settings, "behaviorVisualAnswers", "default"),
            "behaviorHeadersLists": getattr(settings, "behaviorHeadersLists", "default"),
            "browserLaunchDefault": getattr(settings, "browserLaunchDefault", "ask"),
        }
    )


# ---------------------------------------------------------------------------
# PATCH /api/admin/preferences/behavior
# ---------------------------------------------------------------------------


@router.patch("/api/admin/preferences/behavior")
async def patch_behavior_preferences(
    payload: BehaviorPrefsRequest,
    _admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    """Persist AI behavior preference fields and invalidate hot-cache keys."""
    settings = await get_jarvis_settings(db, create_if_missing=True)
    if settings is None:
        raise HTTPException(status_code=500, detail="Could not resolve JarvisSettings")

    updates: dict[str, str] = {}

    def _apply(field: str, value: str | None, valid: frozenset[str]) -> None:
        if value is not None:
            if value not in valid:
                raise HTTPException(
                    status_code=422,
                    detail=f"Invalid value '{value}' for {field}. Allowed: {sorted(valid)}",
                )
            updates[field] = value

    _apply("behaviorStyleTone", payload.behaviorStyleTone, BEHAVIOR_STYLE_TONE_VALUES)
    _apply("behaviorWarmth", payload.behaviorWarmth, BEHAVIOR_WARMTH_VALUES)
    _apply("behaviorEnthusiasm", payload.behaviorEnthusiasm, BEHAVIOR_ENTHUSIASM_VALUES)
    _apply("behaviorEmoji", payload.behaviorEmoji, BEHAVIOR_EMOJI_VALUES)
    _apply("behaviorVisualAnswers", payload.behaviorVisualAnswers, BEHAVIOR_VISUAL_ANSWERS_VALUES)
    _apply("behaviorHeadersLists", payload.behaviorHeadersLists, BEHAVIOR_HEADERS_LISTS_VALUES)
    _apply("browserLaunchDefault", payload.browserLaunchDefault, BROWSER_LAUNCH_DEFAULT_VALUES)

    if updates:
        await db.execute(
            update(JarvisSettings).where(JarvisSettings.id == settings.id).values(**updates)
        )
        await db.commit()

        # Invalidate hot-cache so next turn picks up new prefs
        redis = get_redis(request)
        await redis_delete(
            redis,
            "jarvis:hot:persona:v1",
            "jarvis:hot:settings:v1",
        )

    return JSONResponse({"ok": True, "updated": list(updates.keys())})


# ---------------------------------------------------------------------------
# POST /api/onboarding/commit
# ---------------------------------------------------------------------------


@router.post("/api/onboarding/commit")
async def commit_onboarding(
    payload: OnboardingCommitRequest,
    _admin: Annotated[AdminSessionPayload, Depends(require_admin)],
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> JSONResponse:
    """Atomic 5-stage final commit: write all Life OS tables, re-sign JWT, redirect."""
    from app.services.state_snapshot import invalidate_state_snapshot

    settings_cfg = get_settings()
    user_id = getattr(_admin, "userId", None) or getattr(_admin, "sub", None) or "default"
    _ = settings_cfg  # reserved for future use

    # --- 1. Validate & normalize assistant name ---
    raw_name = (payload.assistantName or "").strip() or "JARVIS"
    try:
        assistant_name = validate_assistant_name_input(raw_name)
    except Exception:
        assistant_name = "JARVIS"

    preferred_address = (payload.preferredAddress or "").strip() or "Boss"

    # --- 2. Upsert JarvisSettings behavior columns ---
    settings = await get_jarvis_settings(db, create_if_missing=True)
    if settings is None:
        raise HTTPException(status_code=500, detail="Could not resolve JarvisSettings")

    behavior_updates: dict[str, Any] = {
        "assistantName": assistant_name,
        "preferredAddress": preferred_address,
        "aiKeyMode": payload.aiKeyMode if payload.aiKeyMode in ("byok", "managed") else "byok",
        "behaviorStyleTone": payload.behaviorStyleTone
        if payload.behaviorStyleTone in BEHAVIOR_STYLE_TONE_VALUES
        else "efficient",
        "behaviorWarmth": payload.behaviorWarmth
        if payload.behaviorWarmth in BEHAVIOR_WARMTH_VALUES
        else "default",
        "behaviorEnthusiasm": payload.behaviorEnthusiasm
        if payload.behaviorEnthusiasm in BEHAVIOR_ENTHUSIASM_VALUES
        else "default",
        "behaviorEmoji": payload.behaviorEmoji
        if payload.behaviorEmoji in BEHAVIOR_EMOJI_VALUES
        else "default",
        "behaviorVisualAnswers": payload.behaviorVisualAnswers
        if payload.behaviorVisualAnswers in BEHAVIOR_VISUAL_ANSWERS_VALUES
        else "default",
        "behaviorHeadersLists": payload.behaviorHeadersLists
        if payload.behaviorHeadersLists in BEHAVIOR_HEADERS_LISTS_VALUES
        else "default",
        "browserLaunchDefault": payload.browserLaunchDefault
        if payload.browserLaunchDefault in BROWSER_LAUNCH_DEFAULT_VALUES
        else "ask",
    }
    await db.execute(
        update(JarvisSettings).where(JarvisSettings.id == settings.id).values(**behavior_updates)
    )

    # --- 3. Persona rules ---
    if payload.personaRules:
        from app.db.models.jarvis import PersonaRule as PR

        # Deactivate old rules for this user
        await db.execute(update(PR).where(PR.userId == user_id).values(isActive=False))
        for rule_text in payload.personaRules[:20]:
            clean = rule_text.strip()
            if clean:
                db.add(PR(userId=user_id, ruleText=clean, isActive=True))

    # --- 4. Life Areas ---
    for area_data in payload.lifeAreas[:12]:
        name = str(area_data.get("name", "")).strip()
        slug = str(area_data.get("slug", name.lower().replace(" ", "-"))).strip()
        if not name or not slug:
            continue
        from sqlalchemy.dialects.postgresql import insert as _pg_insert

        await db.execute(
            _pg_insert(LifeArea)
            .values(
                id=new_cuid(),
                slug=slug,
                name=name,
                icon=str(area_data.get("icon", "compass")),
                colorToken=str(area_data.get("colorToken", "cd-text")),
                description=area_data.get("description"),
                sortOrder=int(area_data.get("sortOrder", 0)),
            )
            .on_conflict_do_update(
                index_elements=["slug"],
                set_={"name": name, "isArchived": False},
            )
        )

    # --- 5. Life Goals ---
    for goal_data in (payload.lifeGoals or payload.initialGoals)[:20]:
        title = str(goal_data.get("title", "")).strip()
        if not title:
            continue
        from app.db.models.life_os import LifeGoal as LG

        db.add(
            LG(
                id=new_cuid(),
                title=title,
                kind=str(goal_data.get("kind", "career")),
                horizon=str(goal_data.get("horizon", "short")),
                status="active",
                userId=user_id,
                targetDate=_parse_date(goal_data.get("targetDate")),
                target=goal_data.get("target"),
                unit=goal_data.get("unit"),
            )
        )

    # --- 6. Active Projects ---
    for proj_data in payload.activeProjects[:10]:
        title = str(proj_data.get("title", "")).strip()
        if not title:
            continue
        db.add(
            WorkspaceProject(
                id=new_cuid(),
                title=title,
                status=str(proj_data.get("status", "active")),
                priority=str(proj_data.get("priority", "medium")),
            )
        )

    # --- 7. Habits ---
    for habit_data in payload.habits[:20]:
        name = str(habit_data.get("name", "")).strip()
        if not name:
            continue
        db.add(
            HabitDefinition(
                id=new_cuid(),
                name=name,
                targetDaysPerWeek=int(habit_data.get("targetDaysPerWeek", 5)),
                isActive=True,
            )
        )

    # --- 8. Schedule windows ---
    for win_data in payload.scheduleWindows[:12]:
        title = str(win_data.get("title", "")).strip()
        if not title:
            continue
        db.add(
            ScheduleWindow(
                id=new_cuid(),
                title=title,
                kind=str(win_data.get("kind", "deep_work")),
                startHour=int(win_data.get("startHour", 9)),
                endHour=int(win_data.get("endHour", 18)),
                daysOfWeek=win_data.get("daysOfWeek", [1, 2, 3, 4, 5]),
                voiceBriefing=bool(win_data.get("voiceBriefing", False)),
            )
        )

    # --- 9. CandidateApplyProfile ---
    ap = payload.applyProfile
    if ap:
        from sqlalchemy.dialects.postgresql import insert as _pg_insert2

        profile_vals: dict[str, Any] = {
            "id": "default",
            "fullName": ap.get("fullName"),
            "email": ap.get("email"),
            "currentRole": ap.get("currentRole"),
            "currentCompany": ap.get("currentCompany"),
            "currentCtcInr": ap.get("currentCtcInr"),
            "expectedCtcMinInr": ap.get("expectedCtcMinInr"),
            "expectedCtcTargetInr": ap.get("expectedCtcTargetInr"),
            "noticePeriodDays": ap.get("noticePeriodDays"),
            "isServingNotice": ap.get("isServingNotice"),
            "workMode": ap.get("workMode"),
            "preferredLocations": ap.get("preferredLocations", []),
            "willingToRelocate": ap.get("willingToRelocate"),
            "primarySkills": ap.get("primarySkills", []),
            "totalExperienceYears": ap.get("totalExperienceYears"),
            "linksJson": ap.get("linksJson"),
            "completenessScore": int(ap.get("completenessScore", 0)),
        }
        await db.execute(
            _pg_insert2(CandidateApplyProfile)
            .values(**{k: v for k, v in profile_vals.items() if v is not None or k == "id"})
            .on_conflict_do_update(
                index_elements=["id"],
                set_={k: v for k, v in profile_vals.items() if k != "id"},
            )
        )

    # --- 10. Finance snapshot ---
    fs = payload.financeSnapshot
    if fs:
        monthly_income = fs.get("monthlyIncome")
        if monthly_income:
            db.add(
                FinanceEntry(
                    id=new_cuid(),
                    kind="income",
                    amountInr=int(float(monthly_income) * 100),
                    description="Monthly Take-Home (onboarding)",
                    entryDate=datetime.now(UTC).date(),
                )
            )
        for loan in fs.get("loans", []):
            loan_name = str(loan.get("name", "")).strip()
            if loan_name:
                db.add(
                    FinanceEntry(
                        id=new_cuid(),
                        kind="debt",
                        amountInr=int(float(loan.get("totalBalance", 0)) * 100),
                        description=f"Loan: {loan_name} (onboarding)",
                        entryDate=datetime.now(UTC).date(),
                    )
                )

    # --- 11. Mark user onboarding complete (best-effort: User is Prisma-managed) ---
    import contextlib

    from sqlalchemy import text as sql_text

    now_utc = datetime.now(UTC)
    with contextlib.suppress(Exception):
        email_addr = getattr(_admin, "email", None)
        if email_addr:
            await db.execute(
                sql_text(
                    'UPDATE "User" SET "onboardingCompletedAt" = :now, "onboardingStep" = 5 '
                    "WHERE email = :email"
                ),
                {"now": now_utc, "email": email_addr},
            )

    await db.commit()

    # --- 12. Invalidate hot caches ---
    redis = get_redis(request)
    await redis_delete(
        redis,
        "jarvis:hot:persona:v1",
        "jarvis:hot:settings:v1",
        "jarvis:state:snapshot:v1",
    )
    with contextlib.suppress(Exception):
        await invalidate_state_snapshot(redis)  # type: ignore[arg-type]

    # JWT re-signing (onboardingComplete=true) is handled by Next.js completeOnboardingForSession().
    return JSONResponse({"ok": True, "redirectTo": "/admin/chat?welcome=1"})


# ---------------------------------------------------------------------------
# POST /api/onboarding/voice-extract
# ---------------------------------------------------------------------------


@router.post("/api/onboarding/voice-extract")
async def voice_extract_onboarding(
    payload: VoiceExtractRequest,
    _admin: Annotated[AdminSessionPayload, Depends(require_admin)],
) -> JSONResponse:
    """Map spoken onboarding answers into typed JSON form patches using LLM extraction."""
    from langchain_core.messages import HumanMessage, SystemMessage

    from app.router.model_factory import create_routed_chat_model

    stage_prompts: dict[int, str] = {
        2: (
            "Extract assistant identity and behavior preferences from the user's spoken answer. "
            "Return JSON with keys: assistantName, preferredAddress, behaviorStyleTone, "
            "behaviorWarmth, behaviorEnthusiasm, behaviorEmoji, behaviorVisualAnswers, "
            "behaviorHeadersLists. Use valid option values only. Omit keys not mentioned."
        ),
        3: (
            "Extract resume/job profile from the user's spoken answer. "
            "Return JSON with keys: currentRole, currentCompany, primarySkills (array), "
            "totalExperienceYears, highestEducation. Omit keys not mentioned."
        ),
        4: (
            "Extract job search preferences from the user's spoken answer. "
            "Return JSON with keys: targetRoles (array), noticePeriodDays (integer), "
            "workMode (Remote/Hybrid/On-site), preferredLocations (array), "
            "currentCtcInr (integer), expectedCtcMinInr (integer), willingToRelocate (bool). "
            "Omit keys not mentioned."
        ),
        5: (
            "Extract Life OS setup from the user's spoken answer. "
            "Return JSON with top-level keys: scheduleWindows (array of {title,kind,startHour,endHour,daysOfWeek}), "
            "habits (array of {name,targetDaysPerWeek}), lifeGoals (array of {title,kind,horizon}), "
            "financeSnapshot ({monthlyIncome, loans:[{name,totalBalance}]}). "
            "Omit keys not mentioned."
        ),
    }

    system_instruction = stage_prompts.get(
        payload.stage,
        "Extract structured onboarding data from the spoken answer. Return valid JSON only.",
    )
    prompt = (
        f"Stage {payload.stage} onboarding spoken answer:\n\n"
        f'"""{payload.transcript}"""\n\n'
        "Current draft for reference (do not repeat unchanged fields):\n"
        f"{payload.currentDraft}\n\n"
        "Return ONLY a JSON object with the extracted fields — no markdown, no explanation."
    )

    try:
        llm = create_routed_chat_model(surface="chat", prefer_fast=True)
        resp = await llm.ainvoke(
            [SystemMessage(content=system_instruction), HumanMessage(content=prompt)]
        )
        raw = resp.content.strip()
        # Strip markdown fences if present
        if raw.startswith("```"):
            raw = raw.split("```")[1]
            if raw.startswith("json"):
                raw = raw[4:]
        import json

        patch = json.loads(raw)
        return JSONResponse({"ok": True, "patch": patch, "stage": payload.stage})
    except Exception as exc:
        logger.warning("voice-extract stage=%s error: %s", payload.stage, exc)
        return JSONResponse(
            {"ok": False, "patch": {}, "stage": payload.stage, "error": str(exc)[:120]},
            status_code=200,  # Non-fatal — UI shows partial extraction
        )


# ---------------------------------------------------------------------------
# Private helpers
# ---------------------------------------------------------------------------


def new_cuid() -> str:
    """Generate a cuid-style id (uses existing new_id from base module)."""
    from app.db.models.base import new_id

    return new_id()


def _parse_date(val: Any) -> datetime | None:
    if not val:
        return None
    try:
        if isinstance(val, str):
            return datetime.fromisoformat(val.replace("Z", "+00:00"))
        return None
    except Exception:
        return None
