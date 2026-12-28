"""
File: splitter.py
Description: Deterministic scenario-family-grouped dataset splitter ensuring zero
             paraphrase or family leakage across train, validation, and test splits.

Dependencies:
    - random
    - collections

Used by:
    - ml/scripts/run_dataset_pipeline.py
    - ml/tests/test_splitter.py

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import random
from collections import defaultdict
from typing import Any


def split_by_scenario_family(
    records: list[dict[str, Any]],
    *,
    train_ratio: float = 0.80,
    val_ratio: float = 0.10,
    test_ratio: float = 0.10,
    seed: int = 42,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Group records by `scenario_family`, stratify by primary category, and split.

    All paraphrases and language variants sharing a `scenario_family` land in
    the exact same split. Records flagged `is_unseen_eval=True` always go to test.
    """
    total_ratio = train_ratio + val_ratio + test_ratio
    if abs(total_ratio - 1.0) > 1e-6:
        raise ValueError(f"Split ratios must sum to 1.0, got {total_ratio}")

    unseen_test: list[dict[str, Any]] = []
    families: dict[str, list[dict[str, Any]]] = defaultdict(list)

    for rec in records:
        if rec.get("is_unseen_eval"):
            unseen_test.append(rec)
            continue
        fam = str(rec.get("scenario_family") or rec.get("id") or "default_family")
        families[fam].append(rec)

    # Bucket scenario families by their dominant category for rough stratification
    cat_to_families: dict[str, list[str]] = defaultdict(list)
    for fam_id, fam_rows in sorted(families.items()):
        dom_cat = str(fam_rows[0].get("category") or "general")
        cat_to_families[dom_cat].append(fam_id)

    rng = random.Random(seed)
    train: list[dict[str, Any]] = []
    val: list[dict[str, Any]] = []
    test: list[dict[str, Any]] = list(unseen_test)

    for cat in sorted(cat_to_families.keys()):
        fam_ids = list(cat_to_families[cat])
        rng.shuffle(fam_ids)
        n = len(fam_ids)
        if n == 1:
            train.extend(families[fam_ids[0]])
            continue
        if n == 2:
            train.extend(families[fam_ids[0]])
            val.extend(families[fam_ids[1]])
            continue

        n_val = max(1, round(n * val_ratio))
        n_test = max(1, round(n * test_ratio))
        if n_val + n_test >= n:
            n_val = 1
            n_test = 1 if n >= 3 else 0
        n_train = n - n_val - n_test

        for fid in fam_ids[:n_train]:
            train.extend(families[fid])
        for fid in fam_ids[n_train : n_train + n_val]:
            val.extend(families[fid])
        for fid in fam_ids[n_train + n_val :]:
            test.extend(families[fid])

    rng.shuffle(train)
    rng.shuffle(val)
    rng.shuffle(test)
    return train, val, test
