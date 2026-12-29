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
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from ml.quantization.convert_and_quantize import compute_sha256

ManifestStatus = Literal[
    "disabled",
    "candidate",
    "blocked",
    "shadow",
    "canary",
    "active",
    "degraded",
    "revoked",
]

DEFAULT_MAX_REPORT_AGE_DAYS = 90
ACTIVE_MANIFEST_FILENAME = "active-manifest.json"


class ProfileCertificate(BaseModel):
    """Per-task qualification certificate attached to an ActiveModelManifest."""

    model_config = ConfigDict(extra="forbid")

    profile: str = Field(min_length=1, max_length=64)
    schema_hash: str = Field(min_length=8, max_length=128)
    catalog_contract_hash: str = Field(min_length=8, max_length=128)
    report_ref: str = Field(min_length=1, max_length=512)
    report_sha256: str = Field(min_length=16, max_length=128)
    benchmark_ref: str | None = Field(default=None, max_length=512)
    status: Literal["shadow", "canary", "active", "blocked", "revoked"] = "shadow"
    approved_by: str = Field(min_length=1, max_length=120)
    approved_at: str = Field(min_length=1, max_length=64)
    valid_until: str | None = Field(default=None, max_length=64)


class ActiveModelManifest(BaseModel):
    """Versioned operator-approved manifest consumed by runtime `local_inference`."""

    model_config = ConfigDict(extra="forbid")

    model_id: str = Field(min_length=1, max_length=128)
    base_model: str = Field(default="Qwen/Qwen3-1.7B", min_length=1, max_length=200)
    base_revision: str = Field(default="", max_length=128)
    artifact_sha256: str = Field(min_length=16, max_length=128)
    artifact_filename: str = Field(min_length=1, max_length=256)
    engine_commit: str = Field(default="", max_length=128)
    dataset_hash: str = Field(default="", max_length=128)
    eval_hash: str = Field(default="", max_length=128)
    schema_hash: str = Field(default="", max_length=128)
    prompt_hash: str = Field(default="", max_length=128)
    catalog_contract_hash: str = Field(default="", max_length=128)
    status: ManifestStatus = "candidate"
    context_window: int = Field(default=2048, ge=512, le=8192)
    certified_profiles: list[ProfileCertificate] = Field(default_factory=list)
    report_refs: list[str] = Field(default_factory=list)
    benchmark_ref: str | None = Field(default=None, max_length=512)
    approved_by: str | None = Field(default=None, max_length=120)
    approved_at: str | None = Field(default=None, max_length=64)
    valid_until: str | None = Field(default=None, max_length=64)


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f"{path.suffix}.tmp.{os.getpid()}")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _parse_iso_dt(raw: str | None) -> datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    text = raw.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=UTC)


def _verify_eval_report(
    report_path: Path,
    *,
    expected_sha256: str,
    expected_schema_hash: str,
    expected_catalog_hash: str,
    max_age_days: int,
    now: datetime,
) -> tuple[dict[str, Any], str]:
    if not report_path.is_file():
        raise RuntimeError(f"Evaluation report not found: {report_path}")
    report_bytes_sha = compute_sha256(report_path)
    report = json.loads(report_path.read_text(encoding="utf-8"))
    if not isinstance(report, dict):
        raise RuntimeError("Evaluation report must be a JSON object.")

    gate = report.get("promotion_gate")
    gate_passed = bool(
        (isinstance(gate, dict) and gate.get("passed") is True)
        or (gate is None and report.get("passed") is True)
    )
    if not gate_passed:
        raise RuntimeError("Evaluation report promotion gate did not pass.")

    prov = report.get("provenance") if isinstance(report.get("provenance"), dict) else report
    report_artifact_sha = str(
        prov.get("artifact_sha256") or report.get("artifact_sha256") or ""
    ).strip().lower()
    if not report_artifact_sha or report_artifact_sha != expected_sha256.strip().lower():
        raise RuntimeError(
            "Evaluation report artifact_sha256 does not match registered manifest."
        )

    report_schema_hash = str(
        prov.get("contract_hash")
        or prov.get("schema_hash")
        or report.get("schema_hash")
        or ""
    ).strip().lower()
    if not report_schema_hash or report_schema_hash != expected_schema_hash.strip().lower():
        raise RuntimeError(
            "Evaluation report schema_hash/contract_hash does not match requested profile contract."
        )

    report_catalog_hash = str(
        prov.get("catalog_contract_hash") or report.get("catalog_contract_hash") or ""
    ).strip().lower()
    if not report_catalog_hash or report_catalog_hash != expected_catalog_hash.strip().lower():
        raise RuntimeError(
            "Evaluation report catalog_contract_hash does not match current catalog contract."
        )

    ts = _parse_iso_dt(prov.get("timestamp") or report.get("timestamp"))
    if ts is None:
        raise RuntimeError("Evaluation report is missing a valid ISO-8601 timestamp.")
    if now - ts > timedelta(days=max_age_days):
        raise RuntimeError(
            f"Evaluation report is stale (older than {max_age_days} days)."
        )
    if ts > now + timedelta(minutes=10):
        raise RuntimeError("Evaluation report timestamp is in the future.")

    return report, report_bytes_sha


class ModelRegistry:
    """JSON-backed version registry with verified per-profile certificates."""

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.index_path = self.root / "registry.json"
        self.active_manifest_path = self.root / ACTIVE_MANIFEST_FILENAME

    def _load(self) -> dict[str, Any]:
        if not self.index_path.is_file():
            return {"active_version": None, "history": [], "versions": {}}
        return json.loads(self.index_path.read_text(encoding="utf-8"))

    def _save(self, data: dict[str, Any]) -> None:
        _atomic_write_json(self.index_path, data)

    def register(self, version: str, manifest: dict[str, Any]) -> None:
        data = self._load()
        data["versions"][version] = {
            **manifest,
            "registered_at": datetime.now(UTC).isoformat(),
            "qualified": False,
        }
        self._save(data)

    def promote(
        self,
        version: str,
        *,
        eval_gate_passed: bool = False,
        eval_report_path: str | Path | None = None,
        schema_hash: str | None = None,
        catalog_contract_hash: str | None = None,
        approved_by: str | None = None,
        artifact_path: str | Path | None = None,
        profile: str = "classify",
        max_report_age_days: int = DEFAULT_MAX_REPORT_AGE_DAYS,
    ) -> dict[str, Any]:
        """Promote a version ONLY with verified eval evidence and operator approval.

        A bare caller-supplied `eval_gate_passed=True` is rejected to prevent
        self-promotion bypasses (PRD §D1).
        """
        if not eval_gate_passed:
            raise RuntimeError(
                f"Refusing to promote '{version}': evaluation promotion gate did not pass."
            )
        if not eval_report_path or not approved_by or not schema_hash or not catalog_contract_hash:
            raise RuntimeError(
                f"Refusing to promote '{version}': verified eval_report_path, schema_hash, "
                "catalog_contract_hash, and approved_by are required (bare boolean rejected)."
            )
        return self.promote_profile(
            version,
            profile=profile,
            eval_report_path=eval_report_path,
            schema_hash=schema_hash,
            catalog_contract_hash=catalog_contract_hash,
            approved_by=approved_by,
            artifact_path=artifact_path,
            target_status="active",
            max_report_age_days=max_report_age_days,
        )

    def promote_profile(
        self,
        version: str,
        *,
        profile: str,
        eval_report_path: str | Path,
        schema_hash: str,
        catalog_contract_hash: str,
        approved_by: str,
        artifact_path: str | Path | None = None,
        benchmark_ref: str | None = None,
        target_status: Literal["shadow", "canary", "active"] = "shadow",
        max_report_age_days: int = DEFAULT_MAX_REPORT_AGE_DAYS,
        valid_days: int = 90,
        now: datetime | None = None,
    ) -> dict[str, Any]:
        """Verify artifact hash + eval report + approval and atomically update active manifest."""
        clean_approver = (approved_by or "").strip()
        if not clean_approver:
            raise RuntimeError("approved_by operator identifier is required for promotion.")

        data = self._load()
        if version not in data["versions"]:
            raise KeyError(f"Unknown model version: {version}")

        entry = data["versions"][version]
        if entry.get("status") in ("blocked", "revoked"):
            raise RuntimeError(
                f"Refusing to promote '{version}': status is '{entry.get('status')}'."
            )

        expected_sha = str(entry.get("artifact_sha256") or entry.get("sha256") or "").strip().lower()
        if len(expected_sha) < 16:
            raise RuntimeError(f"Version '{version}' is missing a valid artifact_sha256.")

        if artifact_path is not None:
            if not verify_artifact_checksum(artifact_path, expected_sha):
                raise RuntimeError(
                    f"Artifact checksum mismatch for '{version}': refusing promotion."
                )

        current_time = now or datetime.now(UTC)
        _report, report_sha = _verify_eval_report(
            Path(eval_report_path),
            expected_sha256=expected_sha,
            expected_schema_hash=schema_hash,
            expected_catalog_hash=catalog_contract_hash,
            max_age_days=max_report_age_days,
            now=current_time,
        )

        valid_until = (current_time + timedelta(days=valid_days)).isoformat()
        cert = ProfileCertificate(
            profile=profile,
            schema_hash=schema_hash,
            catalog_contract_hash=catalog_contract_hash,
            report_ref=str(eval_report_path),
            report_sha256=report_sha,
            benchmark_ref=benchmark_ref,
            status=target_status,
            approved_by=clean_approver,
            approved_at=current_time.isoformat(),
            valid_until=valid_until,
        )

        existing_certs = [
            c for c in entry.get("certified_profiles", []) if c.get("profile") != profile
        ]
        existing_certs.append(cert.model_dump())

        entry["certified_profiles"] = existing_certs
        entry["qualified"] = True
        entry["status"] = target_status
        entry["schema_hash"] = schema_hash
        entry["catalog_contract_hash"] = catalog_contract_hash
        entry["approved_by"] = clean_approver
        entry["approved_at"] = current_time.isoformat()
        entry["valid_until"] = valid_until
        if benchmark_ref:
            entry["benchmark_ref"] = benchmark_ref

        prev = data.get("active_version")
        if prev and prev != version:
            prev_entry = data["versions"].get(prev, {})
            if prev_entry.get("qualified") and prev_entry.get("status") not in (
                "blocked",
                "revoked",
            ):
                data["history"].append(prev)
        data["active_version"] = version
        self._save(data)

        active_manifest = ActiveModelManifest(
            model_id=str(entry.get("model_id") or version),
            base_model=str(entry.get("base_model") or "Qwen/Qwen3-1.7B"),
            base_revision=str(entry.get("base_revision") or ""),
            artifact_sha256=expected_sha,
            artifact_filename=str(entry.get("artifact_filename") or f"{version}.gguf"),
            engine_commit=str(entry.get("engine_commit") or ""),
            dataset_hash=str(entry.get("dataset_hash") or ""),
            eval_hash=report_sha,
            schema_hash=schema_hash,
            prompt_hash=str(entry.get("prompt_hash") or ""),
            catalog_contract_hash=catalog_contract_hash,
            status=target_status,
            context_window=int(entry.get("context_window") or 2048),
            certified_profiles=[ProfileCertificate.model_validate(c) for c in existing_certs],
            report_refs=[str(eval_report_path)],
            benchmark_ref=benchmark_ref,
            approved_by=clean_approver,
            approved_at=current_time.isoformat(),
            valid_until=valid_until,
        )
        _atomic_write_json(self.active_manifest_path, active_manifest.model_dump())
        return data

    def rollback(self) -> dict[str, Any]:
        """Roll back strictly to the previous *qualified* version, or cloud-only (None)."""
        data = self._load()
        versions = data.get("versions", {})
        while data.get("history"):
            candidate = data["history"].pop()
            entry = versions.get(candidate)
            if (
                entry
                and entry.get("qualified") is True
                and entry.get("status") not in ("blocked", "revoked")
            ):
                data["active_version"] = candidate
                self._save(data)
                manifest_payload = ActiveModelManifest(
                    model_id=str(entry.get("model_id") or candidate),
                    base_model=str(entry.get("base_model") or "Qwen/Qwen3-1.7B"),
                    base_revision=str(entry.get("base_revision") or ""),
                    artifact_sha256=str(
                        entry.get("artifact_sha256") or entry.get("sha256") or ""
                    ),
                    artifact_filename=str(entry.get("artifact_filename") or f"{candidate}.gguf"),
                    engine_commit=str(entry.get("engine_commit") or ""),
                    dataset_hash=str(entry.get("dataset_hash") or ""),
                    eval_hash=str(entry.get("eval_hash") or ""),
                    schema_hash=str(entry.get("schema_hash") or ""),
                    prompt_hash=str(entry.get("prompt_hash") or ""),
                    catalog_contract_hash=str(entry.get("catalog_contract_hash") or ""),
                    status=entry.get("status", "shadow"),
                    context_window=int(entry.get("context_window") or 2048),
                    certified_profiles=[
                        ProfileCertificate.model_validate(c)
                        for c in entry.get("certified_profiles", [])
                    ],
                    report_refs=list(entry.get("report_refs") or []),
                    benchmark_ref=entry.get("benchmark_ref"),
                    approved_by=entry.get("approved_by"),
                    approved_at=entry.get("approved_at"),
                    valid_until=entry.get("valid_until"),
                )
                _atomic_write_json(self.active_manifest_path, manifest_payload.model_dump())
                return data

        # No previously qualified local model -> safely roll back to cloud-only.
        data["active_version"] = None
        self._save(data)
        if self.active_manifest_path.is_file():
            self.active_manifest_path.unlink()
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
