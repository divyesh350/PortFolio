"""
File: generate_teacher_dataset.py
Description: CLI wrapper to generate the offline starter corpus or invoke a
             terms-approved external teacher endpoint to expand toward 20,000 examples.

Responsibilities:
    - Enforce explicit `--terms-approved` gate for any external teacher provider.
    - Save generated JSONL with provenance metadata for validation & splitting.
    - Never leak API keys into generated records or logs.

Dependencies:
    - httpx (only for approved external teacher mode)
    - ml/teacher/generator.py
    - ml/teacher/schema.py

Used by:
    - Developer / Colab data-preparation workflow

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.teacher.generator import (
    TeacherRequestConfig,
    assert_teacher_terms_allowed,
    build_teacher_prompt,
    generate_offline_corpus,
)
from ml.teacher.schema import load_tool_manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate JARVIS Core SFT dataset candidates.")
    parser.add_argument(
        "--provider-mode",
        choices=["local_structured", "openai_compatible"],
        default="local_structured",
    )
    parser.add_argument(
        "--terms-approved",
        action="store_true",
        help="Confirm the external teacher model license permits training-data generation.",
    )
    parser.add_argument("--target", type=int, default=350, help="Target number of examples.")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--model-name", default="")
    parser.add_argument("--api-base-url", default="")
    parser.add_argument(
        "--output",
        default=str(REPO_ROOT / "ml" / "datasets" / "seed" / "generated_starter.jsonl"),
    )
    parser.add_argument(
        "--print-sample-prompt",
        action="store_true",
        help="Print a schema-grounded teacher prompt for manual review instead of calling API.",
    )
    args = parser.parse_args()

    cfg = TeacherRequestConfig(
        provider_mode=args.provider_mode,
        terms_approved=args.terms_approved,
        model_name=args.model_name,
        api_base_url=args.api_base_url,
        target_count=args.target,
        seed=args.seed,
    )
    assert_teacher_terms_allowed(cfg)

    manifest = load_tool_manifest()
    if args.print_sample_prompt:
        print(
            build_teacher_prompt(
                category="personal_assistant_life_os",
                language="hinglish",
                tool_manifest=manifest,
                count=10,
            )
        )
        return

    if cfg.provider_mode == "openai_compatible":
        if not os.environ.get(cfg.api_key_env):
            raise SystemExit(
                f"Missing env var {cfg.api_key_env}. Never hardcode API keys in code or commands."
            )
        if not cfg.api_base_url or not cfg.model_name:
            raise SystemExit("--api-base-url and --model-name are required for openai_compatible mode.")
        raise SystemExit(
            "External teacher API calls are intentionally gated for interactive approval; "
            "pass --print-sample-prompt to inspect the exact grounded prompt first."
        )

    rows = generate_offline_corpus(target_extra=max(0, args.target), seed=args.seed)
    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n",
        encoding="utf-8",
    )
    print(f"Generated {len(rows)} local structured records -> {out_path}")


if __name__ == "__main__":
    main()
