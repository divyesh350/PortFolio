"""NVIDIA integrate API adapter for Perplexity Decider V1.3."""

from __future__ import annotations

import logging
import time

import httpx

from app.core.utils import get_http_client
from app.services.decision._serialize import normalize_answers, questions_to_api_map
from app.services.decision.types import DecisionQuestion, DecisionResult

logger = logging.getLogger(__name__)

NVIDIA_DECISIONS_URL = "https://integrate.api.nvidia.com/v1/decisions"
DEFAULT_MODEL = "perplexity-ai/pplx-decider-v1.3"


class NvidiaDecisionProvider:
    provider_id = "nvidia"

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
        payload = {
            "model": model_id or DEFAULT_MODEL,
            "state": state,
            "questions": questions_to_api_map(questions),
        }
        client = get_http_client()
        resp = await client.post(
            NVIDIA_DECISIONS_URL,
            headers={
                "Authorization": f"Bearer {self._api_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=timeout_sec,
        )
        if resp.status_code in (401, 403):
            resp.raise_for_status()
        resp.raise_for_status()
        data = resp.json()
        if not isinstance(data, dict):
            raise ValueError("NVIDIA decisions response was not an object")
        raw_answers = data.get("answers") or {}
        if not isinstance(raw_answers, dict):
            raw_answers = {}
        usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
        latency_ms = int((time.perf_counter() - started) * 1000)
        return DecisionResult(
            provider=self.provider_id,
            model=str(data.get("model") or payload["model"]),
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
                "https://integrate.api.nvidia.com/v1/models",
                headers={"Authorization": f"Bearer {self._api_key}"},
                timeout=4.0,
            )
            return resp.status_code == 200
        except (httpx.HTTPError, OSError):
            return False
