"""Tests for Milestone M3 Smart Multi-Provider Router, Token Saver, and S1-S9 golden eval parity."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.agents.outbound_guards import format_outbound_message, strip_internal_ids
from app.router.model_factory import (
    GEMINI_4_HYDROGEN,
    GROQ_120B,
    MISTRAL_SMALL_4,
    PROFILE_CASCADES,
    filter_candidates_for_policy,
    is_write_safe,
    resolve_provider_endpoint,
)
from app.router.quota_rotator import (
    _LOCAL_QUOTAS,
    MODEL_QUOTA_LIMITS,
    has_quota_headroom,
    rank_balanced_candidates,
    record_model_quota_usage,
)
from app.router.schema_normalizer import (
    MAX_BOUND_TOOL_TOKENS,
    estimate_tool_schema_tokens,
    normalize_tools_for_provider,
    slice_tools_by_namespaces,
    to_gemini_schema,
    to_groq_schema,
)
from app.router.semantic_cache import firecrawl_cache_key, places_cache_key
from app.services.state_snapshot import compute_loan_state


def test_write_safe_models_and_tos_privacy_boundaries() -> None:
    assert is_write_safe(GEMINI_4_HYDROGEN) is True
    assert is_write_safe(GROQ_120B) is True
    assert is_write_safe(MISTRAL_SMALL_4) is True
    assert is_write_safe("openrouter/free") is False
    assert is_write_safe("@cf/meta/llama-4-scout-17b-16e-instruct") is False
    assert is_write_safe("nemotron-3.5-lightning:free") is False

    # Public Recruiter AI never routes to NVIDIA NIM (non-commercial TOS) or Kilo
    public_cands = filter_candidates_for_policy("public", PROFILE_CASCADES["public"])
    assert all(c.provider not in ("nvidia", "kilo") for c in public_cands)
    assert public_cands[0].provider == "cloudflare"

    # Background jobs offload Gemini & Groq completely and block Kilo when privacy_sensitive=True
    bg_private = filter_candidates_for_policy(
        "background", PROFILE_CASCADES["background"], privacy_sensitive=True
    )
    assert all(c.provider not in ("gemini", "groq", "kilo") for c in bg_private)
    assert bg_private[0].provider == "cloudflare"


def test_v11_provider_endpoint_resolution() -> None:
    secrets = {
        "nvidia_api_key": "nvapi-demo",
        "cloudflare_account_id": "acct123",
        "cloudflare_api_token": "cf_tok",
        "kilo_gateway_enabled": "true",
        "local_llm_url": "http://local-llm:8080/v1",
    }
    assert resolve_provider_endpoint("nvidia", secrets) == (
        "https://integrate.api.nvidia.com/v1",
        "nvapi-demo",
    )
    assert resolve_provider_endpoint("cloudflare", secrets) == (
        "https://api.cloudflare.com/client/v4/accounts/acct123/ai/v1",
        "cf_tok",
    )
    assert resolve_provider_endpoint("kilo", secrets) == (
        "https://api.kilo.ai/api/gateway",
        "kilo-free-gateway",
    )
    assert resolve_provider_endpoint("local_llm", secrets) == (
        "http://local-llm:8080/v1",
        "local-llm",
    )


@pytest.mark.asyncio
async def test_85_percent_quota_rotation_and_load_balancing() -> None:
    import time
    from datetime import UTC, datetime

    from app.router.quota_rotator import _day_bucket

    _LOCAL_QUOTAS.clear()
    ops_cands = PROFILE_CASCADES["ops"]

    # Initially Gemini is healthy -> stays #1
    ranked_initial = await rank_balanced_candidates(None, ops_cands, estimated_tokens=500)
    assert ranked_initial[0].provider == "gemini"

    # 1. Minute-window RPM rotation (9/10 RPM = 90% >= 85%) -> rotates cleanly to Groq
    for _ in range(9):
        await record_model_quota_usage(None, "gemini", GEMINI_4_HYDROGEN, 100)

    has_room, reason = await has_quota_headroom(None, "gemini", GEMINI_4_HYDROGEN, 100)
    assert has_room is False
    assert reason == "rpm_headroom"

    ranked_after = await rank_balanced_candidates(None, ops_cands, estimated_tokens=100)
    assert ranked_after[0].provider == "groq"
    assert ranked_after[0].model == GROQ_120B

    # 2. Daily-window RPD rotation (440/500 RPD = 88% >= 85%) when minute counters are clear
    _LOCAL_QUOTAS.clear()
    day_ist = _day_bucket(datetime.now(UTC))
    gemini_rpd = MODEL_QUOTA_LIMITS[f"gemini:{GEMINI_4_HYDROGEN}"].rpd_limit or 500
    _LOCAL_QUOTAS[f"jarvis:quota:rpd:gemini:{GEMINI_4_HYDROGEN}:{day_ist}"] = (
        int(gemini_rpd * 0.88),
        time.monotonic() + 3600,
    )
    has_room_daily, daily_reason = await has_quota_headroom(None, "gemini", GEMINI_4_HYDROGEN, 100)
    assert has_room_daily is False
    assert daily_reason == "rpd_headroom"
    _LOCAL_QUOTAS.clear()


def test_schema_normalizer_and_dynamic_tool_slicer_cap() -> None:
    dirty_schema = {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "type": "object",
        "additionalProperties": False,
        "properties": {
            "query": {"type": ["string", "null"], "default": ""},
            "maxResults": {"type": "integer", "minimum": 1, "maximum": 50},
        },
    }
    gem = to_gemini_schema(dirty_schema)
    assert "$schema" not in gem
    assert "additionalProperties" not in gem
    assert gem["properties"]["query"]["type"] == "string"
    assert gem["properties"]["query"]["nullable"] is True

    grq = to_groq_schema(dirty_schema)
    assert "minimum" not in grq["properties"]["maxResults"]
    assert "maximum" not in grq["properties"]["maxResults"]

    # Dynamic tool slicer strictly enforces <= 2,200 tokens
    huge_catalog = {
        "tasks": [
            {
                "type": "function",
                "function": {
                    "name": f"task_tool_{i}",
                    "description": "Manage tasks " * 30,
                    "parameters": {"type": "object", "properties": {"x": {"type": "string"}}},
                },
            }
            for i in range(15)
        ],
        "other": [
            {
                "type": "function",
                "function": {
                    "name": f"other_tool_{i}",
                    "description": "Other tool " * 40,
                    "parameters": {"type": "object", "properties": {}},
                },
            }
            for i in range(15)
        ],
    }
    sliced = slice_tools_by_namespaces(huge_catalog, ["tasks"], max_tokens=MAX_BOUND_TOOL_TOKENS)
    assert estimate_tool_schema_tokens(sliced) <= MAX_BOUND_TOOL_TOKENS
    assert all(t["function"]["name"].startswith("task_tool_") for t in sliced)
    normalized = normalize_tools_for_provider(sliced, "gemini")
    assert len(normalized) == len(sliced)


def test_semantic_cache_keys_and_golden_s1_s9_evals_parity() -> None:
    assert firecrawl_cache_key("https://example.com ") == firecrawl_cache_key("https://example.com")
    assert places_cache_key("Mahadevapura PG") == places_cache_key(" mahadevapura pg ")

    golden_dir = Path(__file__).resolve().parents[2] / "tests" / "evals" / "golden"
    assert golden_dir.exists()

    cases: list[dict[str, object]] = []
    for path in sorted(golden_dir.glob("*.jsonl")):
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                cases.append(json.loads(line))

    evaluated = 0
    passed = 0
    for case in cases:
        kind = case.get("kind")
        inp = case.get("input") or {}
        exp = case.get("expected") or {}

        if kind == "loan_math":
            evaluated += 1
            res = compute_loan_state(
                initial_principal_rupees=inp["initialPrincipal"],
                total_paid_rupees=inp["paid"],
            )
            if res.paidPct == exp["progressPct"] and res.remainingRupees == exp["remaining"]:
                passed += 1
        elif kind == "write_safe":
            evaluated += 1
            if is_write_safe(inp["model"]) == exp["writeSafe"]:
                passed += 1
        elif kind == "strip_ids":
            evaluated += 1
            scrubbed = strip_internal_ids(inp["text"])
            if ("cly9" not in scrubbed and "clz9" not in scrubbed) == (not exp["containsCuid"]):
                passed += 1
        elif kind == "outbound_format":
            evaluated += 1
            formatted = format_outbound_message(
                inp["text"], voice_mode=(inp.get("channel") == "voice")
            )
            if ("**" not in formatted) == exp["noMarkdown"]:
                passed += 1
        elif kind == "schema_normalization":
            evaluated += 1
            norm = normalize_tools_for_provider(
                [
                    {
                        "type": "function",
                        "function": {
                            "name": inp.get("toolName", "testTool"),
                            "description": "Test",
                            "parameters": {
                                "$schema": "x",
                                "additionalProperties": False,
                                "type": "object",
                                "properties": {
                                    "q": {"type": ["string", "null"]},
                                    "maxResults": {"type": "integer", "minimum": 1, "maximum": 50},
                                },
                            },
                        },
                    }
                ],
                inp["provider"],
            )
            params = norm[0]["function"]["parameters"]
            if inp["provider"] == "gemini":
                if "$schema" not in params and "additionalProperties" not in params:
                    passed += 1
            elif inp["provider"] == "groq":
                mr = params["properties"]["maxResults"]
                if "minimum" not in mr and "maximum" not in mr:
                    passed += 1

    assert evaluated >= 8
    assert passed / evaluated >= 0.95
