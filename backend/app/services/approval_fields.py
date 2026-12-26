"""Server-owned field registry for editable Life OS approval drafts."""

from __future__ import annotations

from typing import Any

LIFE_OS_CRUD_ENTITIES = frozenset(
    {
        "project",
        "task",
        "subtask",
        "habit",
        "habit_log",
        "goal",
        "area",
        "finance_entry",
        "finance_budget",
        "recurring_commitment",
        "reminder",
        "schedule",
    }
)

TASK_STATUSES = ("pending", "in_progress", "completed")
TASK_PRIORITIES = ("low", "medium", "high")
PROJECT_TAGS = ("personal", "work", "health", "finance", "learning")

ENTITY_FIELDS: dict[str, dict[str, dict[str, Any]]] = {
    "task": {
        "title": {
            "label": "Title",
            "type": "text",
            "required": True,
            "max": 200,
            "clearable": False,
        },
        "description": {
            "label": "Description",
            "type": "textarea",
            "required": False,
            "clearable": True,
        },
        "status": {
            "label": "Status",
            "type": "enum",
            "choices": TASK_STATUSES,
            "default": "pending",
        },
        "priority": {
            "label": "Priority",
            "type": "enum",
            "choices": TASK_PRIORITIES,
            "default": "medium",
        },
        "projectTag": {
            "label": "Tag",
            "type": "enum",
            "choices": PROJECT_TAGS,
            "default": "personal",
        },
        "workspaceProjectId": {"label": "Project", "type": "ref", "clearable": True},
        "goalId": {"label": "Goal", "type": "ref", "clearable": True},
        "dueDate": {"label": "Due", "type": "datetime", "clearable": True},
        "estimatedMinutes": {"label": "Estimated effort", "type": "minutes", "clearable": True},
        "startAt": {"label": "Start", "type": "datetime", "clearable": True, "advanced": True},
        "recurrenceRule": {
            "label": "Recurrence",
            "type": "text",
            "clearable": True,
            "advanced": True,
        },
    },
    "subtask": {
        "taskId": {"label": "Parent", "type": "ref", "required": True},
        "title": {"label": "Title", "type": "text", "required": True, "max": 200},
        "isCompleted": {"label": "Completed", "type": "bool", "default": False},
        "sortOrder": {"label": "Order", "type": "int", "default": 0},
    },
    "project": {
        "title": {"label": "Title", "type": "text", "required": True, "max": 160},
        "summary": {"label": "Summary", "type": "textarea", "clearable": True},
        "status": {
            "label": "Status",
            "type": "enum",
            "choices": ("active", "paused", "done"),
            "default": "active",
        },
        "priority": {
            "label": "Priority",
            "type": "enum",
            "choices": TASK_PRIORITIES,
            "default": "medium",
        },
        "targetDate": {"label": "Target date", "type": "datetime", "clearable": True},
        "areaId": {"label": "Area", "type": "ref", "clearable": True},
        "goalId": {"label": "Goal", "type": "ref", "clearable": True},
        "obsidianPath": {"label": "Obsidian note", "type": "text", "clearable": True},
    },
    "area": {
        "name": {"label": "Name", "type": "text", "required": True, "max": 100},
        "description": {"label": "Description", "type": "textarea", "clearable": True},
        "icon": {"label": "Icon", "type": "text", "default": "compass"},
        "colorToken": {"label": "Color token", "type": "text", "default": "neutral"},
        "sortOrder": {"label": "Order", "type": "int", "default": 0},
        "isArchived": {"label": "Archived", "type": "bool", "default": False},
        "slug": {"label": "Slug", "type": "text"},
    },
    "goal": {
        "title": {"label": "Title", "type": "text", "required": True, "max": 180},
        "kind": {"label": "Kind", "type": "text", "default": "career"},
        "goalType": {"label": "Type", "type": "text", "default": "numeric"},
        "unit": {"label": "Unit", "type": "text", "clearable": True},
        "current": {"label": "Current", "type": "number", "default": 0},
        "target": {"label": "Target", "type": "number", "clearable": True},
        "horizon": {"label": "Horizon", "type": "text", "default": "short"},
        "targetDate": {"label": "Target date", "type": "datetime", "clearable": True},
        "note": {"label": "Note", "type": "textarea", "clearable": True},
        "status": {"label": "Status", "type": "text", "default": "active"},
        "areaId": {"label": "Area", "type": "ref", "clearable": True},
        "parentGoalId": {"label": "Parent goal", "type": "ref", "clearable": True},
    },
    "habit": {
        "name": {"label": "Name", "type": "text", "required": True, "max": 140},
        "description": {"label": "Description", "type": "textarea", "clearable": True},
        "cadence": {"label": "Cadence", "type": "text", "default": "daily"},
        "scheduledDays": {"label": "Days", "type": "list"},
        "targetPerWeek": {"label": "Weekly target", "type": "int", "default": 7},
        "areaId": {"label": "Area", "type": "ref", "clearable": True},
        "goalId": {"label": "Goal", "type": "ref", "clearable": True},
        "isActive": {"label": "Active", "type": "bool", "default": True},
        "sortOrder": {"label": "Order", "type": "int", "default": 0},
    },
    "habit_log": {
        "habitName": {"label": "Habit", "type": "text", "required": True},
        "logDate": {"label": "Date", "type": "date"},
        "completed": {"label": "Completed", "type": "bool", "default": True},
        "notes": {"label": "Notes", "type": "textarea", "clearable": True},
    },
    "finance_entry": {
        "type": {
            "label": "Type",
            "type": "enum",
            "choices": ("income", "expense"),
            "default": "expense",
        },
        "amount": {"label": "Amount", "type": "money", "required": True},
        "category": {"label": "Category", "type": "text", "default": "general"},
        "description": {"label": "Description", "type": "text", "required": True},
        "date": {"label": "Date", "type": "datetime"},
        "reason": {"label": "Void reason", "type": "text"},
    },
    "finance_budget": {
        "category": {"label": "Category", "type": "text", "required": True},
        "monthlyLimitPaise": {"label": "Monthly limit", "type": "money", "required": True},
        "isActive": {"label": "Active", "type": "bool", "default": True},
    },
    "recurring_commitment": {
        "title": {"label": "Title", "type": "text", "required": True},
        "category": {"label": "Category", "type": "text", "default": "bills"},
        "amountPaise": {"label": "Amount", "type": "money", "required": True},
        "dayOfMonth": {"label": "Day of month", "type": "int", "default": 1},
        "note": {"label": "Note", "type": "textarea", "clearable": True},
        "isActive": {"label": "Active", "type": "bool", "default": True},
    },
    "reminder": {
        "title": {"label": "Title", "type": "text", "required": True, "max": 160},
        "message": {"label": "Message", "type": "textarea", "clearable": True},
        "dueAt": {"label": "Due", "type": "datetime", "required": True},
        "recurrence": {"label": "Recurrence", "type": "text", "default": "once"},
        "relatedTaskId": {"label": "Related task", "type": "ref", "clearable": True},
        "relatedHabitName": {"label": "Related habit", "type": "text", "clearable": True},
        "category": {"label": "Category", "type": "text", "default": "personal"},
        "isPaused": {"label": "Paused", "type": "bool", "default": False},
        "isCompleted": {"label": "Completed", "type": "bool", "default": False},
        "rationale": {"label": "Rationale", "type": "textarea", "clearable": True},
    },
    "schedule": {
        "name": {"label": "Name", "type": "text", "required": True, "max": 120},
        "kind": {"label": "Kind", "type": "text", "default": "focus"},
        "weekdays": {
            "label": "Weekdays",
            "type": "list",
            "default": ["mon", "tue", "wed", "thu", "fri"],
        },
        "startTime": {"label": "Start", "type": "text", "default": "09:00"},
        "endTime": {"label": "End", "type": "text", "clearable": True},
        "isActive": {"label": "Enabled", "type": "bool", "default": True},
        "isPaused": {"label": "Paused", "type": "bool", "default": False},
        "voiceBriefing": {"label": "Voice briefing", "type": "bool", "default": False},
        "rationale": {"label": "Rationale", "type": "textarea", "clearable": True},
        "skillSlug": {"label": "Skill", "type": "text", "clearable": True},
        "skillEffort": {"label": "Effort", "type": "text", "clearable": True},
    },
}

CONNECTED_FIELDS: dict[str, dict[str, dict[str, Any]]] = {
    "gmail_send": {
        "to": {"label": "To", "type": "text", "required": True},
        "cc": {"label": "Cc", "type": "text", "clearable": True},
        "bcc": {"label": "Bcc", "type": "text", "clearable": True},
        "subject": {"label": "Subject", "type": "text", "required": True},
        "body": {"label": "Body", "type": "textarea", "required": True},
    },
    "workspace_write": {
        "title": {"label": "Title", "type": "text"},
        "summary": {"label": "Summary", "type": "text"},
        "description": {"label": "Description", "type": "textarea", "clearable": True},
        "location": {"label": "Location", "type": "text", "clearable": True},
        "start": {"label": "Start", "type": "text"},
        "end": {"label": "End", "type": "text"},
        "body": {"label": "Body", "type": "textarea"},
        "range": {"label": "Range", "type": "text"},
        "timezone": {"label": "Timezone", "type": "text"},
    },
    "skill_create": {
        "name": {"label": "Name", "type": "text", "required": True},
        "instructions": {"label": "Instructions", "type": "textarea"},
        "slug": {"label": "Slug", "type": "text"},
        "category": {"label": "Category", "type": "text"},
        "description": {"label": "Description", "type": "textarea", "clearable": True},
    },
    "obsidian_write": {
        "path": {"label": "Vault path", "type": "text", "required": True},
        "title": {"label": "Title", "type": "text"},
        "body": {"label": "Note", "type": "textarea", "required": True},
    },
    "career_apply": {
        "employer": {"label": "Employer", "type": "text", "required": True},
        "role": {"label": "Role", "type": "text", "required": True},
        "resumeVersion": {"label": "Resume", "type": "text"},
        "answers": {"label": "Answers", "type": "textarea"},
    },
    "browser_apply_submit": {
        "url": {"label": "Application URL", "type": "text"},
        "employer": {"label": "Employer", "type": "text"},
        "role": {"label": "Role", "type": "text"},
    },
}

HIDDEN_FIELDS = frozenset(
    {"id", "tenantId", "ownerId", "createdAt", "updatedAt", "quarantineReason", "googleEtag"}
)


def field_defs(entity: str, kind: str | None = None) -> dict[str, dict[str, Any]]:
    if entity:
        return ENTITY_FIELDS.get(entity, {})
    return CONNECTED_FIELDS.get(kind or "", {})


def allowed_edit_fields(entity: str, kind: str | None = None) -> set[str]:
    return set(field_defs(entity, kind))


DESTINATION_ROUTES = {
    "task": "/life-os?tab=tasks",
    "subtask": "/life-os?tab=tasks",
    "project": "/life-os?tab=projects",
    "area": "/life-os?tab=areas",
    "goal": "/life-os?tab=goals",
    "habit": "/life-os?tab=habits",
    "habit_log": "/life-os?tab=habits",
    "finance_entry": "/life-os?tab=finance",
    "finance_budget": "/life-os?tab=finance",
    "recurring_commitment": "/life-os?tab=finance",
    "reminder": "/life-os?tab=reminders",
    "schedule": "/life-os?tab=schedules",
    "gmail_send": "/mail",
    "workspace_write": "/today",
    "skill_create": "/skills",
    "obsidian_write": "/obsidian",
    "career_apply": "/browser",
    "browser_apply_submit": "/browser",
}

EFFECT_BADGES = {
    "gmail_send": ["Sends email"],
    "workspace_write": ["Invites attendees"],
    "browser_apply_submit": ["Submits application"],
    "career_apply": ["Submits application"],
    "obsidian_write": ["Writes vault note"],
    "skill_create": ["Saves skill"],
}


def destination_route(entity: str, kind: str | None = None) -> str:
    return DESTINATION_ROUTES.get(entity or kind or "", "/life-os")


def effect_badges(entity: str, kind: str | None = None, operation: str | None = None) -> list[str]:
    key = entity or kind or ""
    badges = list(EFFECT_BADGES.get(key, ["Local only"]))
    if operation == "delete" and key == "finance_entry":
        badges = ["Local only", "Voids ledger entry"]
    return badges


def materialize_create_defaults(
    entity: str, data: dict[str, Any]
) -> tuple[dict[str, Any], dict[str, str]]:
    defs = field_defs(entity)
    out = {key: value for key, value in data.items() if key not in HIDDEN_FIELDS}
    origins: dict[str, str] = {}
    for key, spec in defs.items():
        if key in out and out[key] not in (None, ""):
            origins[key] = "owner"
            continue
        if "default" in spec:
            out[key] = spec["default"]
            origins[key] = "default"
        else:
            out.setdefault(key, None)
            origins[key] = "empty"
    if entity == "task" and not out.get("title") and data.get("title"):
        out["title"] = data["title"]
    if entity == "habit" and not out.get("name"):
        out["name"] = data.get("name") or data.get("title")
    if entity == "habit_log" and not out.get("habitName"):
        out["habitName"] = data.get("habitName") or data.get("name")
    if entity == "reminder" and not out.get("dueAt"):
        from datetime import UTC, datetime, timedelta

        out["dueAt"] = (datetime.now(UTC) + timedelta(hours=2)).isoformat().replace("+00:00", "Z")
        origins["dueAt"] = "default"
    return out, origins


def required_missing(entity: str, operation: str, data: dict[str, Any]) -> list[str]:
    if operation == "delete":
        return []
    missing: list[str] = []
    for key, spec in field_defs(entity).items():
        if not spec.get("required"):
            continue
        value = data.get(key)
        if value in (None, ""):
            missing.append(key)
    if (
        entity == "finance_entry"
        and operation == "create"
        and data.get("amount") in (None, "")
        and data.get("amountPaise") in (None, "")
        and "amount" not in missing
    ):
        missing.append("amount")
    if (
        entity == "finance_budget"
        and operation in {"create", "update"}
        and data.get("monthlyLimitPaise") in (None, "")
        and data.get("amount") in (None, "")
        and "monthlyLimitPaise" not in missing
    ):
        missing.append("monthlyLimitPaise")
    if entity == "habit_log" and not (data.get("habitName") or data.get("name")):
        missing.append("habitName")
    if entity == "subtask" and operation == "create" and not data.get("taskId"):
        missing.append("taskId")
    return missing


def assert_known_entity(entity: str) -> None:
    if entity not in LIFE_OS_CRUD_ENTITIES:
        raise ValueError(f"Unsupported entity '{entity}'")
