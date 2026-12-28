"""Short-lived handoff from Browser Copilot to a signed-in desktop JARVIS tab."""

import asyncio
import hashlib
import json
import os
import re
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from fastapi import HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from redis.exceptions import RedisError

BASE_CAPABILITIES = frozenset({"browser.naukri_home", "browser.naukri_search"})
EXPANSION_CAPABILITIES = frozenset({"browser.read_page"})
_COOKIE_KEYS = frozenset({"cookie", "cookies", "set-cookie", "authorization"})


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


def device_expansion_enabled() -> bool:
    return os.environ.get("JARVIS_DEVICE_EXPANSION", "").strip() == "1"


def allowed_capabilities(*, expansion_enabled: bool | None = None) -> frozenset[str]:
    enabled = device_expansion_enabled() if expansion_enabled is None else expansion_enabled
    if enabled:
        return BASE_CAPABILITIES | EXPANSION_CAPABILITIES
    return BASE_CAPABILITIES


def _command_hash(capability: str, payload: dict[str, Any], nonce: str) -> str:
    blob = json.dumps(
        {"capability": capability, "payload": payload, "nonce": nonce},
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(blob.encode()).hexdigest()


def validate_device_command(command: dict[str, Any]) -> dict[str, Any]:
    capability = str(command.get("capability") or "")
    payload = command.get("payload") if isinstance(command.get("payload"), dict) else {}
    if any(str(key).lower() in _COOKIE_KEYS for key in payload):
        raise HTTPException(403, "Device commands cannot export cookies or credentials.")
    if capability not in allowed_capabilities():
        raise HTTPException(403, "Unknown or disabled device capability.")
    expires_raw = str(command.get("expires_at") or "")
    try:
        expires_at = datetime.fromisoformat(expires_raw.replace("Z", "+00:00"))
    except ValueError as exc:
        raise HTTPException(403, "Device command expiry is invalid.") from exc
    if expires_at.tzinfo is None:
        expires_at = expires_at.replace(tzinfo=UTC)
    if expires_at <= datetime.now(UTC):
        raise HTTPException(403, "Device command expired.")
    nonce = str(command.get("nonce") or "")
    if not nonce:
        raise HTTPException(403, "Device command nonce is required.")
    expected = _command_hash(capability, payload, nonce)
    provided = str(command.get("command_hash") or "")
    if not provided:
        raise HTTPException(403, "Device command hash is required.")
    if not secrets.compare_digest(provided, expected):
        raise HTTPException(403, "Device command hash mismatch.")
    return command


def build_device_command(task: dict[str, Any]) -> dict[str, Any]:
    kind = str(task.get("kind") or "")
    capability = "browser.naukri_search" if kind == "search" else "browser.naukri_home"
    nonce = secrets.token_hex(8)
    command = {
        "version": 1,
        "command_id": secrets.token_hex(8),
        "capability": capability,
        "nonce": nonce,
        "expires_at": (datetime.now(UTC) + timedelta(seconds=120)).isoformat(),
        "payload": task,
        "command_hash": _command_hash(capability, task, nonce),
    }
    return validate_device_command(command)


async def pairing_code(redis: Any, user: Any) -> dict[str, Any]:
    if redis is None:
        raise HTTPException(503, "Personal Chrome needs Redis.")
    code = secrets.token_hex(5).upper()
    await redis.set(_key(user) + ":code", _digest(code), ex=120)
    return {"code": code, "expiresIn": 120}


async def _cleanup_device(redis: Any, key: str, digest: str) -> None:
    if not digest:
        return
    prefix = f"{key}:{digest}"
    await redis.delete(
        "desktop-token:" + digest, prefix + ":task", prefix + ":online", prefix + ":last"
    )


async def chrome_status(redis: Any, user: Any) -> dict[str, Any]:
    if redis is None:
        return {"connected": False, "online": False, "reason": "redis_unavailable"}
    key = _key(user)
    digest = await _read(redis, key)
    if not digest:
        return {"connected": False, "online": False, "last": None}
    prefix = f"{key}:{digest}"
    online = bool(await _read(redis, prefix + ":online"))
    last = await _read(redis, prefix + ":last")
    return {"connected": True, "online": online, "last": last or None}


async def revoke(redis: Any, user: Any) -> dict[str, bool]:
    if redis is None:
        raise HTTPException(503, "Personal Chrome needs Redis.")
    key = _key(user)
    active_digest = await _read(redis, key)
    await _cleanup_device(redis, key, active_digest)
    await redis.delete(key, key + ":code")
    return {"connected": False}


async def browser_agent(socket: WebSocket):
    """The extension can only receive typed availability signals. Handoffs still require a signed-in tab."""
    import os

    origin = socket.headers.get("origin", "")
    redis = getattr(socket.app.state, "redis", None)
    allow_env = os.getenv("JARVIS_CHROME_EXTENSION_IDS", "").strip()
    allowed_ids = {i.strip() for i in allow_env.split(",") if i.strip()}
    ext_match = re.fullmatch(r"chrome-extension://([a-p]{32})", origin)
    if not ext_match or (allowed_ids and ext_match.group(1) not in allowed_ids) or redis is None:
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
        prev_digest = await _read(redis, key)
        if prev_digest:
            await _cleanup_device(redis, key, prev_digest)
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
        await _cleanup_device(redis, key, digest)
        return {"connected": False}
    if payload.action == "poll":
        await redis.set(prefix + ":online", "1", ex=100)
        raw = await redis.getdel(prefix + ":task")
        if not raw:
            return {"task": None, "command": None}
        parsed = json.loads(raw)
        if isinstance(parsed, dict) and parsed.get("capability"):
            command = validate_device_command(parsed)
            nonce_key = prefix + ":nonce:" + str(command["nonce"])
            if not await redis.set(nonce_key, "1", ex=180, nx=True):
                raise HTTPException(403, "Device command replay rejected.")
            return {"task": command.get("payload"), "command": command}
        # Reject legacy raw commands lacking explicit capability envelope (AUD-12).
        raise HTTPException(403, "Legacy device command rejected; reconnect extension.")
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
    command = build_device_command(task)
    if not await redis.set(prefix + ":task", json.dumps(command), ex=120, nx=True):
        return "Your Mac already has a pending request. Check 'Personal Chrome status'."
    await redis.delete(prefix + ":last")
    return "Queued for Personal Chrome. Check your Mac within a minute. No application submitted."
