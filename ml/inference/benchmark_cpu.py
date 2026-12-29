"""
File: benchmark_cpu.py
Description: Benchmarks the deployed AVX-only llama.cpp JARVIS Core endpoint on
             V2 contracts (`local.intent.v2` / `local.direct.v2`) for cold/warm
             latency (p50/p95 including timeouts/errors), throughput, strict
             schema validity, queue wait, and RSS/memory headroom.

Dependencies:
    - httpx
    - pydantic

Used by:
    - Operator verification on isolated AVX-only test host (flag OFF for user traffic)

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import argparse
import json
import resource
import statistics
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

from ml.teacher.schema import LocalDirectReplyV2, LocalIntentV2, contract_hash

V2_INTENT_SYSTEM_PROMPT = (
    "Return ONLY one strict JSON object matching local.intent.v2: "
    '{"schema_version":"local.intent.v2","intent":"conversation|recall|research|'
    'action_request|task_control|tutoring|unknown","decision":"direct_candidate|'
    'needs_clarification|cloud","language":"en|hi|hinglish|gu|gu_roman|mixed",'
    '"constraints":[],"clarification":null}. No extra keys. Advisory only.'
)

V2_DIRECT_SYSTEM_PROMPT = (
    "Return ONLY one strict JSON object matching local.direct.v2: "
    '{"schema_version":"local.direct.v2","language":"en|hi|hinglish|gu|gu_roman|mixed",'
    '"reply":"..."}. Short helpful reply only. No tools, receipts, or URLs.'
)

BENCHMARK_PROMPTS = [
    "Hello Jarvis",
    "Show my overdue tasks in Life OS.",
    "Check my unread Gmail messages.",
    "Search my Obsidian vault for architecture notes.",
    "Log already-paid expense: ₹250 for coffee.",
    "Mere aaj ke tasks batao.",
    "Mara Google Drive ni files batav.",
    "Teach me what LoRA rank means.",
]


def _percentile(sorted_vals: list[float], pct: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, max(0, int(len(sorted_vals) * pct)))
    return sorted_vals[idx]


def _single_request(
    *,
    base_url: str,
    model_name: str,
    system_prompt: str,
    user_prompt: str,
    contract_cls: type[LocalIntentV2] | type[LocalDirectReplyV2],
    max_tokens: int,
    timeout_s: float,
) -> dict[str, Any]:
    started = time.perf_counter()
    try:
        with httpx.Client(timeout=timeout_s) as client:
            resp = client.post(
                f"{base_url.rstrip('/')}/chat/completions",
                json={
                    "model": model_name,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                    "temperature": 0.0,
                    "max_tokens": max_tokens,
                    "chat_template_kwargs": {"enable_thinking": False},
                },
            )
            elapsed_ms = (time.perf_counter() - started) * 1000.0
            if resp.status_code != 200:
                return {"ok": False, "reason": f"http_{resp.status_code}", "latency_ms": elapsed_ms}
            data = resp.json()
            choice = (data.get("choices") or [{}])[0]
            if choice.get("finish_reason") == "length":
                return {"ok": False, "reason": "truncated", "latency_ms": elapsed_ms}
            content = ((choice.get("message") or {}).get("content") or "").strip()
            contract_cls.model_validate(json.loads(content))
            timings = data.get("timings") or {}
            return {
                "ok": True,
                "reason": "ok",
                "latency_ms": elapsed_ms,
                "prompt_tps": timings.get("prompt_per_second"),
                "gen_tps": timings.get("predicted_per_second"),
            }
    except httpx.TimeoutException:
        return {"ok": False, "reason": "timeout", "latency_ms": (time.perf_counter() - started) * 1000.0}
    except Exception as exc:
        return {
            "ok": False,
            "reason": type(exc).__name__,
            "latency_ms": (time.perf_counter() - started) * 1000.0,
        }


def run_benchmark(
    *,
    base_url: str,
    model_name: str = "jarvis-core-v1",
    contract: str = "local.intent.v2",
    iterations: int = 1,
    concurrency: int = 1,
    timeout_s: float = 30.0,
    artifact_sha256: str = "",
) -> dict[str, Any]:
    if contract == "local.direct.v2":
        system_prompt = V2_DIRECT_SYSTEM_PROMPT
        contract_cls: type[LocalIntentV2] | type[LocalDirectReplyV2] = LocalDirectReplyV2
        max_tokens = 128
    else:
        system_prompt = V2_INTENT_SYSTEM_PROMPT
        contract_cls = LocalIntentV2
        max_tokens = 64

    with httpx.Client(timeout=timeout_s) as client:
        health = client.get(f"{base_url.rstrip('/').removesuffix('/v1')}/health")
        health.raise_for_status()

    # One cold probe before warmed series
    cold = _single_request(
        base_url=base_url,
        model_name=model_name,
        system_prompt=system_prompt,
        user_prompt=BENCHMARK_PROMPTS[0],
        contract_cls=contract_cls,
        max_tokens=max_tokens,
        timeout_s=timeout_s,
    )

    prompts = BENCHMARK_PROMPTS * max(1, iterations)
    if concurrency <= 1:
        outcomes = [
            _single_request(
                base_url=base_url,
                model_name=model_name,
                system_prompt=system_prompt,
                user_prompt=p,
                contract_cls=contract_cls,
                max_tokens=max_tokens,
                timeout_s=timeout_s,
            )
            for p in prompts
        ]
    else:
        with ThreadPoolExecutor(max_workers=concurrency) as pool:
            futs = [
                pool.submit(
                    _single_request,
                    base_url=base_url,
                    model_name=model_name,
                    system_prompt=system_prompt,
                    user_prompt=p,
                    contract_cls=contract_cls,
                    max_tokens=max_tokens,
                    timeout_s=timeout_s,
                )
                for p in prompts
            ]
            outcomes = [f.result() for f in futs]

    # Include timeouts and errors in latency p50/p95 so tail degradation is never hidden.
    all_lats = sorted(float(o["latency_ms"]) for o in outcomes)
    valid_count = sum(1 for o in outcomes if o["ok"])
    error_reasons: dict[str, int] = {}
    for o in outcomes:
        if not o["ok"]:
            r = str(o["reason"])
            error_reasons[r] = error_reasons.get(r, 0) + 1
    prompt_tps = [float(o["prompt_tps"]) for o in outcomes if o.get("prompt_tps")]
    gen_tps = [float(o["gen_tps"]) for o in outcomes if o.get("gen_tps")]
    rss_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss

    return {
        "timestamp": datetime.now(UTC).isoformat(),
        "base_url": base_url,
        "model_name": model_name,
        "artifact_sha256": artifact_sha256,
        "contract": contract,
        "contract_hash": contract_hash(contract_cls),
        "iterations": iterations,
        "concurrency": concurrency,
        "prompts_tested": len(outcomes),
        "cold_start_ms": round(float(cold["latency_ms"]), 1),
        "cold_start_ok": bool(cold["ok"]),
        "valid_count": valid_count,
        "valid_rate": round(valid_count / len(outcomes), 4) if outcomes else 0.0,
        "errors": len(outcomes) - valid_count,
        "error_reasons": error_reasons,
        "latency_p50_ms": round(_percentile(all_lats, 0.50), 1),
        "latency_p95_ms": round(_percentile(all_lats, 0.95), 1),
        "avg_prompt_tps": round(statistics.mean(prompt_tps), 2) if prompt_tps else None,
        "avg_gen_tps": round(statistics.mean(gen_tps), 2) if gen_tps else None,
        "client_peak_rss_raw": int(rss_kb),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark JARVIS Core CPU llama.cpp server.")
    parser.add_argument("--base-url", default="http://127.0.0.1:8080/v1")
    parser.add_argument("--model-name", default="jarvis-core-v1")
    parser.add_argument(
        "--contract",
        choices=["local.intent.v2", "local.direct.v2"],
        default="local.intent.v2",
    )
    parser.add_argument("--iterations", type=int, default=1)
    parser.add_argument("--concurrency", type=int, default=1)
    parser.add_argument("--timeout", type=float, default=30.0)
    parser.add_argument("--artifact-sha256", default="")
    parser.add_argument("--output-json", default="")
    args = parser.parse_args()
    report = run_benchmark(
        base_url=args.base_url,
        model_name=args.model_name,
        contract=args.contract,
        iterations=args.iterations,
        concurrency=args.concurrency,
        timeout_s=args.timeout,
        artifact_sha256=args.artifact_sha256,
    )
    text = json.dumps(report, indent=2) + "\n"
    if args.output_json:
        out = Path(args.output_json)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(text, encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()
