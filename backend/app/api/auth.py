"""
File: auth.py
Description: Authentication endpoints for single-user Portfolio + JARVIS Platform.

Routes:
    - POST /api/auth/login           - Portfolio admin login (email/password)
    - POST /api/auth/logout          - Clear session cookies across shared domain
    - GET  /api/auth/me              - Get current session
    - GET  /api/auth/google/login    - Initiate Google OAuth (Portfolio Admin + JARVIS SSO)
    - GET  /api/auth/google/callback - Google OAuth callback

Dependencies:
    - fastapi
    - httpx (for Google OAuth)
    - pyjwt

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

import contextlib
import hmac
import ipaddress
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated
from urllib.parse import urlencode, urlsplit

import jwt
from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, Field

from app.core.auth import check_distributed_rate_limit, get_current_admin
from app.core.config import Settings, get_settings
from app.core.security import (
    OWNER_SESSION_COOKIE_NAME,
    SESSION_COOKIE_NAME,
    SESSION_MAX_AGE_SECONDS,
    TENANT_SESSION_COOKIE_NAME,
    AdminSessionPayload,
    create_session_token,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])

OAUTH_STATE_COOKIE = "oauth_state"


class LoginRequest(BaseModel):
    """Login request body for portfolio admin."""

    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=512)


def _extract_request_host(request: Request, settings: Settings) -> str:
    """Return raw host[:port] from forwarded headers or request URL."""
    raw = (
        request.headers.get("x-forwarded-host", "").split(",")[0].strip()
        or request.headers.get("host", "").strip()
        or request.url.netloc
        or settings.public_host
    )
    return raw


def _extract_hostname(host_header: str) -> str:
    """Return lowercase hostname without port."""
    cleaned = host_header.strip().lower()
    if not cleaned:
        return ""
    if cleaned.startswith("["):
        end = cleaned.find("]")
        return cleaned[1:end] if end != -1 else cleaned
    return cleaned.split(":", 1)[0]


def _is_loopback_dev_host(hostname: str) -> bool:
    """True only for the local dev server, not every raw IP."""
    return hostname in {"localhost", "127.0.0.1", "::1"}


def _is_local_hostname(hostname: str) -> bool:
    if not hostname or _is_loopback_dev_host(hostname):
        return True
    try:
        ipaddress.ip_address(hostname)
        return True
    except ValueError:
        return False


def _is_https_request(request: Request, settings: Settings) -> bool:
    """Detect whether cookies should carry the Secure flag."""
    hostname = _extract_hostname(_extract_request_host(request, settings))
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    if proto == "https" or request.url.scheme == "https":
        return True
    if _is_local_hostname(hostname):
        return False
    return settings.node_env == "production"


def _resolve_cookie_domain(request: Request, settings: Settings) -> str | None:
    """Return shared parent domain (e.g. `.mezudion.com`) when both hosts share it."""
    hostname = _extract_hostname(_extract_request_host(request, settings))
    if _is_local_hostname(hostname):
        return None

    explicit = settings.cookie_domain.strip().lower()
    if explicit:
        normalized = explicit if explicit.startswith(".") else f".{explicit}"
        bare = normalized.lstrip(".")
        if hostname == bare or hostname.endswith(normalized):
            return normalized
        return None

    pub_parts = _extract_hostname(settings.public_host).split(".")
    jarvis_parts = _extract_hostname(settings.jarvis_host).split(".")
    common: list[str] = []
    for a, b in zip(reversed(pub_parts), reversed(jarvis_parts), strict=False):
        if a == b and a:
            common.append(a)
        else:
            break

    if len(common) < 2:
        return None

    parent = ".".join(reversed(common))
    dotted = f".{parent}"
    if hostname == parent or hostname.endswith(dotted):
        return dotted
    return None


def _get_request_origin(request: Request, settings: Settings) -> str:
    host_header = _extract_request_host(request, settings)
    proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    if not proto:
        proto = "https" if _is_https_request(request, settings) else (request.url.scheme or "http")
    return f"{proto}://{host_header}"


def _normalize_return_to_url(url: str, settings: Settings) -> str:
    """Force HTTPS for known production hosts when building OAuth return targets."""
    if not url or not _is_allowed_redirect_url(url, settings):
        return url
    parsed = urlsplit(url)
    hostname = (parsed.hostname or "").lower()
    if _is_local_hostname(hostname):
        return url
    allowed = {
        _extract_hostname(settings.public_host),
        _extract_hostname(settings.jarvis_host),
    }
    if hostname in allowed and parsed.scheme == "http":
        return parsed._replace(scheme="https").geturl()
    return url


def _is_allowed_redirect_url(url: str, settings: Settings) -> bool:
    parsed = urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return False
    allowed_hosts = {
        _extract_hostname(settings.public_host),
        _extract_hostname(settings.jarvis_host),
        "localhost",
        "127.0.0.1",
    }
    return parsed.hostname.lower() in allowed_hosts


def _resolve_return_to(
    request: Request,
    settings: Settings,
    next_param: str | None,
) -> str:
    origin = _get_request_origin(request, settings)
    hostname = _extract_hostname(_extract_request_host(request, settings))

    if next_param:
        candidate = next_param.strip()
        if candidate.startswith("/") and not candidate.startswith("//"):
            return f"{origin}{candidate}"
        if _is_allowed_redirect_url(candidate, settings):
            return candidate

    if hostname == _extract_hostname(settings.jarvis_host):
        return f"{origin}/today"
    if hostname == _extract_hostname(settings.public_host):
        return f"{origin}/admin"

    referer = request.headers.get("referer", "")
    if "/admin" in referer:
        return f"{origin}/admin"
    return f"{origin}/today"


def _resolve_login_error_url(
    request: Request,
    settings: Settings,
    return_to: str | None,
    error_code: str,
) -> str:
    if return_to and _is_allowed_redirect_url(return_to, settings):
        parsed = urlsplit(return_to)
        if parsed.path.startswith("/settings"):
            return f"{parsed.scheme}://{parsed.netloc}/settings?error={error_code}"
        login_path = "/admin/login" if parsed.path.startswith("/admin") else "/login"
        return f"{parsed.scheme}://{parsed.netloc}{login_path}?error={error_code}"

    origin = _get_request_origin(request, settings)
    hostname = _extract_hostname(_extract_request_host(request, settings))
    login_path = "/admin/login" if hostname == _extract_hostname(settings.public_host) else "/login"
    return f"{origin}{login_path}?error={error_code}"


def _encode_oauth_state(return_to: str, settings: Settings, *, workspace: bool = False) -> str:
    nonce = secrets.token_urlsafe(24)
    secret = settings.auth_secret.strip()
    if len(secret) < 32:
        return nonce
    now = datetime.now(UTC)
    return jwt.encode(
        {
            "nonce": nonce,
            "return_to": return_to,
            "workspace": workspace,
            "typ": "oauth_state",
            "iat": int(now.timestamp()),
            "exp": int((now + timedelta(minutes=10)).timestamp()),
        },
        secret,
        algorithm="HS256",
    )


def _decode_oauth_state(state: str | None, settings: Settings) -> tuple[str | None, bool]:
    if not state:
        return None, False
    secret = settings.auth_secret.strip()
    if len(secret) < 32:
        return None, False
    try:
        decoded = jwt.decode(state, secret, algorithms=["HS256"])
        if decoded.get("typ") != "oauth_state":
            return None, False
        ret = decoded.get("return_to")
        ws = bool(decoded.get("workspace", False))
        if isinstance(ret, str) and _is_allowed_redirect_url(ret, settings):
            return _normalize_return_to_url(ret, settings), ws
        return None, ws
    except jwt.PyJWTError:
        return None, False


def _clear_auth_cookies(
    response: Response,
    request: Request,
    settings: Settings,
) -> None:
    cookie_domain = _resolve_cookie_domain(request, settings)
    for key in (
        SESSION_COOKIE_NAME,
        TENANT_SESSION_COOKIE_NAME,
        OWNER_SESSION_COOKIE_NAME,
        OAUTH_STATE_COOKIE,
    ):
        response.delete_cookie(key=key, path="/")
        if cookie_domain and not key.startswith("__Host-"):
            response.delete_cookie(key=key, path="/", domain=cookie_domain)


@router.post("/login")
async def portfolio_login(
    payload: LoginRequest,
    request: Request,
) -> Response:
    """Authenticate portfolio admin via email/password from .env."""
    settings = get_settings()

    email = payload.email.strip().lower()
    password = payload.password

    account = settings.admin_email.strip().lower()
    expected = settings.admin_password
    subject, name = "admin", "Admin"
    lifetime = SESSION_MAX_AGE_SECONDS
    qa = settings.isolated_qa_stack
    if qa:
        # Only the isolated Compose stack maps JARVIS_TEST_* into these settings.
        # Never fall back to a different account for a partial pair.
        if settings.qa_login_email or settings.qa_login_password:
            account = settings.qa_login_email.strip().lower()
            expected = settings.qa_login_password
        db = urlsplit(settings.database_url)
        if (
            db.hostname != "postgres"
            or db.path != "/jarvis_staging"
            or db.username != "staging"
            or settings.redis_url != "redis://redis:6379/0"
            or len(settings.auth_secret.strip()) < 32
            or not account
            or "@" not in account
            or len(expected.strip()) < 16
        ):
            return JSONResponse(status_code=503, content={"error": "Test login is not configured."})
        allowed, _ = await check_distributed_rate_limit(
            request, "qa-login", limit=10, window_ms=60000
        )
        if not allowed:
            return JSONResponse(status_code=429, content={"error": "Try again in one minute."})
        subject, name = "qa-tester", "JARVIS Tester"
        lifetime = 3600

    password_ok = secrets.compare_digest(password.encode(), expected.encode())
    if not account or not expected or email != account or not password_ok:
        return JSONResponse(
            status_code=status.HTTP_401_UNAUTHORIZED,
            content={"error": "Invalid email or password"},
        )

    cookie_domain = None if qa else _resolve_cookie_domain(request, settings)
    is_https = _is_https_request(request, settings)
    if qa and not _is_loopback_dev_host(
        _extract_hostname(_extract_request_host(request, settings))
    ):
        is_https = True
    token = create_session_token(
        AdminSessionPayload(sub=subject, email=account, name=name, role="user" if qa else "owner"),
        secret_override=settings.auth_secret or None,
        max_age_seconds=lifetime,
    )
    response = JSONResponse(
        status_code=status.HTTP_200_OK,
        content={"user": {"id": subject, "email": account, "name": name}},
    )
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        secure=is_https,
        samesite="lax",
        max_age=lifetime,
        path="/",
        domain=cookie_domain,
    )
    return response


@router.post("/logout")
async def logout(request: Request) -> Response:
    """Clear session cookie across host and shared parent domain."""
    settings = get_settings()
    accept = request.headers.get("accept", "")
    wants_json = "application/json" in accept and "text/html" not in accept

    if wants_json:
        response: Response = JSONResponse(
            status_code=status.HTTP_200_OK,
            content={"success": True},
        )
    else:
        hostname = _extract_hostname(_extract_request_host(request, settings))
        referer = request.headers.get("referer", "")
        login_path = (
            "/admin/login"
            if hostname == _extract_hostname(settings.public_host) or "/admin" in referer
            else "/login"
        )
        response = RedirectResponse(
            url=login_path,
            status_code=status.HTTP_303_SEE_OTHER,
        )

    from app.core import test_window

    token = request.cookies.get(test_window.COOKIE)
    config = test_window.credentials() if token else None
    if token and config and getattr(request.app.state, "redis", None) is not None:
        from redis.exceptions import RedisError

        with contextlib.suppress(OSError, RedisError):
            await request.app.state.redis.delete(test_window.session_key(token, config[2]))
    response.delete_cookie(test_window.COOKIE, secure=True, httponly=True, samesite="strict")
    _clear_auth_cookies(response, request, settings)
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


async def workspace_settings(settings: Settings) -> Settings:
    """Use the same vault-first client for consent, code exchange and refresh."""
    from sqlalchemy.exc import SQLAlchemyError

    from app.db.session import get_db_manager
    from app.services.secrets import resolve_many_secrets

    try:
        async with get_db_manager().get_active_session_maker()() as db:
            values = await resolve_many_secrets(
                db, ["google_client_id", "google_client_secret", "google_redirect_uri"]
            )
    except (SQLAlchemyError, OSError, RuntimeError):
        return settings
    return settings.model_copy(update={k: v for k, v in values.items() if v})


# Google OAuth for Portfolio Admin + JARVIS Platform SSO
@router.get("/google/login")
async def google_login(
    request: Request,
    next: str | None = None,
    prompt: str | None = None,
    workspace: bool = False,
    extended: bool = False,
    mail_actions: bool = False,
) -> Response:
    """Initiate Google OAuth flow (SSO or incremental Google Workspace Gmail/Calendar/Tasks)."""
    settings = get_settings()
    hostname = _extract_hostname(_extract_request_host(request, settings))

    if not workspace and _is_loopback_dev_host(hostname):
        return_to = _resolve_return_to(request, settings, next)
        return RedirectResponse(
            url=_resolve_login_error_url(request, settings, return_to, "password_required"),
            status_code=status.HTTP_302_FOUND,
        )

    if workspace and not await get_current_admin(request):
        return JSONResponse({"error": "Sign in before linking Google Workspace."}, status_code=401)
    settings = await workspace_settings(settings)
    if (
        not settings.google_client_id
        or not settings.google_redirect_uri
        or not settings.google_client_secret
    ):
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={"error": "Google OAuth not configured"},
        )

    return_to = _resolve_return_to(request, settings, next or ("/settings" if workspace else None))
    state = _encode_oauth_state(return_to, settings, workspace=workspace)
    redirect_uri = settings.google_redirect_uri
    oauth_prompt = (
        "consent"
        if workspace
        else (prompt if prompt in ("consent", "select_account") else "select_account")
    )
    scope = (
        "openid email profile "
        "https://www.googleapis.com/auth/gmail.readonly "
        "https://www.googleapis.com/auth/gmail.compose "
        "https://www.googleapis.com/auth/calendar.readonly "
        "https://www.googleapis.com/auth/tasks"
        if workspace
        else "openid email profile"
    )

    if mail_actions and workspace:
        scope += " https://www.googleapis.com/auth/gmail.modify"
    if extended and workspace:
        scope += " https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.file"
    google_auth_url = "https://accounts.google.com/o/oauth2/v2/auth"
    params = {
        "client_id": settings.google_client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": scope,
        "access_type": "offline",
        "prompt": oauth_prompt,
        "include_granted_scopes": "true",
        "state": state,
    }

    cookie_domain = _resolve_cookie_domain(request, settings)
    is_https = _is_https_request(request, settings)

    response = RedirectResponse(
        url=f"{google_auth_url}?{urlencode(params)}",
        status_code=status.HTTP_302_FOUND,
    )
    response.set_cookie(
        key=OAUTH_STATE_COOKIE,
        value=state,
        httponly=True,
        secure=is_https,
        samesite="lax",
        max_age=600,  # 10 minutes
        path="/",
        domain=cookie_domain,
    )
    return response


@router.get("/google/connect-workspace")
async def google_connect_workspace(
    request: Request,
    next: str = "/settings",
    extended: bool = False,
    mail_actions: bool = False,
) -> Response:
    """Trigger Google OAuth consent with Gmail + Calendar + Tasks scopes."""
    return await google_login(
        request,
        next=next,
        prompt="consent",
        workspace=True,
        extended=extended,
        mail_actions=mail_actions,
    )


@router.get("/google/callback")
async def google_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
) -> Response:
    """Handle Google OAuth callback and issue cross-subdomain session cookie."""
    settings = get_settings()
    stored_state = request.cookies.get(OAUTH_STATE_COOKIE)
    decoded_return, is_workspace = _decode_oauth_state(state or stored_state, settings)
    return_to = decoded_return or f"https://{settings.jarvis_host}/today"

    def error_redirect(code_name: str) -> RedirectResponse:
        target = _resolve_login_error_url(request, settings, return_to, code_name)
        if is_workspace and decoded_return:
            target = f"https://{settings.jarvis_host}/settings?error={code_name}"
        resp = RedirectResponse(url=target, status_code=status.HTTP_302_FOUND)
        cookie_domain = _resolve_cookie_domain(request, settings)
        resp.delete_cookie(key=OAUTH_STATE_COOKIE, path="/")
        if cookie_domain:
            resp.delete_cookie(key=OAUTH_STATE_COOKIE, path="/", domain=cookie_domain)
        return resp

    if not stored_state or not state or not hmac.compare_digest(state, stored_state):
        return error_redirect("oauth_state_invalid")

    if error or not code:
        return error_redirect("oauth_failed")

    import httpx

    if is_workspace:
        linked_admin = await get_current_admin(request)
        if not linked_admin:
            return error_redirect("session_required")
        if getattr(linked_admin, "role", None) != "owner":
            return error_redirect("session_not_owner")
    settings = await workspace_settings(settings)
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
            return error_redirect("oauth_failed")
        tokens = token_response.json()
        if not tokens.get("access_token"):
            return error_redirect("oauth_failed")

        userinfo_response = await client.get(
            "https://www.googleapis.com/oauth2/v2/userinfo",
            headers={"Authorization": f"Bearer {tokens['access_token']}"},
        )
        if userinfo_response.status_code != 200:
            return error_redirect("oauth_failed")
        userinfo = userinfo_response.json()

    user_email = str(userinfo.get("email", "")).strip().lower()
    verified = userinfo.get("verified_email")
    if verified is False:
        return error_redirect("admin_email_mismatch")
    if not user_email or user_email != settings.admin_email.strip().lower():
        return error_redirect("admin_email_mismatch")

    if is_workspace:
        import logging

        if not any(
            scope in str(tokens.get("scope") or "")
            for scope in ("gmail.", "/auth/calendar", "/auth/tasks", "mail.google.com")
        ):
            return error_redirect("workspace_scopes_missing")

        from app.db.session import get_db_manager
        from app.services.gmail_monitor import save_google_tokens

        try:
            maker = get_db_manager().get_active_session_maker()
            async with maker() as session:
                raw_scope = str(tokens.get("scope") or "openid email profile")
                await save_google_tokens(
                    session,
                    email=user_email,
                    provider_id=str(userinfo.get("sub") or userinfo.get("id") or "") or None,
                    access_token=str(tokens.get("access_token") or ""),
                    refresh_token=tokens.get("refresh_token"),
                    expires_in=tokens.get("expires_in"),
                    scopes=[s for s in raw_scope.split() if s],
                )
        except Exception:
            logging.getLogger(__name__).exception("Failed to save Google Workspace tokens")
            return error_redirect("workspace_token_save_failed")

    if is_workspace:
        response = RedirectResponse(
            url=_normalize_return_to_url(return_to, settings), status_code=302
        )
        response.delete_cookie(
            key=OAUTH_STATE_COOKIE, path="/", domain=_resolve_cookie_domain(request, settings)
        )
        return response
    token = create_session_token(
        AdminSessionPayload(
            sub=str(userinfo.get("id") or userinfo.get("sub") or "owner"),
            email=user_email,
            name=str(userinfo.get("name") or "Divyesh"),
            role="owner",
        ),
        secret_override=settings.auth_secret or None,
    )

    cookie_domain = _resolve_cookie_domain(request, settings)
    is_https = _is_https_request(request, settings)

    response = RedirectResponse(
        url=return_to,
        status_code=status.HTTP_302_FOUND,
    )
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        secure=is_https,
        samesite="lax",
        max_age=SESSION_MAX_AGE_SECONDS,
        path="/",
        domain=cookie_domain,
    )
    response.delete_cookie(key=OAUTH_STATE_COOKIE, path="/")
    if cookie_domain:
        response.delete_cookie(key=OAUTH_STATE_COOKIE, path="/", domain=cookie_domain)
    return response


@router.get("/test/status")
async def test_window_status(request: Request) -> Response:
    from app.core import test_window

    return JSONResponse(
        {
            "enabled": test_window.credentials() is not None,
            "authenticated": await test_window.tester(request) is not None,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/test/login")
async def test_window_login(payload: LoginRequest, request: Request) -> Response:
    from redis.exceptions import RedisError

    from app.core import test_window

    settings = get_settings()
    origin = request.headers.get("origin", "")
    if origin != f"https://{settings.jarvis_host}" or await get_current_admin(request):
        return JSONResponse({"error": "Use a separate browser profile on JARVIS."}, status_code=403)
    config = test_window.credentials()
    if not config:
        return JSONResponse({"error": "Test window closed."}, status_code=403)
    allowed, _ = await check_distributed_rate_limit(
        request, "file-test-login", limit=10, window_ms=60000
    )
    if not allowed:
        return JSONResponse({"error": "Try again in one minute."}, status_code=429)
    email, password, version = config
    if (
        not secrets.compare_digest(payload.password.encode(), password.encode())
        or payload.email.strip().lower() != email
    ):
        return JSONResponse({"error": "Invalid email or password"}, status_code=401)
    token = secrets.token_urlsafe(32)
    redis = getattr(request.app.state, "redis", None)
    try:
        if redis is None or not await redis.set(
            test_window.session_key(token, version), "1", ex=test_window.TTL
        ):
            return JSONResponse({"error": "Test sessions unavailable."}, status_code=503)
    except (RedisError, OSError):
        return JSONResponse({"error": "Test sessions unavailable."}, status_code=503)
    response = JSONResponse({"ok": True}, headers={"Cache-Control": "no-store"})
    response.set_cookie(
        test_window.COOKIE,
        token,
        secure=True,
        httponly=True,
        samesite="strict",
        max_age=test_window.TTL,
        path="/",
    )
    return response
