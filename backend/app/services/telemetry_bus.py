"""
File: telemetry_bus.py
Description: Real-time execution telemetry bus for JARVIS Neural Core.
             Persists runs/events in Postgres and broadcasts over Redis Pub/Sub + SSE.

Responsibilities:
    - Start/finish `JarvisExecutionRun` records with redacted payloads.
    - Emit `JarvisToolCallEvent` records and publish JSON frames to `jarvis:live:events`.
    - Maintain a bounded recent-events cache in Redis (`jarvis:live:recent`) for fast SSE hydration.

Dependencies:
    - redis.asyncio
    - sqlalchemy

Used by:
    - backend/app/services/orchestrator.py
    - backend/app/api/jarvis.py
    - backend/app/api/obsidian.py
    - backend/app/api/life_os.py
    - backend/app/main.py

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redaction import redact_secrets
from app.core.utils import AccountScope
from app.db.models.base import new_id
from app.db.models.jarvis import JarvisExecutionRun, JarvisToolCallEvent

logger = logging.getLogger(__name__)

LIVE_EVENTS_CHANNEL = "jarvis:live:events"
LIVE_RECENT_KEY = "jarvis:live:recent"
CANCEL_ALL_KEY = "jarvis:run:cancel:all"
MAX_RECENT_EVENTS = 100
APPROVAL_VALIDATE_KEY = "jarvis:approval:validate"
APPROVAL_EXECUTE_KEY = "jarvis:approval:execute"
APPROVAL_EXPIRY_KEY = "jarvis:approval:expiry"


def cancel_run_key(run_id: str) -> str:
    """Return the Redis key flagging an individual execution run as cancelled."""
    return f"jarvis:run:cancel:{run_id}"


def approval_validate_key() -> str:
    """Return the Redis key for approval validation state."""
    return APPROVAL_VALIDATE_KEY


def approval_execute_key() -> str:
    """Return the Redis key for approval execution state."""
    return APPROVAL_EXECUTE_KEY


def approval_expiry_key(run_id: str) -> str:
    """Return the Redis key for approval expiry tracking."""
    return f"jarvis:approval:expiry:{run_id}"


_SENSITIVE_KEYS = frozenset(
    {
        "cookie",
        "cookies",
        "authorization",
        "password",
        "token",
        "secret",
        "client_secret",
        "client_id",
        "apikey",
        "api_key",
        "x_api_key",
        "access_token",
        "refresh_token",
        "set-cookie",
    }
)


def redact_payload(value: Any) -> Any:
    """Recursively redact secrets, tokens, URIs, cookies, and live browser URLs."""
    if isinstance(value, str):
        return redact_secrets(value)[:4000]
    if isinstance(value, dict):
        cleaned: dict[str, Any] = {}
        for key, item in value.items():
            lowered = str(key).lower().replace("-", "_")
            if (
                lowered in _SENSITIVE_KEYS
                or lowered.endswith(("_token", "_secret"))
                or "cookie" in lowered
            ):
                cleaned[str(key)] = "[REDACTED_SECRET]"
            else:
                cleaned[str(key)] = redact_payload(item)
        return cleaned
    if isinstance(value, list):
        return [redact_payload(v) for v in value[:50]]
    return value


def serialize_run(run: JarvisExecutionRun) -> dict[str, Any]:
    """Serialize a `JarvisExecutionRun` row for REST and SSE snapshots."""
    return {
        "id": run.id,
        "sessionId": getattr(run, "sessionId", None),
        "triggerType": run.triggerType,
        "triggerRefId": run.triggerRefId,
        "title": run.title,
        "status": run.status,
        "activeRegion": run.activeRegion,
        "summary": run.summary,
        "latencyMs": run.latencyMs,
        "startedAt": run.startedAt.isoformat() if run.startedAt else None,
        "endedAt": run.endedAt.isoformat() if run.endedAt else None,
    }


def serialize_event(event: JarvisToolCallEvent) -> dict[str, Any]:
    """Serialize a `JarvisToolCallEvent` row for REST and SSE frames."""
    payload = event.payloadJson if isinstance(event.payloadJson, dict) else {}
    return {
        "id": event.id,
        "runId": event.runId,
        "sequence": event.sequence,
        "eventType": event.eventType,
        "regionId": event.regionId,
        "toolId": event.toolId,
        "toolName": event.toolName,
        "orbitId": event.orbitId,
        "status": event.status,
        "summary": event.summary,
        "payload": event.payloadJson,
        "latencyMs": event.latencyMs,
        "createdAt": event.createdAt.isoformat() if event.createdAt else None,
        "traceId": payload.get("traceId") or event.runId,
        "spanId": payload.get("spanId") or event.id,
        "phase": payload.get("phase"),
        "provider": payload.get("provider"),
        "model": payload.get("model"),
        "tokens": payload.get("tokens"),
        "retryReason": payload.get("retryReason"),
        "receiptId": payload.get("receiptId"),
    }


async def _publish_live_frame(
    redis_client: Redis | None,
    frame: dict[str, Any],
    *,
    cache_in_recent: bool = True,
) -> None:
    if redis_client is None:
        return
    raw = json.dumps(frame, default=str)
    with contextlib.suppress(RedisError, OSError):
        await redis_client.publish(LIVE_EVENTS_CHANNEL, raw)
        if cache_in_recent:
            await redis_client.lpush(LIVE_RECENT_KEY, raw)
            await redis_client.ltrim(LIVE_RECENT_KEY, 0, MAX_RECENT_EVENTS - 1)
            await redis_client.expire(LIVE_RECENT_KEY, 86400)


class TelemetryRunHandle:
    """Mutable handle tracking sequence & timing for a single active execution run."""

    def __init__(
        self,
        db: AsyncSession,
        redis_client: Redis | None,
        run: JarvisExecutionRun,
        *,
        auto_commit: bool = True,
    ) -> None:
        self.db = db
        self.redis_client = redis_client
        self.run = run
        self.auto_commit = auto_commit
        self._sequence = 0
        self._started_mono = time.monotonic()
        self.started_epoch = time.time()
        self._emit_lock = asyncio.Lock()
        self._receipt_lock = asyncio.Lock()
        self.receipts: list[Any] = []

    async def record_receipt(self, receipt: Any) -> None:
        """Attach a typed tool receipt and emit a redacted telemetry event."""
        async with self._receipt_lock:
            self.receipts.append(receipt)
        status = "ok" if getattr(receipt, "status", "") in {"succeeded", "empty"} else "error"
        await self.emit(
            "tool_receipt",
            "tools",
            f"{getattr(receipt, 'tool', 'tool')} {getattr(receipt, 'status', 'unknown')}",
            tool_name=str(getattr(receipt, "tool", "") or "") or None,
            status=status,
            payload={
                "receiptId": getattr(receipt, "operation_id", None),
                "phase": "dispatch",
                "status": getattr(receipt, "status", None),
                "errorClass": getattr(receipt, "error_class", None),
            },
            receipt_id=str(getattr(receipt, "operation_id", "") or "") or None,
            phase="dispatch",
        )

    async def cancellation_requested(self) -> bool:
        """Read committed cancellation state even after Redis eviction or restart."""
        await self.db.refresh(self.run, ["status"])
        return self.run.status == "cancelled"

    async def lock_terminal_transition(self) -> None:
        """Serialize completion and cancellation on this execution's row."""
        await self.db.execute(
            select(JarvisExecutionRun)
            .where(JarvisExecutionRun.id == self.run.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )

    def _scope_meta(self) -> dict[str, str]:
        return {
            "tenantId": getattr(self.run, "tenantId", "default") or "default",
            "ownerId": getattr(self.run, "ownerId", "default") or "default",
        }

    async def emit_token(
        self,
        delta: str,
        *,
        region_id: str,
        model: str,
        session_id: str | None = None,
        index: int = 0,
        is_final: bool = False,
        streamed: bool = True,
    ) -> None:
        """Broadcast an ephemeral streamed assistant token delta over Redis Pub/Sub without DB writes."""
        if not delta and not is_final:
            return
        frame = {
            "kind": "token",
            "runId": self.run.id,
            "sessionId": session_id or getattr(self.run, "sessionId", None),
            "delta": redact_secrets(delta) if isinstance(delta, str) else delta,
            "index": index,
            "isFinal": is_final,
            "streamed": streamed,
            "model": model,
            "regionId": region_id,
            "run": serialize_run(self.run),
            **self._scope_meta(),
        }
        await _publish_live_frame(self.redis_client, frame, cache_in_recent=False)

    async def emit(
        self,
        event_type: str,
        region_id: str,
        summary: str,
        *,
        tool_id: str | None = None,
        tool_name: str | None = None,
        orbit_id: str | None = None,
        status: str = "ok",
        payload: dict[str, Any] | None = None,
        latency_ms: int | None = None,
        receipt_id: str | None = None,
        phase: str | None = None,
        provider: str | None = None,
        model: str | None = None,
        retry_reason: str | None = None,
        tokens: int | None = None,
        span_id: str | None = None,
    ) -> JarvisToolCallEvent:
        """Persist and broadcast an individual step/tool event for this run."""
        async with self._emit_lock:
            self._sequence += 1
            clean_summary = redact_secrets(summary)[:500]
            merged = dict(payload or {})
            merged.update(
                {
                    "traceId": self.run.id,
                    "spanId": span_id or new_id(),
                    "phase": phase or merged.get("phase") or event_type,
                    "provider": provider if provider is not None else merged.get("provider"),
                    "model": model if model is not None else merged.get("model"),
                    "retryReason": retry_reason
                    if retry_reason is not None
                    else merged.get("retryReason"),
                    "receiptId": receipt_id or merged.get("receiptId"),
                    "tokens": tokens if tokens is not None else merged.get("tokens"),
                }
            )
            clean_payload = redact_payload(merged)
            event = JarvisToolCallEvent(
                runId=self.run.id,
                sequence=self._sequence,
                eventType=event_type,
                regionId=region_id,
                toolId=tool_id,
                toolName=tool_name,
                orbitId=orbit_id,
                status=status,
                summary=clean_summary,
                payloadJson=clean_payload,
                latencyMs=latency_ms,
            )
            self.run.activeRegion = region_id
            self.db.add(event)
            if self.auto_commit:
                await self.db.commit()
                await self.db.refresh(event)
                await self.db.refresh(self.run)
            else:
                await self.db.flush()

            if self.auto_commit:
                frame = {
                    "kind": "event",
                    "event": serialize_event(event),
                    "run": serialize_run(self.run),
                    **self._scope_meta(),
                }
                await _publish_live_frame(self.redis_client, frame, cache_in_recent=True)
            return event

    async def finish(
        self,
        status: str = "completed",
        summary: str | None = None,
    ) -> JarvisExecutionRun:
        """Mark the run completed/failed and emit a run-status frame."""
        async with self._emit_lock:
            await self.lock_terminal_transition()
            if self.run.status == "running":
                self.run.status = status
                self.run.latencyMs = int((time.monotonic() - self._started_mono) * 1000)
                self.run.endedAt = datetime.now(UTC)
                if summary is not None:
                    self.run.summary = redact_secrets(summary)[:1000]
            if self.auto_commit:
                await self.db.commit()
            else:
                await self.db.flush()
        if self.auto_commit:
            await self.db.refresh(self.run)
            frame = {
                "kind": "run_status",
                "run": serialize_run(self.run),
                **self._scope_meta(),
            }
            await _publish_live_frame(self.redis_client, frame, cache_in_recent=False)
        return self.run


async def start_run(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    trigger_type: str,
    title: str,
    trigger_ref_id: str | None = None,
    active_region: str = "router",
    session_id: str | None = None,
    scope: AccountScope | None = None,
    commit: bool = True,
) -> TelemetryRunHandle:
    """Create a scoped `JarvisExecutionRun` row and notify SSE listeners."""
    active_scope = scope or AccountScope()
    run = JarvisExecutionRun(
        ownerId=active_scope.owner_id,
        tenantId=active_scope.tenant_id,
        sessionId=session_id,
        triggerType=trigger_type,
        triggerRefId=trigger_ref_id,
        title=redact_secrets(title)[:240],
        status="running",
        activeRegion=active_region,
    )
    db.add(run)
    if commit:
        await db.commit()
        await db.refresh(run)
        await _publish_live_frame(
            redis_client,
            {
                "kind": "run_status",
                "run": serialize_run(run),
                "tenantId": active_scope.tenant_id,
                "ownerId": active_scope.owner_id,
            },
            cache_in_recent=False,
        )
    else:
        await db.flush()

    return TelemetryRunHandle(db, redis_client, run, auto_commit=commit)


async def attach_run(
    db: AsyncSession,
    redis_client: Redis | None,
    run_id: str,
    *,
    scope: AccountScope | None = None,
) -> TelemetryRunHandle | None:
    """Reattach to an existing scoped execution run and resume its event sequence."""
    run = await db.get(JarvisExecutionRun, run_id)
    if run is None:
        return None
    if scope is not None and (run.tenantId != scope.tenant_id or run.ownerId != scope.owner_id):
        return None
    handle = TelemetryRunHandle(db, redis_client, run)
    max_seq = await db.scalar(
        select(func.max(JarvisToolCallEvent.sequence)).where(JarvisToolCallEvent.runId == run_id)
    )
    handle._sequence = int(max_seq or 0)
    return handle


async def load_recent_snapshot(
    db: AsyncSession,
    *,
    limit_events: int = 40,
    scope: AccountScope | None = None,
) -> dict[str, Any]:
    """Load scoped active runs and recent tool call events directly from PostgreSQL."""
    active_stmt = select(JarvisExecutionRun).where(JarvisExecutionRun.status == "running")
    ev_stmt = select(JarvisToolCallEvent)
    if scope is not None:
        active_stmt = active_stmt.where(
            JarvisExecutionRun.tenantId == scope.tenant_id,
            JarvisExecutionRun.ownerId == scope.owner_id,
        )
        ev_stmt = ev_stmt.join(
            JarvisExecutionRun, JarvisToolCallEvent.runId == JarvisExecutionRun.id
        ).where(
            JarvisExecutionRun.tenantId == scope.tenant_id,
            JarvisExecutionRun.ownerId == scope.owner_id,
        )
    active_runs = (
        (await db.execute(active_stmt.order_by(desc(JarvisExecutionRun.startedAt)).limit(10)))
        .scalars()
        .all()
    )
    recent_events = (
        (
            await db.execute(
                ev_stmt.order_by(desc(JarvisToolCallEvent.createdAt)).limit(limit_events)
            )
        )
        .scalars()
        .all()
    )
    return {
        "activeRuns": [serialize_run(r) for r in active_runs],
        "recentEvents": [serialize_event(e) for e in reversed(recent_events)],
    }


async def is_run_cancelled(
    redis_client: Redis | None,
    run_id: str,
    started_epoch: float = 0.0,
) -> bool:
    """Return True if this specific run or all prior runs were cancelled via Redis."""
    if redis_client is None:
        return False
    with contextlib.suppress(RedisError, OSError, ValueError):
        if await redis_client.get(cancel_run_key(run_id)):
            return True
        cancel_all_raw = await redis_client.get(CANCEL_ALL_KEY)
        if cancel_all_raw is not None:
            cancel_ts = float(
                cancel_all_raw.decode()
                if isinstance(cancel_all_raw, (bytes, bytearray))
                else cancel_all_raw
            )
            if started_epoch <= 0.0 or cancel_ts >= started_epoch:
                return True
    return False


async def request_run_cancel(
    db: AsyncSession,
    redis_client: Redis | None,
    run_id: str | None = None,
    *,
    scope: AccountScope | None = None,
) -> list[dict[str, Any]]:
    """Cancel a specific scoped running `JarvisExecutionRun` or all active runs for this owner."""
    now = datetime.now(UTC)
    now_ts = str(time.time())

    stmt = select(JarvisExecutionRun).where(JarvisExecutionRun.status == "running")
    if scope is not None:
        stmt = stmt.where(
            JarvisExecutionRun.tenantId == scope.tenant_id,
            JarvisExecutionRun.ownerId == scope.owner_id,
        )
    if run_id:
        stmt = stmt.where(JarvisExecutionRun.id == run_id)
    stmt = (
        stmt.order_by(JarvisExecutionRun.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    runs = list((await db.execute(stmt)).scalars().all())

    cancelled: list[dict[str, Any]] = []
    for run in runs:
        run.status = "cancelled"
        run.endedAt = now
        if not run.summary:
            run.summary = "Cancelled by user"
        cancelled.append(serialize_run(run))

    await db.commit()
    if runs:
        if redis_client is not None:
            with contextlib.suppress(RedisError, OSError):
                for run in cancelled:
                    await redis_client.set(cancel_run_key(run["id"]), now_ts, ex=300)
        for run in runs:
            await db.refresh(run)
            await _publish_live_frame(
                redis_client,
                {
                    "kind": "run_status",
                    "run": serialize_run(run),
                    "tenantId": getattr(run, "tenantId", "default") or "default",
                    "ownerId": getattr(run, "ownerId", "default") or "default",
                },
                cache_in_recent=False,
            )

    return cancelled
