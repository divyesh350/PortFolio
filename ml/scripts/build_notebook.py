"""
File: build_notebook.py
Description: Generates the reproducible Google Colab notebook
             `ml/notebooks/train_jarvis_core.ipynb` containing all 21 required
             sections with T4 FP16 QLoRA defaults, assistant-only loss checks,
             checkpoint resume, CPU-friendly GGUF conversion/quantization, and
             approval-gated private HF upload.

Dependencies:
    - Pure Python standard library

Used by:
    - Developer maintenance (re-run to regenerate clean notebook JSON)

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
NB_PATH = REPO_ROOT / "ml" / "notebooks" / "train_jarvis_core.ipynb"


def _md(source: str) -> dict[str, Any]:
    return {
        "cell_type": "markdown",
        "metadata": {},
        "source": [line + "\n" for line in source.strip().splitlines()],
    }


def _code(source: str) -> dict[str, Any]:
    return {
        "cell_type": "code",
        "execution_count": None,
        "metadata": {},
        "outputs": [],
        "source": [line + "\n" for line in source.strip().splitlines()],
    }


def build_notebook() -> dict[str, Any]:
    cells: list[dict[str, Any]] = [
        _md(
            "# JARVIS Core — Qwen3-1.7B QLoRA Training & GGUF Export Notebook\n\n"
            "**Base model (exclusive):** `Qwen/Qwen3-1.7B`  \n"
            "**Target artifact:** `JARVIS-Core-v1-Q4_K_M.gguf`  \n"
            "**Default inference mode:** non-thinking (`enable_thinking=False`)  \n"
            "**Target training GPU:** Google Colab NVIDIA T4 16 GB (FP16)  \n\n"
            "> ⚠️ Do **not** launch the full 20,000-example run before passing the smoke test "
            "and reviewing the measured throughput/ETA. Keep `APPROVE_UPLOAD = False` until "
            "evaluation gates pass and you explicitly confirm upload."
        ),
        _md("## 1. Environment Setup"),
        _code(
            'import os, sys, json, subprocess, time, zipfile, pathlib\n'
            'from pathlib import Path\n\n'
            '# Locate repo checkout or auto-extract uploaded jarvis_core_ml_bundle.zip\n'
            'REPO_DIR = Path(os.environ.get("JARVIS_REPO_DIR", "/content/PortFolio"))\n'
            'BUNDLE_ZIP = Path("/content/jarvis_core_ml_bundle.zip")\n'
            'if not (REPO_DIR / "ml").is_dir() and BUNDLE_ZIP.is_file():\n'
            '    REPO_DIR.mkdir(parents=True, exist_ok=True)\n'
            '    with zipfile.ZipFile(BUNDLE_ZIP, "r") as zf:\n'
            '        zf.extractall(REPO_DIR)\n'
            '    print(f"Extracted {BUNDLE_ZIP} -> {REPO_DIR}")\n'
            'elif not (REPO_DIR / "ml").is_dir() and Path("/content/ml").is_dir():\n'
            '    REPO_DIR = Path("/content")\n\n'
            'if (REPO_DIR / "ml").is_dir():\n'
            '    os.chdir(REPO_DIR)\n'
            '    if str(REPO_DIR) not in sys.path:\n'
            '        sys.path.insert(0, str(REPO_DIR))\n'
            '    print("Working directory:", Path.cwd())\n'
            'else:\n'
            '    raise FileNotFoundError(\n'
            '        "Upload jarvis_core_ml_bundle.zip to /content/ OR clone your "\n'
            '        "feat/jarvis-core-model-training branch to /content/PortFolio."\n'
            '    )\n\n'
            'RUN_SMOKE_TEST = True\n'
            'RUN_FULL_TRAINING = False  # Set True ONLY after smoke-test throughput looks healthy\n'
            'RESUME_IF_CHECKPOINT_EXISTS = True\n'
            'APPROVE_UPLOAD = False     # Explicit manual confirmation before uploading artifacts\n'
            'BASE_MODEL_ID = "Qwen/Qwen3-1.7B"\n'
            'VERSION = "v1"\n'
        ),
        _md("## 2. GPU Detection"),
        _code(
            'import torch\n\n'
            'print("PyTorch:", torch.__version__)\n'
            'print("CUDA available:", torch.cuda.is_available())\n'
            'if torch.cuda.is_available():\n'
            '    gpu_name = torch.cuda.get_device_name(0)\n'
            '    vram_gb = torch.cuda.get_device_properties(0).total_memory / 1e9\n'
            '    print(f"Detected GPU: {gpu_name} ({vram_gb:.2f} GB VRAM)")\n'
            '    !nvidia-smi\n'
            'else:\n'
            '    print("WARNING: No GPU attached. Switch Colab runtime to T4 GPU before training.")\n'
        ),
        _md("## 3. Google Drive Mounting"),
        _code(
            'from google.colab import drive\n\n'
            'drive.mount("/content/drive", force_remount=False)\n'
            'DRIVE_ROOT = Path("/content/drive/MyDrive/jarvis-core-ml")\n'
            'CKPT_DIR = DRIVE_ROOT / "checkpoints" / f"jarvis-core-{VERSION}"\n'
            'MERGED_DIR = DRIVE_ROOT / "merged" / f"jarvis-core-{VERSION}"\n'
            'GGUF_DIR = DRIVE_ROOT / "gguf" / f"jarvis-core-{VERSION}"\n'
            'REPORTS_DIR = DRIVE_ROOT / "reports" / f"jarvis-core-{VERSION}"\n'
            'for d in (CKPT_DIR, MERGED_DIR, GGUF_DIR, REPORTS_DIR):\n'
            '    d.mkdir(parents=True, exist_ok=True)\n'
            'print("Persistent Drive directories ready:", DRIVE_ROOT)\n'
        ),
        _md("## 4. Dependency Installation"),
        _code(
            '# Install pinned training dependencies compatible with Colab T4.\n'
            '!pip install -q "pyyaml>=6.0.2" "pydantic>=2.9.0" "jsonschema>=4.23.0" "httpx>=0.28.0"\n'
            '!pip install -q "transformers>=4.51.0" "datasets>=3.2.0" "peft>=0.14.0" "trl>=0.16.0" "bitsandbytes>=0.45.0" "accelerate>=1.3.0" "huggingface-hub>=0.29.0" "safetensors>=0.5.0" "sentencepiece>=0.2.0"\n'
            '# Optional Unsloth acceleration on T4 (training script falls back cleanly to HF+PEFT if unavailable)\n'
            'TRY_UNSLOTH = True\n'
            'if TRY_UNSLOTH:\n'
            '    rc = subprocess.call([sys.executable, "-m", "pip", "install", "-q", "unsloth"])\n'
            '    print("Unsloth install exit code:", rc)\n'
        ),
        _md("## 5. Dataset Loading"),
        _code(
            'TRAIN_FILE = Path("ml/datasets/processed/train.jsonl")\n'
            'VAL_FILE = Path("ml/datasets/processed/val.jsonl")\n'
            'TEST_FILE = Path("ml/datasets/processed/test.jsonl")\n'
            'SMOKE_FILE = Path("ml/datasets/processed/smoke_train.jsonl")\n\n'
            'def load_jsonl(p: Path):\n'
            '    return [json.loads(line) for line in p.read_text(encoding="utf-8").splitlines() if line.strip()]\n\n'
            'train_rows = load_jsonl(TRAIN_FILE)\n'
            'val_rows = load_jsonl(VAL_FILE)\n'
            'test_rows = load_jsonl(TEST_FILE)\n'
            'print(f"Loaded splits -> train={len(train_rows)}, val={len(val_rows)}, test={len(test_rows)}")\n'
        ),
        _md("## 6. Dataset Validation"),
        _code(
            'from ml.teacher.validators import DatasetValidator, check_split_leakage\n\n'
            'validator = DatasetValidator()\n'
            'clean_train, train_rep = validator.validate_and_deduplicate(train_rows)\n'
            'leakage = check_split_leakage(train_rows, val_rows, test_rows)\n'
            'print("Train valid:", train_rep.valid_records, "rejected:", train_rep.rejected_records)\n'
            'print("Leakage check passed:", leakage["passed"])\n'
            'assert train_rep.rejected_records == 0, "Fix dataset validation errors before training!"\n'
            'assert leakage["passed"], f"Split leakage detected: {leakage}"\n'
        ),
        _md("## 7. Base Model Download from Hugging Face"),
        _code(
            'from huggingface_hub import snapshot_download\n\n'
            '# Download ONLY Qwen/Qwen3-1.7B into Colab ephemeral storage (never prod server).\n'
            'local_base_path = snapshot_download(\n'
            '    repo_id=BASE_MODEL_ID,\n'
            '    ignore_patterns=["*.msgpack", "*.h5", "*.ot"],\n'
            ')\n'
            'print("Base model cached at:", local_base_path)\n'
        ),
        _md("## 8. Tokenizer and Chat Template Preparation"),
        _code(
            'from transformers import AutoTokenizer\n'
            'from ml.training.data_collator import ASSISTANT_MARKER, IM_END_MARKER, build_assistant_only_labels\n\n'
            'tokenizer = AutoTokenizer.from_pretrained(BASE_MODEL_ID, trust_remote_code=False)\n'
            'if tokenizer.pad_token is None:\n'
            '    tokenizer.pad_token = tokenizer.eos_token\n\n'
            'sample_text = tokenizer.apply_chat_template(\n'
            '    train_rows[0]["messages"],\n'
            '    tokenize=False,\n'
            '    add_generation_prompt=False,\n'
            '    enable_thinking=False,\n'
            ')\n'
            'enc = tokenizer(sample_text, add_special_tokens=False)\n'
            'header_ids = tokenizer.encode(ASSISTANT_MARKER, add_special_tokens=False)\n'
            'im_end_id = tokenizer.convert_tokens_to_ids(IM_END_MARKER)\n'
            'labels, stats = build_assistant_only_labels(list(enc["input_ids"]), header_ids, int(im_end_id))\n'
            'print("Loss mask audit:", stats)\n'
            'assert stats.supervised_tokens > 0, "Zero supervised assistant tokens!"\n'
            'supervised_preview = tokenizer.decode([t for t in labels if t != -100])\n'
            'print("Supervised assistant span preview:\\n", supervised_preview[:400])\n'
        ),
        _md("## 9. Baseline Model Evaluation"),
        _code(
            'BASELINE_REPORT = REPORTS_DIR / "baseline_eval.json"\n'
            'if not BASELINE_REPORT.is_file():\n'
            '    !python3 ml/evaluation/evaluate.py \\\n'
            '      --eval-file "{TEST_FILE}" \\\n'
            '      --mode hf \\\n'
            '      --model-name "Qwen3-1.7B-baseline" \\\n'
            '      --model-path "{BASE_MODEL_ID}" \\\n'
            '      --output-json "{BASELINE_REPORT}"\n'
            'else:\n'
            '    print("Baseline report already exists:", BASELINE_REPORT)\n'
        ),
        _md("## 10. QLoRA Configuration"),
        _code(
            'import yaml\n\n'
            'cfg = yaml.safe_load(Path("ml/configs/model_config.yaml").read_text(encoding="utf-8"))\n'
            'print("Base model:", cfg["model"]["base_model_id"])\n'
            'print("QLoRA:", json.dumps(cfg["qlora"], indent=2))\n'
            'print("Training:", json.dumps(cfg["training"], indent=2))\n'
        ),
        _md("## 11. Smoke-Test Training (100-200 Examples)"),
        _code(
            'if RUN_SMOKE_TEST:\n'
            '    SMOKE_CKPT_DIR = DRIVE_ROOT / "checkpoints" / "smoke-test"\n'
            '    !python3 ml/training/train_qlora.py \\\n'
            '      --config ml/configs/model_config.yaml \\\n'
            '      --train-file "{SMOKE_FILE}" \\\n'
            '      --val-file "{VAL_FILE}" \\\n'
            '      --output-dir "{SMOKE_CKPT_DIR}" \\\n'
            '      --smoke-test \\\n'
            '      --smoke-samples 150\n'
            '    smoke_summary = json.loads((SMOKE_CKPT_DIR / "run_summary.json").read_text())\n'
            '    print("Measured smoke throughput & 20k ETA:", json.dumps(smoke_summary.get("full_20k_estimate"), indent=2))\n'
        ),
        _md("## 12. Full Fine-Tuning (Gated by RUN_FULL_TRAINING)"),
        _code(
            'if RUN_FULL_TRAINING:\n'
            '    resume_flag = "--resume" if RESUME_IF_CHECKPOINT_EXISTS else ""\n'
            '    !python3 ml/training/train_qlora.py \\\n'
            '      --config ml/configs/model_config.yaml \\\n'
            '      --train-file "{TRAIN_FILE}" \\\n'
            '      --val-file "{VAL_FILE}" \\\n'
            '      --output-dir "{CKPT_DIR}" \\\n'
            '      {resume_flag}\n'
            'else:\n'
            '    print("Full training skipped (RUN_FULL_TRAINING=False). Review smoke-test ETA first.")\n'
        ),
        _md("## 13. Checkpoint Saving Verification"),
        _code(
            'from ml.training.checkpoint_utils import find_latest_checkpoint, load_checkpoint_state\n\n'
            'latest = find_latest_checkpoint(CKPT_DIR)\n'
            'state = load_checkpoint_state(CKPT_DIR)\n'
            'print("Latest valid checkpoint:", latest)\n'
            'print("Persisted training_state.json:", json.dumps(state, indent=2))\n'
        ),
        _md("## 14. Resume Interrupted Training"),
        _code(
            '# Re-run this cell after a Colab disconnect to continue from the latest Drive checkpoint.\n'
            'if RUN_FULL_TRAINING and find_latest_checkpoint(CKPT_DIR) is not None:\n'
            '    !python3 ml/training/train_qlora.py \\\n'
            '      --config ml/configs/model_config.yaml \\\n'
            '      --train-file "{TRAIN_FILE}" \\\n'
            '      --val-file "{VAL_FILE}" \\\n'
            '      --output-dir "{CKPT_DIR}" \\\n'
            '      --resume\n'
            'else:\n'
            '    print("No interrupted full run to resume.")\n'
        ),
        _md("## 15. Validation and Held-Out Evaluation"),
        _code(
            'ADAPTER_DIR = CKPT_DIR / "final_lora_adapter"\n'
            'CANDIDATE_REPORT = REPORTS_DIR / "jarvis_core_eval.json"\n'
            'COMPARISON_MD = REPORTS_DIR / "eval_comparison.md"\n\n'
            'if ADAPTER_DIR.is_dir():\n'
            '    !python3 ml/evaluation/evaluate.py \\\n'
            '      --eval-file "{TEST_FILE}" \\\n'
            '      --mode hf \\\n'
            '      --model-name "JARVIS-Core-{VERSION}" \\\n'
            '      --model-path "{BASE_MODEL_ID}" \\\n'
            '      --adapter-dir "{ADAPTER_DIR}" \\\n'
            '      --baseline-report "{BASELINE_REPORT}" \\\n'
            '      --output-json "{CANDIDATE_REPORT}" \\\n'
            '      --output-md "{COMPARISON_MD}"\n'
            '    print(COMPARISON_MD.read_text(encoding="utf-8"))\n'
            'else:\n'
            '    print("Final LoRA adapter not present yet; complete full training first.")\n'
        ),
        _md("## 16. LoRA Adapter Export"),
        _code(
            'if ADAPTER_DIR.is_dir():\n'
            '    print("Adapter contents:")\n'
            '    for p in sorted(ADAPTER_DIR.iterdir()):\n'
            '        print(f"  - {p.name} ({p.stat().st_size / 1e6:.2f} MB)")\n'
            'else:\n'
            '    print("No adapter to export yet.")\n'
        ),
        _md("## 17. Merge LoRA Adapters into Original Base Model"),
        _code(
            'if ADAPTER_DIR.is_dir():\n'
            '    !python3 ml/training/merge_and_export.py \\\n'
            '      --base-model "{BASE_MODEL_ID}" \\\n'
            '      --adapter-dir "{ADAPTER_DIR}" \\\n'
            '      --output-dir "{MERGED_DIR}" \\\n'
            '      --device-map cpu\n'
            'else:\n'
            '    print("Skipping merge until final_lora_adapter exists.")\n'
        ),
        _md("## 18. GGUF Conversion (CPU-Compatible)"),
        _code(
            'LLAMA_CPP_DIR = Path("/content/llama.cpp")\n'
            'if not LLAMA_CPP_DIR.is_dir():\n'
            '    !git clone --depth 1 https://github.com/ggml-org/llama.cpp.git /content/llama.cpp\n'
            '    !pip install -q -r /content/llama.cpp/requirements/requirements-convert_hf_to_gguf.txt\n'
            '    !cmake -S /content/llama.cpp -B /content/llama.cpp/build -DCMAKE_BUILD_TYPE=Release -DLLAMA_CURL=OFF\n'
            '    !cmake --build /content/llama.cpp/build --target llama-quantize -j 2\n'
            'print("llama.cpp ready at:", LLAMA_CPP_DIR)\n'
        ),
        _md("## 19. Q4_K_M Quantization"),
        _code(
            'ARTIFACT_NAME = f"JARVIS-Core-{VERSION}-Q4_K_M.gguf"\n'
            'if (MERGED_DIR / "config.json").is_file():\n'
            '    !python3 ml/quantization/convert_and_quantize.py \\\n'
            '      --merged-dir "{MERGED_DIR}" \\\n'
            '      --output-dir "{GGUF_DIR}" \\\n'
            '      --llama-cpp-dir "{LLAMA_CPP_DIR}" \\\n'
            '      --quantization Q4_K_M \\\n'
            '      --artifact-name "{ARTIFACT_NAME}" \\\n'
            '      --version "{VERSION}"\n'
            'else:\n'
            '    print("Skipping quantization until merged weights exist.")\n'
        ),
        _md("## 20. Final Model Verification"),
        _code(
            'from ml.quantization.convert_and_quantize import compute_sha256, validate_gguf_header\n\n'
            'final_gguf = GGUF_DIR / ARTIFACT_NAME\n'
            'if final_gguf.is_file():\n'
            '    info = validate_gguf_header(final_gguf)\n'
            '    sha = compute_sha256(final_gguf)\n'
            '    print("GGUF header valid:", json.dumps(info, indent=2))\n'
            '    print("SHA-256:", sha)\n'
            'else:\n'
            '    print("Final GGUF not found yet:", final_gguf)\n'
        ),
        _md("## 21. Upload Final Artifacts to Private Model Repository (Approval-Gated)"),
        _code(
            'from ml.model_registry.registry import upload_to_private_hf_repo\n\n'
            'HF_REPO_ID = os.environ.get("JARVIS_CORE_HF_REPO_ID", "")\n'
            'if APPROVE_UPLOAD and HF_REPO_ID:\n'
            '    url = upload_to_private_hf_repo(\n'
            '        artifact_dir=GGUF_DIR,\n'
            '        repo_id=HF_REPO_ID,\n'
            '        approved=True,\n'
            '        token_env="HF_TOKEN",\n'
            '    )\n'
            '    print("Uploaded to private repo:", url)\n'
            'else:\n'
            '    print("Upload skipped (set APPROVE_UPLOAD=True and JARVIS_CORE_HF_REPO_ID + HF_TOKEN after eval approval).")\n'
        ),
    ]

    return {
        "nbformat": 4,
        "nbformat_minor": 5,
        "metadata": {
            "kernelspec": {
                "display_name": "Python 3",
                "language": "python",
                "name": "python3",
            },
            "language_info": {"name": "python", "version": "3.12"},
            "accelerator": "GPU",
        },
        "cells": cells,
    }


def main() -> None:
    NB_PATH.parent.mkdir(parents=True, exist_ok=True)
    nb = build_notebook()
    NB_PATH.write_text(json.dumps(nb, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {NB_PATH} ({len(nb['cells'])} cells)")


if __name__ == "__main__":
    main()
