"""Shared read-only verification and outcome classification for approvals and graphs."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope
from app.db.models.jarvis import JarvisProposal
from app.db.models.life_os import JarvisTask

TERMINAL_OUTCOMES = frozenset({"rejected", "cancelled", "expired", "failed"})
PENDING_OUTCOMES = frozenset({"queued", "executing", "pending", "draft"})
TASK_COMPARE_FIELDS = (
    "title",
    "description",
    "status",
    "priority",
    "projectTag",
    "dueDate",
    "startAt",
    "recurrenceRule",
    "estimatedMinutes",
    "workspaceProjectId",
    "goalId",
)


def review_outcome(
    status: str | None,
    receipt_matches: bool | None,
    observed_matches: bool | None,
) -> str:
    """Classify an approval review truthfully from durable status and read-back evidence."""
    normalized = str(status or "").strip().lower()
    if normalized in TERMINAL_OUTCOMES:
        return normalized
    if normalized in PENDING_OUTCOMES:
        return normalized
    if normalized != "approved" or receipt_matches is not True:
        return "reconcile"
    if observed_matches is None:
        return "readback_pending"
    return "verified" if observed_matches is True else "mismatch"


def _normalize_compare_value(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        dt = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
        return dt.isoformat().replace("+00:00", "Z")
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return ""
        try:
            dt = datetime.fromisoformat(stripped.replace("Z", "+00:00"))
            dt = dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)
            return dt.isoformat().replace("+00:00", "Z")
        except ValueError:
            return stripped
    return str(value)


def compare_expected_to_task(
    expected: dict[str, Any],
    task: JarvisTask,
) -> list[dict[str, Any]]:
    """Return field-level differences between reviewed preview fields and persisted task."""
    diffs: list[dict[str, Any]] = []
    for field in TASK_COMPARE_FIELDS:
        if field not in expected:
            continue
        expected_val = expected.get(field)
        saved_val = getattr(task, field, None)
        if _normalize_compare_value(expected_val) != _normalize_compare_value(saved_val):
            diffs.append(
                {
                    "field": field,
                    "preview": expected_val,
                    "saved": (
                        saved_val.isoformat() if isinstance(saved_val, datetime) else saved_val
                    ),
                }
            )
    return diffs


def verify_receipt_matches(
    proposal: JarvisProposal,
    *,
    scope: AccountScope,
    expected_revision: int | None = None,
) -> tuple[bool, str | None]:
    """Verify the execution receipt belongs to the scoped proposal and contains a saved ID."""
    if proposal.tenantId != scope.tenant_id or proposal.ownerId != scope.owner_id:
        return False, None
    if expected_revision is not None and int(proposal.revision or 1) != int(expected_revision):
        return False, None
    receipt = proposal.executionReceipt
    if not isinstance(receipt, dict):
        return False, None
    if receipt.get("status") != "approved":
        return False, None
    result = receipt.get("result")
    if not isinstance(result, dict) or result.get("ok") is False:
        return False, None
    saved_id = str(result.get("id") or "").strip() or None
    return (saved_id is not None), saved_id


async def read_back_task_for_verification(
    db: AsyncSession,
    *,
    task_id: str,
    scope: AccountScope,
    expected_after: dict[str, Any],
) -> tuple[bool | None, list[dict[str, Any]]]:
    """Read the persisted task by ID inside the owner scope and compare reviewed fields.

    Returns:
        `(True, [])` when the persisted record matches all reviewed fields.
        `(False, diffs)` when the record exists but differs from reviewed values.
        `(None, [])` when read-back cannot find the record or fails.
    """
    try:
        if hasattr(db, "begin_nested"):
            async with db.begin_nested():
                row = (
                    await db.execute(
                        select(JarvisTask).where(
                            JarvisTask.id == task_id,
                            JarvisTask.tenantId == scope.tenant_id,
                            JarvisTask.ownerId == scope.owner_id,
                        )
                    )
                ).scalar_one_or_none()
        else:
            row = (
                await db.execute(
                    select(JarvisTask).where(
                        JarvisTask.id == task_id,
                        JarvisTask.tenantId == scope.tenant_id,
                        JarvisTask.ownerId == scope.owner_id,
                    )
                )
            ).scalar_one_or_none()
    except Exception:
        return None, []
    if row is None:
        return None, []
    if not any(field in expected_after for field in TASK_COMPARE_FIELDS):
        return None, []
    diffs = compare_expected_to_task(expected_after, row)
    return (len(diffs) == 0), diffs
