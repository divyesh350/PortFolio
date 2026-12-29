"""Re-export the canonical backend contract for CPU and Colab tooling."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))
from app.services.local_v2_contracts import *  # noqa: F403
