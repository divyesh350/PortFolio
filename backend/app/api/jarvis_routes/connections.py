"""Explicitly requested, scoped GitHub connection and read-only pull request lookup."""

import os

from fastapi import APIRouter, HTTPException

from app.api.dependencies import DatabaseSession, SignedInAdmin
from app.core.utils import resolve_account_scope
from app.services.agent_runtime.adapters.github_mcp import Repo, connection, list_prs
from app.services.feature_flags import composio_enabled
from app.services.secrets import resolve_secret

router = APIRouter(prefix="/connections/github")


async def _composio_key(db: DatabaseSession) -> str:
    vault_key = await resolve_secret(db, "composio_api_key")
    return (vault_key or os.getenv("COMPOSIO_API_KEY") or "").strip()


async def _request(admin, db: DatabaseSession, *, authorize=False, repo=None):
    key = await _composio_key(db)
    if not composio_enabled() or not key:
        return {"status": "disabled"}
    scope = resolve_account_scope(admin)
    try:
        if repo is not None:
            return await list_prs(scope, repo, api_key=key)
        return await connection(scope, authorize=authorize, api_key=key)
    except Exception:
        raise HTTPException(
            503, "GitHub is unavailable. Check the connector and account permissions."
        ) from None


@router.get("")
async def github_health(admin: SignedInAdmin, db: DatabaseSession):
    return await _request(admin, db)


@router.post("/authorize")
async def github_authorize(admin: SignedInAdmin, db: DatabaseSession):
    return await _request(admin, db, authorize=True)


@router.post("/pulls")
async def github_pulls(repo: Repo, admin: SignedInAdmin, db: DatabaseSession):
    return await _request(admin, db, repo=repo)


@router.delete("")
async def github_disconnect(admin: SignedInAdmin, db: DatabaseSession):
    key = await _composio_key(db)
    if not composio_enabled() or not key:
        return {"status": "disabled", "revoked": False}
    from app.services.agent_runtime.adapters.github_mcp import session

    scope = resolve_account_scope(admin)
    try:
        async with session(scope, api_key=key) as router_sess:
            await router_sess.delete()
        return {"status": "disconnected", "revoked": True}
    except Exception:
        raise HTTPException(
            503, "Could not revoke the GitHub connector session. Retry or revoke in GitHub."
        ) from None
