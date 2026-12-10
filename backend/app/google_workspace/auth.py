"""
File: auth.py
Description: Sovereign Google OAuth2 & Workspace credential manager for JARVIS v11.
             Encrypts `google_client_id`, `google_client_secret`, and
             `google_refresh_token` via AES-256-GCM in `ProviderSecret`, manages signed
             CSRF `state` JWTs, caches short-lived access tokens in Redis, and hard-blocks
             autonomous email sending (`gmail.send`, `/messages/send`, `mail.google.com`).

Responsibilities:
    - Resolve, encrypt, mask, and clear Google OAuth2 credentials (`DB -> .env` fallback).
    - Enforce `assert_google_scopes_safe()` and `assert_google_request_url_allowed()`.
    - Build consent URLs across v11 Workspace + Tasks scopes (without `gmail.send`).
    - Exchange OAuth authorization codes, look up `userinfo.email`, and refresh tokens.
    - Provide `google_authorized_fetch()` with 401 single forced-refresh retry.

Dependencies:
    - httpx
    - pyjwt
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode

import httpx
import jwt
from redis.asyncio import Redis
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.utils import (
    get_current_tenant_id,
    get_jarvis_settings,
    redis_delete,
    redis_get_str,
    redis_set_str,
)
from app.db.models.jarvis import ProviderSecret
from app.services.secrets import resolve_secret, upsert_secret


def google_reauth_needed_key(tenant_id: str) -> str:
    """Redis flag when Google refresh token is invalid (`invalid_grant`)."""
    return f"t:{tenant_id}:google_reauth_needed"


def google_reauth_notify_key(tenant_id: str) -> str:
    """Dedupe Telegram reconnect notifications per tenant."""
    return f"t:{tenant_id}:google_reauth_notified"


GOOGLE_SECRET_KINDS: tuple[str, ...] = (
    "google_client_id",
    "google_client_secret",
    "google_refresh_token",
)

GOOGLE_ENV_MAP: dict[str, str] = {
    "google_client_id": "GOOGLE_CLIENT_ID",
    "google_client_secret": "GOOGLE_CLIENT_SECRET",
    "google_refresh_token": "GOOGLE_REFRESH_TOKEN",
}

GOOGLE_WORKSPACE_ALLOWED_SCOPES: tuple[str, ...] = (
    "https://www.googleapis.com/auth/calendar",
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/drive.file",
    "https://www.googleapis.com/auth/drive.readonly",
    "https://www.googleapis.com/auth/documents",
    "https://www.googleapis.com/auth/spreadsheets",
    "https://www.googleapis.com/auth/presentations",
    "https://www.googleapis.com/auth/contacts.readonly",
    "https://www.googleapis.com/auth/tasks",
    "https://www.googleapis.com/auth/userinfo.email",
)

GOOGLE_PLACES_TEXT_SEARCH_SCOPE = "https://www.googleapis.com/auth/maps-platform.places.textsearch"

GOOGLE_ACCESS_TOKEN_CACHE_KEY = "jarvis:google:access-token:v1"
GOOGLE_ACCESS_TOKEN_TTL_SECONDS = 3000

_SEND_ENDPOINT_RE = re.compile(r"(?:/messages/send\b|\bgmail\.send\b)", re.IGNORECASE)


class GoogleAuthError(RuntimeError):
    """Domain error for Google Workspace OAuth, security guardrails, or transport."""

    def __init__(self, message: str, code: str = "oauth_failed") -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True, slots=True)
class GoogleWorkspaceCredentials:
    """Resolved Google OAuth2 client credentials and optional refresh token."""

    client_id: str
    client_secret: str
    refresh_token: str | None


def google_consent_scopes(*, include_places: bool = False) -> list[str]:
    """Return safe Google OAuth2 consent scopes (never includes `gmail.send`)."""
    scopes = list(GOOGLE_WORKSPACE_ALLOWED_SCOPES)
    if include_places:
        scopes.append(GOOGLE_PLACES_TEXT_SEARCH_SCOPE)
    return scopes


def assert_google_scopes_safe(scopes: list[str] | tuple[str, ...]) -> None:
    """Block any scope granting autonomous email sending (`gmail.send`, `mail.google.com`)."""
    for scope in scopes:
        norm = scope.strip().lower()
        if (
            "gmail.send" in norm
            or norm == "https://mail.google.com/"
            or norm == "https://mail.google.com"
        ):
            raise GoogleAuthError(
                f'Blocked Google scope "{scope}": JARVIS forbids autonomous email sending.',
                code="forbidden_scope_or_endpoint",
            )


def assert_google_request_url_allowed(url: str) -> None:
    """Block any HTTP request targeting Gmail message-send endpoints (`/messages/send`)."""
    if _SEND_ENDPOINT_RE.search(url or ""):
        raise GoogleAuthError(
            "Blocked request to Gmail send endpoint: autonomous email sending is forbidden (draft-only).",
            code="forbidden_scope_or_endpoint",
        )


def create_google_oauth_state(admin_sub: str, secret_override: str | None = None) -> str:
    """Sign a short-lived (10m) HS256 CSRF OAuth `state` token tied to the admin user."""
    secret = (secret_override or get_settings().auth_secret or "").strip()
    if len(secret) < 32:
        raise ValueError("AUTH_SECRET must be at least 32 characters.")
    now = datetime.now(UTC)
    payload = {
        "sub": admin_sub,
        "purpose": "google_oauth_csrf",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=10)).timestamp()),
    }
    return jwt.encode(payload, secret, algorithm="HS256")


def verify_google_oauth_state(
    state_token: str,
    secret_override: str | None = None,
) -> dict[str, Any] | None:
    """Verify signed Google OAuth `state` CSRF token; return `{sub}` or `None`."""
    secret = (secret_override or get_settings().auth_secret or "").strip()
    if len(secret) < 32 or not state_token:
        return None
    try:
        decoded = jwt.decode(state_token, secret, algorithms=["HS256"])
    except jwt.InvalidTokenError:
        return None
    if decoded.get("purpose") != "google_oauth_csrf":
        return None
    sub = decoded.get("sub")
    if not isinstance(sub, str) or not sub.strip():
        return None
    return {"sub": sub.strip()}


def build_google_consent_url(
    *,
    client_id: str,
    redirect_uri: str,
    state: str,
    scopes: list[str] | tuple[str, ...] | None = None,
) -> str:
    """Build Google OAuth2 offline-access consent URL after enforcing scope safety."""
    chosen = list(scopes) if scopes is not None else google_consent_scopes()
    assert_google_scopes_safe(chosen)
    params = urlencode(
        {
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "access_type": "offline",
            "prompt": "consent",
            "include_granted_scopes": "true",
            "scope": " ".join(chosen),
            "state": state,
        }
    )
    return f"https://accounts.google.com/o/oauth2/v2/auth?{params}"


async def resolve_google_oauth_credentials(
    db: AsyncSession,
) -> GoogleWorkspaceCredentials | None:
    """Resolve Google Client ID, Client Secret, and optional Refresh Token (DB -> env)."""
    client_id = (
        await resolve_secret(db, "google_client_id")
        or (os.getenv("GOOGLE_CLIENT_ID") or "").strip()
        or None
    )
    client_secret = (
        await resolve_secret(db, "google_client_secret")
        or (os.getenv("GOOGLE_CLIENT_SECRET") or "").strip()
        or None
    )
    refresh_token = (
        await resolve_secret(db, "google_refresh_token")
        or (os.getenv("GOOGLE_REFRESH_TOKEN") or "").strip()
        or None
    )

    if not client_id or not client_secret:
        return None
    return GoogleWorkspaceCredentials(
        client_id=client_id,
        client_secret=client_secret,
        refresh_token=refresh_token,
    )


async def get_google_workspace_status(
    db: AsyncSession,
    redis_client: Redis | None = None,
) -> dict[str, Any]:
    """Return non-secret Google Workspace connection metadata matching UI contract."""
    rows = (
        (
            await db.execute(
                select(ProviderSecret).where(ProviderSecret.provider.in_(GOOGLE_SECRET_KINDS))
            )
        )
        .scalars()
        .all()
    )
    by_provider = {r.provider: r for r in rows}

    sources: dict[str, str] = {}
    for kind in GOOGLE_SECRET_KINDS:
        if kind in by_provider:
            sources[kind] = "database"
        elif (os.getenv(GOOGLE_ENV_MAP[kind]) or "").strip():
            sources[kind] = "environment"
        else:
            sources[kind] = "missing"

    client_id_row = by_provider.get("google_client_id")
    env_cid = (os.getenv("GOOGLE_CLIENT_ID") or "").strip()
    client_id_last_four = (
        client_id_row.lastFour
        if client_id_row is not None
        else (env_cid[-4:] if len(env_cid) >= 4 else (env_cid or None))
    )

    has_client_id = sources["google_client_id"] != "missing"
    has_client_secret = sources["google_client_secret"] != "missing"
    has_refresh_token = sources["google_refresh_token"] != "missing"

    settings = await get_jarvis_settings(db)
    tid = get_current_tenant_id().strip() or "default"
    reauth_needed = False
    if redis_client is not None:
        reauth_needed = bool(await redis_get_str(redis_client, google_reauth_needed_key(tid)))

    return {
        "connected": has_client_id and has_client_secret and has_refresh_token,
        "credentialsConfigured": has_client_id and has_client_secret,
        "hasClientId": has_client_id,
        "hasClientSecret": has_client_secret,
        "hasRefreshToken": has_refresh_token,
        "connectedEmail": settings.googleConnectedEmail if settings else None,
        "calendarSyncId": settings.googleCalendarSyncId if settings else None,
        "clientIdLastFour": client_id_last_four,
        "scopes": list(GOOGLE_WORKSPACE_ALLOWED_SCOPES),
        "sources": sources,
        "googleReauthNeeded": reauth_needed,
        "reconnectPath": "/admin/settings",
    }


async def save_google_client_credentials(
    db: AsyncSession,
    *,
    client_id: str | None = None,
    client_secret: str | None = None,
) -> dict[str, Any]:
    """Encrypt and store Google OAuth2 Client ID / Secret in `ProviderSecret`."""
    if client_id and client_id.strip():
        await upsert_secret(db, "google_client_id", client_id.strip())
    if client_secret and client_secret.strip():
        await upsert_secret(db, "google_client_secret", client_secret.strip())
    return await get_google_workspace_status(db)


async def clear_google_workspace_credentials(
    db: AsyncSession,
    redis_client: Redis | None = None,
    *,
    scope: str = "connection",
) -> dict[str, Any]:
    """Revoke OAuth connection (`scope='connection'`) or wipe all Google keys (`scope='all'`)."""
    targets = ["google_refresh_token"] if scope == "connection" else list(GOOGLE_SECRET_KINDS)
    await db.execute(delete(ProviderSecret).where(ProviderSecret.provider.in_(targets)))

    settings = await get_jarvis_settings(db)
    if settings is not None:
        settings.googleConnectedEmail = None
        if scope == "all":
            settings.googleCalendarSyncId = None
    await db.commit()

    await redis_delete(redis_client, GOOGLE_ACCESS_TOKEN_CACHE_KEY)

    return await get_google_workspace_status(db)


async def _cache_access_token(access_token: str, redis_client: Redis | None) -> None:
    if not access_token:
        return
    await redis_set_str(
        redis_client,
        GOOGLE_ACCESS_TOKEN_CACHE_KEY,
        access_token,
        ex=GOOGLE_ACCESS_TOKEN_TTL_SECONDS,
    )


async def exchange_google_code_for_tokens(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    code: str,
    redirect_uri: str,
    http_client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Exchange OAuth authorization code for refresh & access tokens and cache email."""
    creds = await resolve_google_oauth_credentials(db)
    if creds is None:
        raise GoogleAuthError(
            "Google OAuth Client ID and Client Secret are not configured.",
            code="missing_credentials",
        )

    owns_client = http_client is None
    client = http_client or httpx.AsyncClient(timeout=15.0)
    try:
        token_res = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": creds.client_id,
                "client_secret": creds.client_secret,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        token_json = token_res.json() if token_res.content else {}
        if token_res.status_code >= 400 or not token_json.get("access_token"):
            msg = (
                token_json.get("error_description")
                or token_json.get("error")
                or f"Google token exchange failed (HTTP {token_res.status_code})."
            )
            raise GoogleAuthError(str(msg), code="oauth_failed")

        scope_str = str(token_json.get("scope") or "").strip()
        if scope_str:
            assert_google_scopes_safe(scope_str.split())

        refresh_tok = str(token_json.get("refresh_token") or "").strip()
        if refresh_tok:
            await upsert_secret(db, "google_refresh_token", refresh_tok)

        access_tok = str(token_json["access_token"]).strip()
        connected_email: str | None = None
        try:
            user_res = await client.get(
                "https://www.googleapis.com/oauth2/v2/userinfo",
                headers={"Authorization": f"Bearer {access_tok}"},
            )
            if user_res.status_code == 200:
                email = (user_res.json() or {}).get("email")
                if isinstance(email, str) and email.strip():
                    connected_email = email.strip()
        except httpx.HTTPError:
            connected_email = None

        if connected_email:
            settings = await get_jarvis_settings(db, create_if_missing=True)
            assert settings is not None
            settings.googleConnectedEmail = connected_email
            await db.commit()

        await _cache_access_token(access_tok, redis_client)
        return {
            "connectedEmail": connected_email,
            "hasRefreshToken": bool(refresh_tok or creds.refresh_token),
        }
    finally:
        if owns_client:
            await client.aclose()


async def _notify_google_reauth_telegram(
    db: AsyncSession,
    redis_client: Redis,
    tenant_id: str,
) -> None:
    """Send a one-time Telegram reconnect hint when Google refresh fails."""
    if await redis_get_str(redis_client, google_reauth_notify_key(tenant_id)):
        return
    await redis_set_str(redis_client, google_reauth_notify_key(tenant_id), "1", ex=86400 * 7)

    from app.db.models.telegram import TelegramLink

    link = (
        await db.execute(
            select(TelegramLink).where(
                TelegramLink.tenantId == tenant_id,
                TelegramLink.status == "active",
            )
        )
    ).scalar_one_or_none()
    if link is None:
        return

    token = await resolve_secret(db, "telegram_bot_token")
    if not token:
        token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    if not token:
        return

    message = (
        "Google Workspace needs reconnect (sign-in expired). "
        "Open JARVIS Settings → Google and sign in again."
    )
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            await client.post(
                f"https://api.telegram.org/bot{token}/sendMessage",
                json={"chat_id": link.chatId, "text": message[:4000]},
            )
    except httpx.HTTPError:
        return


async def get_google_access_token(
    db: AsyncSession,
    redis_client: Redis | None = None,
    *,
    force_refresh: bool = False,
    http_client: httpx.AsyncClient | None = None,
) -> str:
    """Return cached Google access token (`jarvis:google:access-token:v1`) or refresh it."""
    if not force_refresh:
        cached = await redis_get_str(redis_client, GOOGLE_ACCESS_TOKEN_CACHE_KEY)
        if cached:
            return cached

    creds = await resolve_google_oauth_credentials(db)
    if creds is None:
        raise GoogleAuthError(
            "Google OAuth Client ID and Client Secret are not configured.",
            code="missing_credentials",
        )
    if not creds.refresh_token:
        raise GoogleAuthError(
            "Google Workspace is not connected yet. Connect your account in /admin/settings.",
            code="not_connected",
        )

    owns_client = http_client is None
    client = http_client or httpx.AsyncClient(timeout=15.0)
    try:
        res = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "client_id": creds.client_id,
                "client_secret": creds.client_secret,
                "refresh_token": creds.refresh_token,
                "grant_type": "refresh_token",
            },
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        data = res.json() if res.content else {}
        if res.status_code >= 400 or not data.get("access_token"):
            err_code = "invalid_grant" if data.get("error") == "invalid_grant" else "oauth_failed"
            msg = (
                data.get("error_description")
                or data.get("error")
                or f"Failed to refresh Google access token (HTTP {res.status_code})."
            )
            if err_code == "invalid_grant" and redis_client is not None:
                tid = get_current_tenant_id().strip() or "default"
                was_set = await redis_get_str(redis_client, google_reauth_needed_key(tid))
                await redis_set_str(
                    redis_client,
                    google_reauth_needed_key(tid),
                    "1",
                    ex=86400 * 14,
                )
                if not was_set:
                    await _notify_google_reauth_telegram(db, redis_client, tid)
            raise GoogleAuthError(str(msg), code=err_code)

        access_token = str(data["access_token"]).strip()
        await _cache_access_token(access_token, redis_client)
        tid = get_current_tenant_id().strip() or "default"
        if redis_client is not None:
            await redis_delete(redis_client, google_reauth_needed_key(tid))
            await redis_delete(redis_client, google_reauth_notify_key(tid))
        return access_token
    finally:
        if owns_client:
            await client.aclose()


async def invalidate_google_access_token(redis_client: Redis | None) -> None:
    """Evict cached Google OAuth2 access token from Redis."""
    await redis_delete(redis_client, GOOGLE_ACCESS_TOKEN_CACHE_KEY)


async def google_authorized_fetch(
    db: AsyncSession,
    redis_client: Redis | None,
    method: str,
    url: str,
    *,
    params: dict[str, Any] | None = None,
    json_body: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    http_client: httpx.AsyncClient | None = None,
) -> httpx.Response:
    """Execute authenticated Google REST request enforcing send-block & single 401 refresh retry."""
    assert_google_request_url_allowed(url)

    owns_client = http_client is None
    client = http_client or httpx.AsyncClient(timeout=20.0)
    try:
        token = await get_google_access_token(db, redis_client, http_client=client)
        req_headers = {"Authorization": f"Bearer {token}", **(headers or {})}
        res = await client.request(
            method.upper(),
            url,
            params=params,
            json=json_body,
            headers=req_headers,
        )
        if res.status_code == 401:
            await invalidate_google_access_token(redis_client)
            fresh_token = await get_google_access_token(
                db, redis_client, force_refresh=True, http_client=client
            )
            req_headers["Authorization"] = f"Bearer {fresh_token}"
            res = await client.request(
                method.upper(),
                url,
                params=params,
                json=json_body,
                headers=req_headers,
            )
        return res
    finally:
        if owns_client:
            await client.aclose()
