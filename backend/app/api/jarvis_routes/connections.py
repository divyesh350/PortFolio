"""Explicitly requested, scoped GitHub connection and read-only pull request lookup."""

import os

from fastapi import APIRouter, HTTPException

from app.api.dependencies import SignedInAdmin
from app.core.utils import resolve_account_scope
from app.services.agent_runtime.adapters.github_mcp import Repo, connection, list_prs
from app.services.feature_flags import composio_enabled

router = APIRouter(prefix="/connections/github")


async def _request(admin, *, authorize=False, repo=None):
    if not composio_enabled() or not os.getenv("COMPOSIO_API_KEY"):
        return {"status": "disabled"}
    scope = resolve_account_scope(admin)
    try:
        if repo is not None:
            return await list_prs(scope, repo)
        return await connection(scope, authorize=authorize)
    except Exception:
        raise HTTPException(
            503, "GitHub is unavailable. Check the connector and account permissions."
        ) from None


@router.get("")
async def github_health(admin: SignedInAdmin):
    return await _request(admin)


@router.post("/authorize")
async def github_authorize(admin: SignedInAdmin):
    return await _request(admin, authorize=True)


@router.post("/pulls")
async def github_pulls(repo: Repo, admin: SignedInAdmin):
    return await _request(admin, repo=repo)


@router.delete("")
async def github_disconnect(admin: SignedInAdmin):
    if not composio_enabled() or not os.getenv("COMPOSIO_API_KEY"):
        return {"status": "disabled", "revoked": False}
    from app.services.agent_runtime.adapters.github_mcp import session

    scope = resolve_account_scope(admin)
    try:
        async with session(scope) as router_sess:
            await router_sess.delete()
        return {"status": "disconnected", "revoked": True}
    except Exception:
        raise HTTPException(
            503, "Could not revoke the GitHub connector session. Retry or revoke in GitHub."
        ) from None
