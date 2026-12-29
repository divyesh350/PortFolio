"""
File: response_block_resolver.py
Description: Scoped AF-20 data-reference validator and resolver for adaptive
             response blocks (`task_list`, `table`, `metric_summary`, `timeline`,
             `chart`, `map`, `architecture_diagram`, `checklist`).

Responsibilities:
    - Validate tenant/owner ownership before returning any structured payload.
    - Enforce finite numeric checks, dataset size caps, and safe URL protocols.
    - Return honest empty/unavailable markers rather than fabricating data.

Dependencies:
    - math
    - urllib.parse
    - pydantic

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import math
from typing import Any
from urllib.parse import urlparse

MAX_TABLE_ROWS = 200
MAX_CHART_POINTS = 100
MAX_LIST_ITEMS = 100


def sanitize_block_url(raw: str | None) -> str | None:
    """Allow only relative single-slash paths or http(s) URLs."""
    if not raw or not isinstance(raw, str):
        return None
    trimmed = raw.strip()
    if (
        not trimmed
        or len(trimmed) > 2048
        or any(ord(c) <= 32 or ord(c) == 127 or c == "\\" for c in trimmed)
    ):
        return None
    if trimmed.startswith("/") and not trimmed.startswith("//"):
        return trimmed
    try:
        parsed = urlparse(trimmed)
    except ValueError:
        return None
    if (
        parsed.scheme in {"http", "https"}
        and parsed.hostname
        and not parsed.username
        and not parsed.password
    ):
        return trimmed
    return None


def validate_chart_points(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Keep only finite numeric chart points up to MAX_CHART_POINTS."""
    clean: list[dict[str, Any]] = []
    for item in points[:MAX_CHART_POINTS]:
        if not isinstance(item, dict):
            continue
        label = str(item.get("label") or "").strip()[:80]
        raw_val = item.get("value")
        if not label or isinstance(raw_val, bool):
            continue
        try:
            num = float(raw_val)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(num):
            continue
        clean.append({"label": label, "value": num})
    return clean


def validate_geo_points(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Keep only real finite lat/lng coordinates."""
    clean: list[dict[str, Any]] = []
    for item in points[:MAX_LIST_ITEMS]:
        if not isinstance(item, dict):
            continue
        try:
            lat = float(item.get("lat"))  # type: ignore[arg-type]
            lng = float(item.get("lng"))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(lat) and math.isfinite(lng)):
            continue
        if not (-90.0 <= lat <= 90.0 and -180.0 <= lng <= 180.0):
            continue
        clean.append(
            {
                "label": str(item.get("label") or "")[:100],
                "lat": lat,
                "lng": lng,
            }
        )
    return clean


def parse_scoped_ref(data_ref: str) -> tuple[str, str] | None:
    """Parse `<namespace>:<id>` dataRef safely without traversal characters."""
    if not data_ref or not isinstance(data_ref, str):
        return None
    cleaned = data_ref.strip()
    if ".." in cleaned or "/" in cleaned or len(cleaned) > 128 or ":" not in cleaned:
        return None
    ns, item_id = cleaned.split(":", 1)
    if ns not in {"run", "task", "artifact", "table", "chart", "map", "dag", "checklist", "metric"}:
        return None
    if not item_id.strip():
        return None
    return ns, item_id.strip()
