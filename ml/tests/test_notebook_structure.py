"""Verify Google Colab notebook JSON, required sections, syntax, and secret hygiene."""

from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.scripts.validate_notebook import validate_notebook


def test_colab_notebook_is_valid_and_complete() -> None:
    res = validate_notebook(REPO_ROOT / "ml" / "notebooks" / "train_jarvis_core.ipynb")
    assert res["valid"] is True
    assert res["sections_verified"] == 21
