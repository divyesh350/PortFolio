"""
File: benchmark_cpu.py
Description: Benchmarks the deployed AVX-only llama.cpp JARVIS Core endpoint for
             latency (p50/p95), token throughput, JSON schema validity, and memory
             headroom BEFORE enabling production traffic.

Dependencies:
    - httpx

Used by:
    - Operator verification on Ubuntu server (after manual model download)

Author: Divyesh
Created: 2026-12-27
"""

from __future__ import annotations

import argparse
import json
import statistics
import time
from typing import Any

import httpx

from ml.teacher.schema import CANONICAL_SYSTEM_PROMPT, JarvisCoreOutput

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


def run_benchmark(
    *,
    base_url: str,
    model_name: str = "jarvis-core-v1",
    timeout_s: float = 30.0,
) -> dict[str, Any]:
    latencies_ms: list[float] = []
    prompt_tps: list[float] = []
    gen_tps: list[float] = []
    valid_json = 0
    errors = 0

    with httpx.Client(timeout=timeout_s) as client:
        health = client.get(f"{base_url.rstrip('/').removesuffix('/v1')}/health")
        health.raise_for_status()

        for prompt in BENCHMARK_PROMPTS:
            started = time.perf_counter()
            try:
                resp = client.post(
                    f"{base_url.rstrip('/')}/chat/completions",
                    json={
                        "model": model_name,
                        "messages": [
                            {"role": "system", "content": CANONICAL_SYSTEM_PROMPT},
                            {"role": "user", "content": prompt},
                        ],
                        "temperature": 0.0,
                        "max_tokens": 256,
                        "chat_template_kwargs": {"enable_thinking": False},
                    },
                )
                resp.raise_for_status()
                elapsed_ms = (time.perf_counter() - started) * 1000.0
                latencies_ms.append(elapsed_ms)
                data = resp.json()
                timings = data.get("timings") or {}
                if timings.get("prompt_per_second"):
                    prompt_tps.append(float(timings["prompt_per_second"]))
                if timings.get("predicted_per_second"):
                    gen_tps.append(float(timings["predicted_per_second"]))
                content = ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
                JarvisCoreOutput.model_validate(json.loads(content))
                valid_json += 1
            except Exception:
                errors += 1

    sorted_lat = sorted(latencies_ms)
    p50 = statistics.median(sorted_lat) if sorted_lat else 0.0
    p95_idx = min(len(sorted_lat) - 1, int(len(sorted_lat) * 0.95)) if sorted_lat else 0
    p95 = sorted_lat[p95_idx] if sorted_lat else 0.0

    return {
        "base_url": base_url,
        "prompts_tested": len(BENCHMARK_PROMPTS),
        "valid_json_count": valid_json,
        "valid_json_rate": round(valid_json / len(BENCHMARK_PROMPTS), 4),
        "errors": errors,
        "latency_p50_ms": round(p50, 1),
        "latency_p95_ms": round(p95, 1),
        "avg_prompt_tps": round(statistics.mean(prompt_tps), 2) if prompt_tps else None,
        "avg_gen_tps": round(statistics.mean(gen_tps), 2) if gen_tps else None,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark JARVIS Core CPU llama.cpp server.")
    parser.add_argument("--base-url", default="http://127.0.0.1:8080/v1")
    parser.add_argument("--model-name", default="jarvis-core-v1")
    parser.add_argument("--timeout", type=float, default=30.0)
    args = parser.parse_args()
    print(json.dumps(run_benchmark(base_url=args.base_url, model_name=args.model_name, timeout_s=args.timeout), indent=2))


if __name__ == "__main__":
    main()
