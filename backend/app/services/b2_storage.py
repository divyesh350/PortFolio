"""
File: b2_storage.py
Description: Async-friendly Backblaze B2 private S3 storage helpers matching v10 `b2-client.ts`.

Responsibilities:
    - Build traversal-safe B2 keys for resumes, brain docs, job proofs, and training artifacts.
    - Upload, download, presign, and delete B2 objects without ACL headers.

Dependencies:
    - boto3

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass
from typing import Any

import boto3
from botocore.config import Config as BotoConfig
from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_current_tenant_id
from app.services.secrets import resolve_many_secrets

B2_KEYS = ["b2_endpoint", "b2_region", "b2_bucket", "b2_key_id", "b2_app_key"]


def tenant_b2_key(key: str, *, tenant_id: str | None = None) -> str:
    """Prefix Backblaze B2 object keys with `tenants/{tenantId}/` for multi-tenant isolation."""
    tid = (tenant_id or get_current_tenant_id()).strip() or "default"
    clean = key.lstrip("/")
    if clean.startswith(f"tenants/{tid}/"):
        return clean
    if tid == "default":
        return clean
    return f"tenants/{tid}/{clean}"


@dataclass(frozen=True, slots=True)
class B2Settings:
    """Resolved Backblaze B2 configuration."""

    endpoint: str
    region: str
    bucket: str
    key_id: str
    app_key: str


def build_resume_b2_key(version: int) -> str:
    """Build deterministic B2 key matching `buildResumeB2Key()`."""
    safe_version = max(1, int(version))
    return f"resumes/v{safe_version}/Divyesh-Bakaraniya-Resume.pdf"


def sanitize_b2_filename(file_name: str) -> str:
    """Sanitize filename to prevent traversal or unsafe S3 characters."""
    base = file_name.replace("\\", "/").split("/")[-1].strip()
    cleaned = re.sub(r"\.\.+", ".", base)
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "-", cleaned)
    cleaned = re.sub(r"-+", "-", cleaned).strip("-")
    if not cleaned or cleaned in (".", ".."):
        return "document.bin"
    return cleaned[:140]


async def resolve_b2_settings(db: AsyncSession | None) -> B2Settings | None:
    """Resolve B2 settings from ProviderSecret with env fallback."""
    vals = await resolve_many_secrets(db, B2_KEYS)
    if not all(vals.get(k) for k in B2_KEYS):
        return None
    return B2Settings(
        endpoint=str(vals["b2_endpoint"]),
        region=str(vals["b2_region"]),
        bucket=str(vals["b2_bucket"]),
        key_id=str(vals["b2_key_id"]),
        app_key=str(vals["b2_app_key"]),
    )


def _client_from_settings(cfg: B2Settings) -> Any:
    return boto3.client(
        "s3",
        endpoint_url=cfg.endpoint,
        region_name=cfg.region,
        aws_access_key_id=cfg.key_id,
        aws_secret_access_key=cfg.app_key,
        config=BotoConfig(signature_version="s3v4"),
    )


async def upload_b2_bytes(
    cfg: B2Settings,
    key: str,
    body: bytes,
    content_type: str = "application/octet-stream",
) -> None:
    """Upload bytes to private B2 bucket without ACL headers."""

    def _put() -> None:
        s3 = _client_from_settings(cfg)
        s3.put_object(Bucket=cfg.bucket, Key=key, Body=body, ContentType=content_type)

    await asyncio.to_thread(_put)


async def get_b2_bytes(cfg: B2Settings, key: str) -> bytes | None:
    """Fetch object bytes from B2 bucket."""

    def _get() -> bytes | None:
        s3 = _client_from_settings(cfg)
        try:
            obj = s3.get_object(Bucket=cfg.bucket, Key=key)
            return bytes(obj["Body"].read())
        except (BotoCoreError, ClientError, OSError):
            return None

    return await asyncio.to_thread(_get)


async def delete_b2_object(cfg: B2Settings, key: str) -> None:
    """Delete an object from B2 bucket."""

    def _delete() -> None:
        s3 = _client_from_settings(cfg)
        s3.delete_object(Bucket=cfg.bucket, Key=key)

    await asyncio.to_thread(_delete)


async def test_b2_connection(cfg: B2Settings) -> bool:
    """Verify bucket access via HeadBucket."""

    def _head() -> bool:
        s3 = _client_from_settings(cfg)
        s3.head_bucket(Bucket=cfg.bucket)
        return True

    return await asyncio.to_thread(_head)
