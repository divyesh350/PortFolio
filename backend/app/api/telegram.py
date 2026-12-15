"""
File: telegram.py
Description: Telegram Bot endpoints (single-user, credentials from .env only).

Routes:
    - POST /api/telegram/webhook            - Telegram webhook handler
    - POST /api/telegram/send               - Send message to configured chat
    - GET  /api/telegram/status             - Bot status

Dependencies:
    - fastapi
    - httpx

Author: Divyesh
Created: 2026-12-14
"""

from __future__ import annotations

from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app.core.config import get_settings
from app.core.security import AdminSessionPayload

router = APIRouter(prefix="/api/telegram", tags=["telegram"])


class SendMessageRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=4096)
    parse_mode: str | None = "Markdown"
    disable_web_page_preview: bool = True


class SendMessageResponse(BaseModel):
    success: bool
    message_id: int | None = None
    error: str | None = None


async def _send_telegram_message(
    text: str, parse_mode: str | None = "Markdown"
) -> SendMessageResponse:
    """Send a message via Telegram Bot API."""
    settings = get_settings()
    bot_token = settings.telegram_bot_token
    chat_id = settings.telegram_chat_id

    if not bot_token or not chat_id:
        return SendMessageResponse(
            success=False,
            error="Telegram not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env",
        )

    url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    payload = {
        "chat_id": chat_id,
        "text": text,
        "disable_web_page_preview": True,
    }
    if parse_mode:
        payload["parse_mode"] = parse_mode

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.post(url, json=payload)
            if response.status_code == 200:
                data = response.json()
                return SendMessageResponse(
                    success=True, message_id=data.get("result", {}).get("message_id")
                )
            else:
                return SendMessageResponse(
                    success=False,
                    error=f"Telegram API error: {response.status_code} - {response.text}",
                )
    except httpx.TimeoutException:
        return SendMessageResponse(success=False, error="Telegram request timeout")
    except Exception as e:
        return SendMessageResponse(success=False, error=f"Telegram error: {e!s}")


@router.post("/webhook")
async def telegram_webhook(request: Request) -> dict[str, str]:
    """Handle incoming Telegram webhook updates."""
    settings = get_settings()
    webhook_secret = settings.telegram_webhook_secret

    # Verify webhook secret if configured
    if webhook_secret:
        secret_header = request.headers.get("X-Telegram-Bot-Api-Secret-Token")
        if secret_header != webhook_secret:
            raise HTTPException(status_code=401, detail="Invalid webhook secret")

    try:
        await request.json()
        # Process the update (message, callback_query, etc.)
        # For now, just acknowledge
        return {"status": "ok"}
    except Exception:
        return {"status": "error"}


async def _require_admin() -> AdminSessionPayload:
    """FastAPI dependency for admin authentication."""
    from app.core.auth import require_admin as _require_admin

    return await _require_admin()


@router.post("/send", response_model=SendMessageResponse)
async def send_message(
    payload: SendMessageRequest,
    _: AdminSessionPayload = Depends(_require_admin),  # noqa: B008
) -> SendMessageResponse:
    """Send a message to the configured Telegram chat."""
    return await _send_telegram_message(payload.text, payload.parse_mode)


@router.get("/status")
async def bot_status(
    _: AdminSessionPayload = Depends(_require_admin),  # noqa: B008
) -> dict[str, Any]:
    """Get Telegram bot status."""
    settings = get_settings()
    if not settings.telegram_bot_token:
        return {"configured": False, "error": "Bot token not set"}

    url = f"https://api.telegram.org/bot{settings.telegram_bot_token}/getMe"
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            response = await client.get(url)
            if response.status_code == 200:
                data = response.json()
                return {"configured": True, "bot": data.get("result")}
            else:
                return {"configured": True, "error": f"API error: {response.status_code}"}
    except Exception as e:
        return {"configured": True, "error": f"{e!s}"}
