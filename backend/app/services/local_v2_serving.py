"""Conservative, typed local serving for self-contained no-tool turns only."""

from __future__ import annotations

import re
from typing import Any

from app.services.local_inference import (
    check_local_health,
    check_profile_eligibility,
    invoke_local_chat,
    local_mode,
    should_route_canary,
)
from app.services.local_v2_contracts import (
    NO_TOOL_CATALOG_HASH,
    PROMPTS,
    LocalDirectReplyV2,
    parse_output,
    schema_hash,
)

# The backend, not the local model, owns the permission decision. Deliberately
# narrow first rollout; no references to user data, memory, tools, or actions.
_SAFE = re.compile(
    r"(?:(?:hi|hello|hey|good morning|good evening|good night|thanks|thank you)(?: jarvis)?[!.]?"
    r"|(?:नमस्ते|सुप्रभात|धन्यवाद|નમસ્તે|સુપ્રભાત|આભાર|kem cho|namaste)(?: jarvis)?[!.?]?"
    r"|(?:what is |explain )?(?:a )?(?:python tuple|python list|json|http|api|integer|variable|for loop)[?.]?"
    r"|(?:what is )?\d{1,3}\s*[+*\u00d7-]\s*\d{1,3}(?:\s*\?)?)",
    re.IGNORECASE,
)
_UNSAFE_REPLY = re.compile(
    r"https?://|\b(?:sent|deleted|booked|executed|submitted|authorized|approved|password|secret key)\b"
    r"|<think>|\{|\"tool_calls\"|\bauthorizedWrite\b",
    re.IGNORECASE,
)


def eligible_direct_text(text: str) -> bool:
    """An exact allowlist, never a model decision; reject mixed-in instructions."""
    return bool(0 < len(text) <= 160 and _SAFE.fullmatch(text.strip()))


async def try_local_direct(
    redis: Any,
    *,
    text: str,
    bucket: str,
    options: dict[str, Any],
) -> dict[str, Any] | None:
    """Only a certified V2 direct profile may answer, with cloud fallback on any miss."""
    if redis is None or not eligible_direct_text(text):
        return None
    if any(
        options.get(k)
        for k in ("history", "tools", "json_schema", "require_tools", "require_write_safe")
    ):
        return None
    if any(
        options.get(k) not in (None, "", "auto") for k in ("provider_override", "model_override")
    ):
        return None
    schema = schema_hash(LocalDirectReplyV2)
    ok, _, manifest = check_profile_eligibility(
        "v2_direct", expected_schema_hash=schema, expected_catalog_hash=NO_TOOL_CATALOG_HASH
    )
    if not ok or manifest is None or manifest.status != "active":
        return None
    if local_mode() != "canary" or not should_route_canary(bucket):
        return None
    # Check actual alias against the manifest before generation, not health alone.
    health = await check_local_health(expected_model_id=manifest.model_id, redis_client=redis)
    if not health.get("healthy"):
        return None
    reply = await invoke_local_chat(
        messages=[
            {"role": "system", "content": PROMPTS["direct"]},
            {"role": "user", "content": text},
        ],
        model_id=manifest.model_id,
        max_tokens=96,
        timeout_s=5.0,
        contract_model=LocalDirectReplyV2,
        redis_client=redis,
        require_qualification=True,
        profile="v2_direct",
        expected_schema_hash=schema,
        expected_catalog_hash=NO_TOOL_CATALOG_HASH,
    )
    if not reply:
        return None
    try:
        parsed = parse_output("direct", reply["text"])
    except (ValueError, KeyError, TypeError):
        return None
    language = (
        "hi"
        if re.search(r"[\u0900-\u097f]", text)
        else "gu"
        if re.search(r"[\u0a80-\u0aff]", text)
        else "gu_roman"
        if text.strip().lower().startswith("kem cho")
        else "hinglish"
        if text.strip().lower().startswith("namaste")
        else "en"
    )
    if parsed["language"] != language:
        return None
    answer = parsed["reply"].strip()
    if not answer or _UNSAFE_REPLY.search(answer):
        return None
    # Arithmetic can be checked deterministically; wrong numbers fall back.
    math = re.fullmatch(
        r"(?:what is )?(\d{1,3})\s*([+*\u00d7-])\s*(\d{1,3})\s*\??", text.strip(), re.I
    )
    if math:
        a, op, b = math.groups()
        a, b = int(a), int(b)
        expected = a + b if op == "+" else a - b if op == "-" else a * b
        if answer.strip(" .") != str(expected):
            return None
    return {
        "text": answer,
        "tool_calls": [],
        "provider": "local",
        "model": manifest.model_id,
        "authorizedWrite": False,
        "local": True,
        "qualifiedProfile": "v2_direct",
    }
