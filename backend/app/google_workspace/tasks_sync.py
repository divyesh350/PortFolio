"""
File: tasks_sync.py
Description: Bidirectional Google Tasks REST v1 <-> PostgreSQL `JarvisTask` sync engine
             with Last-Write-Wins (LWW) conflict resolution and deletion tombstones.

Responsibilities:
    - Push single `JarvisTask` mutations (`create`, `edit`, `complete`, `reopen`) to
      Google Tasks (`https://tasks.googleapis.com/tasks/v1`).
    - Propagate local deletions cleanly to Google Tasks and store Redis tombstones to
      prevent resurrecting deleted tasks during incremental pulls.
    - Pull incremental updates (`updatedMin`, `showCompleted=true`, `showHidden=true`)
      every 5 minutes or on-demand, resolving conflicts by UTC timestamps (`updatedAt`
      vs. Google's `updated`) and invalidating `jarvis:state:v1`.
    - Dispatch non-blocking ARQ background jobs from API routes and chat actions.

Dependencies:
    - arq
    - httpx
    - redis.asyncio
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import contextlib
import logging
from datetime import UTC, datetime
from typing import Any

import httpx
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import enqueue_arq_job, redis_get_str, redis_set_str
from app.db.models.life_os import JarvisTask
from app.google_workspace.auth import (
    GoogleAuthError,
    google_authorized_fetch,
    resolve_google_oauth_credentials,
)
from app.services.state_snapshot import invalidate_state_snapshot

logger = logging.getLogger(__name__)

GOOGLE_TASKS_API_BASE = "https://tasks.googleapis.com/tasks/v1"
DEFAULT_GOOGLE_TASKLIST_ID = "@default"
TASKS_LAST_SYNC_KEY = "jarvis:google:tasks:last_sync_v1"
TASKS_TOMBSTONES_KEY = "jarvis:google:tasks:tombstones:v1"
TOMBSTONE_TTL_SECONDS = 7 * 86400


def _ensure_utc(dt: datetime | None) -> datetime:
    if dt is None:
        return datetime.fromtimestamp(0, tz=UTC)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _parse_google_dt(raw: str | None) -> datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    try:
        return _ensure_utc(datetime.fromisoformat(cleaned))
    except ValueError:
        return None


def _to_google_status(local_status: str) -> str:
    return "completed" if local_status == "completed" else "needsAction"


def _task_to_google_payload(task: JarvisTask) -> dict[str, Any]:
    g_status = _to_google_status(task.status)
    payload: dict[str, Any] = {
        "title": task.title[:1024],
        "status": g_status,
    }
    if task.description is not None:
        payload["notes"] = task.description[:8192]
    if task.dueDate is not None:
        payload["due"] = _ensure_utc(task.dueDate).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    if g_status == "completed":
        payload["completed"] = _ensure_utc(task.updatedAt).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    else:
        payload["completed"] = None
    return payload


async def _record_tombstone(redis_client: Redis | None, google_task_id: str) -> None:
    if redis_client is None or not google_task_id:
        return
    with contextlib.suppress(RedisError, OSError):
        await redis_client.sadd(TASKS_TOMBSTONES_KEY, google_task_id)
        await redis_client.expire(TASKS_TOMBSTONES_KEY, TOMBSTONE_TTL_SECONDS)


async def _is_tombstoned(redis_client: Redis | None, google_task_id: str) -> bool:
    if redis_client is None or not google_task_id:
        return False
    try:
        return bool(await redis_client.sismember(TASKS_TOMBSTONES_KEY, google_task_id))
    except (RedisError, OSError):
        return False


async def push_task_to_google(
    db: AsyncSession,
    redis_client: Redis | None,
    task_id: str,
    *,
    http_client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Push one local `JarvisTask` mutation (`POST` or `PATCH`) to Google Tasks."""
    task = (
        await db.execute(select(JarvisTask).where(JarvisTask.id == task_id))
    ).scalar_one_or_none()
    if task is None:
        return {"ok": False, "skipped": True, "reason": "task_not_found"}

    creds = await resolve_google_oauth_credentials(db)
    if creds is None or not creds.refresh_token:
        task.syncStatus = "pending_push"
        await db.commit()
        return {"ok": False, "skipped": True, "reason": "google_not_connected"}

    list_id = task.googleTaskListId or DEFAULT_GOOGLE_TASKLIST_ID
    payload = _task_to_google_payload(task)

    try:
        if task.googleTaskId:
            url = f"{GOOGLE_TASKS_API_BASE}/lists/{list_id}/tasks/{task.googleTaskId}"
            res = await google_authorized_fetch(
                db, redis_client, "PATCH", url, json_body=payload, http_client=http_client
            )
            if res.status_code == 404:
                # Recreate remotely if remote copy disappeared outside tombstone
                task.googleTaskId = None
                url = f"{GOOGLE_TASKS_API_BASE}/lists/{list_id}/tasks"
                res = await google_authorized_fetch(
                    db, redis_client, "POST", url, json_body=payload, http_client=http_client
                )
        else:
            url = f"{GOOGLE_TASKS_API_BASE}/lists/{list_id}/tasks"
            res = await google_authorized_fetch(
                db, redis_client, "POST", url, json_body=payload, http_client=http_client
            )

        if res.status_code >= 400:
            task.syncStatus = "error"
            await db.commit()
            return {"ok": False, "status": res.status_code, "error": res.text[:200]}

        data = res.json() if res.content else {}
        remote_id = str(data.get("id") or task.googleTaskId or "").strip()
        if remote_id:
            task.googleTaskId = remote_id
        task.googleTaskListId = list_id
        task.googleEtag = data.get("etag")
        task.googleUpdatedAt = _parse_google_dt(data.get("updated")) or datetime.now(UTC)
        task.syncStatus = "synced"
        await db.commit()
        return {"ok": True, "googleTaskId": task.googleTaskId, "syncStatus": task.syncStatus}
    except (GoogleAuthError, httpx.HTTPError, OSError, ValueError) as exc:
        logger.warning("Failed pushing task %s to Google Tasks: %s", task_id, exc)
        task.syncStatus = "error"
        await db.commit()
        return {"ok": False, "error": str(exc)}


async def delete_google_task_remote(
    db: AsyncSession,
    redis_client: Redis | None,
    google_task_id: str,
    *,
    task_list_id: str = DEFAULT_GOOGLE_TASKLIST_ID,
    http_client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Delete a Google Task remotely and store a deletion tombstone in Redis."""
    if not google_task_id:
        return {"ok": True, "skipped": True}
    await _record_tombstone(redis_client, google_task_id)

    creds = await resolve_google_oauth_credentials(db)
    if creds is None or not creds.refresh_token:
        return {"ok": False, "skipped": True, "reason": "google_not_connected"}

    url = f"{GOOGLE_TASKS_API_BASE}/lists/{task_list_id or DEFAULT_GOOGLE_TASKLIST_ID}/tasks/{google_task_id}"
    try:
        res = await google_authorized_fetch(
            db, redis_client, "DELETE", url, http_client=http_client
        )
        if res.status_code in (200, 204, 404, 410):
            return {"ok": True, "status": res.status_code}
        return {"ok": False, "status": res.status_code}
    except (GoogleAuthError, httpx.HTTPError, OSError) as exc:
        logger.warning("Remote Google Task delete failed for %s: %s", google_task_id, exc)
        return {"ok": False, "error": str(exc)}


async def enqueue_google_task_push(task_id: str) -> None:
    """Best-effort dispatch of `task_push_google_task` onto the ARQ Redis queue."""
    await enqueue_arq_job("task_push_google_task", task_id)


async def enqueue_google_task_delete(
    google_task_id: str,
    task_list_id: str = DEFAULT_GOOGLE_TASKLIST_ID,
) -> None:
    """Best-effort dispatch of `task_delete_google_task` onto the ARQ Redis queue."""
    if not google_task_id:
        return
    await enqueue_arq_job("task_delete_google_task", google_task_id, task_list_id)


async def sync_google_tasks_two_way(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    full_resync: bool = False,
    http_client: httpx.AsyncClient | None = None,
) -> dict[str, Any]:
    """Perform conflict-safe two-way sync between local `JarvisTask` and Google Tasks."""
    creds = await resolve_google_oauth_credentials(db)
    if creds is None or not creds.refresh_token:
        return {
            "ok": False,
            "connected": False,
            "skipped": True,
            "pushed": 0,
            "pulled": 0,
            "created": 0,
            "updated": 0,
            "deleted": 0,
            "conflictsResolved": 0,
        }

    pushed = 0
    pulled = 0
    created = 0
    updated = 0
    deleted = 0
    conflicts_resolved = 0

    # 1. Push local tasks that have never been synced to Google yet
    unlinked = (
        (await db.execute(select(JarvisTask).where(JarvisTask.googleTaskId.is_(None))))
        .scalars()
        .all()
    )
    for local_task in unlinked:
        res = await push_task_to_google(db, redis_client, local_task.id, http_client=http_client)
        if res.get("ok"):
            pushed += 1

    # 2. Pull remote changes incrementally using updatedMin watermark
    last_sync_iso = None if full_resync else await redis_get_str(redis_client, TASKS_LAST_SYNC_KEY)

    remote_items: list[dict[str, Any]] = []
    page_token: str | None = None
    while True:
        params: dict[str, Any] = {
            "showCompleted": "true",
            "showHidden": "true",
            "maxResults": 100,
        }
        if last_sync_iso:
            params["updatedMin"] = last_sync_iso
        if page_token:
            params["pageToken"] = page_token

        url = f"{GOOGLE_TASKS_API_BASE}/lists/{DEFAULT_GOOGLE_TASKLIST_ID}/tasks"
        res = await google_authorized_fetch(
            db, redis_client, "GET", url, params=params, http_client=http_client
        )
        if res.status_code >= 400:
            return {
                "ok": False,
                "connected": True,
                "error": f"Google Tasks pull failed (HTTP {res.status_code}).",
                "pushed": pushed,
                "pulled": pulled,
                "created": created,
                "updated": updated,
                "deleted": deleted,
                "conflictsResolved": conflicts_resolved,
            }
        body = res.json() if res.content else {}
        items = body.get("items") or []
        remote_items.extend(items)
        page_token = body.get("nextPageToken")
        if not page_token:
            break

    pulled = len(remote_items)
    mutated = pushed > 0

    for item in remote_items:
        remote_id = str(item.get("id") or "").strip()
        if not remote_id:
            continue
        if await _is_tombstoned(redis_client, remote_id):
            continue

        remote_updated = _parse_google_dt(item.get("updated"))
        remote_deleted = bool(item.get("deleted"))
        local = (
            await db.execute(select(JarvisTask).where(JarvisTask.googleTaskId == remote_id))
        ).scalar_one_or_none()

        if remote_deleted:
            if local is not None:
                local_updated = _ensure_utc(local.updatedAt)
                if (
                    local.syncStatus == "pending_push"
                    and remote_updated
                    and local_updated > remote_updated
                ):
                    # Local edit wins over stale remote deletion
                    local.googleTaskId = None
                    res = await push_task_to_google(
                        db, redis_client, local.id, http_client=http_client
                    )
                    if res.get("ok"):
                        pushed += 1
                    conflicts_resolved += 1
                else:
                    await db.delete(local)
                    deleted += 1
                    mutated = True
            continue

        remote_title = str(item.get("title") or "Untitled Task").strip() or "Untitled Task"
        remote_notes = item.get("notes")
        remote_due = _parse_google_dt(item.get("due"))
        remote_is_done = str(item.get("status") or "needsAction") == "completed"
        remote_etag = item.get("etag")

        if local is None:
            new_task = JarvisTask(
                title=remote_title,
                description=str(remote_notes) if remote_notes is not None else None,
                status="completed" if remote_is_done else "todo",
                priority="medium",
                projectTag="google",
                dueDate=remote_due,
                googleTaskId=remote_id,
                googleTaskListId=DEFAULT_GOOGLE_TASKLIST_ID,
                googleEtag=str(remote_etag) if remote_etag is not None else None,
                googleUpdatedAt=remote_updated,
                syncStatus="synced",
            )
            db.add(new_task)
            created += 1
            mutated = True
            continue

        # Conflict check via UTC timestamp (Last-Write-Wins)
        local_updated = _ensure_utc(local.updatedAt)
        if local.syncStatus == "pending_push" and remote_updated and local_updated > remote_updated:
            # Local mutation is newer than remote -> push local
            res = await push_task_to_google(db, redis_client, local.id, http_client=http_client)
            if res.get("ok"):
                pushed += 1
            conflicts_resolved += 1
            mutated = True
            continue

        if local.syncStatus == "pending_push":
            conflicts_resolved += 1

        changed = False
        if local.title != remote_title:
            local.title = remote_title
            changed = True
        if remote_notes is not None and local.description != str(remote_notes):
            local.description = str(remote_notes)
            changed = True
        if local.dueDate != remote_due:
            local.dueDate = remote_due
            changed = True

        target_status = (
            "completed"
            if remote_is_done
            else ("todo" if local.status == "completed" else local.status)
        )
        if local.status != target_status:
            local.status = target_status
            changed = True

        local.googleEtag = str(remote_etag) if remote_etag is not None else local.googleEtag
        local.googleUpdatedAt = remote_updated
        local.syncStatus = "synced"
        if changed:
            updated += 1
            mutated = True

    await db.commit()

    # 3. Push any remaining pending_push tasks not overwritten during pull
    remaining_dirty = (
        (await db.execute(select(JarvisTask).where(JarvisTask.syncStatus == "pending_push")))
        .scalars()
        .all()
    )
    for dirty in remaining_dirty:
        res = await push_task_to_google(db, redis_client, dirty.id, http_client=http_client)
        if res.get("ok"):
            pushed += 1
            mutated = True

    sync_stamp = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    await redis_set_str(redis_client, TASKS_LAST_SYNC_KEY, sync_stamp)

    if mutated:
        await invalidate_state_snapshot(redis_client)

    return {
        "ok": True,
        "connected": True,
        "pushed": pushed,
        "pulled": pulled,
        "created": created,
        "updated": updated,
        "deleted": deleted,
        "conflictsResolved": conflicts_resolved,
        "lastSyncAt": sync_stamp,
    }


async def get_google_tasks_sync_status(
    db: AsyncSession,
    redis_client: Redis | None,
) -> dict[str, Any]:
    """Return current Google Tasks sync watermark and local sync-status breakdown."""
    creds = await resolve_google_oauth_credentials(db)
    last_sync_at = await redis_get_str(redis_client, TASKS_LAST_SYNC_KEY)

    rows = (
        await db.execute(
            select(JarvisTask.syncStatus, func.count(JarvisTask.id)).group_by(JarvisTask.syncStatus)
        )
    ).all()
    counts = {str(status): int(cnt) for status, cnt in rows}
    return {
        "connected": bool(creds and creds.refresh_token),
        "lastSyncAt": last_sync_at,
        "counts": {
            "synced": counts.get("synced", 0),
            "pendingPush": counts.get("pending_push", 0),
            "error": counts.get("error", 0),
        },
    }
