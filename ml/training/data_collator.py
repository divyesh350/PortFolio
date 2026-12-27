"""
File: data_collator.py
Description: Qwen3 chat-template formatting (non-thinking mode by default) and
             verified assistant-only loss masking helpers for JARVIS Core SFT.

Responsibilities:
    - Render ChatML messages using the tokenizer's native chat template with
      `enable_thinking=False` (plus a deterministic pure-Python fallback for CPU tests).
    - Compute token labels with `-100` on every non-assistant token so loss trains
      strictly on assistant responses (including multi-turn conversations).
    - Verify masking correctness before launching GPU training.
    - Estimate full 20,000-example training time from measured smoke-test throughput.

Dependencies:
    - Pure Python standard library (no torch/transformers required for CPU verification)

Used by:
    - ml/training/train_qlora.py
    - ml/notebooks/train_jarvis_core.ipynb
    - ml/tests/test_data_collator.py

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

IGNORE_INDEX = -100
ASSISTANT_MARKER = "<|im_start|>assistant\n"
IM_END_MARKER = "<|im_end|>"
EMPTY_THINK_PREFIX = "<think>\n\n</think>\n\n"


@dataclass(frozen=True, slots=True)
class MaskingStats:
    """Audit summary of assistant-only loss masking for one tokenized example."""

    total_tokens: int
    supervised_tokens: int
    masked_tokens: int
    assistant_spans: int
    supervised_ratio: float


def render_qwen3_chat_fallback(
    messages: list[dict[str, str]],
    *,
    enable_thinking: bool = False,
    add_generation_prompt: bool = False,
) -> str:
    """Deterministic Qwen3 ChatML renderer used in CPU tests when HF tokenizer is absent."""
    parts: list[str] = []
    for msg in messages:
        role = msg["role"]
        content = msg.get("content", "")
        if role == "assistant" and not enable_thinking and not content.startswith("<think>"):
            content = f"{content}"
        parts.append(f"<|im_start|>{role}\n{content}{IM_END_MARKER}\n")
    if add_generation_prompt:
        parts.append(ASSISTANT_MARKER)
        if not enable_thinking:
            parts.append(EMPTY_THINK_PREFIX)
    return "".join(parts)


def render_with_tokenizer(
    tokenizer: Any,
    messages: list[dict[str, str]],
    *,
    enable_thinking: bool = False,
    add_generation_prompt: bool = False,
) -> str:
    """Use the model's native Qwen3 `apply_chat_template` preserving original template."""
    try:
        return str(
            tokenizer.apply_chat_template(
                messages,
                tokenize=False,
                add_generation_prompt=add_generation_prompt,
                enable_thinking=enable_thinking,
            )
        )
    except TypeError:
        # Older transformers versions may not accept enable_thinking kwarg
        return str(
            tokenizer.apply_chat_template(
                messages,
                tokenize=False,
                add_generation_prompt=add_generation_prompt,
            )
        )


def build_assistant_only_labels(
    input_ids: list[int],
    assistant_start_seq: list[int],
    im_end_id: int,
    *,
    supervise_last_turn_only: bool = False,
) -> tuple[list[int], MaskingStats]:
    """Mask every non-assistant token with `-100` so loss applies only to assistant turns.

    Scans `input_ids` for exact occurrences of `assistant_start_seq` (the tokenized
    `<|im_start|>assistant\\n` header) and supervises tokens strictly after the header
    through and including `im_end_id`.
    """
    n = len(input_ids)
    m = len(assistant_start_seq)
    labels = [IGNORE_INDEX] * n
    if n == 0 or m == 0:
        return labels, MaskingStats(n, 0, n, 0, 0.0)

    spans: list[tuple[int, int]] = []
    i = 0
    while i <= n - m:
        if input_ids[i : i + m] == assistant_start_seq:
            start = i + m
            end = start
            while end < n and input_ids[end] != im_end_id:
                end += 1
            if end < n:
                end += 1  # Include <|im_end|> so the model learns to stop cleanly
            spans.append((start, end))
            i = end
        else:
            i += 1

    target_spans = spans[-1:] if (supervise_last_turn_only and spans) else spans
    for start, end in target_spans:
        for idx in range(start, end):
            labels[idx] = input_ids[idx]

    supervised = sum(1 for v in labels if v != IGNORE_INDEX)
    masked = n - supervised
    return (
        labels,
        MaskingStats(
            total_tokens=n,
            supervised_tokens=supervised,
            masked_tokens=masked,
            assistant_spans=len(target_spans),
            supervised_ratio=round(supervised / max(1, n), 4),
        ),
    )


def estimate_full_training_time(
    *,
    smoke_samples: int,
    smoke_elapsed_seconds: float,
    full_train_samples: int = 20_000,
    num_epochs: int = 2,
    overhead_factor: float = 1.15,
) -> dict[str, float]:
    """Extrapolate full training wall-clock time from measured smoke-test throughput."""
    if smoke_samples <= 0 or smoke_elapsed_seconds <= 0:
        raise ValueError("smoke_samples and smoke_elapsed_seconds must be positive")
    samples_per_sec = smoke_samples / smoke_elapsed_seconds
    total_examples_seen = full_train_samples * num_epochs
    raw_seconds = total_examples_seen / samples_per_sec
    estimated_seconds = raw_seconds * overhead_factor
    return {
        "measured_samples_per_sec": round(samples_per_sec, 4),
        "total_examples_seen": float(total_examples_seen),
        "estimated_seconds": round(estimated_seconds, 1),
        "estimated_minutes": round(estimated_seconds / 60.0, 2),
        "estimated_hours": round(estimated_seconds / 3600.0, 3),
        "overhead_factor": overhead_factor,
    }
