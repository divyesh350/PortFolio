"""Minimize and redact state sent to external decision providers."""

from __future__ import annotations

import re

from app.core.redaction import redact_secrets

_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_PHONE_RE = re.compile(r"\b(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b")
_SESSION_RE = re.compile(
    r"(?:portfolio_admin_session|__Host-jv_t|session[_-]?token|Bearer)\s*[=:]\s*\S+",
    re.I,
)
_MAX_STATE_CHARS = 6_000


def build_decision_state(
    *,
    user_prompt: str,
    session_summary: str = "",
    agent_hint: str = "",
    tool_names: tuple[str, ...] = (),
) -> str:
    """Compose a compact, redacted state blob for decision models."""
    parts: list[str] = []
    if agent_hint:
        parts.append(f"Requested agent hint: {agent_hint}")
    if tool_names:
        parts.append("Candidate tools: " + ", ".join(tool_names[:12]))
    if session_summary:
        parts.append("Session context (summary): " + session_summary[:800])
    parts.append("User message:")
    parts.append(_sanitize_text(user_prompt))
    body = "\n".join(parts).strip()
    return body[:_MAX_STATE_CHARS]


def _sanitize_text(text: str) -> str:
    if not text:
        return ""
    out = redact_secrets(text.strip())
    out = _EMAIL_RE.sub("[redacted-email]", out)
    out = _PHONE_RE.sub("[redacted-phone]", out)
    out = _SESSION_RE.sub("[redacted-session]", out)
    return out[:4000]
