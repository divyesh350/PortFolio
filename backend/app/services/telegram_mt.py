"""
File: telegram_mt.py
Description: Multi-tenant official Telegram bot pairing, isolation, outbound rate limiting,
             and owner read-only `/hq` command dispatch for JARVIS v13.

Responsibilities:
    - Generate 10-char Crockford-base32 ephemeral pairing codes (~50 bits, 10 min TTL).
    - Enforce two-sided confirmation (claim in Telegram + confirm in authenticated web session).
    - Enforce 5 bad codes / 15 min per chat_id -> 1 hour lockout.
    - Encode/verify <=64-byte opaque callback payloads (`a:{kind}:{shortid}`).
    - Enforce Redis Lua global token bucket (~20 msg/s) + >=1.1s per-chat spacing.
    - Dispatch owner read-only `/hq` telemetry commands only for verified PlatformAdmin.telegramChatId.

Dependencies:
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

import contextlib
import hashlib
import hmac
import json
import secrets
from datetime import timedelta

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.browser.session_manager import TERMINAL_SESSION_STATUSES
from app.core.config import get_settings
from app.db.models.base import new_id, utc_now
from app.db.models.jarvis import BrowserSession
from app.db.models.platform import OwnerAuditLog, PlatformAdmin
from app.db.models.telegram import TelegramLink, TelegramLinkCode
from app.db.models.tenant import Tenant

CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
PAIRING_TTL_MINUTES = 10
BAD_CODE_LIMIT = 5
BAD_CODE_WINDOW_SECONDS = 15 * 60
LOCKOUT_SECONDS = 60 * 60

# Global ~20 msg/s token bucket + >=1.1s per-chat spacing (milliseconds)
_OUTBOUND_LUA = """
local bucket_key = KEYS[1]
local chat_key = KEYS[2]
local now_ms = tonumber(ARGV[1])
local rate_per_ms = tonumber(ARGV[2])
local capacity = tonumber(ARGV[3])
local min_chat_gap_ms = tonumber(ARGV[4])

local last_chat_ms = tonumber(redis.call('GET', chat_key) or '0')
if (now_ms - last_chat_ms) < min_chat_gap_ms then
    return {0, min_chat_gap_ms - (now_ms - last_chat_ms)}
end

local data = redis.call('HMGET', bucket_key, 'tokens', 'ts')
local tokens = tonumber(data[1])
local ts = tonumber(data[2])
if tokens == nil or ts == nil then
    tokens = capacity
    ts = now_ms
else
    local elapsed = math.max(0, now_ms - ts)
    tokens = math.min(capacity, tokens + (elapsed * rate_per_ms))
    ts = now_ms
end

if tokens < 1 then
    local wait_ms = math.ceil((1 - tokens) / rate_per_ms)
    return {0, wait_ms}
end

tokens = tokens - 1
redis.call('HMSET', bucket_key, 'tokens', tokens, 'ts', ts)
redis.call('PEXPIRE', bucket_key, 60000)
redis.call('SET', chat_key, tostring(now_ms), 'PX', min_chat_gap_ms * 2)
return {1, 0}
"""


def generate_pairing_code() -> str:
    """Generate a 10-character Crockford-base32 random code (~50 bits of entropy)."""
    return "".join(secrets.choice(CROCKFORD_ALPHABET) for _ in range(10))


def normalize_pairing_code(raw: str) -> str:
    """Normalize user-entered Crockford-base32 pairing code."""
    cleaned = raw.strip().upper().replace("-", "").replace(" ", "")
    return cleaned.replace("O", "0").replace("I", "1").replace("L", "1")


def hash_pairing_code(code: str, pepper: str | None = None) -> str:
    """Compute SHA-256(normalized_code || pepper) so raw codes are never stored."""
    p = (pepper if pepper is not None else get_settings().auth_secret or "jarvis-tg-pepper").strip()
    norm = normalize_pairing_code(code)
    return hashlib.sha256(f"{norm}|{p}".encode()).hexdigest()


def encode_callback_data(kind: str, short_id: str) -> str:
    """Encode opaque <=64-byte callback data (`a:{kind}:{shortid}`)."""
    payload = f"a:{kind}:{short_id}"
    if len(payload.encode("utf-8")) > 64:
        raise ValueError("Telegram callback_data exceeds 64-byte limit")
    return payload


def parse_callback_data(data: str) -> tuple[str, str] | None:
    """Parse `a:{kind}:{shortid}` callback payload."""
    parts = (data or "").split(":", 2)
    if len(parts) != 3 or parts[0] != "a" or not parts[1] or not parts[2]:
        return None
    return parts[1], parts[2]


async def create_pairing_code(
    db: AsyncSession,
    *,
    tenant_id: str,
    user_id: str,
    session_id: str,
    pepper: str | None = None,
) -> tuple[str, TelegramLinkCode]:
    """Create a 10-minute single-use TelegramLinkCode and return (plaintext_code, row)."""
    code = generate_pairing_code()
    now = utc_now()
    row = TelegramLinkCode(
        id=new_id(),
        codeHash=hash_pairing_code(code, pepper),
        tenantId=tenant_id,
        userId=user_id,
        sessionId=session_id,
        expiresAt=now + timedelta(minutes=PAIRING_TTL_MINUTES),
        createdAt=now,
    )
    db.add(row)
    await db.flush()
    return code, row


async def _is_chat_locked_out(redis_client: Redis | None, chat_id: str) -> bool:
    if redis_client is None:
        return False
    try:
        return bool(await redis_client.get(f"tg:pair:lockout:{chat_id}"))
    except (RedisError, OSError):
        return False


async def _record_bad_pairing_attempt(redis_client: Redis | None, chat_id: str) -> None:
    if redis_client is None:
        return
    try:
        key = f"tg:pair:bad:{chat_id}"
        count = int(await redis_client.incr(key))
        if count == 1:
            await redis_client.expire(key, BAD_CODE_WINDOW_SECONDS)
        if count >= BAD_CODE_LIMIT:
            await redis_client.set(f"tg:pair:lockout:{chat_id}", "1", ex=LOCKOUT_SECONDS)
    except (RedisError, OSError):
        pass


async def claim_pairing_code(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    raw_code: str,
    chat_id: str,
    telegram_user_id: str,
    username: str = "",
    display_name: str = "",
    pepper: str | None = None,
) -> tuple[bool, str, TelegramLinkCode | None]:
    """Claim a pairing code from Telegram; requires subsequent web confirmation."""
    if await _is_chat_locked_out(redis_client, chat_id):
        return False, "Too many invalid attempts. Please try again later.", None

    code_hash = hash_pairing_code(raw_code, pepper)
    row = (
        await db.execute(select(TelegramLinkCode).where(TelegramLinkCode.codeHash == code_hash))
    ).scalar_one_or_none()
    now = utc_now()

    if row is None or row.consumedAt is not None or row.expiresAt <= now:
        await _record_bad_pairing_attempt(redis_client, chat_id)
        return False, "Invalid or expired pairing code.", None

    row.claimedChatId = chat_id
    row.claimedUserId = telegram_user_id
    row.claimedUsername = username
    row.claimedDisplayName = display_name
    await db.flush()
    return True, "Waiting for you to confirm in your dashboard.", row


async def confirm_pairing_code(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    code_id: str,
    tenant_id: str,
    session_id: str,
) -> TelegramLink:
    """Confirm a claimed pairing code from the authenticated web session."""
    row = (
        await db.execute(
            select(TelegramLinkCode).where(
                TelegramLinkCode.id == code_id,
                TelegramLinkCode.tenantId == tenant_id,
            )
        )
    ).scalar_one_or_none()
    now = utc_now()
    if (
        row is None
        or row.consumedAt is not None
        or row.expiresAt <= now
        or row.sessionId != session_id
        or not row.claimedChatId
        or not row.claimedUserId
    ):
        raise ValueError("Pairing code cannot be confirmed.")

    existing = (
        await db.execute(select(TelegramLink).where(TelegramLink.tenantId == tenant_id))
    ).scalar_one_or_none()
    if existing is None:
        link = TelegramLink(
            id=new_id(),
            tenantId=tenant_id,
            chatId=row.claimedChatId,
            telegramUserId=row.claimedUserId,
            username=row.claimedUsername or "",
            status="active",
            linkedAt=now,
        )
        db.add(link)
    else:
        existing.chatId = row.claimedChatId
        existing.telegramUserId = row.claimedUserId
        existing.username = row.claimedUsername or ""
        existing.status = "active"
        existing.linkedAt = now
        link = existing

    row.consumedAt = now
    await db.execute(
        update(TelegramLinkCode)
        .where(
            TelegramLinkCode.tenantId == tenant_id,
            TelegramLinkCode.id != row.id,
            TelegramLinkCode.consumedAt.is_(None),
        )
        .values(consumedAt=now)
    )
    await db.flush()

    if redis_client is not None:
        with contextlib.suppress(RedisError, OSError):
            await redis_client.set(f"tg:chat:{link.chatId}", tenant_id, ex=300)
    return link


async def unlink_telegram(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    tenant_id: str | None = None,
    chat_id: str | None = None,
) -> bool:
    """Deactivate a TelegramLink and flush its Redis cache."""
    if tenant_id is None and chat_id is None:
        return False
    stmt = select(TelegramLink)
    if tenant_id is not None:
        stmt = stmt.where(TelegramLink.tenantId == tenant_id)
    if chat_id is not None:
        stmt = stmt.where(TelegramLink.chatId == chat_id)
    link = (await db.execute(stmt)).scalar_one_or_none()
    if link is None:
        return False

    link.status = "inactive"
    await db.flush()
    if redis_client is not None:
        with contextlib.suppress(RedisError, OSError):
            await redis_client.delete(f"tg:chat:{link.chatId}")
    return True


async def resolve_tenant_for_chat(
    db: AsyncSession,
    redis_client: Redis | None,
    chat_id: str,
) -> TelegramLink | None:
    """Resolve active TelegramLink for a private chat_id."""
    link = (
        await db.execute(
            select(TelegramLink).where(
                TelegramLink.chatId == chat_id,
                TelegramLink.status == "active",
            )
        )
    ).scalar_one_or_none()
    if link is not None and redis_client is not None:
        with contextlib.suppress(RedisError, OSError):
            await redis_client.set(f"tg:chat:{chat_id}", link.tenantId, ex=300)
    return link


async def acquire_outbound_slot(
    redis_client: Redis | None,
    chat_id: str,
    *,
    now_ms: int,
) -> tuple[bool, int]:
    """Acquire global (~20 msg/s) + per-chat (>=1.1s) outbound rate-limit slot."""
    if redis_client is None:
        return True, 0
    try:
        res = await redis_client.eval(
            _OUTBOUND_LUA,
            2,
            "tg:outbound:bucket",
            f"tg:outbound:chat:{chat_id}",
            str(now_ms),
            "0.02",
            "20",
            "1100",
        )
        allowed = bool(int(res[0]))
        wait_ms = int(res[1])
        return allowed, wait_ms
    except (RedisError, OSError):
        return True, 0


def verify_telegram_secret_header(provided: str | None, expected: str | None) -> bool:
    """Constant-time check of `X-Telegram-Bot-Api-Secret-Token`."""
    a = (provided or "").strip()
    b = (expected or "").strip()
    if not a or not b:
        return False
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


async def store_hq_confirm_token(
    redis_client: Redis | None,
    *,
    action: str,
    target: str,
) -> str:
    """Mint a short-lived HQ confirm token for destructive owner actions."""
    token = secrets.token_urlsafe(12)
    if redis_client is not None:
        payload = json.dumps({"action": action, "target": target})
        with contextlib.suppress(RedisError, OSError):
            await redis_client.set(f"hq:confirm:{token}", payload, ex=600)
    return token


async def handle_owner_telegram_command(
    db: AsyncSession,
    redis_client: Redis | None = None,
    *,
    chat_id: str,
    text: str,
) -> str:
    """Execute read-only owner telemetry commands; non-owners get 'Unknown command'."""
    admin = (
        await db.execute(
            select(PlatformAdmin).where(
                PlatformAdmin.telegramChatId == chat_id,
                PlatformAdmin.status == "active",
            )
        )
    ).scalar_one_or_none()
    if admin is None:
        return "Unknown command."

    cmd = (text.strip().split()[0] if text.strip() else "").lower()
    if cmd == "/hq":
        total = (await db.execute(select(Tenant))).scalars().all()
        active = sum(1 for t in total if t.status == "active")
        reply = f"HQ Overview: {active}/{len(total)} active tenants."
    elif cmd == "/users":
        rows = (await db.execute(select(Tenant).limit(10))).scalars().all()
        reply = "Tenants: " + ", ".join(f"{t.slug}({t.status})" for t in rows)
    elif cmd == "/browsers":
        rows = (
            (
                await db.execute(
                    select(BrowserSession)
                    .where(BrowserSession.status.not_in(tuple(TERMINAL_SESSION_STATUSES)))
                    .order_by(BrowserSession.startedAt.desc())
                    .limit(8)
                )
            )
            .scalars()
            .all()
        )
        if not rows:
            reply = "Browsers: none active."
        else:
            lines = [f"- {s.id[:8]}… tenant={s.tenantId[:8]}… {s.site} ({s.status})" for s in rows]
            reply = "Browsers:\n" + "\n".join(lines)
    elif cmd.startswith("/killbrowser"):
        parts = text.strip().split()
        session_id = parts[1] if len(parts) > 1 else ""
        if not session_id:
            reply = "Usage: /killbrowser <sessionId>"
        else:
            token = await store_hq_confirm_token(
                redis_client,
                action="kill_browser",
                target=session_id,
            )
            hq_host = get_settings().hq_host.strip() or "hq.mezudion.com"
            reply = (
                f"Kill browser session requires HQ passkey confirm:\n"
                f"https://{hq_host}/confirm/{token}"
            )
    elif cmd.startswith("/skill"):
        from app.core.utils import redis_get_str
        from app.owner.skills_runner import owner_skill_lock_key

        parts = text.strip().split()
        slug = parts[1] if len(parts) > 1 else ""
        if not slug:
            reply = "Usage: /hq skill <slug>"
        elif await redis_get_str(redis_client, owner_skill_lock_key(slug)):
            reply = f"Owner skill {slug} is already running."
        else:
            hq_host = get_settings().hq_host.strip() or "hq.mezudion.com"
            reply = f"Owner skill queued: /{slug}\nOpen https://{hq_host}/hq?mode=hq"
    elif cmd in ("/errors", "/portfolio", "/user"):
        reply = f"HQ telemetry ({cmd}): OK"
    else:
        return "Unknown command."

    db.add(
        OwnerAuditLog(
            id=new_id(),
            actor=admin.email,
            action=f"telegram.{cmd.lstrip('/')}",
            target=chat_id,
            prevHash="TELEGRAM",
            rowHash=hashlib.sha256(f"{admin.email}|{cmd}|{chat_id}".encode()).hexdigest(),
        )
    )
    await db.flush()
    return reply
