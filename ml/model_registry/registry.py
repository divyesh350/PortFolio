"""
File: registry.py
Description: Local version registry, SHA-256 verification, atomic promote/rollback
             pointer management, and approval-gated private Hugging Face upload helper.

Responsibilities:
    - Register JARVIS Core GGUF versions with manifest metadata & SHA-256 checksums.
    - Verify artifact integrity before promotion or production download.
    - Atomically promote a version and roll back to the previous known-good version.
    - Guard external uploads behind explicit approval and environment token (`HF_TOKEN`).

Dependencies:
    - Pure Python standard library (`huggingface_hub` only on upload)

Used by:
    - ml/notebooks/train_jarvis_core.ipynb
    - ml/tests/test_checkpoint_and_registry.py

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import json
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ml.quantization.convert_and_quantize import compute_sha256


class ModelRegistry:
    """Lightweight JSON-backed version registry for JARVIS Core artifacts."""

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.index_path = self.root / "registry.json"

    def _load(self) -> dict[str, Any]:
        if not self.index_path.is_file():
            return {"active_version": None, "history": [], "versions": {}}
        return json.loads(self.index_path.read_text(encoding="utf-8"))

    def _save(self, data: dict[str, Any]) -> None:
        tmp = self.index_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        tmp.replace(self.index_path)

    def register(self, version: str, manifest: dict[str, Any]) -> None:
        data = self._load()
        data["versions"][version] = {
            **manifest,
            "registered_at": datetime.now(UTC).isoformat(),
        }
        self._save(data)

    def promote(self, version: str, *, eval_gate_passed: bool) -> dict[str, Any]:
        if not eval_gate_passed:
            raise RuntimeError(f"Refusing to promote '{version}': evaluation promotion gate did not pass.")
        data = self._load()
        if version not in data["versions"]:
            raise KeyError(f"Unknown model version: {version}")
        prev = data.get("active_version")
        if prev and prev != version:
            data["history"].append(prev)
        data["active_version"] = version
        self._save(data)
        return data

    def rollback(self) -> dict[str, Any]:
        data = self._load()
        if not data.get("history"):
            raise RuntimeError("No previous model version available to roll back to.")
        previous = data["history"].pop()
        data["active_version"] = previous
        self._save(data)
        return data

    def active(self) -> dict[str, Any] | None:
        data = self._load()
        ver = data.get("active_version")
        return data["versions"].get(ver) if ver else None


def verify_artifact_checksum(artifact_path: str | Path, expected_sha256: str) -> bool:
    """Return True iff artifact SHA-256 matches expected checksum exactly."""
    actual = compute_sha256(artifact_path)
    return actual.lower() == expected_sha256.strip().lower()


def upload_to_private_hf_repo(
    *,
    artifact_dir: Path,
    repo_id: str,
    approved: bool = False,
    token_env: str = "HF_TOKEN",
) -> str:
    """Upload GGUF + manifest + model card to a private HF repository only when approved."""
    if not approved:
        raise RuntimeError(
            "Upload blocked: set approved=True only after reviewing eval metrics and confirming upload."
        )
    token = os.environ.get(token_env, "").strip()
    if not token:
        raise RuntimeError(f"Missing Hugging Face token in env var '{token_env}'.")

    from huggingface_hub import HfApi

    api = HfApi(token=token)
    api.create_repo(repo_id=repo_id, repo_type="model", private=True, exist_ok=True)
    api.upload_folder(
        folder_path=str(artifact_dir),
        repo_id=repo_id,
        repo_type="model",
        commit_message="Upload JARVIS Core quantized GGUF artifact and manifest",
    )
    return f"https://huggingface.co/{repo_id}"
