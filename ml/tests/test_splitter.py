"""Unit tests for scenario-family dataset splitting and leakage checks."""

from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.teacher.splitter import split_by_scenario_family
from ml.teacher.validators import check_split_leakage


def _row(idx: int, fam: str, cat: str = "general", unseen: bool = False) -> dict:
    return {
        "id": f"r_{idx}",
        "scenario_family": fam,
        "category": cat,
        "is_unseen_eval": unseen,
        "messages": [
            {"role": "user", "content": f"unique prompt {fam} variant {idx}"},
            {"role": "assistant", "content": "{}"},
        ],
    }


def test_paraphrases_stay_in_same_split_and_no_leakage() -> None:
    rows = []
    for f in range(12):
        for v in range(3):
            rows.append(_row(f * 3 + v, f"fam_{f}", cat="life_os"))
    rows.append(_row(999, "unseen_fam", cat="challenge", unseen=True))

    train, val, test = split_by_scenario_family(rows, seed=42)
    assert len(train) + len(val) + len(test) == len(rows)
    assert any(r["scenario_family"] == "unseen_fam" for r in test)
    leak = check_split_leakage(train, val, test)
    assert leak["passed"] is True


def test_splitter_is_deterministic_for_fixed_seed() -> None:
    rows = [_row(i, f"fam_{i // 2}", cat="research") for i in range(20)]
    t1, v1, e1 = split_by_scenario_family(rows, seed=7)
    t2, v2, e2 = split_by_scenario_family(rows, seed=7)
    assert [r["id"] for r in t1] == [r["id"] for r in t2]
    assert [r["id"] for r in v1] == [r["id"] for r in v2]
    assert [r["id"] for r in e1] == [r["id"] for r in e2]
