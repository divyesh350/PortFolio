from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import HTTPException

from app.services import workspace_actions as work
from app.services.research_tools import classify_listing


def test_social_domains_are_not_independent_sites():
    assert classify_listing("https://m.instagram.com/acme") == "social_or_directory"
    assert classify_listing("https://instagram.com.example.org") == "website_listed"
    assert classify_listing("") == "unknown"


@pytest.mark.asyncio
async def test_calendar_stale_version_cannot_write(monkeypatch):
    monkeypatch.setattr(
        work,
        "connection",
        AsyncMock(return_value=(SimpleNamespace(id="a", email="demo@example.org"), {})),
    )
    client = AsyncMock()
    client.get.return_value = httpx.Response(200, json={"etag": "current"})
    monkeypatch.setattr(work, "get_http_client", lambda: client)
    with pytest.raises(HTTPException) as exc:
        await work.propose(None, work.Change(action="delete", eventId="event", etag="old"))
    assert exc.value.status_code == 409
    client.delete.assert_not_awaited()
    client.patch.assert_not_awaited()


@pytest.mark.asyncio
async def test_calendar_create_update_delete_and_literal_sheet(monkeypatch):
    monkeypatch.setattr(
        work,
        "connection",
        AsyncMock(return_value=(SimpleNamespace(id="a", email="x@example.org"), {})),
    )
    client = AsyncMock()
    monkeypatch.setattr(work, "get_http_client", lambda: client)
    base = {
        "account": "x@example.org",
        "credential": "a",
        "eventId": "abc",
        "after": {},
        "etag": "version",
    }
    client.post.return_value = httpx.Response(200, json={"id": "abc"})
    client.patch.return_value = httpx.Response(200, json={"id": "abc"})
    client.delete.return_value = httpx.Response(204)
    for action in ("create", "update", "delete"):
        assert (await work.execute(None, SimpleNamespace(payload={**base, "action": action})))["ok"]
    assert client.patch.await_args.kwargs["headers"]["If-Match"] == "version"
    assert client.delete.await_args.kwargs["headers"]["If-Match"] == "version"
    client.post.return_value = httpx.Response(
        200, json={"spreadsheetId": "id", "spreadsheetUrl": "link"}
    )
    client.get.return_value = httpx.Response(200, json={"values": [["=1+1"]]})
    res = await work.execute(
        None,
        SimpleNamespace(
            payload={**base, "action": "create_sheet", "rows": [["=1+1"]], "title": "Test"}
        ),
    )
    assert res["rows"] == 1
    cell = client.post.await_args.kwargs["json"]["sheets"][0]["data"][0]["rowData"][0]["values"][0]
    assert cell["userEnteredValue"] == {"stringValue": "=1+1"}


@pytest.mark.asyncio
async def test_board_enrichment_no_contact_data_and_no_closed_jobs(monkeypatch):
    from app.services import ats_sources
    from app.services.job_workflow import canonicalize_job_url

    urls = [
        "https://jobs.lever.co/firm/abc",
        "https://jobs.ashbyhq.com/firm/job",
        "https://boards.greenhouse.io/firm/jobs/42",
        "https://boards.greenhouse.io/firm/jobs/43",
    ]

    async def get(url, **kwargs):
        assert kwargs["follow_redirects"] is False
        assert "@" not in url
        if "api.lever.co" in url:
            return httpx.Response(
                200,
                json={
                    "id": "abc",
                    "categories": {"location": "IN"},
                    "workplaceType": "remote",
                    "salaryRange": {"currency": "INR", "min": 51000, "interval": "per-month"},
                },
            )
        if "api.ashbyhq.com" in url:
            return httpx.Response(
                200,
                json={
                    "jobs": [
                        {
                            "jobUrl": urls[1],
                            "publishedAt": "2026-12-01T00:00:00Z",
                            "location": "Bengaluru",
                        }
                    ]
                },
            )
        if url.endswith("/42"):
            return httpx.Response(
                200,
                json={
                    "id": 42,
                    "location": {"name": "India"},
                    "content": "&lt;p&gt;Python&lt;/p&gt;",
                },
            )
        return httpx.Response(404)

    mock = AsyncMock(side_effect=get)
    monkeypatch.setattr(ats_sources, "get_http_client", lambda: SimpleNamespace(get=mock))
    rows = await ats_sources.enrich_listings(
        [({"url": u}, *canonicalize_job_url(u)[:2]) for u in [*urls, urls[0]]]
    )
    assert mock.await_count == 4
    assert [r["location"] for r in rows] == ["IN", "Bengaluru", "India"]
    assert rows[0]["salaryRange"] == "INR 51000 per month"
    assert rows[1]["postingDate"].day == 1
    assert rows[2]["snippet"] == "Python"


@pytest.mark.asyncio
async def test_changed_thread_blocks_dispatch(monkeypatch):
    import hashlib
    import json

    from app.services import gmail_monitor as gm
    from app.services import mailbox

    payload = {
        "from": "user@example.org",
        "credentialId": "cred",
        "subject": "Test",
        "body": "draft",
        "to": "client@example.org",
        "threadId": "original",
        "replyHeaders": {"version": "old"},
    }
    proposal = SimpleNamespace(
        id="one",
        payload=payload,
        tenantId="t",
        ownerId="o",
        payloadHash=hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:24],
    )
    monkeypatch.setattr(
        gm,
        "get_valid_google_access_token",
        AsyncMock(return_value=("token", SimpleNamespace(id="cred", email=payload["from"]))),
    )
    monkeypatch.setattr(mailbox, "thread_snapshot", AsyncMock(return_value={"version": "new"}))
    res = await gm.execute_gmail_send_proposal(None, proposal)
    assert not res["ok"] and "Thread changed" in res["error"]


@pytest.mark.asyncio
async def test_existing_sheet_review_and_atomic_tab(monkeypatch):
    client = AsyncMock()
    db = SimpleNamespace(add=lambda p: None, commit=AsyncMock(), refresh=AsyncMock())
    monkeypatch.setattr(
        work, "resolve_account_scope", lambda: SimpleNamespace(owner_id="a", tenant_id="b")
    )
    monkeypatch.setattr(
        work,
        "connection",
        AsyncMock(return_value=(SimpleNamespace(id="a", email="a@example.org"), {})),
    )
    monkeypatch.setattr(work, "get_http_client", lambda: client)
    meta = {
        "name": "Lead tracker",
        "version": "5",
        "shared": False,
        "trashed": False,
        "ownedByMe": True,
        "capabilities": {"canEdit": True},
        "mimeType": "application/vnd.google-apps.spreadsheet",
    }
    change = work.Change(
        action="create_sheet",
        title="Research",
        spreadsheetId="sheet1",
        rows=[["Business"], ["=2+2"]],
    )
    client.get.return_value = httpx.Response(200, json={**meta, "shared": True})
    with pytest.raises(HTTPException):
        await work.propose(db, change)
    client.get.return_value = httpx.Response(200, json=meta)
    preview = await work.propose(db, change)
    assert "Lead tracker" in preview["summary"]
    prop = SimpleNamespace(payload=preview["payload"])
    client.get.return_value = httpx.Response(200, json={**meta, "version": "6"})
    with pytest.raises(HTTPException):
        await work.execute(db, prop)
    client.post.assert_not_awaited()
    client.get.side_effect = [
        httpx.Response(200, json=meta),
        httpx.Response(200, json={"values": change.rows}),
    ]
    client.post.return_value = httpx.Response(200, json={})
    result = await work.execute(db, prop)
    assert result["url"].endswith(f"#gid={prop.payload['tabId']}")
    create, write = client.post.await_args.kwargs["json"]["requests"]
    assert create["addSheet"]["properties"]["sheetId"] == write["updateCells"]["start"]["sheetId"]
    assert write["updateCells"]["rows"][1]["values"][0]["userEnteredValue"] == {
        "stringValue": "=2+2"
    }
