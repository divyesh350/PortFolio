"""
File: owner_main.py
Description: Owner-plane FastAPI entrypoint served on port 8001.

The tenant API stays on app.main. This process only exposes owner routes so
local dev and the owner host can reach /api/owner/health without importing
tenant lifespan jobs.

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.responses import JSONResponse


def create_owner_app() -> FastAPI:
    """Construct the owner-plane FastAPI application."""
    application = FastAPI(title="JARVIS Owner API", version="1.0.0")

    @application.get("/api/owner/health")
    async def owner_health() -> JSONResponse:
        """Liveness check for the owner API process."""
        return JSONResponse(status_code=200, content={"status": "ok", "plane": "owner"})

    return application


app = create_owner_app()
