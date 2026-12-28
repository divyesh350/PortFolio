"""
File: evidence.py
Description: Server-owned evidence ledger validation and lead grounding checks.

Responsibilities:
    - Validate that EvidenceRef IDs belong to the current run/account and match provider proof.
    - Filter/sanitize LeadCandidate records so unsupported contact details or unverified
      websites are never presented as facts (PRD §6.1).
    - Detect unsubstantiated source claims in synthesized assistant replies without injecting
      misleading "Places was not retrieved." prefixes into honest answers.

Dependencies:
    - app.services.agent_runtime.contracts

Used by:
    - agent_runtime/{broker,nodes/finalize,adapters/research}.py
    - tests/agent_v2/test_grounding.py

Author: Divyesh
Created: 2026-12-28
"""

from __future__ import annotations

import hashlib
import re
from typing import Any
from urllib.parse import urlparse

from app.services.agent_runtime.contracts import EvidenceRef, LeadCandidate

_PLACEHOLDER_DOMAINS: frozenset[str] = frozenset(
    {
        "example.com",
        "example.org",
        "example.net",
        "example.test",
        "test.com",
        "placeholder.com",
        "yourdomain.com",
    }
)

_LEAD_FIELDS: tuple[str, ...] = (
    "name",
    "category",
    "address",
    "phone",
    "email",
    "rating",
    "review_count",
    "website",
)

# Claims that require explicit provider-backed evidence when asserted affirmatively.
_PLACES_AFFIRMATIVE_RE = re.compile(
    r"\b(?:from|via|according\s+to|retrieved\s+from|found\s+on)\s+google\s+places\b",
    re.I,
)
_EMAIL_SENT_RE = re.compile(r"\b(?:i\s+have\s+sent|email\s+sent|successfully\s+sent)\b", re.I)
_PLACES_HONEST_ABSENT_RE = re.compile(
    r"\b(?:not\s+configured|unavailable|not\s+retrieved|failed|couldn'?t\s+reach|no\s+places)\b",
    re.I,
)


def compute_evidence_hash(*parts: str) -> str:
    """Compute a deterministic SHA-256 hex digest for immutable evidence records."""
    joined = "\x1f".join(part or "" for part in parts)
    return hashlib.sha256(joined.encode("utf-8")).hexdigest()


def is_placeholder_contact(value: str | int | float | None) -> bool:
    """Return True if an email or URL uses an example/placeholder domain."""
    if not isinstance(value, str) or not value.strip():
        return False
    raw = value.strip().lower()
    if "@" in raw:
        domain = raw.rsplit("@", 1)[-1].strip("<>.,; ")
        return domain in _PLACEHOLDER_DOMAINS or domain.endswith(".example")
    if raw.startswith(("http://", "https://")):
        host = (urlparse(raw).hostname or "").lower()
        return host in _PLACEHOLDER_DOMAINS or host.endswith(".example")
    return raw in _PLACEHOLDER_DOMAINS or raw.endswith(".example")


def validate_leads(
    candidates: list[LeadCandidate],
    evidence_by_id: dict[str, EvidenceRef],
    *,
    allowed_providers: set[str] | None = None,
) -> list[LeadCandidate]:
    """Keep only category/location-matched leads whose fields map to verified run evidence.

    Fields missing valid evidence IDs or containing placeholder domains are nulled out
    and marked `missing`. `no_site_found` requires at least 2 independent website check refs.
    """
    valid: list[LeadCandidate] = []
    for item in candidates:
        if not (item.location_match and item.category_match):
            continue
        if not item.name.evidence_ids:
            continue

        updated = item.model_copy(deep=True)
        for field_name in _LEAD_FIELDS:
            observed = getattr(updated, field_name)
            refs = [ref for ref in observed.evidence_ids if ref in evidence_by_id]
            if allowed_providers is not None:
                refs = [
                    ref
                    for ref in refs
                    if (evidence_by_id[ref].provider or "").lower() in allowed_providers
                    or evidence_by_id[ref].source_kind in {"web", "browser"}
                ]
            if not refs or (
                field_name in {"email", "website"} and is_placeholder_contact(observed.value)
            ):
                observed.value = None
                observed.evidence_ids = []
                observed.status = "missing"
            else:
                observed.evidence_ids = refs
                if observed.value is not None and observed.status == "missing":
                    observed.status = "verified"

        if not updated.name.value:
            continue

        # Website checks must reference distinct server-recorded evidence IDs.
        distinct_checks = sorted({ref for ref in updated.website_checks if ref in evidence_by_id})
        updated.website_checks = distinct_checks
        if (updated.website_status == "no_site_found" and len(distinct_checks) < 2) or (
            not updated.website.value and updated.website_status == "confirmed_site"
        ):
            updated.website_status = "unverified"

        updated.sources = [
            evidence_by_id[ref]
            for ref in sorted(
                {
                    *distinct_checks,
                    *(ref for f in _LEAD_FIELDS for ref in getattr(updated, f).evidence_ids),
                }
            )
            if ref in evidence_by_id
        ]
        valid.append(updated)
    return valid


def validate_response_claims(
    reply: str,
    *,
    evidence_by_id: dict[str, EvidenceRef],
    executed_providers: set[str],
    has_send_receipt: bool = False,
) -> tuple[str, list[str]]:
    """Audit synthesized reply text for unsubstantiated tool/provider claims.

    Returns `(safe_reply, warnings)` without prepending misleading notices to honest
    "provider unavailable" responses.
    """
    warnings: list[str] = []
    text = reply or ""
    providers_lower = {p.lower() for p in executed_providers if p}
    if (
        _PLACES_AFFIRMATIVE_RE.search(text)
        and not _PLACES_HONEST_ABSENT_RE.search(text)
        and "google_places" not in providers_lower
    ):
        warnings.append("UNVERIFIED_PLACES_CLAIM")
        text = "Note: Google Places was not verified in this run's tool receipts. " + text

    if _EMAIL_SENT_RE.search(text) and not has_send_receipt:
        warnings.append("UNVERIFIED_SEND_CLAIM")
        text = "No email was sent — there is no verified send receipt for this turn."

    # Flag placeholder contact leaks in prose if any sneak past lead DTO filtering.
    for domain in _PLACEHOLDER_DOMAINS:
        if re.search(rf"\b[A-Za-z0-9._%+-]+@{re.escape(domain)}\b", text, re.I):
            warnings.append("PLACEHOLDER_CONTACT_REDACTED")
            text = re.sub(
                rf"\b[A-Za-z0-9._%+-]+@{re.escape(domain)}\b",
                "[redacted-placeholder]",
                text,
                flags=re.I,
            )

    _ = evidence_by_id  # Reserved for citation-level span verification in synthesis.
    return text, warnings


def evidence_to_dict(ref: EvidenceRef) -> dict[str, Any]:
    """Serialize an EvidenceRef into JSON-safe dict for DB/event persistence."""
    return ref.model_dump(mode="json")
