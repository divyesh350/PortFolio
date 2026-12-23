"""Gemini Decisions API adapter (Decision 2, then Decision 1)."""

from __future__ import annotations

import logging
import time
from typing import Any

import httpx

from app.core.utils import get_http_client
from app.services.decision._serialize import normalize_answers
from app.services.decision.types import DecisionQuestion, DecisionResult

logger = logging.getLogger(__name__)

GEMINI_DECISIONS_URL = "https://generativelanguage.googleapis.com/v1beta/decisions"
DECISION_2_MODEL = "gemini-decision-2"
DECISION_1_MODEL = "gemini-decision-1"
DEFAULT_MODEL = DECISION_2_MODEL


def questions_to_gemini_map(questions: tuple[DecisionQuestion, ...]) -> dict[str, Any]:
    """Map internal questions onto Gemini Decisions criteria keys."""
    out: dict[str, Any] = {}
    for q in questions:
        body: dict[str, Any] = {"type": q.qtype, "instructions": q.instructions or q.question_id}
        if q.qtype == "noul" and isinstance(q.criteria, dict):
            true_desc = q.criteria.get("true_description") or q.criteria.get("true") or ""
            false_desc = q.criteria.get("false_description") or q.criteria.get("false") or ""
            if true_desc or false_desc:
                body["criteria"] = {
                    "true_description": str(true_desc),
                    "false_description": str(false_desc),
                }
        elif q.qtype in {"choice", "score"} and q.criteria is not None:
            body["criteria"] = q.criteria
        out[q.question_id] = body
    return out


class GeminiDecisionProvider:
    provider_id = "gemini"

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
        payload = {
            "model": selected,
            "input": state,
            "questions": questions_to_gemini_map(questions),
        }
        client = get_http_client()
        resp = await client.post(
            GEMINI_DECISIONS_URL,
            headers={
                "x-goog-api-key": self._api_key,
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=timeout_sec,
        )
        resp.raise_for_status()
        data = resp.json()
        if not isinstance(data, dict):
            raise ValueError("Gemini decisions response was not an object")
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
            input_tokens=int(usage.get("total_input_tokens") or usage.get("input_tokens") or 0),
            output_tokens=int(usage.get("total_output_tokens") or usage.get("output_tokens") or 0),
        )

    async def health_check(self) -> bool:
        if not self._api_key:
            return False
        try:
            client = get_http_client()
            resp = await client.get(
                "https://generativelanguage.googleapis.com/v1beta/models",
                headers={"x-goog-api-key": self._api_key},
                timeout=4.0,
            )
            return resp.status_code == 200
        except (httpx.HTTPError, OSError):
            return False
