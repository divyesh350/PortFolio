"""Compose cms endpoints. Preserve public imports used by existing clients."""

from __future__ import annotations

from fastapi import (
    APIRouter,
)

from app.api.cms_routes.content import router as content_router
from app.api.cms_routes.experience import router as experience_router
from app.api.cms_routes.projects import router as projects_router
from app.api.cms_routes.resume import router as resume_router
from app.api.cms_routes.skills import router as skills_router

router = APIRouter(prefix="/api/admin", tags=["cms"])
router.include_router(projects_router)
router.include_router(experience_router)
router.include_router(skills_router)
router.include_router(content_router)
router.include_router(resume_router)
