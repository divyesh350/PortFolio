"""
File: redaction.py
Description: Secret, credential URI, OTP, and cloud browser live-URL redactor.

Responsibilities:
    - Strip API keys, Bearer tokens, connection strings, OTPs, and cloud browser URLs
      before logging, error reporting, or outbound LLM/Telegram dispatch.

Dependencies:
    - re

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import re

_REDACTION_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"Bearer\s+[a-zA-Z0-9_\-.]{15,}", re.IGNORECASE), "Bearer [REDACTED_TOKEN]"),
    (re.compile(r"(?:postgres(?:ql)?|redis(?:s)?)://[^\s'\"`]+", re.IGNORECASE), "[REDACTED_URI]"),
    (re.compile(r"\bsk-(?:or-v1-)?[a-zA-Z0-9_\-]{20,}\b"), "[REDACTED_API_KEY]"),
    (re.compile(r"\bgsk_[a-zA-Z0-9]{20,}\b"), "[REDACTED_API_KEY]"),
    (re.compile(r"\bAIzaSy[a-zA-Z0-9_\-]{25,50}\b"), "[REDACTED_API_KEY]"),
    (re.compile(r"\bsk-ant-[a-zA-Z0-9_\-]{20,}\b"), "[REDACTED_API_KEY]"),
    (re.compile(r"\bnvapi-[a-zA-Z0-9_\-]{20,}\b"), "[REDACTED_API_KEY]"),
    (re.compile(r"\b(?:ghp_[a-zA-Z0-9]{36}|github_pat_[a-zA-Z0-9_]{50,})\b"), "[REDACTED_API_KEY]"),
    (
        re.compile(
            r"(api[_-]?key|secret[_-]?key|auth[_-]?token|access[_-]?token|password)"
            r"[\s:=]+(['\"]?)([a-zA-Z0-9_\-.]{16,})\2",
            re.IGNORECASE,
        ),
        r"\1: [REDACTED_SECRET]",
    ),
    (
        re.compile(
            r"(otp|one[ -]?time[ -]?password|verification[ -]?code|auth[ -]?code)"
            r"[\s:=]+(['\"]?)([0-9]{4,8})\2",
            re.IGNORECASE,
        ),
        r"\1: [REDACTED_OTP]",
    ),
    (re.compile(r"\b(code\s+is\s+|otp\s+is\s+)([0-9]{4,8})\b", re.IGNORECASE), r"\1[REDACTED_OTP]"),
    (
        re.compile(
            r"https?://[^\s)'\"]*(?:browserless\.io|onkernel\.com|kernel\.sh|anchorbrowser\.io)[^\s)'\"]*",
            re.IGNORECASE,
        ),
        "[REDACTED_LIVE_URL]",
    ),
]


def redact_secrets(text: str) -> str:
    """Sanitize secrets, URIs, OTPs, and live browser URLs from plain text."""
    if not text:
        return ""
    sanitized = text
    for pattern, replacement in _REDACTION_PATTERNS:
        sanitized = pattern.sub(replacement, sanitized)
    return sanitized
