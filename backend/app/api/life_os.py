"""Compose life_os endpoints. Preserve public imports used by existing clients."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.life_os_routes.finance import router as finance_router
from app.api.life_os_routes.habits import HabitLogCreate as HabitLogCreate
from app.api.life_os_routes.habits import log_habit as log_habit
from app.api.life_os_routes.habits import router as habits_router
from app.api.life_os_routes.planning import router as planning_router
from app.api.life_os_routes.schedules import router as schedules_router
from app.api.life_os_routes.tasks import router as tasks_router

router = APIRouter(prefix="/api/life-os", tags=["life-os"])
router.include_router(planning_router)
router.include_router(tasks_router)
router.include_router(habits_router)
router.include_router(finance_router)
router.include_router(schedules_router)
