"""Single-owner Telegram alerts and authenticated, read-only bot commands."""

from __future__ import annotations

import hmac
import re
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_admin
from app.core.config import get_settings
from app.core.security import AdminSessionPayload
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
    _, chat, secret = await credentials(db)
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
    if command == "/tasks":
        from app.services.background_agents import recent_tasks

        rows = await recent_tasks(db)
        text = (
            "\n".join(f"{r['title']} — {r['state']}" for r in rows[:5])
            or "No recent background tasks."
        )
    elif command == "/status":
        text = "JARVIS is online. Your private Telegram connection is working."
    else:
        text = "JARVIS commands: /status for connectivity, /tasks for recent background work."
    return {
        "method": "sendMessage",
        "chat_id": chat,
        "text": text,
        "disable_web_page_preview": True,
    }


@router.post("/send", response_model=SendMessageResponse)
async def send_message(payload: SendMessageRequest, _: Admin, db: DB) -> SendMessageResponse:
    token, chat, _secret = await credentials(db)
    if not chat:
        raise HTTPException(503, "Save your Telegram chat ID in Settings.")
    result = await telegram(
        token, "sendMessage", chat_id=chat, **payload.model_dump(exclude_none=True)
    )
    return SendMessageResponse(success=True, message_id=result.get("message_id"))


async def _send_telegram_message(db: AsyncSession, text: str) -> SendMessageResponse:
    token, chat, _secret = await credentials(db)
    if not chat:
        return SendMessageResponse(success=False, error="Missing Telegram chat ID")
    try:
        result = await telegram(
            token, "sendMessage", chat_id=chat, text=text[:4096], disable_web_page_preview=True
        )
    except HTTPException as exc:
        return SendMessageResponse(success=False, error=str(exc.detail))
    return SendMessageResponse(success=True, message_id=result.get("message_id"))


@router.get("/status")
async def bot_status(_: Admin, db: DB) -> dict[str, Any]:
    token, chat, secret = await credentials(db)
    if not token or not chat:
        return {
            "configured": False,
            "error": "Save the Telegram bot token and private chat ID first.",
        }
    bot = await telegram(token, "getMe")
    room = await telegram(token, "getChat", chat_id=chat)
    hook = await telegram(token, "getWebhookInfo")
    return {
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
async def connect(_: Admin, db: DB) -> dict[str, bool]:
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
