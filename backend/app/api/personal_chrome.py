"""Short-lived handoff from Browser Copilot to a signed-in desktop JARVIS tab."""

import asyncio
import hashlib
import json
import re
import secrets
from typing import Any, Literal

from fastapi import HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from redis.exceptions import RedisError


class DesktopRequest(BaseModel):
    action: Literal["pair", "poll", "disconnect", "check", "opened", "failed"]
    code: str = Field(default="", pattern=r"^(?:[A-F0-9]{10})?$")
    device: str = Field(default="", pattern=r"^(?:[0-9a-f]{64})?$")


def _key(user: Any) -> str:
    identity = json.dumps([user.tenant_id, user.sub]).encode()
    return "personal-chrome:" + hashlib.sha256(identity).hexdigest()


async def _read(redis: Any, key: str) -> str:
    value = await redis.get(key)
    return value.decode() if isinstance(value, bytes) else value or ""


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


async def pairing_code(redis: Any, user: Any) -> dict[str, Any]:
    if redis is None:
        raise HTTPException(503, "Personal Chrome needs Redis.")
    code = secrets.token_hex(5).upper()
    await redis.set(_key(user) + ":code", _digest(code), ex=120)
    return {"code": code, "expiresIn": 120}


async def revoke(redis: Any, user: Any) -> dict[str, bool]:
    if redis is None:
        raise HTTPException(503, "Personal Chrome needs Redis.")
    key = _key(user)
    await redis.delete(key, key + ":code")
    return {"connected": False}


async def browser_agent(socket: WebSocket):
    """The extension can only receive typed availability signals. Handoffs still require a signed-in tab."""
    origin = socket.headers.get("origin", "")
    redis = getattr(socket.app.state, "redis", None)
    if not re.fullmatch(r"chrome-extension://[a-p]{32}", origin) or redis is None:
        await socket.close(code=1008)
        return
    await socket.accept()
    try:
        hello = await asyncio.wait_for(socket.receive_json(), timeout=5)
        if (
            not isinstance(hello, dict)
            or hello.get("type") != "hello"
            or not re.fullmatch(r"[0-9a-f]{64}", str(hello.get("token", "")))
        ):
            await socket.close(code=1008)
            return
        digest = _digest(hello["token"])
        key = await _read(redis, "desktop-token:" + digest)
        while key and secrets.compare_digest(await _read(redis, key), digest):
            prefix = f"{key}:{digest}"
            await redis.set(prefix + ":online", "1", ex=100)
            await socket.send_json(
                {"type": "pending" if await _read(redis, prefix + ":task") else "ready"}
            )
            if await asyncio.wait_for(socket.receive_json(), timeout=30) != {"type": "ping"}:
                break
        await socket.close(code=1008)
    except WebSocketDisconnect:
        return
    except (ValueError, TimeoutError, RedisError, KeyError):
        await socket.close(code=1011)


async def desktop_request(redis: Any, user: Any, payload: DesktopRequest) -> dict[str, Any]:
    if redis is None:
        raise HTTPException(503, "Personal Chrome needs Redis.")
    key = _key(user)
    if payload.action == "pair":
        expected = await redis.getdel(key + ":code")
        if isinstance(expected, bytes):
            expected = expected.decode()
        if (
            not payload.code
            or not expected
            or not secrets.compare_digest(_digest(payload.code), expected)
        ):
            raise HTTPException(403, "Generate a new pairing code.")
        device = secrets.token_hex(32)
        digest = _digest(device)
        await redis.set("desktop-token:" + digest, key, ex=8 * 3600)
        await redis.set(key, digest, ex=8 * 3600)
        await redis.set(f"{key}:{digest}:online", "1", ex=100)
        return {"device": device}

    digest = _digest(payload.device)
    if not payload.device or not secrets.compare_digest(await _read(redis, key), digest):
        raise HTTPException(403, "Reconnect from your signed-in JARVIS tab.")
    prefix = f"{key}:{digest}"
    if payload.action == "disconnect":
        # Never remove a newer pairing when an older Mac disconnects.
        await redis.eval(
            "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end",
            1,
            key,
            digest,
        )
        await redis.delete(prefix + ":task", prefix + ":online")
        return {"connected": False}
    if payload.action == "poll":
        await redis.set(prefix + ":online", "1", ex=100)
        task = await redis.getdel(prefix + ":task")
        return {"task": json.loads(task) if task else None}
    if payload.action in ("opened", "failed"):
        await redis.set(prefix + ":last", payload.action, ex=600)
    return {"connected": True}


async def personal_turn(redis: Any, user: Any, message: str) -> dict[str, Any] | None:
    """Intercept only explicit Mac handoffs. Never fall through to a hosted browser."""
    text = " ".join(message.lower().split()).rstrip(".?!")
    if not re.search(r"\b(?:personal chrome|my mac(?:book)?)\b", text):
        return None
    try:
        reply = await _command(redis, user, text)
    except (RedisError, OSError):
        reply = "Personal Chrome is unavailable. Check Redis and reconnect."
    return {"reply": reply, "launched": False}


async def _command(redis: Any, user: Any, text: str) -> str:
    if redis is None:
        return "Personal Chrome needs Redis. No task queued."
    key = _key(user)
    if text in {"disconnect personal chrome", "stop personal chrome", "unpair personal chrome"}:
        await revoke(redis, user)
        return "Personal Chrome disconnected. Already opened tabs stay open."
    device = await _read(redis, key)
    prefix = f"{key}:{device}"
    if not device or not await _read(redis, prefix + ":online"):
        return "Personal Chrome offline. Connect the extension on your Mac's JARVIS tab."
    if text in {"personal chrome status", "my mac status", "my macbook status"}:
        if await _read(redis, prefix + ":task"):
            return "Personal Chrome online. Waiting for your Mac to collect a request."
        last = await _read(redis, prefix + ":last")
        if last == "opened":
            return "Your Mac opened a Naukri tab. Check the page on your Mac for verification."
        if last == "failed":
            return "Your Mac could not open the tab. Reconnect the extension."
        return "Personal Chrome online."
    command = re.sub(r"\s+(?:on|using|in|via) (?:personal chrome|my mac(?:book)?)$", "", text)
    if command in {"open naukri", "launch naukri"}:
        task = {"kind": "home"}
    elif match := re.fullmatch(
        r"(?:search naukri for|find) ([a-z0-9][a-z0-9 .-]{0,55}?)"
        r" jobs in ([a-z][a-z -]{0,30}?)(?: on naukri)?",
        command,
    ):
        task = {"kind": "search", "role": match[1], "city": match[2]}
    else:
        return (
            "Try 'Open Naukri on my Mac' or 'Search Naukri for Node.js jobs in Bangalore "
            "on my Mac'. Review and submit applications yourself."
        )
    if not await redis.set(prefix + ":task", json.dumps(task), ex=120, nx=True):
        return "Your Mac already has a pending request. Check 'Personal Chrome status'."
    await redis.delete(prefix + ":last")
    return "Queued for Personal Chrome. Check your Mac within a minute. No application submitted."
