#!/usr/bin/env python3
"""Offline decision routing benchmark (deterministic provider; optional live keys)."""

from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app.services.decision.deterministic import DeterministicDecisionProvider  # noqa: E402
from app.services.decision.questions import build_turn_routing_questions  # noqa: E402

BENCHMARK = BACKEND / "tests" / "evals" / "decision_benchmark.json"


async def main() -> int:
    raw = json.loads(BENCHMARK.read_text(encoding="utf-8"))
    cases = raw["cases"] if isinstance(raw, dict) else raw
    provider = DeterministicDecisionProvider()
    qs = build_turn_routing_questions()
    ok = 0
    for row in cases:
        state = f"User message:\n{row['prompt']}"
        result = await provider.decide(
            state=state,
            questions=qs,
            model_id="rules",
            timeout_sec=2.5,
        )
        pri = result.answers.get("primary_agent")
        agent = pri.choice if pri else None
        gold = row.get("gold_deterministic", row.get("gold_agent"))
        if agent == gold:
            ok += 1
        else:
            print(f"MISS {row.get('id')}: got={agent!r} expected={gold!r}")
    total = len(cases)
    print(f"deterministic: {ok}/{total} ({100 * ok / max(1, total):.1f}%)")
    if os.environ.get("DECISION_BENCHMARK_LIVE") == "1":
        print("live eval not configured in CI; set vault keys and use pytest mocks")
    return 0 if ok == total else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
