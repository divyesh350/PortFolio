"""
File: checkpoint_utils.py
Description: Checkpoint discovery, integrity verification, and atomic resume state
             management for interrupt-safe Google Colab QLoRA training.

Responsibilities:
    - Locate the latest valid `checkpoint-<step>` folder in Drive/local output dir.
    - Verify required trainer/adapter files exist before resuming.
    - Atomically persist and load `training_state.json`.

Dependencies:
    - Pure Python standard library

Used by:
    - ml/training/train_qlora.py
    - ml/notebooks/train_jarvis_core.ipynb
    - ml/tests/test_checkpoint_and_registry.py

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import json
import re
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

_CKPT_RE = re.compile(r"^checkpoint-(\d+)$")
_MIN_REQUIRED_FILES = ("trainer_state.json",)


@dataclass
class CheckpointState:
    """Persistent summary saved alongside checkpoints for clean Colab recovery."""

    run_id: str
    base_model_id: str
    dataset_path: str
    latest_checkpoint: str | None
    global_step: int
    epoch: float
    best_eval_loss: float | None
    updated_at: str
    status: str = "in_progress"  # in_progress | completed | smoke_test_ok


def find_latest_checkpoint(output_dir: str | Path) -> Path | None:
    """Return the highest-step valid `checkpoint-<N>` directory, or None."""
    root = Path(output_dir)
    if not root.is_dir():
        return None

    candidates: list[tuple[int, Path]] = []
    for entry in root.iterdir():
        if not entry.is_dir():
            continue
        match = _CKPT_RE.match(entry.name)
        if not match:
            continue
        step = int(match.group(1))
        has_state = all((entry / req).is_file() for req in _MIN_REQUIRED_FILES)
        has_weights = any(
            (entry / fn).is_file()
            for fn in (
                "adapter_model.safetensors",
                "adapter_model.bin",
                "pytorch_model.bin",
                "model.safetensors",
            )
        )
        if has_state and has_weights:
            candidates.append((step, entry))

    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0], reverse=True)
    return candidates[0][1]


def save_checkpoint_state(output_dir: str | Path, state: CheckpointState) -> Path:
    """Atomically write `training_state.json` so Colab disconnects never corrupt state."""
    root = Path(output_dir)
    root.mkdir(parents=True, exist_ok=True)
    target = root / "training_state.json"
    tmp = root / ".training_state.json.tmp"
    payload = asdict(state)
    payload["updated_at"] = datetime.now(UTC).isoformat()
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    tmp.replace(target)
    return target


def load_checkpoint_state(output_dir: str | Path) -> dict[str, Any] | None:
    """Load persisted training state JSON if present and valid."""
    target = Path(output_dir) / "training_state.json"
    if not target.is_file():
        return None
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except json.JSONDecodeError:
        return None
