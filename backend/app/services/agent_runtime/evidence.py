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
        "company.com",
    }
)

_FAKE_PHONE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"(?:\+?1[-.\s]?)?(?:\(?555\)?[-.\s]?)\d{3}[-.\s]?\d{4}"),
    re.compile(r"(?:\+?91[-.\s]?)?98765[-.\s]?43210"),
    re.compile(r"(?:\+?\d{1,3}[-.\s]?)?(?:12345[-.\s]?67890|0123456789)"),
    re.compile(r"\b(\d)\1{7,}\b"),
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
_URL_IN_TEXT_RE = re.compile(r"https?://[^\s)\]>\"']+", re.I)
_PHONE_CLAIM_RE = re.compile(r"(?:\+?\d[\d\s().-]{7,}\d)")
_EMAIL_CLAIM_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")


def compute_evidence_hash(*parts: str) -> str:
    """Compute a deterministic SHA-256 hex digest for immutable evidence records."""
    joined = "\x1f".join(part or "" for part in parts)
    return hashlib.sha256(joined.encode("utf-8")).hexdigest()


def is_placeholder_contact(value: str | int | float | None) -> bool:
    """Return True if an email, URL, or phone looks like a fake/example placeholder."""
    if not isinstance(value, str) or not value.strip():
        return False
    raw = value.strip().lower()
    if "@" in raw:
        domain = raw.rsplit("@", 1)[-1].strip("<>.,; ")
        return domain in _PLACEHOLDER_DOMAINS or domain.endswith((".example", ".invalid", ".test"))
    if raw.startswith(("http://", "https://")):
        parsed = urlparse(raw)
        if parsed.scheme not in {"http", "https"}:
            return True
        host = (parsed.hostname or "").lower()
        return host in _PLACEHOLDER_DOMAINS or host.endswith((".example", ".invalid", ".test"))
    if any(pat.search(raw) for pat in _FAKE_PHONE_PATTERNS):
        return True
    digits = re.sub(r"\D", "", raw)
    if len(digits) >= 8 and len(set(digits)) == 1:
        return True
    return raw in _PLACEHOLDER_DOMAINS or raw.endswith((".example", ".invalid"))


def verify_claim_citations(
    reply: str,
    evidence_by_index: dict[int, dict[str, Any]],
) -> list[str]:
    """Check cited [n] sentences for ungrounded phone/email/number assertions against excerpts."""
    issues: list[str] = []
    if not reply or not evidence_by_index:
        return issues
    for sentence in re.split(r"(?<=[.!?])\s+|\n+", reply):
        indices = [int(n) for n in re.findall(r"\[(\d{1,3})\]", sentence)]
        if not indices:
            continue
        blob = " ".join(
            " ".join(
                str(evidence_by_index.get(idx, {}).get(k) or "")
                for k in ("source_title", "excerpt", "source_url")
            )
            for idx in indices
        )
        blob_digits = re.sub(r"\D", "", blob)
        blob_low = blob.lower()
        for email in _EMAIL_CLAIM_RE.findall(sentence):
            if email.lower() not in blob_low:
                issues.append(f"UNSUPPORTED_EMAIL:{email}")
        for phone in _PHONE_CLAIM_RE.findall(sentence):
            digits = re.sub(r"\D", "", phone)
            if len(digits) >= 8 and digits[-8:] not in blob_digits:
                issues.append("UNSUPPORTED_PHONE")
    return sorted(set(issues))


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
                field_name in {"email", "website", "phone"}
                and is_placeholder_contact(observed.value)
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
    """Audit synthesized reply text for unsubstantiated tool/provider/contact claims.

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

    # Redact placeholder emails, fake phones, and placeholder URLs in prose.
    for match in list(_EMAIL_CLAIM_RE.findall(text)):
        if is_placeholder_contact(match):
            warnings.append("PLACEHOLDER_CONTACT_REDACTED")
            text = text.replace(match, "[redacted-placeholder]")
    for url in list(_URL_IN_TEXT_RE.findall(text)):
        if is_placeholder_contact(url):
            warnings.append("PLACEHOLDER_URL_REDACTED")
            text = text.replace(url, "[redacted-placeholder-url]")
    for phone in list(_PHONE_CLAIM_RE.findall(text)):
        if is_placeholder_contact(phone):
            warnings.append("PLACEHOLDER_PHONE_REDACTED")
            text = text.replace(phone, "[redacted-placeholder-phone]")

    if evidence_by_id:
        indexed = {
            i: ref.model_dump(mode="json") for i, ref in enumerate(evidence_by_id.values(), 1)
        }
        claim_issues = verify_claim_citations(text, indexed)
        warnings.extend(claim_issues)
    return text, sorted(set(warnings))


def evidence_to_dict(ref: EvidenceRef) -> dict[str, Any]:
    """Serialize an EvidenceRef into JSON-safe dict for DB/event persistence."""
    return ref.model_dump(mode="json")


async def persist_evidence_records(
    db: Any,
    *,
    scope: Any,
    run_id: str,
    evidence_refs: list[EvidenceRef],
    task_id: str | None = None,
    tool_call_id: str | None = None,
) -> int:
    """Persist immutable server-owned `JarvisEvidenceRecord` rows for a run/task."""
    from datetime import UTC, datetime

    from app.db.models.base import new_id
    from app.db.models.workflow import JarvisEvidenceRecord

    saved = 0
    for ref in evidence_refs:
        try:
            obs = datetime.fromisoformat(ref.observed_at.replace("Z", "+00:00"))
        except (TypeError, ValueError):
            obs = datetime.now(UTC)
        db.add(
            JarvisEvidenceRecord(
                id=new_id(),
                tenantId=scope.tenant_id,
                ownerId=scope.owner_id,
                runId=run_id,
                taskId=task_id,
                toolCallId=tool_call_id,
                provider=ref.provider,
                sourceKind=ref.source_kind,
                sourceTitle=(ref.source_title or "")[:300],
                sourceUrl=ref.source_url,
                observedAt=obs,
                excerpt=(ref.excerpt or "")[:1000] if ref.excerpt else None,
                fieldIdsJson=list(ref.field_ids or []),
                contentHash=compute_evidence_hash(
                    ref.evidence_id, ref.source_url or "", ref.excerpt or ""
                ),
            )
        )
        saved += 1
    if saved:
        await db.flush()
    return saved
