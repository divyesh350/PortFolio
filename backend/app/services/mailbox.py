"""Scoped thread reads for review and optimistic reply checks."""

import re
from email.utils import parseaddr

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
            params={
                "format": "metadata",
                "metadataHeaders": [
                    "From",
                    "Reply-To",
                    "Subject",
                    "Message-ID",
                    "References",
                    "Auto-Submitted",
                    "List-Id",
                ],
            },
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
    return {
        "threadId": thread,
        "messageId": mid,
        "version": latest["id"],
        "to": address,
        "subject": head.get("subject", ""),
        "references": (head.get("references", "") + " " + mid).strip(),
        "canReply": can,
        "excerpts": [m.get("snippet", "")[:500] for m in msgs[-5:]],
    }
