"""
File: convert_and_quantize.py
Description: Converts a merged `Qwen/Qwen3-1.7B` JARVIS Core checkpoint to GGUF,
             quantizes to `Q4_K_M` (`JARVIS-Core-v1-Q4_K_M.gguf`) using `llama.cpp`,
             validates the GGUF header, generates SHA-256 checksum, model card,
             and version manifest.

Responsibilities:
    - Execute `convert_hf_to_gguf.py` (CPU-compatible FP16 intermediate GGUF).
    - Execute `llama-quantize` with `Q4_K_M` into `JARVIS-Core-v1-Q4_K_M.gguf`.
    - Validate GGUF magic bytes (`b"GGUF"`), version, and non-zero size.
    - Compute streaming SHA-256 checksum and write `manifest.json` + `MODEL_CARD.md`.

Dependencies:
    - llama.cpp checkout (`convert_hf_to_gguf.py` + `llama-quantize` binary)

Used by:
    - ml/notebooks/train_jarvis_core.ipynb
    - ml/tests/test_checkpoint_and_registry.py

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import argparse
import hashlib
import json
import struct
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

GGUF_MAGIC = b"GGUF"
DEFAULT_ARTIFACT_NAME = "JARVIS-Core-v1-Q4_K_M.gguf"


def compute_sha256(path: str | Path, *, chunk_size: int = 1024 * 1024) -> str:
    """Compute SHA-256 hex digest of a model artifact using bounded memory."""
    h = hashlib.sha256()
    with Path(path).open("rb") as fh:
        while chunk := fh.read(chunk_size):
            h.update(chunk)
    return h.hexdigest()


def validate_gguf_header(path: str | Path) -> dict[str, Any]:
    """Validate GGUF magic bytes, format version, tensor count, and file size."""
    p = Path(path)
    if not p.is_file():
        raise FileNotFoundError(f"GGUF file not found: {p}")
    size = p.stat().st_size
    if size < 24:
        raise ValueError(f"GGUF file too small ({size} bytes): {p}")
    with p.open("rb") as fh:
        magic = fh.read(4)
        version, tensor_count, kv_count = struct.unpack("<IQQ", fh.read(20))
    if magic != GGUF_MAGIC:
        raise ValueError(f"Invalid GGUF magic bytes: {magic!r}")
    if version < 2:
        raise ValueError(f"Unsupported GGUF version: {version}")
    return {
        "valid": True,
        "magic": magic.decode("ascii"),
        "version": version,
        "tensor_count": tensor_count,
        "kv_count": kv_count,
        "size_bytes": size,
        "size_mb": round(size / (1024 * 1024), 2),
    }


def write_version_manifest(
    *,
    artifact_path: Path,
    version: str,
    base_model_id: str,
    quantization: str,
    sha256: str,
    gguf_info: dict[str, Any],
    dataset_info: dict[str, Any] | None = None,
    eval_summary: dict[str, Any] | None = None,
) -> Path:
    manifest = {
        "model_name": "JARVIS Core",
        "version": version,
        "artifact_filename": artifact_path.name,
        "base_model_id": base_model_id,
        "training_method": "QLoRA SFT (assistant-only loss, non-thinking mode)",
        "quantization": quantization,
        "sha256": sha256,
        "gguf": gguf_info,
        "dataset": dataset_info or {},
        "evaluation": eval_summary or {},
        "self_contained": True,
        "requires_base_model_at_inference": False,
        "default_inference": {
            "engine": "llama.cpp",
            "enable_thinking": False,
            "context_length": 2048,
            "max_ram_gb": 3,
            "max_cpus": 4,
            "cpu_isa": "AVX (no AVX2/AVX-512)",
        },
        "created_at": datetime.now(UTC).isoformat(),
    }
    out = artifact_path.parent / "manifest.json"
    out.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return out


def write_model_card(*, output_dir: Path, version: str, sha256: str, size_mb: float) -> Path:
    card = f"""# JARVIS Core ({version})

- **Base model:** `Qwen/Qwen3-1.7B`
- **Method:** QLoRA supervised fine-tuning (rank=16, alpha=32, FP16 on T4, assistant-only loss masking)
- **Default mode:** Non-thinking (`enable_thinking: false`)
- **Format:** Single self-contained GGUF (`Q4_K_M`, {size_mb:.2f} MB)
- **SHA-256:** `{sha256}`
- **Inference:** `llama.cpp` AVX-only CPU build (max 3 GB RAM, 4 vCPUs, ctx 2048, concurrency 1)

## Intended Use
Structured intent routing, agent selection, read-only tool selection, approval-gated proposal drafting,
multilingual (EN/HI/Hinglish/GU/Roman-GU) short assistant replies, error/honesty reporting, and cloud fallback
decisions inside the JARVIS backend.

## Safety Boundaries
- Backend code enforces all tool execution, permissions, and `JarvisProposal` approvals.
- Model never authorizes writes or holds credentials/live personal facts in weights.
- Complex reasoning, invalid outputs, timeouts, and overload automatically fall back to cloud providers.
"""
    out = output_dir / "MODEL_CARD.md"
    out.write_text(card, encoding="utf-8")
    return out


def convert_and_quantize(
    *,
    merged_dir: Path,
    output_dir: Path,
    llama_cpp_dir: Path,
    quantization: str = "Q4_K_M",
    artifact_name: str = DEFAULT_ARTIFACT_NAME,
    version: str = "v1",
) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    converter = llama_cpp_dir / "convert_hf_to_gguf.py"
    quantizer = llama_cpp_dir / "build" / "bin" / "llama-quantize"
    if not quantizer.is_file():
        quantizer = llama_cpp_dir / "llama-quantize"
    if not converter.is_file():
        raise FileNotFoundError(f"Missing {converter}. Clone llama.cpp first.")
    if not quantizer.is_file():
        raise FileNotFoundError(f"Missing {quantizer}. Build llama-quantize first.")

    f16_gguf = output_dir / "jarvis-core-f16.gguf"
    final_gguf = output_dir / artifact_name

    subprocess.run(
        [sys.executable, str(converter), str(merged_dir), "--outfile", str(f16_gguf), "--outtype", "f16"],
        check=True,
    )
    subprocess.run(
        [str(quantizer), str(f16_gguf), str(final_gguf), quantization],
        check=True,
    )

    info = validate_gguf_header(final_gguf)
    sha = compute_sha256(final_gguf)
    (output_dir / f"{artifact_name}.sha256").write_text(f"{sha}  {artifact_name}\n", encoding="utf-8")
    write_version_manifest(
        artifact_path=final_gguf,
        version=version,
        base_model_id="Qwen/Qwen3-1.7B",
        quantization=quantization,
        sha256=sha,
        gguf_info=info,
    )
    write_model_card(output_dir=output_dir, version=version, sha256=sha, size_mb=info["size_mb"])
    print(f"Exported {final_gguf} ({info['size_mb']} MB), sha256={sha}")
    return final_gguf


def main() -> None:
    parser = argparse.ArgumentParser(description="Convert merged HF model to GGUF Q4_K_M.")
    parser.add_argument("--merged-dir", required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--llama-cpp-dir", required=True)
    parser.add_argument("--quantization", default="Q4_K_M")
    parser.add_argument("--artifact-name", default=DEFAULT_ARTIFACT_NAME)
    parser.add_argument("--version", default="v1")
    args = parser.parse_args()
    convert_and_quantize(
        merged_dir=Path(args.merged_dir),
        output_dir=Path(args.output_dir),
        llama_cpp_dir=Path(args.llama_cpp_dir),
        quantization=args.quantization,
        artifact_name=args.artifact_name,
        version=args.version,
    )


if __name__ == "__main__":
    main()
