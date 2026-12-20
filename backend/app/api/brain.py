"""Compose brain endpoints. Preserve public imports used by existing clients."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.brain_routes.graph import router as graph_router
from app.api.brain_routes.memories import router as memories_router

router = APIRouter(prefix="/api/brain", tags=["brain"])
router.include_router(graph_router)
router.include_router(memories_router)
