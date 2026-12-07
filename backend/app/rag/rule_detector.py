"""
File: rule_detector.py
Description: Layer 1 PersonaRule & `preferredAddress` automatic behavioral adaptation.

Responsibilities:
    - Detect explicit salutation overrides ("call me Boss", "address me as Sir")
      and update `JarvisSettings.preferredAddress` immediately.
    - Detect standing behavioral rules via background LLM offload and persist `PersonaRule`.

Dependencies:
    - sqlalchemy

Author: Divyesh
Created: 2026-12-07
"""

from __future__ import annotations

import json
import logging
import re

import httpx
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import get_jarvis_settings, redis_delete
from app.db.models.jarvis import PersonaRule
from app.router.model_factory import run_routed_completion

logger = logging.getLogger(__name__)

_SALUTATION_RE = re.compile(
    r"\b(?:call me|address me as|refer to me as)\s+[\"']?([a-zA-Z][a-zA-Z0-9 _-]{0,24})[\"']?",
    re.IGNORECASE,
)
_SALUTATION_TAIL_RE = re.compile(
    r"\s+(?:from now on|going forward|instead|please|always|forever)\b.*$",
    re.IGNORECASE,
)


def extract_salutation_override(user_input: str) -> str | None:
    """Extract explicit naming preference like 'call me Boss'."""
    match = _SALUTATION_RE.search(user_input or "")
    if not match:
        return None
    val = _SALUTATION_TAIL_RE.sub("", match.group(1)).strip(" .!,?\"'")
    return val or None


async def detect_and_persist_rule(
    db: AsyncSession,
    redis_client: Redis | None,
    user_input: str,
    *,
    source_message_id: str | None = None,
) -> dict[str, object]:
    """Detect salutation or standing behavioral preferences without blocking the turn."""
    salutation = extract_salutation_override(user_input)
    if salutation:
        settings = await get_jarvis_settings(db, create_if_missing=True)
        assert settings is not None
        settings.preferredAddress = salutation
        await db.commit()
        await redis_delete(redis_client, "jarvis:hot:settings:v1", "jarvis:state:v1")
        return {"preferredAddress": salutation, "ruleAdded": False}

    if not any(
        cue in user_input.lower()
        for cue in ("always ", "never ", "from now on", "remember to ", "prefer ")
    ):
        return {"preferredAddress": None, "ruleAdded": False}

    try:
        res = await run_routed_completion(
            db=db,
            redis_client=redis_client,
            profile="background",
            privacy_sensitive=True,
            surface="rule_detector",
            messages=[
                {
                    "role": "system",
                    "content": (
                        "Extract a standing behavioral rule if present as JSON: "
                        '{"rule": str | null, "scope": "global" | "ops" | "voice" | "finance"}.'
                    ),
                },
                {"role": "user", "content": user_input[:600]},
            ],
        )
        data = json.loads(res.text)
        rule_text = str(data.get("rule") or "").strip()
        if rule_text:
            db.add(
                PersonaRule(
                    ruleText=rule_text,
                    scope=str(data.get("scope") or "global"),
                    sourceMessageId=source_message_id,
                    isActive=True,
                )
            )
            await db.commit()
            return {"preferredAddress": None, "ruleAdded": True, "ruleText": rule_text}
    except (
        httpx.HTTPError,
        json.JSONDecodeError,
        SQLAlchemyError,
        RedisError,
        RuntimeError,
        ValueError,
        TypeError,
    ) as exc:
        logger.debug("Rule detection skipped: %s", exc)
    return {"preferredAddress": None, "ruleAdded": False}
