"""Scoped thread reads for review and optimistic reply checks."""

import base64
import binascii
import re
from email.utils import parseaddr
from html.parser import HTMLParser

from fastapi import HTTPException

from app.core.utils import get_http_client
from app.services.workspace_actions import checked

ROOT = "https://gmail.googleapis.com/gmail/v1/users/me"


async def thread_snapshot(token, thread):
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", thread):
        raise HTTPException(422, "Invalid thread")
    obj = checked(
        await get_http_client().get(
            f"{ROOT}/threads/{thread}",
            headers={"Authorization": f"Bearer {token}"},
            params={"format": "full"},
        )
    )
    msgs = obj.get("messages", [])
    if not msgs:
        raise HTTPException(409, "Conversation no longer available")
    latest = msgs[-1]
    head = {h["name"].lower(): h["value"] for h in latest["payload"]["headers"]}
    address = parseaddr(head.get("reply-to") or head.get("from", ""))[1]
    mid = head.get("message-id", "")
    labels = latest.get("labelIds", [])
    can = bool(
        "@" in address
        and re.fullmatch(r"<[^<>\s]+>", mid)
        and not set(labels).intersection({"SENT", "DRAFT", "SPAM", "TRASH"})
        and not head.get("list-id")
        and head.get("auto-submitted", "no") == "no"
        and not re.search("no.?reply|mailer-daemon", address, re.I)
    )
    attachments: list[str] = []
    stack = [latest.get("payload") or {}]
    while stack:
        part = stack.pop()
        filename = str(part.get("filename") or "").strip()
        if filename:
            attachments.append(filename[:200])
        stack.extend(part.get("parts") or [])
    sender = head.get("from", "") or address
    return {
        "threadId": thread,
        "messageId": mid,
        "version": latest["id"],
        "to": address,
        "from": sender,
        "sender": sender,
        "subject": head.get("subject", ""),
        "references": (head.get("references", "") + " " + mid).strip(),
        "canReply": can,
        "excerpts": [m.get("snippet", "")[:500] for m in msgs[-5:]],
        "attachments": attachments,
    }


class _BodyText(HTMLParser):
    """Extract readable text only. No external fetches, URLs, or active markup."""

    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("style", "script", "head"):
            self.hidden += 1
        if tag in ("p", "div", "br", "li", "tr"):
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in ("style", "script", "head"):
            self.hidden = max(0, self.hidden - 1)

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def readable_body(payload: dict) -> str:
    stack = [payload]
    fallback = ""
    while stack:
        part = stack.pop()
        if part.get("filename"):
            continue
        mime = part.get("mimeType", "")
        if mime.startswith("multipart/"):
            stack.extend(reversed(part.get("parts", [])))
            continue
        raw = part.get("body", {}).get("data", "")
        if not raw or mime not in ("text/plain", "text/html"):
            continue
        try:
            value = base64.urlsafe_b64decode(raw[:524288] + "===").decode("utf-8", errors="replace")
        except (ValueError, binascii.Error):
            continue
        if mime == "text/plain" and value.strip():
            return value.strip()[:100000]
        if not fallback:
            parser = _BodyText()
            parser.feed(value)
            fallback = "".join(parser.parts).strip()
    return fallback[:100000]


async def latest_body(headers, thread: str, version: str) -> str:
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,256}", version):
        raise HTTPException(422, "Invalid message")
    message = checked(
        await get_http_client().get(
            f"{ROOT}/messages/{version}", headers=headers, params={"format": "full"}
        )
    )
    if message.get("threadId") != thread:
        raise HTTPException(409, "Thread changed")
    return readable_body(message.get("payload", {}))


def can_modify(cred) -> bool:
    return bool(
        {"https://www.googleapis.com/auth/gmail.modify", "https://mail.google.com/"}
        & set(cred.scopes or [])
    )


async def execute_message_action(db, cred, headers, data):
    from app.db.models.jarvis import GmailTriageItem
    from app.services.gmail_monitor import inbox_query

    action = data["operation"]
    if action not in ("archive", "read", "trash") or not can_modify(cred):
        raise HTTPException(409, "Reconnect Gmail with message permissions.")
    snap = await thread_snapshot(headers["Authorization"][7:], data["thread"])
    version = snap["version"]
    if version != data["version"] or not re.fullmatch(r"[A-Za-z0-9_-]{1,256}", version):
        raise HTTPException(409, "Conversation changed. Review again.")
    base = f"{ROOT}/messages/{version}"
    if action == "trash":
        response = await get_http_client().post(base + "/trash", headers=headers)
    else:
        response = await get_http_client().post(
            base + "/modify",
            headers=headers,
            json={"removeLabelIds": ["UNREAD" if action == "read" else "INBOX"]},
        )
    result = checked(response)
    if result.get("id") != version:
        raise HTTPException(502, "Message change could not be confirmed. Check Gmail.")
    item = await db.scalar(
        inbox_query().where(
            GmailTriageItem.googleCredentialId == cred.id, GmailTriageItem.gmailMessageId == version
        )
    )
    if item:
        item.status = "resolved"
    return {"ok": True, "operation": action, "messageId": version}
