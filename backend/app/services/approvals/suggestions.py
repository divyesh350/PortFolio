"""Shared suggestion generation for chat, Generate, and later voice."""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException

from app.db.models.jarvis import JarvisProposal
from app.services.approval_fields import allowed_edit_fields


def grounded_suggestion(entity: str, field: str, after: dict[str, Any], instruction: str) -> Any:
    title = str(after.get("title") or after.get("name") or "this record")
    destination = {
        "task": "Tasks",
        "project": "Projects",
        "reminder": "Reminders",
        "goal": "Goals",
    }.get(entity, "the destination")
    if field in {"description", "summary", "message"}:
        if instruction.lower().startswith("set "):
            return instruction.split(" ", 2)[-1]
        if "shorten" in instruction.lower() and after.get(field):
            words = str(after[field]).split()
            return " ".join(words[: max(4, len(words) // 2)])
        return (
            f"Template: {title} — finish the requested work in {destination} "
            "and confirm the saved record matches this preview."
        )
    if field == "priority" and "high" in instruction.lower():
        return "high"
    return after.get(field)


async def suggest_proposal_fields(
    proposal: JarvisProposal,
    *,
    base_revision: int,
    fields: list[str],
    instruction: str,
) -> dict[str, Any]:
    if proposal.revision != base_revision:
        raise HTTPException(409, "This draft changed. Refresh before applying suggestions.")
    payload = proposal.payload if isinstance(proposal.payload, dict) else {}
    after = dict(payload.get("after") or payload)
    entity = str(payload.get("entity") or "")
    suggestions: dict[str, Any] = {}
    for field in fields:
        if field not in allowed_edit_fields(entity, proposal.kind):
            raise HTTPException(422, f"Unknown field '{field}'")
        suggestions[field] = grounded_suggestion(entity, field, after, instruction)
    return {
        "proposalId": proposal.id,
        "baseRevision": proposal.revision,
        "suggestions": suggestions,
        "origins": {field: "generated" for field in suggestions},
        "source": "template",
    }
