"""Compose jarvis endpoints. Preserve public imports used by existing clients."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.jarvis_routes.agent_v2 import router as agent_v2_router
from app.api.jarvis_routes.artifacts import router as artifacts_router
from app.api.jarvis_routes.briefing import router as briefing_router
from app.api.jarvis_routes.chats import router as chats_router
from app.api.jarvis_routes.connections import mcp_router
from app.api.jarvis_routes.connections import router as connections_router
from app.api.jarvis_routes.mail import router as mail_router
from app.api.jarvis_routes.media import router as media_router
from app.api.jarvis_routes.preferences import router as preferences_router
from app.api.jarvis_routes.proposals import router as proposals_router
from app.api.jarvis_routes.runs import router as runs_router
from app.api.jarvis_routes.skills import router as skills_router
from app.api.jarvis_routes.swarms import router as swarms_router
from app.api.jarvis_routes.today import router as today_router
from app.api.jarvis_routes.workspace import router as workspace_router

router = APIRouter(prefix="/api/jarvis", tags=["jarvis"])
router.include_router(runs_router)
router.include_router(workspace_router)
router.include_router(mail_router)
router.include_router(today_router)
router.include_router(chats_router)
router.include_router(skills_router)
router.include_router(swarms_router)
router.include_router(artifacts_router)
router.include_router(proposals_router)
router.include_router(preferences_router)
router.include_router(briefing_router)
router.include_router(media_router)
router.include_router(agent_v2_router)
router.include_router(connections_router)
router.include_router(mcp_router)
