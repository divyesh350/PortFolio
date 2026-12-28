"""Read-only GitHub PR listing via a server-owned Composio session and hosted MCP."""

import asyncio
import hashlib
import json
import os
from contextlib import asynccontextmanager
from urllib.parse import urlsplit
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field

from app.services.agent_runtime.broker import (
    BrokerContext,
    InMemoryReceiptStore,
    ToolDef,
    ToolRegistry,
    invoke_tool,
)
from app.services.agent_runtime.contracts import ToolInvocation, ToolResult, WritePolicy
from app.services.agent_runtime.policy import PolicyContext
from app.services.feature_flags import composio_enabled

TOOL = "GITHUB_LIST_PULL_REQUESTS"


class Repo(BaseModel):
    model_config = ConfigDict(extra="forbid")
    owner: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9-]{0,38}$")
    repo: str = Field(pattern=r"^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$")


def user_key(scope):
    return (
        "jarvis_"
        + hashlib.sha256(json.dumps([scope.tenant_id, scope.owner_id]).encode()).hexdigest()
    )


def trusted(url, hosts):
    parsed = urlsplit(str(url))
    if (
        parsed.scheme != "https"
        or parsed.hostname not in hosts
        or parsed.username
        or parsed.password
        or parsed.port not in (None, 443)
    ):
        raise ValueError("Unknown connector host")
    return str(url)


@asynccontextmanager
async def session(scope, *, api_key: str | None = None):
    key = (api_key or os.getenv("COMPOSIO_API_KEY") or "").strip()
    if not composio_enabled() or not key:
        raise RuntimeError("Connector disabled")
    from composio import SESSION_PRESET_DIRECT_TOOLS, AsyncComposio

    async with asyncio.timeout(25), AsyncComposio(api_key=key) as client:
        router = await client.create(
            user_id=user_key(scope),
            toolkits=["github"],
            tools={"github": {"enable": [TOOL]}},
            session_preset=SESSION_PRESET_DIRECT_TOOLS,
            mcp=True,
        )
        try:
            yield router
        finally:
            await router.delete()


async def connection(scope, *, authorize=False, api_key=None):
    async with session(scope, api_key=api_key) as router:
        result = await router.toolkits(toolkits=["github"], is_connected=True)
        if any(item.slug == "github" for item in result.items):
            return {"status": "connected"}
        if authorize:
            link = await router.authorize("github")
            return {
                "status": "authorization_required",
                "url": trusted(
                    link.redirect_url,
                    {"connect.composio.dev", "backend.composio.dev", "connect.composio.io"},
                ),
            }
        return {"status": "disconnected"}


def extract_prs(payload, repo):
    if not isinstance(payload, dict) or payload.get("successful") is False or payload.get("error"):
        raise ValueError("GitHub unavailable")
    rows = payload.get("data", payload)
    if isinstance(rows, dict):
        rows = rows.get("details", rows.get("items", rows.get("pull_requests")))
    if not isinstance(rows, list):
        raise ValueError("Unexpected GitHub response")
    result = []
    for row in rows[:20]:
        number = row.get("number")
        if type(number) is not int or number < 1 or not isinstance(row.get("title"), str):
            raise ValueError("Malformed PR")
        result.append(
            {
                "number": number,
                "title": row["title"][:250],
                "url": f"https://github.com/{repo.owner}/{repo.repo}/pull/{number}",
            }
        )
    return result


async def list_prs(scope, repo, *, api_key=None):
    import httpx2
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    async def read(ctx, args):
        async with session(scope, api_key=api_key) as router:
            url = trusted(
                router.mcp.url, {"backend.composio.dev", "mcp.composio.dev", "mcp.composio.io"}
            )
            async with (
                httpx2.AsyncClient(
                    headers=router.mcp.headers, follow_redirects=False, timeout=15
                ) as http,
                streamable_http_client(url, http_client=http) as (rx, tx),
                ClientSession(rx, tx) as mcp,
            ):
                await mcp.initialize()
                if TOOL not in {t.name for t in (await mcp.list_tools()).tools}:
                    raise ValueError("Missing capability")
                response = await mcp.call_tool(
                    TOOL, arguments={**args.model_dump(), "state": "open", "per_page": 20}
                )
                if response.is_error:
                    raise ValueError("Connector read failed")
                data = response.structured_content
                if data is None:
                    content_blocks = response.content or []
                    first_text = next(
                        (
                            blk.text
                            for blk in content_blocks
                            if isinstance(getattr(blk, "text", None), str)
                        ),
                        None,
                    )
                    if first_text is None:
                        raise ValueError("Empty connector response")
                    if len(first_text) > 500000:
                        raise ValueError("Result too large")
                    data = json.loads(first_text)
                return ToolResult(
                    call_id="list",
                    tool=TOOL,
                    status="ok",
                    provider="composio",
                    data={"items": extract_prs(data, args)},
                )

    registry = ToolRegistry()
    registry.register(
        ToolDef(
            name=TOOL,
            description="List open GitHub pull requests",
            args_model=Repo,
            risk="read",
            capability="github.read",
            handler=read,
        )
    )
    ctx = BrokerContext(
        policy_ctx=PolicyContext(
            tenant_id=scope.tenant_id, owner_id=scope.owner_id, effective_policy=WritePolicy()
        ),
        run_id=uuid4().hex,
        conversation_id="agents",
    )
    result = await invoke_tool(
        ctx,
        ToolInvocation(call_id="list", name=TOOL, arguments=repo.model_dump()),
        registry,
        InMemoryReceiptStore(),
    )
    if result.status != "ok":
        raise ValueError(result.user_message or result.error_code or "Read unavailable")
    return result.data
