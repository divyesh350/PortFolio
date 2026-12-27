"""
File: merge_and_export.py
Description: Merges trained JARVIS Core LoRA adapters back into the original
             `Qwen/Qwen3-1.7B` base model while preserving the original tokenizer
             and chat template for downstream GGUF conversion.

Responsibilities:
    - Load `Qwen/Qwen3-1.7B` in FP16 (or CPU if GPU VRAM unavailable).
    - Attach LoRA adapter and execute `merge_and_unload()`.
    - Save merged safetensors model + original tokenizer/chat template.
    - Write export metadata JSON for auditability.

Dependencies:
    - torch, transformers, peft (Colab / build runtime only)

Used by:
    - ml/notebooks/train_jarvis_core.ipynb

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from pathlib import Path

ALLOWED_BASE_MODEL = "Qwen/Qwen3-1.7B"


def merge_lora_adapter(
    *,
    base_model_id: str,
    adapter_dir: str | Path,
    output_dir: str | Path,
    device_map: str = "cpu",
) -> Path:
    """Merge LoRA adapter weights into the original base model and persist."""
    if base_model_id != ALLOWED_BASE_MODEL:
        raise ValueError(f"Only '{ALLOWED_BASE_MODEL}' is approved; got '{base_model_id}'.")

    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer

    adapter_path = Path(adapter_dir)
    out_path = Path(output_dir)
    out_path.mkdir(parents=True, exist_ok=True)

    dtype = torch.float16
    tokenizer = AutoTokenizer.from_pretrained(base_model_id, trust_remote_code=False)
    base_model = AutoModelForCausalLM.from_pretrained(
        base_model_id,
        torch_dtype=dtype,
        device_map=device_map,
        low_cpu_mem_usage=True,
        trust_remote_code=False,
    )
    peft_model = PeftModel.from_pretrained(base_model, str(adapter_path))
    merged = peft_model.merge_and_unload()

    merged.save_pretrained(str(out_path), safe_serialization=True)
    tokenizer.save_pretrained(str(out_path))

    meta = {
        "custom_name": "JARVIS Core",
        "base_model_id": base_model_id,
        "adapter_dir": str(adapter_path),
        "merged_dir": str(out_path),
        "dtype": "float16",
        "merged_at": datetime.now(UTC).isoformat(),
    }
    (out_path / "merge_manifest.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(f"Merged JARVIS Core weights saved to {out_path}")
    return out_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Merge LoRA adapters into Qwen/Qwen3-1.7B.")
    parser.add_argument("--base-model", default=ALLOWED_BASE_MODEL)
    parser.add_argument("--adapter-dir", required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--device-map", default="cpu")
    args = parser.parse_args()
    merge_lora_adapter(
        base_model_id=args.base_model,
        adapter_dir=args.adapter_dir,
        output_dir=args.output_dir,
        device_map=args.device_map,
    )


if __name__ == "__main__":
    main()
