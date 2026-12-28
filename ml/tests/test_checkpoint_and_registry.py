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


def test_registry_promote_gate_and_rollback(tmp_path: Path) -> None:
    reg = ModelRegistry(tmp_path)
    reg.register("v1", {"sha256": "aaa"})
    reg.register("v2", {"sha256": "bbb"})

    with pytest.raises(RuntimeError):
        reg.promote("v1", eval_gate_passed=False)

    reg.promote("v1", eval_gate_passed=True)
    reg.promote("v2", eval_gate_passed=True)
    assert reg.active()["sha256"] == "bbb"

    reg.rollback()
    assert reg.active()["sha256"] == "aaa"


def test_hf_upload_blocked_without_approval(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError, match="Upload blocked"):
        upload_to_private_hf_repo(artifact_dir=tmp_path, repo_id="user/private-repo", approved=False)
