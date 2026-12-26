"""Owned-fixture Obscura benchmark harness. Does not promote the provider."""

from __future__ import annotations

import json
import os
from pathlib import Path

FIXTURES = ("static", "javascript", "scroll", "form", "screenshot", "pdf")


def main() -> None:
    enabled = os.environ.get("OBSCURA_ENABLED", "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }
    report = {
        "enabled": enabled,
        "promotion": "manual_experimental_only",
        "reason": (
            "Benchmark host run required: 10 cold and 10 warm samples per fixture. "
            "Promotion stays blocked until isolation fixtures pass."
        ),
        "fixtures": list(FIXTURES),
        "samples": [],
    }
    out = Path("backend/tests/obscura_benchmark_report.json")
    out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report))


if __name__ == "__main__":
    main()
