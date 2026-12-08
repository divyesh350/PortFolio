"""
File: auth.py
Description: Admin authentication endpoints (`/api/admin/auth/login`, `/logout`, `/me`).

Responsibilities:
    - Validate login payload, enforce distributed rate limit (`5` per 15m),
      verify scrypt password in constant time, and set `portfolio_admin_session` HttpOnly cookie.
    - Preserve exact JSON shapes expected by `login-form.tsx` and `Sidebar.tsx`.

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import (
    check_distributed_rate_limit,
    get_current_admin,
    get_trusted_client_ip,
)
from app.core.config import get_settings
from app.core.security import (
    SESSION_COOKIE_NAME,
    SESSION_MAX_AGE_SECONDS,
    AdminSessionPayload,
    create_session_token,
    verify_password_constant_time,
)
from app.db.models.cms import AdminUser
from app.db.session import get_db_session

router = APIRouter(prefix="/api/admin/auth", tags=["auth"])
obsidian_auth_router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    """Login request body matching `loginSchema`."""

    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=512)


@router.post("/login")
async def login(
    payload: LoginRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> Response:
    """Authenticate AdminUser and issue `portfolio_admin_session` cookie."""
    email = payload.email.strip().lower()
    ip = get_trusted_client_ip(request)
    allowed, _ = await check_distributed_rate_limit(request, f"login:{ip}:{email}")
    if not allowed:
        return JSONResponse(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            content={"error": "Too many login attempts. Try again later."},
        )

    admin = (
        await db.execute(select(AdminUser).where(func.lower(AdminUser.email) == email))
    ).scalar_one_or_none()
    valid = verify_password_constant_time(
        payload.password,
        admin.passwordHash if admin else None,
    )
    if admin is None or not valid:
        return JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"error": "Invalid email or password"},
        )

    settings = get_settings()
    token = create_session_token(
        AdminSessionPayload(sub=admin.id, email=admin.email, name=admin.name),
        secret_override=settings.auth_secret or None,
    )
    response = JSONResponse(
        status_code=status.HTTP_200_OK,
        content={"user": {"id": admin.id, "email": admin.email, "name": admin.name}},
    )
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        secure=(settings.node_env == "production"),
        samesite="lax",
        max_age=SESSION_MAX_AGE_SECONDS,
        path="/",
    )
    return response


@router.post("/logout")
async def logout() -> Response:
    """Clear `portfolio_admin_session` cookie."""
    response = JSONResponse(status_code=status.HTTP_200_OK, content={"success": True})
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return response


@router.get("/me")
async def me(
    session: Annotated[AdminSessionPayload | None, Depends(get_current_admin)],
) -> Response:
    """Return active admin session claims or HTTP 401."""
    if session is None:
        return JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED, content={"error": "Unauthorized"}
        )
    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content={"user": {"sub": session.sub, "email": session.email, "name": session.name}},
    )


@obsidian_auth_router.get("/obsidian-check")
async def obsidian_check(
    request: Request,
    session: Annotated[AdminSessionPayload | None, Depends(get_current_admin)],
) -> Response:
    """Caddy forward_auth gate for `/obsidian/*` using the JARVIS admin session cookie."""
    if session is None:
        accept = request.headers.get("accept", "")
        if "text/html" in accept:
            return Response(
                status_code=status.HTTP_302_FOUND,
                headers={"Location": "/admin/login"},
            )
        return JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"error": "Unauthorized"},
        )
    return Response(
        status_code=status.HTTP_200_OK,
        headers={"X-Admin-User": session.email},
    )
