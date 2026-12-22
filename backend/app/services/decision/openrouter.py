"""OpenRouter Decisions API adapter for Perplexity Decider V1.3 (free)."""

from __future__ import annotations

import logging
import time
from typing import Any

import httpx

from app.core.utils import get_http_client
from app.services.decision._serialize import normalize_answers, questions_to_api_map
from app.services.decision.types import DecisionQuestion, DecisionResult

logger = logging.getLogger(__name__)

OPENROUTER_DECISIONS_URL = "https://openrouter.ai/api/v1/decisions"
DEFAULT_MODEL = "perplexity/pplx-decider-v1.3:free"
FLASH_MODEL = "perplexity/pplx-decider-flash-v1.3:free"


class OpenRouterDecisionProvider:
    provider_id = "openrouter"

    def __init__(self, api_key: str) -> None:
        self._api_key = api_key

    async def decide(
        self,
        *,
        state: str,
        questions: tuple[DecisionQuestion, ...],
        model_id: str,
        timeout_sec: float,
    ) -> DecisionResult:
        started = time.perf_counter()
        selected = model_id or DEFAULT_MODEL
        payload: dict[str, Any] = {
            "model": selected,
            "state": state,
            "questions": questions_to_api_map(questions),
        }
        if selected.endswith(":free"):
            payload["provider"] = {"max_price": {"prompt": 0, "completion": 0}}
        client = get_http_client()
        resp = await client.post(
            OPENROUTER_DECISIONS_URL,
            headers={
                "Authorization": f"Bearer {self._api_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=timeout_sec,
        )
        resp.raise_for_status()
        data = resp.json()
        if not isinstance(data, dict):
            raise ValueError("OpenRouter decisions response was not an object")
        if data.get("error"):
            raise RuntimeError(str(data.get("error")))
        raw_answers = data.get("answers") or {}
        if not isinstance(raw_answers, dict):
            raw_answers = {}
        usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
        latency_ms = int((time.perf_counter() - started) * 1000)
        return DecisionResult(
            provider=self.provider_id,
            model=str(data.get("model") or selected),
            answers=normalize_answers(raw_answers),  # type: ignore[arg-type]
            latency_ms=latency_ms,
            input_tokens=int(usage.get("input_tokens") or 0),
            output_tokens=int(usage.get("output_tokens") or 0),
        )

    async def health_check(self) -> bool:
        if not self._api_key:
            return False
        try:
            client = get_http_client()
            resp = await client.get(
                "https://openrouter.ai/api/v1/models?output_modalities=decisions",
                headers={"Authorization": f"Bearer {self._api_key}"},
                timeout=5.0,
            )
            return resp.status_code == 200
        except (httpx.HTTPError, OSError):
            return False
