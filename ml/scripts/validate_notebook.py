"""
File: validate_notebook.py
Description: Validates `ml/notebooks/train_jarvis_core.ipynb` structure (nbformat v4),
             presence of all 21 required sections, Python AST syntax (stripping IPython
             shell escapes), and absence of hardcoded credentials.

Dependencies:
    - Pure Python standard library
    - ml/teacher/validators.py

Used by:
    - ml/tests/test_notebook_structure.py
    - Local CPU validation

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import ast
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.teacher.validators import scan_for_secrets

REQUIRED_SECTIONS = [
    "1. Environment Setup",
    "2. GPU Detection",
    "3. Google Drive Mounting",
    "4. Dependency Installation",
    "5. Dataset Loading",
    "6. Dataset Validation",
    "7. Base Model Download from Hugging Face",
    "8. Tokenizer and Chat Template Preparation",
    "9. Baseline Model Evaluation",
    "10. QLoRA Configuration",
    "11. Smoke-Test Training",
    "12. Full Fine-Tuning",
    "13. Checkpoint Saving",
    "14. Resume Interrupted Training",
    "15. Validation and Held-Out Evaluation",
    "16. LoRA Adapter Export",
    "17. Merge LoRA Adapters into Original Base Model",
    "18. GGUF Conversion",
    "19. Q4_K_M Quantization",
    "20. Final Model Verification",
    "21. Upload Final Artifacts to Private Model Repository",
]


def _strip_magics(src: str) -> str:
    lines: list[str] = []
    skip_cont = False
    for line in src.splitlines():
        if skip_cont:
            skip_cont = line.rstrip().endswith("\\")
            continue
        stripped = line.lstrip()
        if stripped.startswith(("!", "%")):
            indent = line[: len(line) - len(stripped)]
            lines.append(f"{indent}pass")
            skip_cont = line.rstrip().endswith("\\")
        else:
            lines.append(line)
    return "\n".join(lines)


def validate_notebook(nb_path: Path) -> dict[str, object]:
    data = json.loads(nb_path.read_text(encoding="utf-8"))
    if data.get("nbformat") != 4:
        raise AssertionError(f"Expected nbformat=4, got {data.get('nbformat')}")

    md_text = "\n".join(
        "".join(c.get("source", []))
        for c in data["cells"]
        if c.get("cell_type") == "markdown"
    )
    missing = [sec for sec in REQUIRED_SECTIONS if sec not in md_text]
    if missing:
        raise AssertionError(f"Missing required notebook sections: {missing}")

    code_cells = [c for c in data["cells"] if c.get("cell_type") == "code"]
    for idx, cell in enumerate(code_cells):
        raw = "".join(cell.get("source", []))
        secrets = scan_for_secrets(raw)
        if secrets:
            raise AssertionError(f"Secret detected in code cell #{idx}: {secrets}")
        cleaned = _strip_magics(raw)
        ast.parse(cleaned, filename=f"notebook_cell_{idx}.py")

    return {
        "valid": True,
        "total_cells": len(data["cells"]),
        "code_cells": len(code_cells),
        "sections_verified": len(REQUIRED_SECTIONS),
    }


def main() -> None:
    nb_path = REPO_ROOT / "ml" / "notebooks" / "train_jarvis_core.ipynb"
    result = validate_notebook(nb_path)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
