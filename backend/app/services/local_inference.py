"""Optional local inference. Default off; never authorizes writes."""

from __future__ import annotations

import os
import resource
import time
from typing import Any


def local_inference_enabled(*, settings_flag: bool = False) -> bool:
    env_on = os.environ.get("JARVIS_LOCAL_INFERENCE", "").strip() == "1"
    return bool(settings_flag or env_on) and env_on


def classify_with_local_model(
    prompt: str,
    *,
    enabled: bool,
    model_path: str = "",
) -> dict[str, Any] | None:
    del prompt
    if not enabled or not model_path:
        return None
    return None


def measure_local_inference(
    prompt: str,
    *,
    enabled: bool,
    model_path: str = "",
) -> dict[str, Any]:
    started = time.perf_counter()
    rss_before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    result = classify_with_local_model(prompt, enabled=enabled, model_path=model_path)
    rss_after = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return {
        "enabled": bool(enabled),
        "fallback": result is None,
        "authorizedWrite": False,
        "latencyMs": round((time.perf_counter() - started) * 1000.0, 3),
        "rssBytes": int(rss_after or rss_before or 0),
        "quality": None if result is None else result.get("label"),
    }
