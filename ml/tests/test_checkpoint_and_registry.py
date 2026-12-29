"""Unit tests for checkpoint discovery, GGUF header checks, checksums, and registry rollback."""

from __future__ import annotations

import struct
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.model_registry.registry import ModelRegistry, upload_to_private_hf_repo, verify_artifact_checksum
from ml.quantization.convert_and_quantize import compute_sha256, validate_gguf_header
from ml.training.checkpoint_utils import CheckpointState, find_latest_checkpoint, load_checkpoint_state, save_checkpoint_state


def test_find_latest_valid_checkpoint(tmp_path: Path) -> None:
    c1 = tmp_path / "checkpoint-100"
    c1.mkdir()
    (c1 / "trainer_state.json").write_text("{}")
    (c1 / "adapter_model.safetensors").write_bytes(b"ok")

    c2 = tmp_path / "checkpoint-200"
    c2.mkdir()
    (c2 / "trainer_state.json").write_text("{}")
    # Incomplete checkpoint without weights must be ignored

    assert find_latest_checkpoint(tmp_path) == c1
    save_checkpoint_state(
        tmp_path,
        CheckpointState("run1", "Qwen/Qwen3-1.7B", "train.jsonl", str(c1), 100, 0.5, 0.4, ""),
    )
    loaded = load_checkpoint_state(tmp_path)
    assert loaded is not None and loaded["global_step"] == 100


def test_gguf_header_and_sha256(tmp_path: Path) -> None:
    fake = tmp_path / "JARVIS-Core-v1-Q4_K_M.gguf"
    fake.write_bytes(b"GGUF" + struct.pack("<IQQ", 3, 12, 4) + b"\x00" * 32)
    info = validate_gguf_header(fake)
    assert info["valid"] is True and info["version"] == 3
    digest = compute_sha256(fake)
    assert verify_artifact_checksum(fake, digest) is True
    assert verify_artifact_checksum(fake, "0" * 64) is False


def _write_report(
    path: Path,
    *,
    artifact_sha256: str,
    schema_hash: str,
    catalog_contract_hash: str,
    passed: bool = True,
    timestamp: str | None = None,
) -> Path:
    import json
    from datetime import UTC, datetime

    payload = {
        "provenance": {
            "artifact_sha256": artifact_sha256,
            "contract_hash": schema_hash,
            "catalog_contract_hash": catalog_contract_hash,
            "timestamp": timestamp or datetime.now(UTC).isoformat(),
        },
        "promotion_gate": {"passed": passed, "reasons": [] if passed else ["failed"]},
    }
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def test_registry_promote_gate_and_rollback(tmp_path: Path) -> None:
    from datetime import UTC, datetime, timedelta

    reg = ModelRegistry(tmp_path)
    art1 = tmp_path / "v1.gguf"
    art2 = tmp_path / "v2.gguf"
    art1.write_bytes(b"GGUF-v1-bytes")
    art2.write_bytes(b"GGUF-v2-bytes")
    sha1 = compute_sha256(art1)
    sha2 = compute_sha256(art2)
    schema_h = "schema-hash-v2-0001"
    cat_h = "catalog-hash-v2-0001"

    reg.register("v1", {"artifact_sha256": sha1, "artifact_filename": "v1.gguf"})
    reg.register("v2", {"artifact_sha256": sha2, "artifact_filename": "v2.gguf"})

    # Bare boolean self-promotion must be rejected
    with pytest.raises(RuntimeError, match="bare boolean rejected"):
        reg.promote("v1", eval_gate_passed=True)

    # Failed gate report rejected
    bad_rep = _write_report(
        tmp_path / "bad.json",
        artifact_sha256=sha1,
        schema_hash=schema_h,
        catalog_contract_hash=cat_h,
        passed=False,
    )
    with pytest.raises(RuntimeError, match="promotion gate did not pass"):
        reg.promote_profile(
            "v1",
            profile="classify",
            eval_report_path=bad_rep,
            schema_hash=schema_h,
            catalog_contract_hash=cat_h,
            approved_by="divyesh",
            artifact_path=art1,
        )

    # Stale report rejected
    stale_ts = (datetime.now(UTC) - timedelta(days=120)).isoformat()
    stale_rep = _write_report(
        tmp_path / "stale.json",
        artifact_sha256=sha1,
        schema_hash=schema_h,
        catalog_contract_hash=cat_h,
        timestamp=stale_ts,
    )
    with pytest.raises(RuntimeError, match="stale"):
        reg.promote_profile(
            "v1",
            profile="classify",
            eval_report_path=stale_rep,
            schema_hash=schema_h,
            catalog_contract_hash=cat_h,
            approved_by="divyesh",
            artifact_path=art1,
        )

    # Tampered artifact SHA rejected
    good_rep1 = _write_report(
        tmp_path / "good1.json",
        artifact_sha256=sha1,
        schema_hash=schema_h,
        catalog_contract_hash=cat_h,
    )
    with pytest.raises(RuntimeError, match="checksum mismatch"):
        reg.promote_profile(
            "v1",
            profile="classify",
            eval_report_path=good_rep1,
            schema_hash=schema_h,
            catalog_contract_hash=cat_h,
            approved_by="divyesh",
            artifact_path=art2,
        )

    # Valid per-profile promotions + atomic active-manifest.json
    reg.promote_profile(
        "v1",
        profile="classify",
        eval_report_path=good_rep1,
        schema_hash=schema_h,
        catalog_contract_hash=cat_h,
        approved_by="divyesh",
        artifact_path=art1,
        target_status="active",
    )
    good_rep2 = _write_report(
        tmp_path / "good2.json",
        artifact_sha256=sha2,
        schema_hash=schema_h,
        catalog_contract_hash=cat_h,
    )
    reg.promote_profile(
        "v2",
        profile="classify",
        eval_report_path=good_rep2,
        schema_hash=schema_h,
        catalog_contract_hash=cat_h,
        approved_by="divyesh",
        artifact_path=art2,
        target_status="active",
    )
    assert reg.active()["artifact_sha256"] == sha2
    assert reg.active_manifest_path.is_file()

    # Roll back to previous qualified v1
    reg.rollback()
    assert reg.active()["artifact_sha256"] == sha1

    # Rolling back with no remaining qualified version falls back to cloud-only (None)
    reg.rollback()
    assert reg.active() is None
    assert not reg.active_manifest_path.is_file()


def test_registry_mismatch_contract_hash_rejected(tmp_path: Path) -> None:
    reg = ModelRegistry(tmp_path)
    art = tmp_path / "v1.gguf"
    art.write_bytes(b"GGUF-bytes")
    sha = compute_sha256(art)
    reg.register("v1", {"artifact_sha256": sha, "artifact_filename": "v1.gguf"})
    rep = _write_report(
        tmp_path / "rep.json",
        artifact_sha256=sha,
        schema_hash="schema-old",
        catalog_contract_hash="cat-ok",
    )
    with pytest.raises(RuntimeError, match="schema_hash"):
        reg.promote_profile(
            "v1",
            profile="classify",
            eval_report_path=rep,
            schema_hash="schema-new",
            catalog_contract_hash="cat-ok",
            approved_by="divyesh",
            artifact_path=art,
        )


def test_hf_upload_blocked_without_approval(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError, match="Upload blocked"):
        upload_to_private_hf_repo(artifact_dir=tmp_path, repo_id="user/private-repo", approved=False)
