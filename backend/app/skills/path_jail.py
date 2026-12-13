"""Path jail for tenant vault reads/writes under 90-Skills and router files."""

from __future__ import annotations

import os
from pathlib import Path

from app.core.config import get_settings
from app.obsidian.vault_service import resolve_tenant_vault_root


class VaultPathJailError(ValueError):
    pass


def resolve_jailed_path(
    rel_path: str,
    *,
    tenant_id: str,
    must_exist: bool = False,
) -> Path:
    """Resolve a relative vault path and assert it stays inside the tenant root."""
    clean = rel_path.replace("\\", "/").lstrip("/")
    if clean.startswith("/") or ".." in clean.split("/"):
        raise VaultPathJailError("Path traversal rejected.")

    root = resolve_tenant_vault_root(get_settings().obsidian_vault_path, tenant_id).resolve()
    target = (root / clean).resolve()
    try:
        target.relative_to(root)
    except ValueError as exc:
        raise VaultPathJailError("Path outside tenant vault.") from exc

    real_root = os.path.realpath(str(root))
    real_target = os.path.realpath(str(target))
    if not real_target.startswith(real_root):
        raise VaultPathJailError("Symlink escape rejected.")

    if must_exist and not target.is_file():
        raise VaultPathJailError("File not found.")
    return target


def assert_skill_reference(slug: str, rel_path: str, *, tenant_id: str) -> Path:
    """Only allow reads from 90-Skills/<slug>/…"""
    norm = rel_path.replace("\\", "/").lstrip("/")
    if norm.startswith("/") or ".." in norm.split("/"):
        raise VaultPathJailError("Reference path traversal rejected.")
    vault_rel = f"90-Skills/{slug}/{norm}"
    return resolve_jailed_path(vault_rel, tenant_id=tenant_id, must_exist=True)
