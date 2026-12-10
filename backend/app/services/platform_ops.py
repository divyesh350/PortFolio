"""
File: platform_ops.py
Description: Envelope encryption (`PLATFORM_KEK`) and hash-chained `OwnerAuditLog` service for Owner HQ.

Responsibilities:
    - Wrap/unwrap per-secret 32-byte DEKs with `PLATFORM_KEK` (AES-256-GCM).
    - Encrypt/decrypt `PlatformSecret` values without sharing tenant HKDF roots.
    - Append and verify hash-chained `OwnerAuditLog` records.

Dependencies:
    - cryptography
    - sqlalchemy

Author: Divyesh
Created: 2026-12-10
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.models.base import new_id, utc_now
from app.db.models.platform import OwnerAuditLog


@dataclass(frozen=True, slots=True)
class PlatformEnvelope:
    """AES-256-GCM envelope-encrypted secret for `PlatformSecret`."""

    ciphertext: str
    iv: str
    auth_tag: str
    wrapped_dek: str
    key_version: int
    last_four: str


def _derive_kek(kek_override: str | None = None) -> bytes:
    raw = (kek_override if kek_override is not None else get_settings().platform_kek).strip()
    if len(raw) < 32:
        raise ValueError("PLATFORM_KEK must be at least 32 characters.")
    hkdf = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=b"jarvis-v13-platform-kek",
        info=b"platform-secret-envelope",
    )
    return hkdf.derive(raw.encode("utf-8"))


def encrypt_platform_secret(
    plaintext: str,
    *,
    key_version: int = 1,
    kek_override: str | None = None,
) -> PlatformEnvelope:
    """Encrypt a platform secret using a fresh random DEK wrapped by `PLATFORM_KEK`."""
    trimmed = plaintext.strip()
    if not trimmed:
        raise ValueError("Cannot encrypt empty platform secret.")

    kek = _derive_kek(kek_override)
    dek = os.urandom(32)

    data_iv = os.urandom(12)
    data_combined = AESGCM(dek).encrypt(data_iv, trimmed.encode("utf-8"), None)
    ct_bytes, tag_bytes = data_combined[:-16], data_combined[-16:]

    wrap_iv = os.urandom(12)
    wrapped = AESGCM(kek).encrypt(wrap_iv, dek, None)
    wrapped_b64 = base64.b64encode(wrap_iv + wrapped).decode("ascii")

    last_four = trimmed[-4:] if len(trimmed) > 4 else trimmed
    return PlatformEnvelope(
        ciphertext=base64.b64encode(ct_bytes).decode("ascii"),
        iv=base64.b64encode(data_iv).decode("ascii"),
        auth_tag=base64.b64encode(tag_bytes).decode("ascii"),
        wrapped_dek=wrapped_b64,
        key_version=key_version,
        last_four=last_four,
    )


def decrypt_platform_secret(
    envelope: PlatformEnvelope,
    *,
    kek_override: str | None = None,
) -> str:
    """Unwrap DEK with `PLATFORM_KEK` and decrypt `PlatformSecret` plaintext."""
    kek = _derive_kek(kek_override)
    raw_wrapped = base64.b64decode(envelope.wrapped_dek)
    wrap_iv, wrapped_ct = raw_wrapped[:12], raw_wrapped[12:]
    dek = AESGCM(kek).decrypt(wrap_iv, wrapped_ct, None)

    iv_bytes = base64.b64decode(envelope.iv)
    ct_bytes = base64.b64decode(envelope.ciphertext)
    tag_bytes = base64.b64decode(envelope.auth_tag)
    plaintext = AESGCM(dek).decrypt(iv_bytes, ct_bytes + tag_bytes, None)
    return plaintext.decode("utf-8")


def compute_audit_row_hash(
    *,
    prev_hash: str,
    actor: str,
    action: str,
    target: str,
    details_json: dict[str, Any],
    created_at: datetime,
) -> str:
    """Compute deterministic SHA-256 hash linking an `OwnerAuditLog` entry to `prev_hash`."""
    canonical_details = json.dumps(details_json, sort_keys=True, separators=(",", ":"))
    payload = "|".join(
        [
            prev_hash,
            actor,
            action,
            target,
            canonical_details,
            created_at.isoformat(),
        ]
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


async def append_owner_audit_log(
    db: AsyncSession,
    *,
    actor: str,
    action: str,
    target: str = "",
    ip: str = "",
    ua: str = "",
    details_json: dict[str, Any] | None = None,
) -> OwnerAuditLog:
    """Append a hash-chained `OwnerAuditLog` row."""
    latest_stmt = (
        select(OwnerAuditLog.rowHash)
        .order_by(OwnerAuditLog.createdAt.desc(), OwnerAuditLog.id.desc())
        .limit(1)
    )
    prev_hash = (await db.execute(latest_stmt)).scalar_one_or_none() or "GENESIS"
    now = utc_now()
    details = details_json or {}
    row_hash = compute_audit_row_hash(
        prev_hash=prev_hash,
        actor=actor,
        action=action,
        target=target,
        details_json=details,
        created_at=now,
    )
    entry = OwnerAuditLog(
        id=new_id(),
        actor=actor,
        action=action,
        target=target,
        ip=ip,
        ua=ua,
        detailsJson=details,
        prevHash=prev_hash,
        rowHash=row_hash,
        createdAt=now,
    )
    db.add(entry)
    await db.flush()
    return entry


def verify_audit_chain_rows(rows: list[OwnerAuditLog]) -> tuple[bool, int]:
    """Verify hash-chain integrity across ordered `OwnerAuditLog` rows."""
    expected_prev = "GENESIS"
    for idx, row in enumerate(rows):
        if row.prevHash != expected_prev:
            return False, idx
        expected_hash = compute_audit_row_hash(
            prev_hash=row.prevHash,
            actor=row.actor,
            action=row.action,
            target=row.target,
            details_json=row.detailsJson or {},
            created_at=row.createdAt,
        )
        if row.rowHash != expected_hash:
            return False, idx
        expected_prev = row.rowHash
    return True, len(rows)
