"""Single-owner Telegram alerts and authenticated, read-only bot commands."""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.config import get_settings
from app.core.security import AdminSessionPayload
from app.core.utils import AccountScope, owned, resolve_account_scope
from app.db.models.platform import TelegramLink, TelegramLinkCode, TelegramUpdateReceipt
from app.db.session import get_db_session
from app.services.secrets import resolve_many_secrets

router = APIRouter(prefix="/api/telegram", tags=["telegram"])
Admin = Annotated[AdminSessionPayload, Depends(require_admin)]
DB = Annotated[AsyncSession, Depends(get_db_session)]


class SendMessageRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=4096)
    parse_mode: str | None = None
    disable_web_page_preview: bool = True


class SendMessageResponse(BaseModel):
    success: bool
    message_id: int | None = None
    error: str | None = None


async def credentials(db: AsyncSession) -> tuple[str, str, str]:
    keys = await resolve_many_secrets(db, ["telegram_bot", "telegram_chat", "telegram_webhook"])
    settings = get_settings()
    return (
        keys["telegram_bot"] or settings.telegram_bot_token,
        keys["telegram_chat"] or settings.telegram_chat_id or settings.my_telegram_chat_id,
        keys["telegram_webhook"] or settings.telegram_webhook_secret,
    )


async def telegram(token: str, method: str, **payload: Any) -> Any:
    if not token:
        raise HTTPException(503, "Save the Telegram bot token in Settings.")
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            response = await client.post(
                f"https://api.telegram.org/bot{token}/{method}", json=payload
            )
        data = response.json()
    except (httpx.HTTPError, ValueError):
        raise HTTPException(502, "Telegram could not be reached.") from None
    if not response.is_success or not data.get("ok"):
        hint = {
            401: "Check the bot token.",
            403: "Unblock the bot and send /start.",
            400: "Check the chat ID and send /start to your bot.",
        }.get(response.status_code, "Retry later.")
        raise HTTPException(502, f"Telegram {method} failed ({response.status_code}). {hint}")
    return data["result"]


@router.post("/webhook")
async def telegram_webhook(request: Request, db: DB) -> dict[str, Any]:
    token, chat, secret = await credentials(db)
    header = request.headers.get("X-Telegram-Bot-Api-Secret-Token", "")
    if not secret or not hmac.compare_digest(header.encode(), secret.encode()):
        raise HTTPException(401, "Invalid webhook secret")
    update = await request.json()
    message = update.get("message") or {}
    origin = message.get("chat") or {}
    if (
        not chat
        or origin.get("type") != "private"
        or str(origin.get("id")) != chat
        or str((message.get("from") or {}).get("id")) != chat
    ):
        return {"status": "ignored"}
    command = str(message.get("text", "")).strip().lower()
    bot_id = token.partition(":")[0]
    if isinstance(update.get("update_id"), int):
        inserted = await db.scalar(
            insert(TelegramUpdateReceipt)
            .values(botId=bot_id, chatId=chat, updateId=update["update_id"])
            .on_conflict_do_nothing()
            .returning(TelegramUpdateReceipt.id)
        )
        if not inserted:
            return {"status": "duplicate"}
    if command.startswith("/verify "):
        code = await db.scalar(
            select(TelegramLinkCode)
            .where(
                TelegramLinkCode.codeHash
                == hashlib.sha256(command[8:].strip().encode()).hexdigest(),
                TelegramLinkCode.botId == bot_id,
                TelegramLinkCode.claimedChatId == chat,
                TelegramLinkCode.purpose == "verify",
                TelegramLinkCode.consumedAt.is_(None),
                TelegramLinkCode.expiresAt > datetime.now(UTC),
            )
            .with_for_update()
        )
        if not code or not code.ownerId:
            return {"status": "ignored"}
        link = await db.scalar(
            select(TelegramLink)
            .where(TelegramLink.chatId == chat, TelegramLink.revokedAt.is_(None))
            .with_for_update()
        )
        if link and (
            link.tenantId != code.tenantId
            or link.ownerId != code.ownerId
            or link.quarantineReason
            or link.telegramUserId != chat
        ):
            return {"status": "ignored"}
        if not link:
            link = TelegramLink(
                tenantId=code.tenantId, ownerId=code.ownerId, chatId=chat, telegramUserId=chat
            )
            db.add(link)
        link.botId = bot_id
        link.verifiedAt = code.consumedAt = datetime.now(UTC)
        link.status = "active"
        text = "Verified. Send /tasks to see your background work."
    elif command == "/tasks" or re.search(
        r"what happened to (?:that|my) research|research status", command
    ):
        from app.services.background_agents import recent_tasks

        link = await db.scalar(active_link(bot_id, chat))
        rows = (
            await recent_tasks(db, scope=AccountScope(link.tenantId, link.ownerId))
            if link and link.ownerId
            else []
        )
        if command != "/tasks":
            rows = [r for r in rows if "research" in str(r).lower()]
        text = "\n".join(f"{r['title']} — {r['state']}" for r in rows[:5]) or (
            "No recent background tasks."
            if link
            else "Verify your private chat in JARVIS Settings first."
        )
    elif command == "/status":
        text = "JARVIS is online. Your private Telegram connection is working."
    else:
        text = "JARVIS commands: /status for connectivity, /tasks for recent background work."
    if isinstance(update.get("update_id"), int) or command.startswith("/verify "):
        await db.commit()
    return {
        "method": "sendMessage",
        "chat_id": chat,
        "text": text,
        "disable_web_page_preview": True,
    }


@router.post("/send", response_model=SendMessageResponse)
async def send_message(payload: SendMessageRequest, admin: Admin, db: DB) -> SendMessageResponse:
    token, chat, _secret = await credentials(db)
    if not chat:
        raise HTTPException(503, "Save your Telegram chat ID in Settings.")
    if not await verified_for_owner(db, token, chat, resolve_account_scope(admin)):
        raise HTTPException(409, "Verify your private Telegram chat first.")
    result = await telegram(
        token, "sendMessage", chat_id=chat, **payload.model_dump(exclude_none=True)
    )
    return SendMessageResponse(success=True, message_id=result.get("message_id"))


async def _send_telegram_message(db: AsyncSession, text: str) -> SendMessageResponse:
    token, chat, _secret = await credentials(db)
    if not chat or not await verified_for_owner(db, token, chat, resolve_account_scope()):
        return SendMessageResponse(success=False, error="Verify your private Telegram chat first.")
    try:
        result = await telegram(
            token, "sendMessage", chat_id=chat, text=text[:4096], disable_web_page_preview=True
        )
    except HTTPException as exc:
        return SendMessageResponse(success=False, error=str(exc.detail))
    return SendMessageResponse(success=True, message_id=result.get("message_id"))


async def verified_for_owner(db: AsyncSession, token: str, chat: str, scope: AccountScope) -> bool:
    return bool(
        await db.scalar(
            active_link(token.partition(":")[0], chat).where(
                *owned(TelegramLink, scope), TelegramLink.muted.is_(False)
            )
        )
    )


def active_link(bot_id: str, chat: str):
    return select(TelegramLink).where(
        TelegramLink.botId == bot_id,
        TelegramLink.chatId == chat,
        TelegramLink.telegramUserId == chat,
        TelegramLink.status == "active",
        TelegramLink.revokedAt.is_(None),
        TelegramLink.verifiedAt.is_not(None),
        TelegramLink.quarantineReason.is_(None),
    )


@router.post("/test")
async def test_connection(admin: Admin, db: DB):
    if admin.role != "owner":
        raise HTTPException(403, "Only the bot owner can link this chat.")
    token, chat, secret = await credentials(db)
    if not token or not chat or not secret:
        raise HTTPException(409, "Connect Telegram first.")
    scope = resolve_account_scope(admin)
    nonce = secrets.token_hex(12)
    bot_id = token.partition(":")[0]
    db.add(
        TelegramLinkCode(
            tenantId=scope.tenant_id,
            ownerId=scope.owner_id,
            userId=admin.sub,
            sessionId=admin.sid or admin.sub,
            botId=bot_id,
            codeHash=hashlib.sha256(nonce.encode()).hexdigest(),
            purpose="verify",
            claimedChatId=chat,
            expiresAt=datetime.now(UTC) + timedelta(minutes=5),
        )
    )
    await db.flush()
    await telegram(
        token,
        "sendMessage",
        chat_id=chat,
        text="If you started this JARVIS test, send this command back within 5 minutes to link your tasks:\n/verify "
        + nonce,
    )
    await db.commit()
    return {"pending": True}


@router.post("/unlink")
async def unlink(admin: Admin, db: DB):
    from sqlalchemy import update

    scope = resolve_account_scope(admin)
    now = datetime.now(UTC)
    await db.execute(
        update(TelegramLink)
        .where(*owned(TelegramLink, scope), TelegramLink.revokedAt.is_(None))
        .values(revokedAt=now, status="revoked")
    )
    await db.execute(
        update(TelegramLinkCode)
        .where(
            TelegramLinkCode.ownerId == scope.owner_id,
            TelegramLinkCode.tenantId == scope.tenant_id,
            TelegramLinkCode.consumedAt.is_(None),
        )
        .values(consumedAt=now)
    )
    await db.commit()
    return {"linked": False}


@router.get("/status")
async def bot_status(admin: Admin, db: DB) -> dict[str, Any]:
    token, chat, secret = await credentials(db)
    if not token or not chat:
        return {
            "configured": False,
            "error": "Save the Telegram bot token and private chat ID first.",
        }
    bot = await telegram(token, "getMe")
    room = await telegram(token, "getChat", chat_id=chat)
    hook = await telegram(token, "getWebhookInfo")
    link = await db.scalar(
        active_link(token.partition(":")[0], chat).where(
            *owned(TelegramLink, resolve_account_scope(admin))
        )
    )
    return {
        "verifiedAt": link.verifiedAt if link else None,
        "configured": True,
        "bot": {"username": bot.get("username")},
        "private": room.get("type") == "private",
        "webhook": bool(secret and hook.get("url") == webhook_url()),
        "pending": hook.get("pending_update_count", 0),
        "lastError": bool(hook.get("last_error_date")),
    }


def webhook_url() -> str:
    return f"https://{get_settings().jarvis_host}/api/telegram/webhook"


@router.post("/connect")
async def connect(admin: Admin, db: DB) -> dict[str, bool]:
    if admin.role != "owner":
        raise HTTPException(403, "Only the owner can register the bot.")
    token, chat, secret = await credentials(db)
    if not re.fullmatch(r"[0-9]+", chat) or not re.fullmatch(r"[A-Za-z0-9_-]{16,256}", secret):
        raise HTTPException(
            422,
            "Use your numeric private chat ID and a 16-256 character webhook secret (letters, digits, - or _).",
        )
    room = await telegram(token, "getChat", chat_id=chat)
    if room.get("type") != "private" or str(room.get("id")) != chat:
        raise HTTPException(422, "Use your own private bot chat.")
    await telegram(
        token, "setWebhook", url=webhook_url(), secret_token=secret, allowed_updates=["message"]
    )
    return {"success": True}
