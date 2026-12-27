"""Unit tests for assistant-only loss masking and throughput ETA estimation."""

from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.training.data_collator import (
    IGNORE_INDEX,
    build_assistant_only_labels,
    estimate_full_training_time,
    render_qwen3_chat_fallback,
)


def test_assistant_only_loss_masks_prompt_and_supervises_reply() -> None:
    # Simulated token sequence: [sys..., START, A, 1, 2, 3, END, USER, 4, 5, START, A, 6, 7, END]
    header = [90, 91]
    im_end = 99
    input_ids = [1, 2, 3, *header, 10, 11, im_end, 20, 21, *header, 30, 31, 32, im_end]

    labels, stats = build_assistant_only_labels(input_ids, header, im_end)
    assert labels[:5] == [IGNORE_INDEX] * 5
    assert labels[5:8] == [10, 11, im_end]
    assert labels[8:12] == [IGNORE_INDEX] * 4
    assert labels[12:] == [30, 31, 32, im_end]
    assert stats.assistant_spans == 2
    assert stats.supervised_tokens == 7
    assert stats.masked_tokens == len(input_ids) - 7


def test_qwen3_fallback_non_thinking_prompt() -> None:
    rendered = render_qwen3_chat_fallback(
        [{"role": "system", "content": "sys"}, {"role": "user", "content": "hi"}],
        enable_thinking=False,
        add_generation_prompt=True,
    )
    assert rendered.endswith("<|im_start|>assistant\n<think>\n\n</think>\n\n")


def test_throughput_eta_estimator() -> None:
    est = estimate_full_training_time(
        smoke_samples=160,
        smoke_elapsed_seconds=80.0,
        full_train_samples=20_000,
        num_epochs=2,
        overhead_factor=1.0,
    )
    assert est["measured_samples_per_sec"] == 2.0
    assert est["estimated_seconds"] == 20_000.0
