"""
File: verify_phase10_live.py
Description: Read-only Phase 10 live autonomous intelligence, provider smoke tests,
             and CPU/latency/token/discovery benchmarks (zero secrets printed,
             zero real emails/applications/prod mutations).

Usage:
    (cd backend && uv run python scripts/verify_phase10_live.py)

Author: Divyesh
Created: 2026-12-29
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import time
from pathlib import Path
from typing import Any

import httpx

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def _load_dotenv_if_present() -> None:
    env_file = REPO_ROOT / ".env"
    if not env_file.exists():
        return
    for raw in env_file.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


async def _probe_groq() -> dict[str, Any]:
    key = os.getenv("GROQ_API_KEY", "").strip()
    if not key:
        return {"status": "blocked", "reason": "GROQ_API_KEY not set"}
    t0 = time.perf_counter()
    async with httpx.AsyncClient(timeout=20.0) as client:
        r = await client.post(
            "https://api.groq.com/openai/v1/chat/completions",
            headers={"Authorization": f"Bearer {key}"},
            json={
                "model": "llama-3.1-8b-instant",
                "messages": [{"role": "user", "content": "What is 17 * 23? Number only."}],
                "max_tokens": 16,
                "temperature": 0,
            },
        )
    ms = round((time.perf_counter() - t0) * 1000, 1)
    if not r.is_success:
        return {"status": "error", "http": r.status_code, "latencyMs": ms}
    txt = r.json()["choices"][0]["message"]["content"].strip()
    return {
        "status": "verified",
        "latencyMs": ms,
        "answer": txt[:60],
        "correct": "391" in txt,
    }


async def _probe_gemini_chat() -> dict[str, Any]:
    key = os.getenv("GEMINI_API_KEY", "").strip()
    if not key:
        return {"status": "blocked", "reason": "GEMINI_API_KEY not set"}
    t0 = time.perf_counter()
    async with httpx.AsyncClient(timeout=25.0) as client:
        r = await client.post(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
            headers={"x-goog-api-key": key},
            json={
                "contents": [{"parts": [{"text": "Reply with exactly: OK"}]}],
                "generationConfig": {"maxOutputTokens": 12, "temperature": 0},
            },
        )
    ms = round((time.perf_counter() - t0) * 1000, 1)
    if not r.is_success:
        return {"status": "error", "http": r.status_code, "latencyMs": ms}
    parts = r.json().get("candidates", [{}])[0].get("content", {}).get("parts", [{}])
    return {
        "status": "verified",
        "latencyMs": ms,
        "answer": str(parts[0].get("text", "")).strip()[:40],
    }


async def _probe_gemini_embed() -> dict[str, Any]:
    key = os.getenv("GEMINI_API_KEY", "").strip()
    billing = os.getenv("GEMINI_BILLING_CONFIRMED", "").strip().lower() in {"1", "true", "yes"}
    if not key:
        return {"status": "blocked", "reason": "GEMINI_API_KEY not set"}
    if not billing:
        return {"status": "blocked", "reason": "GEMINI_BILLING_CONFIRMED is false"}
    t0 = time.perf_counter()
    async with httpx.AsyncClient(timeout=20.0) as client:
        r = await client.post(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent",
            headers={"x-goog-api-key": key},
            json={
                "model": "models/gemini-embedding-001",
                "content": {
                    "parts": [{"text": "Search unresolved Jira and GitHub checkout issues"}]
                },
                "outputDimensionality": 768,
            },
        )
    ms = round((time.perf_counter() - t0) * 1000, 1)
    if not r.is_success:
        return {"status": "error", "http": r.status_code, "latencyMs": ms}
    vals = r.json().get("embedding", {}).get("values") or []
    return {
        "status": "verified",
        "latencyMs": ms,
        "dims": len(vals),
        "model": "gemini-embedding-001",
    }


async def _probe_gemini_embed_locked() -> dict[str, Any]:
    """Also test repo's locked `gemini-embedding-2` model name."""
    key = os.getenv("GEMINI_API_KEY", "").strip()
    if not key:
        return {"status": "blocked", "reason": "GEMINI_API_KEY not set"}
    t0 = time.perf_counter()
    async with httpx.AsyncClient(timeout=20.0) as client:
        r = await client.post(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent",
            headers={"x-goog-api-key": key},
            json={
                "model": "models/gemini-embedding-2",
                "content": {
                    "parts": [{"text": "Search unresolved Jira and GitHub checkout issues"}]
                },
                "outputDimensionality": 768,
            },
        )
    ms = round((time.perf_counter() - t0) * 1000, 1)
    if not r.is_success:
        return {
            "status": "error",
            "http": r.status_code,
            "latencyMs": ms,
            "model": "gemini-embedding-2",
        }
    vals = r.json().get("embedding", {}).get("values") or []
    return {"status": "verified", "latencyMs": ms, "dims": len(vals), "model": "gemini-embedding-2"}


async def _probe_tavily() -> dict[str, Any]:
    key = os.getenv("TAVILY_API_KEY", "").strip()
    if not key:
        return {"status": "blocked", "reason": "TAVILY_API_KEY not set"}
    t0 = time.perf_counter()
    async with httpx.AsyncClient(timeout=20.0) as client:
        r = await client.post(
            "https://api.tavily.com/search",
            json={
                "api_key": key,
                "query": "FastAPI lifespan events official docs",
                "max_results": 2,
            },
        )
    ms = round((time.perf_counter() - t0) * 1000, 1)
    if not r.is_success:
        return {"status": "error", "http": r.status_code, "latencyMs": ms}
    rows = r.json().get("results") or []
    return {"status": "verified", "latencyMs": ms, "resultCount": len(rows)}


async def _probe_firecrawl() -> dict[str, Any]:
    key = os.getenv("FIRECRAWL_API_KEY", "").strip()
    if not key:
        return {"status": "blocked", "reason": "FIRECRAWL_API_KEY not set"}
    t0 = time.perf_counter()
    async with httpx.AsyncClient(timeout=25.0) as client:
        r = await client.post(
            "https://api.firecrawl.dev/v1/scrape",
            headers={"Authorization": f"Bearer {key}"},
            json={"url": "https://example.com", "formats": ["markdown"]},
        )
    ms = round((time.perf_counter() - t0) * 1000, 1)
    if not r.is_success:
        return {"status": "error", "http": r.status_code, "latencyMs": ms}
    md = str((r.json().get("data") or {}).get("markdown") or "")
    return {"status": "verified", "latencyMs": ms, "chars": len(md)}


async def _probe_google_places() -> dict[str, Any]:
    key = os.getenv("GOOGLE_PLACES_API_KEY", "").strip()
    if not key:
        return {"status": "blocked", "reason": "GOOGLE_PLACES_API_KEY not set"}
    t0 = time.perf_counter()
    async with httpx.AsyncClient(timeout=20.0) as client:
        r = await client.post(
            "https://places.googleapis.com/v1/places:searchText",
            headers={
                "X-Goog-Api-Key": key,
                "X-Goog-FieldMask": "places.displayName,places.websiteUri",
            },
            json={"textQuery": "coffee shop in Indiranagar Bangalore", "pageSize": 2},
        )
    ms = round((time.perf_counter() - t0) * 1000, 1)
    if not r.is_success:
        return {"status": "error", "http": r.status_code, "latencyMs": ms}
    places = r.json().get("places") or []
    return {"status": "verified", "latencyMs": ms, "count": len(places)}


async def _probe_browser_providers() -> dict[str, Any]:
    out: dict[str, Any] = {}
    # Browserless /json/version is read-only; Anchor/Kernel key checks stay strictly non-mutating.
    bl = os.getenv("BROWSERLESS_TOKEN", "").strip()
    if bl:
        try:
            async with httpx.AsyncClient(timeout=12.0) as c:
                r = await c.get(f"https://production-sfo.browserless.io/json/version?token={bl}")
            out["browserless"] = {
                "status": "verified" if r.is_success else "error",
                "http": r.status_code,
            }
        except Exception as exc:
            out["browserless"] = {"status": "error", "error": type(exc).__name__}
    else:
        out["browserless"] = {"status": "blocked", "reason": "BROWSERLESS_TOKEN not set"}

    for env_name, key_name in [("ANCHOR_API_KEY", "anchor"), ("KERNEL_API_KEY", "kernel")]:
        if os.getenv(env_name, "").strip():
            out[key_name] = {
                "status": "key_present_not_launched",
                "note": "Avoided spinning paid cloud browser",
            }
        else:
            out[key_name] = {"status": "blocked", "reason": f"{env_name} not set"}
    return out


async def _probe_autonomous_routing_live() -> dict[str, Any]:
    """Call real Gemini 2.5 Flash with canonical V2 discovered tool schemas (zero mocked LLM)."""
    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not gemini_key:
        return {"status": "blocked", "reason": "GEMINI_API_KEY not set"}

    from app.services.agent_runtime.catalog.discovery import discover_tools
    from app.services.agent_runtime.catalog.live_handlers import build_live_registry
    from app.services.agent_runtime.contracts import WritePolicy
    from app.services.agent_runtime.policy import PolicyContext, resolve_effective_policy

    def _clean_schema(node: Any) -> Any:
        if isinstance(node, dict):
            cleaned: dict[str, Any] = {}
            if "anyOf" in node and isinstance(node["anyOf"], list):
                picked = next(
                    (x for x in node["anyOf"] if isinstance(x, dict) and x.get("type") != "null"),
                    None,
                )
                if picked:
                    node = {**{k: v for k, v in node.items() if k != "anyOf"}, **picked}
            for k, v in node.items():
                if k in {"additionalProperties", "$defs", "title", "default", "anyOf"}:
                    continue
                if k == "type" and isinstance(v, list):
                    v = next((x for x in v if x != "null"), "string")
                cleaned[k] = _clean_schema(v)
            if cleaned.get("type") == "object" and "properties" not in cleaned:
                cleaned["properties"] = {}
            if "required" in cleaned and isinstance(cleaned.get("properties"), dict):
                props = cleaned["properties"]
                req = [r for r in cleaned["required"] if r in props]
                if req:
                    cleaned["required"] = req
                else:
                    cleaned.pop("required", None)
            return cleaned
        if isinstance(node, list):
            return [_clean_schema(x) for x in node]
        return node

    reg = build_live_registry()
    prompts = [
        ("direct_math", "What is 19 * 23? Answer briefly with the number.", None),
        (
            "hinglish_typo_neg",
            "banglore k whitefeild me best cafe dhundho, koi outreach ya message mat karna",
            "discover_local_businesses",
        ),
        ("gujarati_tasks", "મારા આજના પેન્ડિંગ ટાસ્ક બતાવો", "life_os_tasks_read"),
        ("task_recall", "What happened to my CRM comparison background task?", "search_tasks"),
        ("research_multi", "Compare React 19 and Next.js 16 official docs", "web_search"),
    ]
    results: dict[str, Any] = {}
    async with httpx.AsyncClient(timeout=25.0) as client:
        for label, prompt, expect_tool in prompts:
            pol = resolve_effective_policy(server_default=WritePolicy(), user_text=prompt)
            pctx = PolicyContext(tenant_id="t1", owner_id="u1", effective_policy=pol)
            disc = discover_tools(reg, query=prompt, policy_ctx=pctx, free_only=True)
            f_decls = [
                {
                    "name": s["name"],
                    "description": (s.get("description") or "")[:200],
                    "parameters": _clean_schema(s.get("parameters") or {"type": "object"}),
                }
                for s in disc.hydrated_schemas
            ]
            t0 = time.perf_counter()
            payload: dict[str, Any] = {
                "systemInstruction": {
                    "parts": [
                        {
                            "text": (
                                "You are JARVIS. Answer directly when no tool is needed. "
                                "Call a tool ONLY when live external or account data is required. "
                                "Honor every negation/prohibition strictly."
                            )
                        }
                    ]
                },
                "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                "generationConfig": {"temperature": 0, "maxOutputTokens": 120},
            }
            if f_decls:
                payload["tools"] = [{"functionDeclarations": f_decls}]
            r = await client.post(
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
                headers={"x-goog-api-key": gemini_key},
                json=payload,
            )
            ms = round((time.perf_counter() - t0) * 1000, 1)
            if not r.is_success:
                results[label] = {
                    "status": "error",
                    "http": r.status_code,
                    "latencyMs": ms,
                    "detail": r.text[:180],
                }
                continue
            cand = (r.json().get("candidates") or [{}])[0]
            parts = (cand.get("content") or {}).get("parts") or []
            tcalls = [p["functionCall"]["name"] for p in parts if "functionCall" in p]
            text_out = " ".join(str(p.get("text") or "") for p in parts if "text" in p).strip()
            usage = r.json().get("usageMetadata") or {}
            results[label] = {
                "status": "verified",
                "model": "gemini-2.5-flash",
                "latencyMs": ms,
                "shortlistCount": len(disc.summaries),
                "hydratedCount": len(disc.hydrated_schemas),
                "toolCalls": tcalls,
                "expectedTool": expect_tool,
                "externalWriteAllowed": pol.allow_external_write,
                "tokens": usage.get("totalTokenCount"),
                "replyPreview": text_out[:80],
            }
    return results


async def _bench_discovery_and_context() -> dict[str, Any]:
    from pydantic import BaseModel

    from app.services.agent_runtime.broker import ToolDef, ToolRegistry
    from app.services.agent_runtime.catalog.discovery import discover_tools
    from app.services.agent_runtime.context_manager import (
        assemble_role_context,
        default_grant_for_role,
    )
    from app.services.agent_runtime.contracts import ToolResult, WritePolicy
    from app.services.agent_runtime.policy import PolicyContext

    class _A(BaseModel):
        q: str

    async def _noop(_c: Any, _a: BaseModel) -> ToolResult:
        return ToolResult(call_id="1", tool="x", status="ok")

    pctx = PolicyContext(tenant_id="t1", owner_id="u1", effective_policy=WritePolicy())
    scaling: dict[str, Any] = {}
    for size in (10, 100, 1000, 10000):
        reg = ToolRegistry()
        for i in range(size):
            tag = ("checkout", "issues", "bugs") if i == size // 2 else (f"svc{i}", "misc")
            reg.register(
                ToolDef(
                    name=f"tool_{i}",
                    description=f"Synthetic tool number {i} for {' '.join(tag)}",
                    args_model=_A,
                    risk="read",
                    capability=f"cap.{i}",
                    handler=_noop,
                    tags=tag,
                )
            )
        t0 = time.perf_counter()
        disc = discover_tools(reg, query="find unresolved checkout issues", policy_ctx=pctx)
        scaling[str(size)] = {
            "ms": round((time.perf_counter() - t0) * 1000, 2),
            "summaries": len(disc.summaries),
            "hydrated": len(disc.hydrated_schemas),
        }

    history = [
        {"id": f"m-{i}", "role": "user" if i % 2 == 0 else "assistant", "content": f"msg {i} " * 40}
        for i in range(40)
    ]
    t1 = time.perf_counter()
    pkt = assemble_role_context(
        grant=default_grant_for_role("life_os", purpose="task_read"),
        instructions="Read tasks only.",
        objective="Show overdue tasks.",
        policy=WritePolicy(),
        history=history,
        model_window=32_768,
    )
    ctx_ms = round((time.perf_counter() - t1) * 1000, 2)
    return {
        "catalogScaling": scaling,
        "contextAssembly": {
            "ms": ctx_ms,
            "manifest": pkt.manifest.model_dump(mode="json") if pkt.manifest else {},
        },
    }


async def main() -> None:
    _load_dotenv_if_present()
    out: dict[str, Any] = {}
    out["providers"] = {
        "groq_chat": await _probe_groq(),
        "gemini_chat": await _probe_gemini_chat(),
        "gemini_embed_001": await _probe_gemini_embed(),
        "gemini_embed_2_locked": await _probe_gemini_embed_locked(),
        "tavily": await _probe_tavily(),
        "firecrawl": await _probe_firecrawl(),
        "google_places": await _probe_google_places(),
        "browser": await _probe_browser_providers(),
        "composio": (
            {
                "status": "blocked",
                "reason": "COMPOSIO_API_KEY and JARVIS_COMPOSIO_ENABLED not configured",
            }
            if not os.getenv("COMPOSIO_API_KEY", "").strip()
            else {"status": "key_present_not_synced"}
        ),
        "gmail_calendar": {
            "status": "blocked",
            "reason": "Read-only probe deferred: no interactive OAuth token checked without mutating dev DB",
        },
    }
    out["autonomousLive"] = await _probe_autonomous_routing_live()
    out["benchmarks"] = await _bench_discovery_and_context()
    print(json.dumps(out, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    asyncio.run(main())
