"""Offline integration checks for private resume review, Workspace and Telegram."""

import json
from datetime import UTC, datetime, timedelta
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from app.api import browser, telegram
from app.core.auth import get_current_admin
from app.db.session import get_db_session
from app.services import career_resume, gmail_monitor


def sample_pdf():
    pdf = PdfWriter()
    page = pdf.add_blank_page(width=600, height=800)
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
    )
    stream = DecodedStreamObject()
    stream.set_data(
        b"BT /F1 12 Tf 20 700 Td (Test Developer - Python and React - Bengaluru - person@example.org) Tj ET"
    )
    page[NameObject("/Contents")] = stream
    buf = BytesIO()
    pdf.write(buf)
    return buf.getvalue()


async def test_private_resume_review(monkeypatch):
    app = FastAPI()
    app.include_router(browser.router)
    db = AsyncMock()
    app.dependency_overrides[get_db_session] = lambda: db
    app.dependency_overrides[get_current_admin] = lambda: None
    mock = AsyncMock(
        return_value={
            "text": json.dumps(
                {
                    "fullName": "Test Developer",
                    "skills": ["React", "UnlistedSkill"],
                    "location": "Bengaluru",
                    "roles": [{"title": "Frontend developer", "reason": "React experience"}],
                }
            )
        }
    )
    monkeypatch.setattr(career_resume, "call_llm", mock)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        url = "/api/browser/candidate-profile/resume"
        files = {"file": ("resume.pdf", sample_pdf(), "application/pdf")}
        assert (await client.post(url, files=files)).status_code == 401
        app.dependency_overrides[get_current_admin] = object
        assert (await client.post(url, files=files)).status_code == 400
        assert (
            await client.post(
                url,
                files={"file": ("invalid.pdf", b"bad")},
                data={"consentExternalProcessing": "true"},
            )
        ).status_code == 422
        result = (
            await client.post(
                url,
                files=files,
                data={"consentExternalProcessing": "true"},
            )
        ).json()
        assert result["fields"] == {
            "fullName": "Test Developer",
            "skills": "React",
            "location": "Bengaluru",
            "email": "person@example.org",
        }
        assert result["roles"][0]["reason"] == "React experience"
        assert "person@example.org" not in mock.await_args.kwargs["user_prompt"]
        db.commit.assert_not_awaited()


async def test_telegram_inbound_and_outbound(monkeypatch):
    app = FastAPI()
    app.include_router(telegram.router)
    app.dependency_overrides[get_db_session] = object
    app.dependency_overrides[get_current_admin] = lambda: None
    monkeypatch.setattr(
        telegram,
        "resolve_many_secrets",
        AsyncMock(
            return_value={
                "telegram_bot": "fake",
                "telegram_chat": "12",
                "telegram_webhook": "sample_webhook_secret",
            }
        ),
    )
    send = AsyncMock(return_value={"message_id": 5})
    monkeypatch.setattr(telegram, "telegram", send)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.get("/api/telegram/status")).status_code == 401
        url = "/api/telegram/webhook"
        update = {
            "message": {
                "chat": {"type": "private", "id": 12},
                "from": {"id": 12},
                "text": "/status",
            }
        }
        assert (await client.post(url, json=update)).status_code == 401
        headers = {"X-Telegram-Bot-Api-Secret-Token": "sample_webhook_secret"}
        assert (await client.post(url, headers=headers, json=update)).json()[
            "method"
        ] == "sendMessage"
        update["message"]["from"]["id"] = 13
        assert (await client.post(url, headers=headers, json=update)).json()["status"] == "ignored"
        send.assert_not_awaited()
        app.dependency_overrides[get_current_admin] = object
        monkeypatch.setattr(telegram, "verified_for_owner", AsyncMock(return_value=True))
        assert (await client.post("/api/telegram/send", json={"text": "Test"})).json()["success"]
        assert send.await_args.kwargs["chat_id"] == "12"


async def test_google_prisma_naive_expiry(monkeypatch):
    db = AsyncMock()
    row = SimpleNamespace(
        expiresAt=datetime.now(UTC).replace(tzinfo=None) + timedelta(hours=1),
        encryptedAccessToken="test",
        accessIv="test",
        accessTag="test",
    )
    db.execute.return_value = MagicMock()
    db.execute.return_value.scalar_one_or_none.return_value = row
    monkeypatch.setattr(gmail_monitor, "_auth_secret", lambda: "x" * 32)
    monkeypatch.setattr(gmail_monitor, "decrypt_secret", lambda *a, **kw: "access")
    assert await gmail_monitor.get_valid_google_access_token(db) == ("access", row)
