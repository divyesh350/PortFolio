"""Owned-fixture Obscura benchmark harness and 240-row promotion scorer."""

from __future__ import annotations

import argparse
import json
import os
from itertools import product
from math import ceil, isfinite
from pathlib import Path
from statistics import median
from typing import Any

FIXTURES = ("static", "js", "scroll", "form", "image", "pdf")
ENGINES = ("chromium", "obscura")
PHASES = ("cold", "warm")
ATTEMPTS_PER_CELL = 10


def score(rows: list[dict[str, Any]]) -> bool:
    """Validate a complete 240-row benchmark suite and evaluate the promotion gate.

    Requires every `(provider, case, phase, attempt)` cell exactly once with no
    fallback spoofing (`actual_provider == provider`), passing correctness and
    cleanup on every sample, and either >=20% lower median peak RSS or >=20%
    faster p95 latency with <=10% regression on the other metric.
    """
    keys = set(product(ENGINES, FIXTURES, PHASES, range(ATTEMPTS_PER_CELL)))
    seen: set[tuple[Any, ...]] = set()
    for row in rows:
        key = tuple(row[k] for k in ("provider", "case", "phase", "attempt"))
        if key in seen or key not in keys or row.get("actual_provider") != key[0]:
            raise ValueError("invalid sample identity")
        seen.add(key)
        if row.get("correct") is not True or row.get("cleanup_ok") is not True:
            return False
        for metric in ("ms", "rss_mib"):
            val = row.get(metric)
            if type(val) not in (int, float) or not isfinite(val) or val <= 0:
                raise ValueError("invalid metric")
    if seen != keys:
        raise ValueError("incomplete benchmark")

    def metrics(engine: str) -> tuple[float, float]:
        subset = [r for r in rows if r["provider"] == engine]
        times = sorted(float(r["ms"]) for r in subset)
        rss = median(float(r["rss_mib"]) for r in subset)
        p95 = times[ceil(0.95 * len(times)) - 1]
        return rss, p95

    chrom_rss, chrom_p95 = metrics("chromium")
    obscura_rss, obscura_p95 = metrics("obscura")
    return (obscura_rss <= 0.8 * chrom_rss and obscura_p95 <= 1.1 * chrom_p95) or (
        obscura_p95 <= 0.8 * chrom_p95 and obscura_rss <= 1.1 * chrom_rss
    )


def summarize(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Produce a human-readable scorecard summary without claiming promotion."""
    result: dict[str, Any] = {"sampleCount": len(rows), "engines": {}}
    for engine in ENGINES:
        subset = [r for r in rows if r.get("provider") == engine]
        if not subset:
            continue
        times = sorted(float(r["ms"]) for r in subset if isinstance(r.get("ms"), (int, float)))
        rss_vals = [
            float(r["rss_mib"]) for r in subset if isinstance(r.get("rss_mib"), (int, float))
        ]
        result["engines"][engine] = {
            "count": len(subset),
            "correctCount": sum(1 for r in subset if r.get("correct") is True),
            "cleanupOkCount": sum(1 for r in subset if r.get("cleanup_ok") is True),
            "medianRssMib": round(median(rss_vals), 2) if rss_vals else None,
            "p95Ms": round(times[ceil(0.95 * len(times)) - 1], 2) if times else None,
        }
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Obscura 240-row benchmark harness & scorer")
    parser.add_argument(
        "--score",
        type=Path,
        default=None,
        help="Path to a JSON file containing a 240-row benchmark sample array",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("backend/tests/obscura_benchmark_report.json"),
        help="Output path for the JSON report",
    )
    args = parser.parse_args()

    enabled = os.environ.get("OBSCURA_ENABLED", "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }

    if args.score is not None:
        loaded = json.loads(args.score.read_text(encoding="utf-8"))
        rows = loaded["samples"] if isinstance(loaded, dict) else loaded
        try:
            passed = score(rows)
            report = {
                "enabled": enabled,
                "promotion": "eligible_pending_isolation_review"
                if passed
                else "manual_experimental_only",
                "scorePassed": passed,
                "summary": summarize(rows),
                "fixtures": list(FIXTURES),
            }
        except ValueError as exc:
            report = {
                "enabled": enabled,
                "promotion": "manual_experimental_only",
                "scorePassed": False,
                "error": str(exc),
                "summary": summarize(rows if isinstance(rows, list) else []),
                "fixtures": list(FIXTURES),
            }
    else:
        report = {
            "enabled": enabled,
            "promotion": "manual_experimental_only",
            "scorePassed": False,
            "reason": (
                "Benchmark host run required: 10 cold and 10 warm samples per fixture "
                "across chromium and obscura (240 rows total). Promotion stays blocked "
                "until isolation fixtures pass. Pass --score <samples.json> to evaluate."
            ),
            "fixtures": list(FIXTURES),
            "expectedRows": len(ENGINES) * len(FIXTURES) * len(PHASES) * ATTEMPTS_PER_CELL,
            "samples": [],
        }

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report))


if __name__ == "__main__":
    main()
