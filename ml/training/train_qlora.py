"""
File: train_qlora.py
Description: Reproducible QLoRA supervised fine-tuning script for JARVIS Core
             (`Qwen/Qwen3-1.7B`) targeting NVIDIA T4 16GB on Google Colab.

Responsibilities:
    - Load training hyperparameters from `ml/configs/model_config.yaml`.
    - Enforce `Qwen/Qwen3-1.7B` as the sole approved base model.
    - Prefer Unsloth fast path when compatible, falling back cleanly to Hugging Face
      `transformers` + `peft` + `trl` + `bitsandbytes`.
    - Tokenize with preserved Qwen3 chat template (`enable_thinking=False`) and
      verified assistant-only loss masking.
    - Support `--smoke-test` (100-200 samples), throughput/ETA measurement, checkpoint
      saving every 100 steps, and automatic resume after Colab disconnects.
    - Log GPU VRAM consumption and provide clear OOM recovery guidance.

Dependencies (Colab GPU runtime only — NOT installed on production CPU server):
    - pyyaml, torch, transformers, datasets, peft, trl, bitsandbytes, accelerate
    - optional: unsloth

Used by:
    - ml/notebooks/train_jarvis_core.ipynb

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import random
import sys
import time
from pathlib import Path
from typing import Any

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.training.checkpoint_utils import (
    CheckpointState,
    find_latest_checkpoint,
    save_checkpoint_state,
)
from ml.training.data_collator import (
    ASSISTANT_MARKER,
    IM_END_MARKER,
    build_assistant_only_labels,
    estimate_full_training_time,
    render_with_tokenizer,
)

ALLOWED_BASE_MODEL = "Qwen/Qwen3-1.7B"


def load_config(path: str | Path) -> dict[str, Any]:
    cfg = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    base_model = cfg["model"]["base_model_id"]
    if base_model != ALLOWED_BASE_MODEL:
        raise ValueError(
            f"Only '{ALLOWED_BASE_MODEL}' is approved as the base model; got '{base_model}'."
        )
    return cfg


def _suppress_missing_unsloth() -> contextlib.AbstractContextManager[None]:
    """Ignore ImportError/Exception when Unsloth is absent so HF+PEFT fallback runs."""
    return contextlib.suppress(Exception)


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    return [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]


def _set_seed(seed: int) -> None:
    random.seed(seed)
    os.environ["PYTHONHASHSEED"] = str(seed)
    try:
        import torch

        torch.manual_seed(seed)
        if torch.cuda.is_available():
            torch.cuda.manual_seed_all(seed)
    except ImportError:
        pass


def _log_gpu_memory(stage: str) -> dict[str, float]:
    try:
        import torch

        if not torch.cuda.is_available():
            print(f"[{stage}] CPU mode (no CUDA GPU detected).")
            return {"allocated_gb": 0.0, "reserved_gb": 0.0, "peak_gb": 0.0}
        alloc = torch.cuda.memory_allocated() / 1e9
        resv = torch.cuda.memory_reserved() / 1e9
        peak = torch.cuda.max_memory_allocated() / 1e9
        print(f"[{stage}] GPU VRAM — allocated={alloc:.2f}GB reserved={resv:.2f}GB peak={peak:.2f}GB")
        return {"allocated_gb": round(alloc, 3), "reserved_gb": round(resv, 3), "peak_gb": round(peak, 3)}
    except ImportError:
        return {"allocated_gb": 0.0, "reserved_gb": 0.0, "peak_gb": 0.0}


def _tokenize_dataset(
    rows: list[dict[str, Any]],
    tokenizer: Any,
    *,
    max_seq_length: int,
    enable_thinking: bool,
    verify_first_n: int = 3,
) -> list[dict[str, list[int]]]:
    """Render each conversation via Qwen3 template and apply assistant-only loss masking."""
    assistant_header_ids = tokenizer.encode(ASSISTANT_MARKER, add_special_tokens=False)
    im_end_id = tokenizer.convert_tokens_to_ids(IM_END_MARKER)
    if im_end_id is None or im_end_id < 0:
        im_end_id = tokenizer.eos_token_id

    tokenized: list[dict[str, list[int]]] = []
    for idx, row in enumerate(rows):
        rendered = render_with_tokenizer(
            tokenizer,
            row["messages"],
            enable_thinking=enable_thinking,
            add_generation_prompt=False,
        )
        enc = tokenizer(
            rendered,
            truncation=True,
            max_length=max_seq_length,
            padding=False,
            add_special_tokens=False,
        )
        input_ids = list(enc["input_ids"])
        labels, stats = build_assistant_only_labels(
            input_ids,
            assistant_header_ids,
            int(im_end_id),
            supervise_last_turn_only=False,
        )
        if stats.supervised_tokens == 0:
            raise RuntimeError(
                f"Assistant-only loss mask produced 0 supervised tokens on record {row.get('id')}. "
                "Verify chat template marker alignment or max_seq_length."
            )
        if idx < verify_first_n:
            print(
                f"[loss-mask check #{idx}] total={stats.total_tokens} "
                f"supervised={stats.supervised_tokens} masked={stats.masked_tokens} "
                f"spans={stats.assistant_spans} ratio={stats.supervised_ratio}"
            )
        tokenized.append(
            {
                "input_ids": input_ids,
                "attention_mask": list(enc["attention_mask"]),
                "labels": labels,
            }
        )
    return tokenized


def _load_model_and_tokenizer(cfg: dict[str, Any], *, prefer_unsloth: bool = True) -> tuple[Any, Any, str]:
    """Load Qwen3-1.7B in 4-bit QLoRA using Unsloth if available, else HF+PEFT."""
    model_id = cfg["model"]["base_model_id"]
    qlora = cfg["qlora"]
    max_seq = int(cfg["training"]["max_seq_length"])

    if prefer_unsloth:
        try:
            from unsloth import FastLanguageModel  # type: ignore[import-not-found]

            model, tokenizer = FastLanguageModel.from_pretrained(
                model_name=model_id,
                max_seq_length=max_seq,
                dtype=None,
                load_in_4bit=bool(qlora["load_in_4bit"]),
            )
            model = FastLanguageModel.get_peft_model(
                model,
                r=int(qlora["lora_rank"]),
                lora_alpha=int(qlora["lora_alpha"]),
                lora_dropout=float(qlora["lora_dropout"]),
                target_modules=list(qlora["target_modules"]),
                bias=qlora["bias"],
                use_gradient_checkpointing="unsloth",
                random_state=int(cfg["training"]["seed"]),
            )
            return model, tokenizer, "unsloth"
        except Exception as exc:
            print(f"[loader] Unsloth unavailable/incompatible ({type(exc).__name__}: {exc}); falling back to HF+PEFT.")

    import torch
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

    bnb_config = BitsAndBytesConfig(
        load_in_4bit=bool(qlora["load_in_4bit"]),
        bnb_4bit_quant_type=qlora["bnb_4bit_quant_type"],
        bnb_4bit_use_double_quant=bool(qlora["bnb_4bit_use_double_quant"]),
        bnb_4bit_compute_dtype=torch.float16,
    )
    tokenizer = AutoTokenizer.from_pretrained(model_id, trust_remote_code=False)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    model = AutoModelForCausalLM.from_pretrained(
        model_id,
        quantization_config=bnb_config,
        device_map="auto",
        torch_dtype=torch.float16,
        trust_remote_code=False,
    )
    model.config.use_cache = False
    model = prepare_model_for_kbit_training(
        model,
        use_gradient_checkpointing=bool(cfg["training"]["gradient_checkpointing"]),
    )
    lora_cfg = LoraConfig(
        r=int(qlora["lora_rank"]),
        lora_alpha=int(qlora["lora_alpha"]),
        lora_dropout=float(qlora["lora_dropout"]),
        target_modules=list(qlora["target_modules"]),
        bias=qlora["bias"],
        task_type=qlora["task_type"],
    )
    model = get_peft_model(model, lora_cfg)
    model.print_trainable_parameters()
    return model, tokenizer, "hf_peft"


def run_training(args: argparse.Namespace) -> dict[str, Any]:
    cfg = load_config(args.config)
    tr = cfg["training"]
    _set_seed(int(tr["seed"]))

    train_path = Path(args.train_file)
    val_path = Path(args.val_file) if args.val_file else None
    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    train_rows = _read_jsonl(train_path)
    val_rows = _read_jsonl(val_path) if (val_path and val_path.is_file()) else []
    if args.smoke_test:
        limit = int(args.smoke_samples or tr["smoke_test_samples"])
        train_rows = train_rows[:limit]
        val_rows = val_rows[: min(40, len(val_rows))]
        print(f"[smoke-test] Capped to {len(train_rows)} train / {len(val_rows)} val rows.")

    if args.dry_run:
        return {
            "mode": "dry_run",
            "base_model": cfg["model"]["base_model_id"],
            "train_rows": len(train_rows),
            "val_rows": len(val_rows),
            "existing_checkpoint": str(find_latest_checkpoint(output_dir)) if find_latest_checkpoint(output_dir) else None,
        }

    import inspect

    if not args.disable_unsloth:
        with _suppress_missing_unsloth():
            import unsloth  # noqa: F401  # Must import before transformers/peft for full patching

    from datasets import Dataset
    import torch
    from transformers import DataCollatorForSeq2Seq, Trainer, TrainingArguments

    model, tokenizer, backend_used = _load_model_and_tokenizer(cfg, prefer_unsloth=not args.disable_unsloth)
    _log_gpu_memory("post_load")

    max_seq = int(tr["max_seq_length"])
    enable_thinking = bool(cfg["model"].get("enable_thinking", False))
    train_tok = _tokenize_dataset(train_rows, tokenizer, max_seq_length=max_seq, enable_thinking=enable_thinking)
    val_tok = _tokenize_dataset(val_rows, tokenizer, max_seq_length=max_seq, enable_thinking=enable_thinking, verify_first_n=0) if val_rows else []

    train_ds = Dataset.from_list(train_tok)
    val_ds = Dataset.from_list(val_tok) if val_tok else None

    resume_ckpt = None
    if args.resume:
        found = find_latest_checkpoint(output_dir)
        if found is not None:
            resume_ckpt = str(found)
            print(f"[resume] Resuming from checkpoint: {resume_ckpt}")
        else:
            print("[resume] No valid checkpoint found; starting fresh.")

    eff_batch = max(1, int(tr["per_device_train_batch_size"]) * int(tr["gradient_accumulation_steps"]))
    est_total_steps = (
        int(tr["smoke_test_max_steps"])
        if args.smoke_test
        else max(1, (len(train_ds) // eff_batch) * int(tr["num_train_epochs"]))
    )
    warmup_ratio_val = float(tr["warmup_ratio"])
    ta_params = inspect.signature(TrainingArguments.__init__).parameters
    warmup_kwargs: dict[str, Any] = (
        {"warmup_ratio": warmup_ratio_val}
        if "warmup_ratio" in ta_params
        else {"warmup_steps": max(1, round(est_total_steps * warmup_ratio_val))}
    )

    training_args = TrainingArguments(
        output_dir=str(output_dir),
        num_train_epochs=1 if args.smoke_test else int(tr["num_train_epochs"]),
        max_steps=int(tr["smoke_test_max_steps"]) if args.smoke_test else -1,
        per_device_train_batch_size=int(tr["per_device_train_batch_size"]),
        per_device_eval_batch_size=int(tr["per_device_eval_batch_size"]),
        gradient_accumulation_steps=int(tr["gradient_accumulation_steps"]),
        learning_rate=float(tr["learning_rate"]),
        lr_scheduler_type=tr["lr_scheduler_type"],
        **warmup_kwargs,
        weight_decay=float(tr["weight_decay"]),
        fp16=bool(tr["fp16"]),
        bf16=bool(tr["bf16"]),
        gradient_checkpointing=bool(tr["gradient_checkpointing"]),
        optim=tr["optim"],
        max_grad_norm=float(tr["max_grad_norm"]),
        logging_steps=int(tr["logging_steps"]),
        save_steps=int(tr["save_steps"]),
        eval_steps=int(tr["eval_steps"]) if val_ds is not None else None,
        eval_strategy="steps" if val_ds is not None else "no",
        save_total_limit=int(tr["save_total_limit"]),
        seed=int(tr["seed"]),
        report_to="none",
        remove_unused_columns=False,
    )

    collator = DataCollatorForSeq2Seq(tokenizer=tokenizer, padding=True, pad_to_multiple_of=8, label_pad_token_id=-100)
    trainer = Trainer(
        model=model,
        args=training_args,
        train_dataset=train_ds,
        eval_dataset=val_ds,
        data_collator=collator,
    )

    started = time.perf_counter()
    try:
        train_result = trainer.train(resume_from_checkpoint=resume_ckpt)
    except torch.cuda.OutOfMemoryError as exc:
        _log_gpu_memory("OOM")
        raise RuntimeError(
            "CUDA OOM during training. Recovery steps:\n"
            "1. Lower per_device_train_batch_size to 1 and raise gradient_accumulation_steps to 16.\n"
            "2. Lower max_seq_length from 1024 to 768.\n"
            "3. Restart Colab runtime to clear fragmented CUDA cache, then re-run with --resume."
        ) from exc
    elapsed = time.perf_counter() - started
    vram = _log_gpu_memory("post_train")

    adapter_dir = output_dir / ("smoke_adapter" if args.smoke_test else "final_lora_adapter")
    model.save_pretrained(str(adapter_dir))
    tokenizer.save_pretrained(str(adapter_dir))

    latest_ckpt = find_latest_checkpoint(output_dir)
    save_checkpoint_state(
        output_dir,
        CheckpointState(
            run_id=output_dir.name,
            base_model_id=cfg["model"]["base_model_id"],
            dataset_path=str(train_path),
            latest_checkpoint=str(latest_ckpt) if latest_ckpt else None,
            global_step=int(trainer.state.global_step),
            epoch=float(trainer.state.epoch or 0.0),
            best_eval_loss=float(trainer.state.best_metric) if trainer.state.best_metric is not None else None,
            updated_at="",
            status="smoke_test_ok" if args.smoke_test else "completed",
        ),
    )

    summary: dict[str, Any] = {
        "framework": backend_used,
        "base_model": cfg["model"]["base_model_id"],
        "smoke_test": bool(args.smoke_test),
        "train_samples": len(train_rows),
        "global_step": int(trainer.state.global_step),
        "train_loss": float(train_result.training_loss),
        "elapsed_seconds": round(elapsed, 2),
        "vram": vram,
        "adapter_dir": str(adapter_dir),
    }
    if args.smoke_test:
        samples_seen = min(
            len(train_rows),
            int(tr["smoke_test_max_steps"]) * int(tr["per_device_train_batch_size"]) * int(tr["gradient_accumulation_steps"]),
        )
        summary["full_20k_estimate"] = estimate_full_training_time(
            smoke_samples=max(1, samples_seen),
            smoke_elapsed_seconds=elapsed,
            full_train_samples=20_000,
            num_epochs=int(tr["num_train_epochs"]),
        )
    (output_dir / "run_summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Train JARVIS Core (Qwen3-1.7B QLoRA).")
    parser.add_argument("--config", default=str(REPO_ROOT / "ml" / "configs" / "model_config.yaml"))
    parser.add_argument("--train-file", default=str(REPO_ROOT / "ml" / "datasets" / "processed" / "train.jsonl"))
    parser.add_argument("--val-file", default=str(REPO_ROOT / "ml" / "datasets" / "processed" / "val.jsonl"))
    parser.add_argument("--output-dir", default=str(REPO_ROOT / "ml" / "checkpoints" / "jarvis-core-v1"))
    parser.add_argument("--smoke-test", action="store_true")
    parser.add_argument("--smoke-samples", type=int, default=150)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--disable-unsloth", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    run_training(args)


if __name__ == "__main__":
    main()
