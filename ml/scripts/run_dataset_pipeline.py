"""
File: run_dataset_pipeline.py
Description: End-to-end CPU-only dataset preparation pipeline: loads corrected seed
             and generated records, validates schemas/tools/approvals/PII/languages,
             deduplicates, splits by scenario_family, verifies zero leakage, creates
             smoke-test subset and evaluation suite, and saves `quality_report.json`.

Dependencies:
    - ml/teacher/validators.py
    - ml/teacher/splitter.py

Used by:
    - Developer local CPU verification
    - Google Colab notebook (pre-built splits)

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import argparse
import json
import random
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.teacher.splitter import split_by_scenario_family
from ml.teacher.validators import DatasetValidator, check_split_leakage

SEED_DIR = REPO_ROOT / "ml" / "datasets" / "seed"
PROCESSED_DIR = REPO_ROOT / "ml" / "datasets" / "processed"
EVAL_DIR = REPO_ROOT / "ml" / "datasets" / "evaluation"


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def _write_jsonl(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + ("\n" if rows else ""),
        encoding="utf-8",
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Validate, deduplicate, and split JARVIS Core datasets.")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--smoke-size", type=int, default=150)
    parser.add_argument("--semantic-threshold", type=float, default=0.90)
    parser.add_argument(
        "--extra-jsonl",
        action="append",
        default=[],
        help="Optional additional JSONL files (e.g., teacher-expanded corpus).",
    )
    args = parser.parse_args()

    inputs = [
        SEED_DIR / "corrected_seed.jsonl",
        SEED_DIR / "generated_starter.jsonl",
        SEED_DIR / "unseen_eval_seed.jsonl",
        *[Path(p) for p in args.extra_jsonl],
    ]
    raw_records: list[dict[str, Any]] = []
    source_counts: dict[str, int] = {}
    for path in inputs:
        loaded = _read_jsonl(path)
        if loaded:
            source_counts[path.name] = len(loaded)
            raw_records.extend(loaded)

    validator = DatasetValidator(semantic_threshold=args.semantic_threshold)
    clean_records, report = validator.validate_and_deduplicate(raw_records)

    train, val, test = split_by_scenario_family(
        clean_records,
        train_ratio=0.80,
        val_ratio=0.10,
        test_ratio=0.10,
        seed=args.seed,
    )
    leakage = check_split_leakage(train, val, test)

    rng = random.Random(args.seed)
    smoke_pool = list(train)
    rng.shuffle(smoke_pool)
    smoke_train = smoke_pool[: min(args.smoke_size, len(smoke_pool))]

    _write_jsonl(PROCESSED_DIR / "train.jsonl", train)
    _write_jsonl(PROCESSED_DIR / "val.jsonl", val)
    _write_jsonl(PROCESSED_DIR / "test.jsonl", test)
    _write_jsonl(PROCESSED_DIR / "smoke_train.jsonl", smoke_train)
    _write_jsonl(EVAL_DIR / "eval_suite.jsonl", test)

    full_report = {
        "sources": source_counts,
        "validation": report.to_dict(),
        "splits": {
            "train": len(train),
            "val": len(val),
            "test": len(test),
            "smoke_train": len(smoke_train),
            "unseen_eval_in_test": sum(1 for r in test if r.get("is_unseen_eval")),
        },
        "leakage_check": leakage,
    }
    (PROCESSED_DIR / "quality_report.json").write_text(
        json.dumps(full_report, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    print(
        f"Pipeline done — raw={len(raw_records)}, valid={len(clean_records)}, "
        f"rejected={report.rejected_records}, exact_dup={report.exact_duplicates}, "
        f"sem_dup={report.semantic_duplicates} | train={len(train)} val={len(val)} "
        f"test={len(test)} smoke={len(smoke_train)} | leakage_passed={leakage['passed']}"
    )
    if not leakage["passed"]:
        raise SystemExit(f"Split leakage detected: {leakage}")


if __name__ == "__main__":
    main()
