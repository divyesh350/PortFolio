"""Revisioned proposal drafts: hash, serialize, patch, and suggest."""

from __future__ import annotations

import hashlib
import json
from copy import deepcopy
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.jarvis import JarvisProposal
from app.services.action_ledger import stamp_proposal_operation_key
from app.services.approval_fields import (
    allowed_edit_fields,
    destination_route,
    effect_badges,
    field_defs,
    materialize_create_defaults,
    required_missing,
)
from app.services.datetime_parser import (
    DEFAULT_TIMEZONE,
    parse_natural_datetime,
    resolve_timezone,
)
from app.services.finance_amounts import apply_parsed_amount, parse_finance_amount
from app.services.proposal_lock import lock_proposal

HISTORY_LIMIT = 20
FINANCE_ENTITIES = frozenset({"finance_entry", "finance_budget", "recurring_commitment"})


def as_utc(value: datetime | None) -> datetime | None:
    """Treat naive timestamps from local Postgres as UTC."""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


DATETIME_FIELDS = {
    "task": ("dueDate", "startAt"),
    "project": ("targetDate",),
    "goal": ("targetDate",),
    "reminder": ("dueAt",),
    "finance_entry": ("date",),
    "schedule": (),
}


def resolve_draft_datetimes(
    entity: str, data: dict[str, Any], *, tz_name: str = DEFAULT_TIMEZONE
) -> dict[str, Any]:
    """Resolve relative dates now and store absolute UTC. Approval must not recompute them."""
    out = dict(data)
    for key in DATETIME_FIELDS.get(entity, ()):
        raw = out.get(key)
        if not isinstance(raw, str) or not raw.strip():
            continue
        text = raw.strip()
        try:
            parsed_iso = datetime.fromisoformat(text.replace("Z", "+00:00"))
            if parsed_iso.tzinfo is None:
                parsed_iso = parsed_iso.replace(tzinfo=resolve_timezone(tz_name))
            out[key] = parsed_iso.astimezone(UTC).isoformat().replace("+00:00", "Z")
            continue
        except ValueError:
            pass
        parsed = parse_natural_datetime(text, tz_name=tz_name)
        if parsed is not None:
            out[key] = parsed.dt_utc.astimezone(UTC).isoformat().replace("+00:00", "Z")
    return out


def compute_payload_hash(payload: dict[str, Any]) -> str:
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, default=str).encode("utf-8")
    ).hexdigest()[:24]


def compute_edit_fingerprint(
    *,
    owner_id: str,
    proposal_id: str,
    edit_id: str,
    set_fields: dict[str, Any],
    clear_fields: list[str],
) -> str:
    body = {
        "ownerId": owner_id,
        "proposalId": proposal_id,
        "editId": edit_id,
        "set": set_fields,
        "clear": list(clear_fields),
    }
    return hashlib.sha256(json.dumps(body, sort_keys=True, default=str).encode("utf-8")).hexdigest()


def reverse_draft_patch(
    current: dict[str, Any], previous: dict[str, Any]
) -> dict[str, list[str] | dict[str, Any]]:
    """Build a reverse PATCH over the union of keys, including explicit clears."""
    set_fields: dict[str, Any] = {}
    clear_fields: list[str] = []
    keys = set(current) | set(previous)
    for key in sorted(keys):
        in_current = key in current
        in_previous = key in previous
        current_value = current.get(key) if in_current else None
        previous_value = previous.get(key) if in_previous else None
        if not in_previous:
            if in_current:
                clear_fields.append(key)
            continue
        if previous_value is None:
            if in_current and current_value is not None:
                clear_fields.append(key)
            continue
        if (not in_current) or current_value != previous_value:
            set_fields[key] = previous_value
    return {"set": set_fields, "clear": clear_fields}


def _history_entry(proposal: JarvisProposal) -> dict[str, Any]:
    payload = proposal.payload if isinstance(proposal.payload, dict) else {}
    return {
        "revision": proposal.revision,
        "after": deepcopy(payload.get("after") or {}),
        "editId": (proposal.draftJson or {}).get("lastEditId")
        if isinstance(proposal.draftJson, dict)
        else None,
        "at": datetime.now(UTC).isoformat(),
    }


def evaluate_draft(proposal: JarvisProposal) -> dict[str, Any]:
    payload = proposal.payload if isinstance(proposal.payload, dict) else {}
    entity = str(payload.get("entity") or "")
    operation = str(payload.get("operation") or "create")
    after = dict(payload.get("after") or {})
    errors: list[dict[str, str]] = []
    missing = required_missing(entity, operation, after) if entity else []
    if not entity:
        for key, spec in field_defs("", proposal.kind).items():
            if spec.get("required") and not (after.get(key) or payload.get(key)):
                missing.append(key)
    for key in missing:
        errors.append({"field": key, "message": f"{key} is required"})
    if entity in FINANCE_ENTITIES and operation != "delete":
        try:
            parsed = parse_finance_amount(
                after,
                allow_missing=True,
                rupee_keys=("amount", "amountRupees", "monthlyLimitRupees"),
                paise_keys=("amountPaise", "monthlyLimitPaise"),
            )
            if parsed is None and operation == "create":
                errors.append({"field": "amount", "message": "Enter an amount in rupees"})
        except ValueError as exc:
            errors.append({"field": "amount", "message": str(exc)})
    if entity == "task" and after.get("title") and len(str(after["title"])) > 200:
        errors.append({"field": "title", "message": "Title must be 200 characters or fewer"})
    if entity == "task" and after.get("estimatedMinutes") not in (None, ""):
        try:
            minutes = int(after["estimatedMinutes"])
            if minutes <= 0:
                errors.append(
                    {
                        "field": "estimatedMinutes",
                        "message": "Estimate must be a positive whole number of minutes",
                    }
                )
        except (TypeError, ValueError):
            errors.append(
                {
                    "field": "estimatedMinutes",
                    "message": "Estimate must be a positive whole number of minutes",
                }
            )
    if entity == "task" and after.get("startAt") and after.get("dueDate"):
        try:
            start_dt = as_utc(datetime.fromisoformat(str(after["startAt"]).replace("Z", "+00:00")))
            due_dt = as_utc(datetime.fromisoformat(str(after["dueDate"]).replace("Z", "+00:00")))
            if start_dt is not None and due_dt is not None and start_dt > due_dt:
                errors.append(
                    {"field": "startAt", "message": "Start must be on or before the due time"}
                )
        except ValueError:
            errors.append(
                {"field": "startAt", "message": "Start and due times must be valid ISO dates"}
            )
    if entity == "goal" and after.get("current") is not None:
        try:
            float(after["current"])
        except (TypeError, ValueError):
            errors.append(
                {"field": "current", "message": "Current must be a number, including zero"}
            )
    if proposal.kind == "gmail_send":
        from email.headerregistry import Address

        for addr_field in ("to", "cc", "bcc"):
            raw_addr = after.get(addr_field, payload.get(addr_field))
            if raw_addr in (None, ""):
                continue
            entries = (
                [e.strip() for e in raw_addr.split(",") if e.strip()]
                if isinstance(raw_addr, str)
                else [str(e).strip() for e in raw_addr if str(e).strip()]
                if isinstance(raw_addr, list)
                else [str(raw_addr)]
            )
            for entry in entries:
                try:
                    parsed_addr = Address(addr_spec=entry)
                    if "@" not in parsed_addr.addr_spec or "." not in parsed_addr.domain:
                        raise ValueError("Invalid domain")
                except ValueError:
                    errors.append(
                        {"field": addr_field, "message": f"Invalid email address in {addr_field}"}
                    )
                    break
    if entity == "finance_entry" and operation == "delete":
        reason = str(after.get("reason") or after.get("voidReason") or "").strip()
        if not reason:
            errors.append({"field": "reason", "message": "Void requires a reason"})
    if operation == "delete" and entity in {"project", "area", "goal"}:
        impact = (
            (proposal.draftJson or {}).get("impact") if isinstance(proposal.draftJson, dict) else {}
        )
        if isinstance(impact, dict) and impact.get("unknown"):
            errors.append(
                {"field": "_", "message": "Dependency impact is unknown. Refresh before deleting."}
            )
    changed = []
    before = payload.get("before") if isinstance(payload.get("before"), dict) else {}
    if operation == "update" and before:
        for key, value in after.items():
            if before.get(key) != value:
                changed.append(key)
        if not changed and not after:
            errors.append({"field": "_", "message": "No changes"})
    expires_at = as_utc(proposal.expiresAt)
    can_approve = (
        proposal.status in {"draft", "pending"}
        and not errors
        and expires_at is not None
        and expires_at > datetime.now(UTC)
        and (operation != "update" or bool(changed) or not before)
    )
    if operation == "update" and before and not changed:
        can_approve = False
        if not any(err["message"] == "No changes" for err in errors):
            errors.append({"field": "_", "message": "No changes"})
    return {
        "canApprove": can_approve,
        "errors": errors,
        "changedFields": changed,
        "missing": missing,
    }


def serialize_proposal_detail(proposal: JarvisProposal) -> dict[str, Any]:
    payload = proposal.payload if isinstance(proposal.payload, dict) else {}
    draft = proposal.draftJson if isinstance(proposal.draftJson, dict) else {}
    evaluation = evaluate_draft(proposal)
    entity = str(payload.get("entity") or "")
    kind = proposal.kind
    return {
        "id": proposal.id,
        "proposalId": proposal.id,
        "source": proposal.source,
        "kind": proposal.kind,
        "summary": proposal.summary,
        "payload": payload,
        "payloadHash": proposal.payloadHash,
        "originalPayload": proposal.originalPayload or payload,
        "revision": proposal.revision,
        "status": proposal.status,
        "sessionId": proposal.sessionId,
        "expiresAt": proposal.expiresAt.isoformat(),
        "resolvedAt": proposal.resolvedAt.isoformat() if proposal.resolvedAt else None,
        "createdAt": proposal.createdAt.isoformat() if proposal.createdAt else None,
        "entity": payload.get("entity"),
        "operation": payload.get("operation"),
        "before": payload.get("before"),
        "after": payload.get("after")
        or {key: payload.get(key) for key in field_defs(entity, kind) if key in payload},
        "effective": payload.get("after") or payload,
        "fieldOrigins": draft.get("fieldOrigins") or {},
        "fieldDefs": field_defs(entity, kind),
        "changedFields": evaluation["changedFields"],
        "errors": evaluation["errors"],
        "canApprove": evaluation["canApprove"] and proposal.status == "pending",
        "impact": draft.get("impact") or {},
        "executionReceipt": proposal.executionReceipt,
        "history": draft.get("history") or [],
        "destinationRoute": destination_route(entity, kind),
        "effects": effect_badges(entity, kind, str(payload.get("operation") or "")),
    }


def refresh_proposal_state(proposal: JarvisProposal) -> dict[str, Any]:
    evaluation = evaluate_draft(proposal)
    payload = dict(proposal.payload or {})
    proposal.payloadHash = compute_payload_hash(payload)
    proposal.operationKey = None
    stamp_proposal_operation_key(proposal)
    draft = dict(proposal.draftJson or {})
    draft["canApprove"] = evaluation["canApprove"]
    draft["errors"] = evaluation["errors"]
    draft["changedFields"] = evaluation["changedFields"]
    draft["binding"] = {
        "entity": payload.get("entity"),
        "operation": payload.get("operation"),
        "targetId": payload.get("targetId"),
        "revision": proposal.revision,
        "payloadHash": proposal.payloadHash,
    }
    proposal.draftJson = draft
    if proposal.status in {"draft", "pending"}:
        proposal.status = "pending" if evaluation["canApprove"] else "draft"
    if payload.get("entity"):
        title = (
            (payload.get("after") or {}).get("title")
            or (payload.get("after") or {}).get("name")
            or (payload.get("after") or {}).get("description")
            or payload.get("entity")
        )
        operation = str(payload.get("operation") or "change")
        proposal.summary = (
            f"{operation[:1].upper()}{operation[1:]} {payload.get('entity')}: {title}"
        )[:240]
    return evaluation


async def _lock_if_supported(db: AsyncSession, proposal: JarvisProposal) -> JarvisProposal:
    if not hasattr(db, "sync_session"):
        return proposal
    locked = await lock_proposal(db, proposal.id)
    if locked is None:
        raise HTTPException(404, "Proposal not found")
    return locked


async def patch_proposal_draft(
    db: AsyncSession,
    proposal: JarvisProposal,
    *,
    base_revision: int,
    edit_id: str,
    set_fields: dict[str, Any],
    clear_fields: list[str],
    field_origins: dict[str, str] | None = None,
) -> dict[str, Any]:
    proposal = await _lock_if_supported(db, proposal)
    if proposal.status not in {"draft", "pending"}:
        raise HTTPException(409, f"Proposal already {proposal.status}")
    expires_at = as_utc(proposal.expiresAt)
    if expires_at is None or expires_at <= datetime.now(UTC):
        raise HTTPException(410, "Proposal expired. Copy it into a fresh review.")
    draft = dict(proposal.draftJson or {})
    fingerprint = compute_edit_fingerprint(
        owner_id=str(proposal.ownerId or ""),
        proposal_id=str(proposal.id),
        edit_id=edit_id,
        set_fields=set_fields,
        clear_fields=clear_fields,
    )
    stored = dict(draft.get("editFingerprints") or {})
    previous_fingerprint = stored.get(edit_id) or (
        draft.get("lastEditFingerprint") if draft.get("lastEditId") == edit_id else None
    )
    if previous_fingerprint:
        if previous_fingerprint == fingerprint:
            return serialize_proposal_detail(proposal)
        raise HTTPException(
            409,
            "This edit id was already used with a different body. Refresh and review.",
        )
    if proposal.revision != base_revision:
        raise HTTPException(
            409,
            {
                "message": "This draft changed. Refresh and review the current revision.",
                "currentRevision": proposal.revision,
                "yourEdit": {"set": set_fields, "clear": clear_fields},
                "currentDraft": (proposal.payload or {}).get("after"),
            },
        )
    payload = dict(proposal.payload or {})
    entity = str(payload.get("entity") or "")
    allowed = allowed_edit_fields(entity) if entity else set(field_defs("", proposal.kind))
    if not allowed:
        allowed = set(set_fields) | set(clear_fields)
    unknown = [key for key in list(set_fields) + list(clear_fields) if key not in allowed]
    if unknown:
        raise HTTPException(422, f"Unknown fields: {', '.join(unknown)}")
    overlap = set(set_fields) & set(clear_fields)
    if overlap:
        raise HTTPException(422, "A field cannot be both set and cleared")
    after = dict(payload.get("after") or {})
    if not entity:
        after = {key: payload.get(key) for key in allowed if key in payload} | after
    origins = dict(draft.get("fieldOrigins") or {})
    defs = field_defs(entity, proposal.kind)
    for key in clear_fields:
        spec = defs.get(key) or {}
        if spec and not spec.get("clearable", False) and spec.get("required"):
            raise HTTPException(422, f"{key} cannot be cleared")
        after[key] = None
        origins[key] = "owner"
    for key, value in set_fields.items():
        after[key] = value
        origins[key] = (field_origins or {}).get(key, "owner")
    if entity:
        after = resolve_draft_datetimes(entity, after)
    if entity in FINANCE_ENTITIES:
        try:
            parsed = parse_finance_amount(after, allow_missing=True)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        if parsed is not None:
            after = apply_parsed_amount(after, parsed, budget=entity == "finance_budget")
    history = list(draft.get("history") or [])
    history.append(_history_entry(proposal))
    if entity:
        payload["after"] = after
    else:
        payload.update(after)
        payload["after"] = after
    proposal.payload = payload
    proposal.revision = int(proposal.revision or 1) + 1
    draft["fieldOrigins"] = origins
    draft["history"] = history[-HISTORY_LIMIT:]
    draft["lastEditId"] = edit_id
    draft["lastEditFingerprint"] = fingerprint
    stored[edit_id] = fingerprint
    if len(stored) > 40:
        stored = dict(list(stored.items())[-40:])
    draft["editFingerprints"] = stored
    proposal.draftJson = draft
    proposal.updatedAt = datetime.now(UTC)
    refresh_proposal_state(proposal)
    await db.commit()
    await db.refresh(proposal)
    return serialize_proposal_detail(proposal)


def grounded_suggestion(entity: str, field: str, after: dict[str, Any], instruction: str) -> Any:
    from app.services.approvals.suggestions import grounded_suggestion as canonical

    return canonical(entity, field, after, instruction)


async def suggest_proposal_fields(
    proposal: JarvisProposal,
    *,
    base_revision: int,
    fields: list[str],
    instruction: str,
) -> dict[str, Any]:
    from app.services.approvals.suggestions import suggest_proposal_fields as canonical

    return await canonical(
        proposal,
        base_revision=base_revision,
        fields=fields,
        instruction=instruction,
    )


def prepare_queued_payload(
    *,
    entity: str,
    operation: str,
    data: dict[str, Any],
    before: dict[str, Any] | None,
    target_id: str | None,
    batch_group_id: str,
) -> tuple[dict[str, Any], dict[str, Any]]:
    after = dict(data)
    origins: dict[str, str] = {key: "owner" for key in after}
    if operation == "create":
        after, origins = materialize_create_defaults(entity, after)
        after = resolve_draft_datetimes(entity, after)
    elif operation == "update" and before:
        merged = dict(before)
        merged.update(
            {key: value for key, value in after.items() if value is not None or key in after}
        )
        after = {**merged, **after}
        after = resolve_draft_datetimes(entity, after)
        origins = {key: "existing" for key in before}
        origins.update({key: "owner" for key in data})
    payload = {
        "entity": entity,
        "operation": operation,
        "targetId": target_id,
        "before": before,
        "after": after,
        "batchGroupId": batch_group_id,
    }
    draft = {"fieldOrigins": origins, "history": [], "impact": {}}
    return payload, draft


def prepare_connected_proposal(proposal: JarvisProposal) -> None:
    payload = dict(proposal.payload or {})
    defs = field_defs("", proposal.kind)
    after = {key: payload.get(key) for key in defs if key in payload}
    if not payload.get("after"):
        payload["after"] = after
        proposal.payload = payload
    proposal.originalPayload = proposal.originalPayload or dict(payload)
    proposal.revision = int(proposal.revision or 1)
    origins = {key: "owner" for key in after}
    proposal.draftJson = proposal.draftJson or {
        "fieldOrigins": origins,
        "history": [],
        "impact": {},
    }
    refresh_proposal_state(proposal)
