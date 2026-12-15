"""
File: auth.py
Description: Authentication endpoints for single-user Portfolio + JARVIS Platform.

Routes:
    - POST /api/auth/login          - Portfolio admin login (email/password)
    - POST /api/auth/logout         - Clear session cookie
    - GET  /api/auth/me             - Get current session
    - GET  /api/auth/google/login   - Initiate Google OAuth (JARVIS)
    - GET  /api/auth/google/callback - Google OAuth callback (JARVIS)

Dependencies:
    - fastapi
    - httpx (for Google OAuth)

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

import secrets
from typing import Annotated
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, Field

from app.core.auth import get_current_admin
from app.core.config import get_settings
from app.core.security import (
    SESSION_COOKIE_NAME,
    SESSION_MAX_AGE_SECONDS,
    AdminSessionPayload,
    create_session_token,
)
from app.db.session import get_db_session

router = APIRouter(prefix="/api/auth", tags=["auth"])

OAUTH_STATE_COOKIE = "oauth_state"


class LoginRequest(BaseModel):
    """Login request body for portfolio admin."""

    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=512)


@router.post("/login")
async def portfolio_login(
    payload: LoginRequest,
    request: Request,
    db: Annotated[object, Depends(get_db_session)],  # db session for future use
) -> Response:
    """Authenticate portfolio admin via email/password from .env."""
    settings = get_settings()

    email = payload.email.strip().lower()
    password = payload.password

    # Verify against .env ADMIN_EMAIL and ADMIN_PASSWORD
    if email != settings.admin_email.lower() or password != settings.admin_password:
        return JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"error": "Invalid email or password"},
        )

    token = create_session_token(
        AdminSessionPayload(
            sub="admin",
            email=settings.admin_email,
            name="Admin",
            role="owner",
        ),
        secret_override=settings.auth_secret or None,
    )
    response = JSONResponse(
        status_code=status.HTTP_200_OK,
        content={"user": {"id": "admin", "email": settings.admin_email, "name": "Admin"}},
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
    """Clear session cookie."""
    response = JSONResponse(status_code=status.HTTP_200_OK, content={"success": True})
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return response


@router.get("/me")
async def me(
    session: Annotated[AdminSessionPayload | None, Depends(get_current_admin)],
) -> Response:
    """Return active session claims or HTTP 401."""
    if session is None:
        return JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED, content={"error": "Unauthorized"}
        )
    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content={
            "user": {
                "sub": session.sub,
                "email": session.email,
                "name": session.name,
                "role": session.role,
            }
        },
    )


# Google OAuth for JARVIS Platform
@router.get("/google/login")
async def google_login(request: Request) -> Response:
    """Initiate Google OAuth flow."""
    settings = get_settings()

    if not settings.google_client_id or not settings.google_redirect_uri:
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={"error": "Google OAuth not configured"},
        )

    # Generate state for CSRF protection
    state = secrets.token_urlsafe(32)
    redirect_uri = settings.google_redirect_uri

    google_auth_url = "https://accounts.google.com/o/oauth2/v2/auth"
    params = {
        "client_id": settings.google_client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": "openid email profile",
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
    }

    response = RedirectResponse(
        url=f"{google_auth_url}?{urlencode(params)}",
        status_code=status.HTTP_302_FOUND,
    )
    response.set_cookie(
        key=OAUTH_STATE_COOKIE,
        value=state,
        httponly=True,
        secure=(settings.node_env == "production"),
        samesite="lax",
        max_age=600,  # 10 minutes
        path="/",
    )
    return response


@router.get("/google/callback")
async def google_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
) -> Response:
    """Handle Google OAuth callback."""
    settings = get_settings()

    # Verify state
    stored_state = request.cookies.get(OAUTH_STATE_COOKIE)
    if not stored_state or state != stored_state:
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"error": "Invalid OAuth state"},
        )

    if error:
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"error": f"OAuth error: {error}"},
        )

    if not code:
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content={"error": "Missing authorization code"},
        )

    # Exchange code for tokens
    import httpx

    token_url = "https://oauth2.googleapis.com/token"
    token_data = {
        "client_id": settings.google_client_id,
        "client_secret": settings.google_client_secret,
        "code": code,
        "grant_type": "authorization_code",
        "redirect_uri": settings.google_redirect_uri,
    }

    async with httpx.AsyncClient() as client:
        token_response = await client.post(token_url, data=token_data)
        if token_response.status_code != 200:
            return JSONResponse(
                status_code=status.HTTP_400_BAD_REQUEST,
                content={"error": "Failed to exchange code for tokens"},
            )
        tokens = token_response.json()

        # Get user info
        userinfo_response = await client.get(
            "https://www.googleapis.com/oauth2/v2/userinfo",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        if userinfo_response.status_code != 200:
            return JSONResponse(
                status_code=status.HTTP_400_BAD_REQUEST,
                content={"error": "Failed to get user info"},
            )
        userinfo = userinfo_response.json()

    # Verify email matches ADMIN_EMAIL from .env
    user_email = userinfo.get("email", "").lower()
    if user_email != settings.admin_email.lower():
        return JSONResponse(
            status_code=status.HTTP_403_FORBIDDEN,
            content={"error": "Access denied. Email not authorized."},
        )

    # Create session
    token = create_session_token(
        AdminSessionPayload(
            sub=userinfo.get("sub", "user"),
            email=user_email,
            name=userinfo.get("name", "User"),
            role="owner",
        ),
        secret_override=settings.auth_secret or None,
    )

    response = RedirectResponse(
        url=f"https://{settings.jarvis_host}/chat",
        status_code=status.HTTP_302_FOUND,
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
    response.delete_cookie(key=OAUTH_STATE_COOKIE, path="/")
    return response
