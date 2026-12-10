"""
File: telegram_mt.py
Description: Multi-tenant official Telegram bot webhook and pairing endpoints for JARVIS v13.

Responsibilities:
    - `POST /api/webhooks/telegram`: verify secret token, dedupe `update_id`, reject non-private
      chats, enqueue ARQ `tg_update` job, and return 200 in < 100 ms.
    - `POST /api/app/telegram/pair/start`: mint 10-min Crockford-base32 pairing code.
    - `POST /api/app/telegram/pair/confirm`: two-sided confirmation in authenticated web session.
    - `DELETE /api/app/telegram/link`: disconnect active TelegramLink.

Dependencies:
    - fastapi
    - sqlalchemy

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

import os
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import require_tenant
from app.core.security import AdminSessionPayload
from app.core.utils import enqueue_arq_job
from app.db.models.platform import PlatformSecret
from app.db.session import get_db_session
from app.services.platform_ops import PlatformEnvelope, decrypt_platform_secret
from app.services.telegram_mt import (
    confirm_pairing_code,
    create_pairing_code,
    unlink_telegram,
    verify_telegram_secret_header,
)

router = APIRouter(tags=["telegram-mt"])


class PairConfirmBody(BaseModel):
    """Payload to confirm a claimed Telegram pairing code in the web dashboard."""

    code_id: str = Field(min_length=1, max_length=128)


async def _resolve_platform_webhook_secret(db: AsyncSession) -> str:
    try:
        row = (
            await db.execute(
                select(PlatformSecret).where(
                    PlatformSecret.name == "platform_telegram_webhook_secret"
                )
            )
        ).scalar_one_or_none()
    except SQLAlchemyError:
        row = None
    if row is not None:
        return decrypt_platform_secret(
            PlatformEnvelope(
                ciphertext=row.ciphertext,
                iv=row.iv,
                auth_tag=row.authTag,
                wrapped_dek=row.wrappedDek,
                key_version=row.keyVersion,
                last_four=row.lastFour,
            )
        )
    return os.getenv("PLATFORM_TELEGRAM_WEBHOOK_SECRET", "").strip()


@router.post("/api/webhooks/telegram")
async def official_telegram_webhook(
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Fast-ack official Telegram bot webhook (<=100ms, enqueue-only)."""
    expected = await _resolve_platform_webhook_secret(db)
    provided = request.headers.get("x-telegram-bot-api-secret-token")
    if not verify_telegram_secret_header(provided, expected):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid webhook token"
        )

    payload: dict[str, Any] = await request.json()
    update_id = payload.get("update_id")
    if not isinstance(update_id, int):
        return {"ok": True, "ignored": "missing_update_id"}

    # Only accept private message or callback_query updates
    msg = payload.get("message") or (payload.get("callback_query") or {}).get("message") or {}
    chat = msg.get("chat") or {}
    if chat.get("type") != "private":
        return {"ok": True, "ignored": "non_private_chat"}

    redis_client = getattr(request.app.state, "redis", None)
    if redis_client is not None:
        try:
            is_new = await redis_client.set(f"tg:upd:{update_id}", "1", ex=86400, nx=True)
            if not is_new:
                return {"ok": True, "deduped": True}
        except (RedisError, OSError):
            pass

    chat_id = str(chat.get("id", ""))
    await enqueue_arq_job("tg_update_job", chat_id, payload)
    return {"ok": True, "queued": True}


@router.post("/api/app/telegram/pair/start")
async def start_telegram_pairing(
    tenant: Annotated[AdminSessionPayload, Depends(require_tenant)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Generate a 10-minute single-use Crockford-base32 pairing code for the tenant."""
    code, row = await create_pairing_code(
        db,
        tenant_id=tenant.tenant_id,
        user_id=tenant.sub,
        session_id=tenant.sid or tenant.sub,
    )
    await db.commit()
    bot_username = os.getenv("PLATFORM_TELEGRAM_BOT_USERNAME", "jarvis_os_bot").strip()
    return {
        "codeId": row.id,
        "code": code,
        "expiresAt": row.expiresAt.isoformat(),
        "deepLink": f"https://t.me/{bot_username}?start={code}",
    }


@router.post("/api/app/telegram/pair/confirm")
async def confirm_telegram_pairing(
    body: PairConfirmBody,
    request: Request,
    tenant: Annotated[AdminSessionPayload, Depends(require_tenant)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Complete two-sided Telegram pairing confirmation in the authenticated web session."""
    redis_client = getattr(request.app.state, "redis", None)
    try:
        link = await confirm_pairing_code(
            db,
            redis_client,
            code_id=body.code_id,
            tenant_id=tenant.tenant_id,
            session_id=tenant.sid or tenant.sub,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    await db.commit()
    return {
        "ok": True,
        "chatId": link.chatId,
        "username": link.username,
        "status": link.status,
    }


@router.delete("/api/app/telegram/link")
async def disconnect_telegram(
    request: Request,
    tenant: Annotated[AdminSessionPayload, Depends(require_tenant)],
    db: Annotated[AsyncSession, Depends(get_db_session)],
) -> dict[str, Any]:
    """Deactivate the tenant's TelegramLink and flush Redis cache."""
    redis_client = getattr(request.app.state, "redis", None)
    unlinked = await unlink_telegram(db, redis_client, tenant_id=tenant.tenant_id)
    await db.commit()
    return {"ok": unlinked}
