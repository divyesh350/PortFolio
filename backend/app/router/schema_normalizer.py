"""
File: schema_normalizer.py
Description: Per-provider JSON Schema normalizer and <= 2.2k token dynamic tool slicer.

Responsibilities:
    - Sanitize tool parameter schemas for Gemini Protobuf (`to_gemini_schema`) by removing
      unsupported JSON Schema keywords and array `type` unions.
    - Relax numeric `minimum`/`maximum` constraints for Groq (`to_groq_schema`).
    - Enforce `<= 2,200` estimated token cap per turn via `slice_tools_by_namespaces()`.

Dependencies:
    - copy
    - json

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import copy
import json
from typing import Any

MAX_BOUND_TOOL_TOKENS = 2200

GEMINI_FORBIDDEN_KEYS: frozenset[str] = frozenset(
    {
        "$schema",
        "$id",
        "$defs",
        "definitions",
        "$ref",
        "additionalProperties",
        "default",
        "examples",
        "propertyNames",
        "patternProperties",
        "exclusiveMinimum",
        "exclusiveMaximum",
        "const",
        "anyOf",
        "oneOf",
        "allOf",
    }
)


def _collapse_nullable_union(node: dict[str, Any]) -> dict[str, Any]:
    """Flatten `anyOf` / `oneOf` nullable unions or array `type` fields for Gemini."""
    out = dict(node)
    raw_type = out.get("type")
    if isinstance(raw_type, list):
        non_null = [t for t in raw_type if t != "null"]
        out["type"] = non_null[0] if non_null else "string"
        if "null" in raw_type:
            out["nullable"] = True

    for union_key in ("anyOf", "oneOf"):
        if union_key in out and isinstance(out[union_key], list):
            variants = [v for v in out[union_key] if isinstance(v, dict)]
            non_null_variants = [v for v in variants if v.get("type") != "null"]
            has_null = len(non_null_variants) < len(variants)
            chosen = dict(non_null_variants[0]) if non_null_variants else {"type": "string"}
            out.pop(union_key, None)
            for k, v in chosen.items():
                out.setdefault(k, v)
            if has_null:
                out["nullable"] = True
    return out


def to_gemini_schema(schema: dict[str, Any]) -> dict[str, Any]:
    """Recursively normalize a JSON Schema object for Gemini FunctionDeclaration Protobuf."""
    cleaned = _collapse_nullable_union(copy.deepcopy(schema))
    for forbidden in GEMINI_FORBIDDEN_KEYS:
        cleaned.pop(forbidden, None)

    props = cleaned.get("properties")
    if isinstance(props, dict):
        cleaned["properties"] = {
            k: to_gemini_schema(v) if isinstance(v, dict) else v for k, v in props.items()
        }

    items = cleaned.get("items")
    if isinstance(items, dict):
        cleaned["items"] = to_gemini_schema(items)

    return cleaned


def to_groq_schema(schema: dict[str, Any]) -> dict[str, Any]:
    """Strip numeric min/max bounds that trigger Groq `tool_use_failed` 400 errors."""
    cleaned = copy.deepcopy(schema)
    cleaned.pop("minimum", None)
    cleaned.pop("maximum", None)
    cleaned.pop("exclusiveMinimum", None)
    cleaned.pop("exclusiveMaximum", None)

    props = cleaned.get("properties")
    if isinstance(props, dict):
        cleaned["properties"] = {
            k: to_groq_schema(v) if isinstance(v, dict) else v for k, v in props.items()
        }

    items = cleaned.get("items")
    if isinstance(items, dict):
        cleaned["items"] = to_groq_schema(items)

    return cleaned


def normalize_tools_for_provider(
    tools: list[dict[str, Any]],
    provider: str,
) -> list[dict[str, Any]]:
    """Normalize OpenAI-style tool specs for the target LLM provider."""
    normalized: list[dict[str, Any]] = []
    for tool in tools:
        fn = tool.get("function") if isinstance(tool, dict) else None
        if not isinstance(fn, dict):
            continue
        params = fn.get("parameters") or {"type": "object", "properties": {}}
        if provider == "gemini":
            clean_params = to_gemini_schema(params)
        elif provider == "groq":
            clean_params = to_groq_schema(params)
        else:
            clean_params = copy.deepcopy(params)

        normalized.append(
            {
                "type": "function",
                "function": {
                    "name": fn.get("name", ""),
                    "description": fn.get("description", ""),
                    "parameters": clean_params,
                },
            }
        )
    return normalized


def estimate_tool_schema_tokens(tools: list[dict[str, Any]]) -> int:
    """Estimate token cost of serialized JSON tool definitions (~4 chars/token)."""
    if not tools:
        return 0
    raw = json.dumps(tools, separators=(",", ":"))
    return max(1, len(raw) // 4)


def slice_tools_by_namespaces(
    tool_catalog: dict[str, list[dict[str, Any]]],
    namespaces: list[str],
    *,
    max_tokens: int = MAX_BOUND_TOOL_TOKENS,
) -> list[dict[str, Any]]:
    """Bind only tools from requested namespaces while enforcing `<= max_tokens`."""
    selected: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    used_tokens = 0

    for ns in namespaces:
        for tool in tool_catalog.get(ns, []):
            fn_name = str(tool.get("function", {}).get("name") or "")
            if not fn_name or fn_name in seen_names:
                continue
            tool_tok = estimate_tool_schema_tokens([tool])
            if used_tokens + tool_tok > max_tokens:
                continue
            selected.append(tool)
            seen_names.add(fn_name)
            used_tokens += tool_tok

    return selected
