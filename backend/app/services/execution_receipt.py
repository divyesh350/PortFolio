"""Typed tool-execution receipts shared by orchestrator and swarm dispatch."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

from app.core.utils import AccountScope

RECEIPT_TTL = timedelta(minutes=15)
SUCCESS_STATUSES = frozenset({"succeeded", "empty"})
_EMPTY_LIST_FIELDS = {
    "gmail_check_attention": "items",
    "workspace_read": "events",
    "obsidian_search_vault": "hits",
}


@dataclass(frozen=True, slots=True)
class ToolReceipt:
    """Proof that a tool ran, with scope, freshness, and validated output."""

    scope: str
    run_id: str
    operation_id: str
    tool: str
    status: str
    observed_at: datetime
    expires_at: datetime
    source_ref: str | None
    output: Any
    validated: bool
    error_class: str | None

    def to_dict(self) -> dict[str, Any]:
        payload = asdict(self)
        payload["observed_at"] = self.observed_at.isoformat()
        payload["expires_at"] = self.expires_at.isoformat()
        payload["runId"] = self.run_id
        payload["operationId"] = self.operation_id
        payload["sourceRef"] = self.source_ref
        payload["errorClass"] = self.error_class
        payload["observedAt"] = payload["observed_at"]
        payload["expiresAt"] = payload["expires_at"]
        return payload

    @classmethod
    def from_dict(cls, raw: dict[str, Any]) -> ToolReceipt | None:
        try:
            observed = raw.get("observed_at") or raw.get("observedAt")
            expires = raw.get("expires_at") or raw.get("expiresAt")
            if isinstance(observed, str):
                observed_at = datetime.fromisoformat(observed.replace("Z", "+00:00"))
            elif isinstance(observed, datetime):
                observed_at = observed
            else:
                return None
            if isinstance(expires, str):
                expires_at = datetime.fromisoformat(expires.replace("Z", "+00:00"))
            elif isinstance(expires, datetime):
                expires_at = expires
            else:
                return None
            if observed_at.tzinfo is None:
                observed_at = observed_at.replace(tzinfo=UTC)
            if expires_at.tzinfo is None:
                expires_at = expires_at.replace(tzinfo=UTC)
            return cls(
                scope=str(raw.get("scope") or ""),
                run_id=str(raw.get("run_id") or raw.get("runId") or ""),
                operation_id=str(raw.get("operation_id") or raw.get("operationId") or ""),
                tool=str(raw.get("tool") or ""),
                status=str(raw.get("status") or ""),
                observed_at=observed_at,
                expires_at=expires_at,
                source_ref=(
                    str(raw["source_ref"])
                    if raw.get("source_ref") is not None
                    else (str(raw["sourceRef"]) if raw.get("sourceRef") is not None else None)
                ),
                output=raw.get("output"),
                validated=bool(raw.get("validated")),
                error_class=(
                    str(raw["error_class"])
                    if raw.get("error_class") is not None
                    else (str(raw["errorClass"]) if raw.get("errorClass") is not None else None)
                ),
            )
        except (TypeError, ValueError):
            return None


def scope_key(scope: AccountScope | None) -> str:
    active = scope or AccountScope()
    return f"{active.tenant_id}:{active.owner_id}"


def classify_tool_result(tool: str, result: Any) -> tuple[str, str | None, bool]:
    """Return status, error class, and whether the payload schema is usable."""
    if not isinstance(result, dict):
        return "failed", "invalid_schema", False
    error_text = str(result.get("error") or "")
    if result.get("ok") is False or (error_text and result.get("ok") is not True):
        unavailable = result.get("connected") is False or "not connected" in error_text.lower()
        if unavailable:
            return "unavailable", "unavailable", False
        return "failed", "tool_error", False
    empty_field = _EMPTY_LIST_FIELDS.get(tool)
    if empty_field and isinstance(result.get(empty_field), list) and not result.get(empty_field):
        if tool == "gmail_check_attention" and int(result.get("attentionCount") or 0) > 0:
            return "succeeded", None, True
        return "empty", None, True
    if tool == "life_os_read" and not any(
        result.get(key) for key in ("projects", "tasks", "reminders", "habits")
    ):
        return "empty", None, True
    return "succeeded", None, True


def build_tool_receipt(
    *,
    tool: str,
    result: Any,
    scope: AccountScope | None,
    run_id: str,
    now: datetime | None = None,
    source_ref: str | None = None,
    operation_id: str | None = None,
) -> ToolReceipt:
    observed = now or datetime.now(UTC)
    if observed.tzinfo is None:
        observed = observed.replace(tzinfo=UTC)
    status, error_class, validated = classify_tool_result(tool, result)
    output = result if isinstance(result, dict) else {"ok": False, "error": "invalid_schema"}
    return ToolReceipt(
        scope=scope_key(scope),
        run_id=run_id,
        operation_id=operation_id or uuid4().hex,
        tool=tool,
        status=status,
        observed_at=observed,
        expires_at=observed + RECEIPT_TTL,
        source_ref=source_ref or tool,
        output=output,
        validated=validated,
        error_class=error_class,
    )


def receipt_is_success(
    receipt: ToolReceipt,
    *,
    run_id: str,
    scope: str,
    now: datetime | None = None,
) -> bool:
    current = now or datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    return (
        receipt.run_id == run_id
        and receipt.scope == scope
        and receipt.status in SUCCESS_STATUSES
        and receipt.validated
        and receipt.observed_at <= current < receipt.expires_at
        and receipt.error_class is None
    )


def grounded_count(receipt: ToolReceipt, *, field: str) -> int | None:
    """Return a deterministic count only from a successful receipt."""
    if receipt.status not in SUCCESS_STATUSES or not receipt.validated:
        return None
    output = receipt.output if isinstance(receipt.output, dict) else {}
    value = output.get(field)
    if isinstance(value, list):
        return len(value)
    if isinstance(value, int):
        return value
    counts = output.get("counts")
    if isinstance(counts, dict) and isinstance(counts.get(field), int):
        return int(counts[field])
    return None
