"""Scoped Google Workspace reads and approval-bound writes."""

import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Literal
from urllib.parse import quote
from uuid import uuid4

from fastapi import HTTPException
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

from app.core.utils import get_http_client, resolve_account_scope
from app.db.models.jarvis import JarvisProposal
from app.services.gmail_monitor import get_valid_google_access_token

EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events"
DRIVE = "https://www.googleapis.com/drive/v3/files"
SHEETS = "https://sheets.googleapis.com/v4/spreadsheets"
EVENT_FIELDS = "id,etag,summary,start,end,status,recurrence,recurringEventId,attendees(email),organizer(self),htmlLink"


async def connection(db):
    token, cred = await get_valid_google_access_token(db)
    if not token or not cred:
        raise HTTPException(409, "Reconnect Google Workspace in Settings.")
    return cred, {"Authorization": f"Bearer {token}"}


def checked(response):
    if response.status_code == 412:
        raise HTTPException(409, "This item changed. Refresh and review again.")
    if not response.is_success:
        raise HTTPException(
            502, f"Google returned HTTP {response.status_code}. Check permissions and refresh."
        )
    return response.json() if response.status_code != 204 else {}


async def google_read(
    db, resource: str, start: AwareDatetime | None = None, end: AwareDatetime | None = None
):
    cred, headers = await connection(db)
    if resource == "files":
        data = checked(
            await get_http_client().get(
                DRIVE,
                headers=headers,
                params={
                    "q": "trashed=false",
                    "pageSize": 50,
                    "fields": "nextPageToken,files(id,name,mimeType,webViewLink)",
                    "orderBy": "modifiedTime desc",
                },
            )
        )
        return {"files": data.get("files", []), "partial": bool(data.get("nextPageToken"))}
    if (
        resource != "calendar"
        or not start
        or not end
        or not timedelta(0) < end - start <= timedelta(days=8)
    ):
        raise HTTPException(422, "Choose a calendar interval of up to eight days.")
    params = {
        "timeMin": start.isoformat(),
        "timeMax": end.isoformat(),
        "singleEvents": "true",
        "orderBy": "startTime",
        "fields": f"nextPageToken,items({EVENT_FIELDS})",
    }
    items = []
    for _ in range(8):
        data = checked(await get_http_client().get(EVENTS, headers=headers, params=params))
        items.extend(e for e in data.get("items", []) if e.get("status") != "cancelled")
        if not data.get("nextPageToken"):
            break
        params["pageToken"] = data["nextPageToken"]
    return {
        "account": cred.email,
        "events": items,
        "partial": bool(data.get("nextPageToken")),
        "checkedAt": datetime.now(UTC).isoformat(),
    }


class Change(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    action: Literal["create", "update", "delete", "create_sheet"]
    eventId: str | None = Field(None, pattern=r"^[a-zA-Z0-9_-]{1,1024}$")
    etag: str | None = None
    title: str = Field("", max_length=180)
    start: AwareDatetime | None = None
    end: AwareDatetime | None = None
    rows: list[list[str]] = Field(default_factory=list, max_length=101)


async def propose(db, change: Change):
    cred, headers = await connection(db)
    scope = resolve_account_scope()
    action = change.action
    data = {"action": action, "credential": cred.id, "account": cred.email}
    if action == "create_sheet":
        if (
            not change.title
            or not change.rows
            or not 1 <= len(change.rows[0]) <= 16
            or any(
                len(r) != len(change.rows[0]) or any(len(v) > 500 for v in r) for r in change.rows
            )
            or len(json.dumps(change.rows)) > 24000
        ):
            raise HTTPException(
                422, "Use a titled, rectangular Sheet with up to 100 rows plus headers."
            )
        data.update(title=change.title, rows=change.rows)
        summary = (
            f"Create private Sheet {change.title} with {len(change.rows)} rows including headings"
        )
    else:
        if action != "create":
            if not change.eventId or not change.etag:
                raise HTTPException(422, "Read the calendar and choose one event first.")
            old = checked(
                await get_http_client().get(
                    EVENTS + "/" + change.eventId, headers=headers, params={"fields": EVENT_FIELDS}
                )
            )
            if old.get("etag") != change.etag:
                raise HTTPException(409, "Event changed. Review again.")
            if (
                old.get("recurrence")
                or old.get("attendees")
                or not old.get("organizer", {}).get("self")
                or not old.get("start", {}).get("dateTime")
            ):
                raise HTTPException(
                    409,
                    "Use Google Calendar for guest, series, all-day or shared calendar changes.",
                )
            data.update(eventId=change.eventId, etag=old["etag"], before=old)
        else:
            data["eventId"] = uuid4().hex
        if action != "delete":
            if not change.title or not change.start or not change.end or change.end <= change.start:
                raise HTTPException(
                    422, "Provide a title and valid start and end times with timezone."
                )
            data["after"] = {
                "summary": change.title,
                "start": {"dateTime": change.start.isoformat()},
                "end": {"dateTime": change.end.isoformat()},
            }
            overlap = await google_read(db, "calendar", change.start, change.end)
            data["overlaps"] = [
                e.get("summary", "Busy") for e in overlap["events"] if e["id"] != data["eventId"]
            ]
            if overlap["partial"]:
                raise HTTPException(409, "Calendar results incomplete.")
        summary = action.title() + " calendar event"
        for key in ("before", "after"):
            if key in data:
                e = data[key]
                summary += f" · {key} {e.get('summary', 'Busy')} {e['start']['dateTime']} to {e['end']['dateTime']}"
        if data.get("overlaps"):
            summary += " · Conflicts: " + ", ".join(data["overlaps"])
    digest = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
    prop = JarvisProposal(
        ownerId=scope.owner_id,
        tenantId=scope.tenant_id,
        kind="workspace_write",
        source="google",
        summary=summary + " · " + cred.email,
        payload=data,
        payloadHash=digest,
        status="pending",
        expiresAt=datetime.now(UTC) + timedelta(minutes=15),
    )
    db.add(prop)
    await db.commit()
    await db.refresh(prop)
    return {
        "proposalId": prop.id,
        "kind": prop.kind,
        "summary": prop.summary,
        "status": "pending",
        "payload": data,
    }


async def execute(db, proposal):
    data = dict(proposal.payload)
    cred, headers = await connection(db)
    if cred.id != data["credential"] or cred.email != data["account"]:
        return {"ok": False, "error": "Account changed."}
    client = get_http_client()
    action = data["action"]
    if action == "create_sheet":
        rows = [
            {"values": [{"userEnteredValue": {"stringValue": v}} for v in r]} for r in data["rows"]
        ]
        result = checked(
            await client.post(
                SHEETS,
                headers=headers,
                json={
                    "properties": {"title": data["title"]},
                    "sheets": [{"properties": {"title": "Research"}, "data": [{"rowData": rows}]}],
                },
            )
        )
        sid = quote(result["spreadsheetId"], safe="")
        values = checked(
            await client.get(f"{SHEETS}/{sid}/values/Research!A1:P101", headers=headers)
        ).get("values", [])
        if len(values) != len(rows) or any(
            r + [""] * (len(expected) - len(r)) != expected
            for r, expected in zip(values, data["rows"], strict=True)
        ):
            raise RuntimeError("Sheet created but contents require verification")
        return {"ok": True, "url": result["spreadsheetUrl"], "rows": len(values)}
    url = EVENTS + "/" + data["eventId"]
    if action == "create":
        result = checked(
            await client.post(
                EVENTS, headers=headers, json={**data["after"], "id": data["eventId"]}
            )
        )
    else:
        headers["If-Match"] = data["etag"]
        if action == "delete":
            checked(await client.delete(url, headers=headers))
            return {"ok": True, "deleted": data["eventId"]}
        result = checked(await client.patch(url, headers=headers, json=data["after"]))
    if result.get("id") != data["eventId"]:
        raise RuntimeError("Calendar receipt missing")
    return {"ok": True, "url": result.get("htmlLink"), "eventId": result["id"]}
