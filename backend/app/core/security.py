"""
File: security.py
Description: Cryptographic parity layer matching JARVIS v10 Node.js auth & secret encryption.

Responsibilities:
    - Derive 32-byte AES-256-GCM master key via SHA-256(AUTH_SECRET).
    - Encrypt/decrypt ProviderSecret and SessionVaultEntry payloads seamlessly across Node & Python.
    - Sign and verify HS256 JWTs matching the `portfolio_admin_session` cookie contract.
    - Hash and verify `AdminUser.passwordHash` using Node-compatible scrypt (`salt:hex`).
    - Provide SHA-256 constant-time secret and Bearer token verification.

Dependencies:
    - cryptography
    - pyjwt

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import os
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

SESSION_COOKIE_NAME = "portfolio_admin_session"
TENANT_SESSION_COOKIE_NAME = "__Host-jv_t"
OWNER_SESSION_COOKIE_NAME = "__Host-jv_o"
SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7  # 7 days
OWNER_SESSION_MAX_AGE_SECONDS = 60 * 60 * 8  # 8 hours absolute
SCRYPT_N = 16384
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_KEY_LEN = 64
DUMMY_SCRYPT_SALT = "000102030405060708090a0b0c0d0e0f"


@dataclass(frozen=True, slots=True)
class EncryptedPayload:
    """AES-256-GCM encrypted payload matching v10 Prisma `ProviderSecret` columns."""

    ciphertext: str
    iv: str
    auth_tag: str
    last_four: str


@dataclass(frozen=True, slots=True)
class AdminSessionPayload:
    """Decoded claims from `portfolio_admin_session` JWT."""

    sub: str
    email: str
    name: str
    tenant_id: str = "default"
    sid: str = ""
    role: str = "user"


@dataclass(frozen=True, slots=True)
class OwnerSessionPayload:
    """Decoded claims from `__Host-jv_o` Owner HQ JWT."""

    sub: str
    email: str
    name: str
    sid: str
    role: str = "owner"
    amr: tuple[str, ...] = ()


def _resolve_auth_secret(secret_override: str | None = None) -> str:
    secret = (
        secret_override if secret_override is not None else os.getenv("AUTH_SECRET", "")
    ).strip()
    if len(secret) < 32:
        raise ValueError("AUTH_SECRET must be at least 32 characters.")
    return secret


def get_derived_master_key(secret_override: str | None = None) -> bytes:
    """Derive 32-byte encryption key via SHA-256(AUTH_SECRET) matching provider-encryption.ts."""
    secret = _resolve_auth_secret(secret_override)
    return hashlib.sha256(secret.encode("utf-8")).digest()


def derive_tenant_dek(tenant_id: str = "default", secret_override: str | None = None) -> bytes:
    """Derive a per-tenant 32-byte AES-256-GCM key via HKDF-SHA256(AUTH_SECRET, tenantId)."""
    secret = _resolve_auth_secret(secret_override)
    tid = (tenant_id or "default").strip() or "default"
    hkdf = HKDF(
        algorithm=hashes.SHA256(),
        length=32,
        salt=b"jarvis-v12-tenant-dek",
        info=tid.encode("utf-8"),
    )
    return hkdf.derive(secret.encode("utf-8"))


def encrypt_secret(
    plain_text: str,
    secret_override: str | None = None,
    *,
    tenant_id: str | None = None,
) -> EncryptedPayload:
    """Encrypt a plaintext secret with AES-256-GCM (per-tenant HKDF when tenant_id is set)."""
    trimmed = plain_text.strip()
    if not trimmed:
        raise ValueError("Cannot encrypt empty secret.")

    key = (
        derive_tenant_dek(tenant_id, secret_override)
        if tenant_id is not None
        else get_derived_master_key(secret_override)
    )
    iv = os.urandom(12)
    aesgcm = AESGCM(key)
    combined = aesgcm.encrypt(iv, trimmed.encode("utf-8"), None)
    # AESGCM appends the 16-byte authentication tag at the end of the ciphertext.
    ciphertext_bytes, tag_bytes = combined[:-16], combined[-16:]
    last_four = trimmed[-4:] if len(trimmed) > 4 else trimmed

    return EncryptedPayload(
        ciphertext=base64.b64encode(ciphertext_bytes).decode("ascii"),
        iv=base64.b64encode(iv).decode("ascii"),
        auth_tag=base64.b64encode(tag_bytes).decode("ascii"),
        last_four=last_four,
    )


def decrypt_secret(
    ciphertext: str,
    iv: str,
    auth_tag: str,
    secret_override: str | None = None,
    *,
    tenant_id: str | None = None,
) -> str:
    """Decrypt an AES-256-GCM payload (enforces per-tenant HKDF isolation)."""
    iv_bytes = base64.b64decode(iv)
    ct_bytes = base64.b64decode(ciphertext)
    tag_bytes = base64.b64decode(auth_tag)

    if tenant_id is not None:
        tenant_key = derive_tenant_dek(tenant_id, secret_override)
        try:
            plaintext = AESGCM(tenant_key).decrypt(iv_bytes, ct_bytes + tag_bytes, None)
            return plaintext.decode("utf-8")
        except Exception:
            # Allow legacy pre-M4 SHA-256 master key fallback ONLY for the 'default' owner tenant
            if tenant_id != "default":
                raise

    key = get_derived_master_key(secret_override)
    plaintext = AESGCM(key).decrypt(iv_bytes, ct_bytes + tag_bytes, None)
    return plaintext.decode("utf-8")


def hash_password(password: str) -> str:
    """Hash password with Node-compatible scrypt (`saltHex:derivedHex`)."""
    salt = os.urandom(16).hex()
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt.encode("utf-8"),
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        dklen=SCRYPT_KEY_LEN,
    )
    return f"{salt}:{derived.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify password against `salt:hex` scrypt hash in constant time."""
    if ":" not in stored_hash:
        return False
    salt, key_hex = stored_hash.split(":", 1)
    if not salt or not key_hex:
        return False
    try:
        stored_key = bytes.fromhex(key_hex)
    except ValueError:
        return False

    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt.encode("utf-8"),
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        dklen=SCRYPT_KEY_LEN,
    )
    if len(stored_key) != len(derived):
        return False
    return hmac.compare_digest(stored_key, derived)


def verify_password_constant_time(password: str, stored_hash: str | None) -> bool:
    """Equalize scrypt timing even when user account is missing."""
    if not stored_hash:
        hashlib.scrypt(
            password.encode("utf-8"),
            salt=DUMMY_SCRYPT_SALT.encode("utf-8"),
            n=SCRYPT_N,
            r=SCRYPT_R,
            p=SCRYPT_P,
            dklen=SCRYPT_KEY_LEN,
        )
        return False
    return verify_password(password, stored_hash)


def create_session_token(
    payload: AdminSessionPayload,
    secret_override: str | None = None,
    *,
    max_age_seconds: int = SESSION_MAX_AGE_SECONDS,
) -> str:
    """Issue HS256 JWT matching `portfolio_admin_session` cookie contract."""
    secret = _resolve_auth_secret(secret_override)
    now = datetime.now(UTC)
    claims: dict[str, Any] = {
        "sub": payload.sub,
        "email": payload.email,
        "name": payload.name,
        "tenantId": payload.tenant_id or "default",
        "role": (payload.role or "user").strip().lower() or "user",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=max_age_seconds)).timestamp()),
    }
    if payload.sid:
        claims["sid"] = payload.sid
    return jwt.encode(claims, secret, algorithm="HS256")


def verify_session_token(
    token: str,
    secret_override: str | None = None,
) -> AdminSessionPayload | None:
    """Verify HS256 `portfolio_admin_session` token and extract admin claims."""
    if not token:
        return None
    try:
        secret = _resolve_auth_secret(secret_override)
        decoded = jwt.decode(token, secret, algorithms=["HS256"])
    except (jwt.PyJWTError, ValueError):
        return None

    sub = decoded.get("sub")
    email = decoded.get("email")
    name = decoded.get("name")
    if not all(isinstance(v, str) and v for v in (sub, email, name)):
        return None
    raw_tid = decoded.get("tenantId")
    tenant_id = raw_tid.strip() if isinstance(raw_tid, str) and raw_tid.strip() else "default"
    sid = decoded.get("sid") if isinstance(decoded.get("sid"), str) else ""
    role = decoded.get("role") if isinstance(decoded.get("role"), str) else "user"
    role = role.strip().lower() or "user"
    if role == "user" and tenant_id == "default":
        from app.core.config import get_settings

        admin_email = get_settings().admin_email.strip().lower()
        if admin_email and email.strip().lower() == admin_email:
            role = "owner"
    return AdminSessionPayload(
        sub=sub,
        email=email,
        name=name,
        tenant_id=tenant_id,
        sid=sid,
        role=role,
    )


def create_tenant_token(
    payload: AdminSessionPayload,
    tenant_key: str,
) -> str:
    """Issue v13 tenant JWT (`aud: tenant`) signed with TENANT_JWT_KEY."""
    secret = _resolve_auth_secret(tenant_key)
    now = datetime.now(UTC)
    claims: dict[str, Any] = {
        "sub": payload.sub,
        "email": payload.email,
        "name": payload.name,
        "tenantId": payload.tenant_id or "default",
        "sid": payload.sid,
        "role": payload.role or "user",
        "aud": "tenant",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=SESSION_MAX_AGE_SECONDS)).timestamp()),
    }
    return jwt.encode(claims, secret, algorithm="HS256")


def verify_tenant_token(
    token: str,
    tenant_key: str,
) -> AdminSessionPayload | None:
    """Verify v13 tenant JWT (`aud: tenant`) using TENANT_JWT_KEY."""
    if not token:
        return None
    try:
        secret = _resolve_auth_secret(tenant_key)
        decoded = jwt.decode(
            token,
            secret,
            algorithms=["HS256"],
            audience="tenant",
        )
    except (jwt.PyJWTError, ValueError):
        return None

    sub = decoded.get("sub")
    email = decoded.get("email")
    name = decoded.get("name")
    if not all(isinstance(v, str) and v for v in (sub, email, name)):
        return None
    raw_tid = decoded.get("tenantId")
    tenant_id = raw_tid.strip() if isinstance(raw_tid, str) and raw_tid.strip() else "default"
    sid = decoded.get("sid") if isinstance(decoded.get("sid"), str) else ""
    role = decoded.get("role") if isinstance(decoded.get("role"), str) else "user"
    return AdminSessionPayload(
        sub=sub,
        email=email,
        name=name,
        tenant_id=tenant_id,
        sid=sid,
        role=role,
    )


def create_owner_token(
    payload: OwnerSessionPayload,
    owner_key: str,
) -> str:
    """Issue v13 owner JWT (`aud: owner`, 8h absolute TTL) signed with OWNER_JWT_KEY."""
    secret = _resolve_auth_secret(owner_key)
    now = datetime.now(UTC)
    claims: dict[str, Any] = {
        "sub": payload.sub,
        "email": payload.email,
        "name": payload.name,
        "sid": payload.sid,
        "role": "owner",
        "aud": "owner",
        "amr": list(payload.amr),
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=OWNER_SESSION_MAX_AGE_SECONDS)).timestamp()),
    }
    return jwt.encode(claims, secret, algorithm="HS256")


def verify_owner_token(
    token: str,
    owner_key: str,
) -> OwnerSessionPayload | None:
    """Verify v13 owner JWT (`aud: owner`) using OWNER_JWT_KEY."""
    if not token:
        return None
    try:
        secret = _resolve_auth_secret(owner_key)
        decoded = jwt.decode(
            token,
            secret,
            algorithms=["HS256"],
            audience="owner",
        )
    except (jwt.PyJWTError, ValueError):
        return None

    sub = decoded.get("sub")
    email = decoded.get("email")
    name = decoded.get("name")
    sid = decoded.get("sid")
    role = decoded.get("role")
    if role != "owner" or not all(isinstance(v, str) and v for v in (sub, email, name, sid)):
        return None
    raw_amr = decoded.get("amr")
    amr = tuple(str(x) for x in raw_amr) if isinstance(raw_amr, list) else ()
    return OwnerSessionPayload(
        sub=sub,
        email=email,
        name=name,
        sid=sid,
        role="owner",
        amr=amr,
    )


def verify_constant_time_secret(provided: str | None, expected: str | None) -> bool:
    """Compare two secrets in constant time using fixed SHA-256 digests."""
    a = (provided or "").strip()
    b = (expected or "").strip()
    if not a or not b:
        return False
    digest_a = hashlib.sha256(a.encode("utf-8")).digest()
    digest_b = hashlib.sha256(b.encode("utf-8")).digest()
    return hmac.compare_digest(digest_a, digest_b)


def verify_bearer_secret(auth_header: str | None, expected: str | None) -> bool:
    """Extract and verify `Authorization: Bearer <token>` in constant time."""
    if not auth_header or not auth_header.startswith("Bearer "):
        return False
    token = auth_header[7:].strip()
    return verify_constant_time_secret(token, expected)
