"""Decision engine: cache, fallback chain, circuit breaker, telemetry."""

from __future__ import annotations

import contextlib
import hashlib
import json
import logging
from typing import Any

import httpx
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import (
    AccountScope,
    redis_get_str,
    redis_set_str,
    scope_redis_key,
)
from app.services.agent_registry import get_tool_names_for_agents
from app.services.decision.deterministic import DeterministicDecisionProvider
from app.services.decision.gemini import (
    DECISION_1_MODEL,
    DECISION_2_MODEL,
    GeminiDecisionProvider,
)
from app.services.decision.groq_structured import GroqStructuredDecisionProvider
from app.services.decision.nvidia import DEFAULT_MODEL as NVIDIA_MODEL
from app.services.decision.nvidia import NvidiaDecisionProvider
from app.services.decision.openrouter import DEFAULT_MODEL as OR_MODEL
from app.services.decision.openrouter import OpenRouterDecisionProvider
from app.services.decision.questions import (
    build_model_assign_questions,
    build_output_check_questions,
    build_swarm_gate_questions,
    build_turn_routing_questions,
)
from app.services.decision.redact import build_decision_state
from app.services.decision.types import (
    DecisionQuestion,
    DecisionRequest,
    DecisionResult,
    DecisionSettings,
    TurnRoutingRecommendation,
)
from app.services.neural.intent import is_ack_only_request
from app.services.neural.turn_decision import analyze_turn_request
from app.services.secrets import resolve_many_secrets

logger = logging.getLogger(__name__)

COOLDOWN_PREFIX = "jarvis:decision:cooldown:"
HEALTH_PREFIX = "jarvis:decision:health:"
CACHE_TTL_SEC = 900


async def _is_in_cooldown(redis_client: Redis | None, provider: str) -> bool:
    if redis_client is None:
        return False
    try:
        return bool(await redis_client.exists(f"{COOLDOWN_PREFIX}{provider}"))
    except (RedisError, OSError):
        return False


async def _mark_cooldown(redis_client: Redis | None, provider: str, *, seconds: int) -> None:
    if redis_client is None:
        return
    with contextlib.suppress(RedisError, OSError):
        await redis_client.set(f"{COOLDOWN_PREFIX}{provider}", "1", ex=max(5, seconds))


async def _record_health(
    redis_client: Redis | None, provider: str, *, ok: bool, latency_ms: float
) -> None:
    if redis_client is None:
        return
    key = f"{HEALTH_PREFIX}{provider}"
    with contextlib.suppress(RedisError, OSError, ValueError, TypeError):
        raw = await redis_client.get(key)
        data = json.loads(raw) if raw else {"ok": 0, "err": 0, "avgMs": 0.0}
        if ok:
            prev_ok = int(data.get("ok") or 0)
            prev_avg = float(data.get("avgMs") or 0.0)
            data["ok"] = prev_ok + 1
            data["avgMs"] = (
                latency_ms if prev_ok == 0 else round(prev_avg * 0.7 + latency_ms * 0.3, 1)
            )
        else:
            data["err"] = int(data.get("err") or 0) + 1
        await redis_client.set(key, json.dumps(data), ex=21_600)


def _cache_key(
    scope: AccountScope,
    *,
    purpose: str,
    state: str,
    questions: tuple[DecisionQuestion, ...],
    model: str,
) -> str:
    digest_src = json.dumps(
        {
            "purpose": purpose,
            "model": model,
            "state": state,
            "q": [(q.question_id, q.qtype, q.instructions) for q in questions],
        },
        sort_keys=True,
    )
    digest = hashlib.sha256(digest_src.encode()).hexdigest()[:32]
    return scope_redis_key(scope, f"jarvis:decision:{digest}")


def should_skip_decision_api(
    prompt: str,
    *,
    ack_active: bool,
    requested_agent: str,
) -> bool:
    clean = (prompt or "").strip()
    if not clean or len(clean) < 8:
        return True
    if ack_active or is_ack_only_request(clean):
        return True
    if requested_agent != "auto":
        return True
    low = clean.lower()
    if low in {"hi", "hello", "hey", "thanks", "thank you", "ok", "okay", "done"}:
        return True
    gate = analyze_turn_request(clean, requested_agent=requested_agent)
    if gate.routing_reason.startswith("direct_") and "zero_tools" in gate.routing_reason:
        return True
    return gate.routing_reason in {
        "ack_only_listening_mode",
        "stop_search_only",
        "result_list_comparison",
        "job_constraint_amendment",
    }


def answer_confidence(result: DecisionResult, question_id: str) -> float:
    """Return confidence for the question being acted on, never a sibling max."""
    ans = result.answers.get(question_id)
    if ans is None:
        return 0.0
    if ans.confidence is not None:
        return float(ans.confidence)
    if ans.noul is not None:
        return max(float(ans.noul), 1.0 - float(ans.noul))
    return 0.0


def _confidence_from_result(result: DecisionResult, *, question_id: str = "primary_agent") -> float:
    """Prefer the acted-on question; fall back to intent only when that answer is missing."""
    acted = answer_confidence(result, question_id)
    if acted > 0.0 or question_id in result.answers:
        return acted
    return answer_confidence(result, "intent")


def recommendation_from_result(
    result: DecisionResult,
    *,
    settings: DecisionSettings,
    deterministic_agents: tuple[str, ...],
) -> TurnRoutingRecommendation:
    agent_ans = result.answers.get("primary_agent")
    intent_ans = result.answers.get("intent")
    rag_ans = result.answers.get("needs_rag")
    bg_ans = result.answers.get("needs_background")
    pri_ans = result.answers.get("task_priority")

    selected_agent = (
        agent_ans.choice
        if agent_ans and agent_ans.choice
        else (deterministic_agents[0] if deterministic_agents else "conversation")
    )
    if selected_agent == "conversation":
        agents: tuple[str, ...] = ()
    else:
        agents = (selected_agent,) if selected_agent else deterministic_agents

    tools = tuple(get_tool_names_for_agents(list(agents), max_tools=6))
    needs_rag = bool(
        rag_ans and rag_ans.noul is not None and rag_ans.noul >= settings.noul_threshold
    )
    needs_bg = bool(bg_ans and bg_ans.noul is not None and bg_ans.noul >= settings.noul_threshold)
    priority = float(pri_ans.score) if pri_ans and pri_ans.score is not None else 0.5
    conf = _confidence_from_result(result, question_id="primary_agent")
    intent = intent_ans.choice if intent_ans and intent_ans.choice else None

    det_set = set(deterministic_agents)
    model_set = set(agents)
    shadow_disagreement = bool(det_set and model_set and det_set != model_set)

    return TurnRoutingRecommendation(
        primary_intent=intent,
        selected_agents=agents,
        selected_tools=tools,
        needs_rag=needs_rag,
        needs_background=needs_bg,
        priority_score=priority,
        confidence=conf,
        provider=result.provider,
        model=result.model,
        latency_ms=result.latency_ms,
        fallback_reason=result.fallback_reason,
        shadow_disagreement=shadow_disagreement,
    )


class DecisionEngine:
    """Orchestrates provider fallback and caching for batched decisions."""

    async def decide(
        self,
        db: AsyncSession | None,
        redis_client: Redis | None,
        *,
        scope: AccountScope,
        request: DecisionRequest,
        settings: DecisionSettings,
    ) -> DecisionResult:
        from app.core.config import get_settings

        keys = (
            await resolve_many_secrets(db, ["gemini", "nvidia", "openrouter", "groq"]) if db else {}
        )
        keys = {name: key for name, key in keys.items() if get_settings().allows_private(name)}
        model = request.model_override or (DECISION_2_MODEL if keys.get("gemini") else NVIDIA_MODEL)
        cache_key = _cache_key(
            scope,
            purpose=request.purpose,
            state=request.state,
            questions=request.questions,
            model=model,
        )
        cached = await redis_get_str(redis_client, cache_key)
        if cached:
            try:
                payload = json.loads(cached)
                answers_raw = payload.get("answers") or {}
                from app.services.decision._serialize import normalize_answers

                return DecisionResult(
                    provider=str(payload.get("provider") or "cache"),
                    model=str(payload.get("model") or model),
                    answers=normalize_answers(answers_raw),  # type: ignore[arg-type]
                    latency_ms=int(payload.get("latency_ms") or 0),
                    input_tokens=int(payload.get("input_tokens") or 0),
                    output_tokens=int(payload.get("output_tokens") or 0),
                    cache_hit=True,
                )
            except (json.JSONDecodeError, TypeError, ValueError):
                pass

        chain: list[tuple[str, Any, str]] = []
        if keys.get("gemini") and not await _is_in_cooldown(redis_client, "gemini"):
            gemini = GeminiDecisionProvider(keys["gemini"])
            preferred = request.model_override
            if preferred in {DECISION_2_MODEL, DECISION_1_MODEL}:
                chain.append(("gemini", gemini, preferred))
            else:
                chain.append(("gemini", gemini, DECISION_2_MODEL))
                chain.append(("gemini", gemini, DECISION_1_MODEL))
        if keys.get("nvidia") and not await _is_in_cooldown(redis_client, "nvidia"):
            chain.append(("nvidia", NvidiaDecisionProvider(keys["nvidia"]), NVIDIA_MODEL))
        if keys.get("openrouter") and not await _is_in_cooldown(redis_client, "openrouter"):
            chain.append(("openrouter", OpenRouterDecisionProvider(keys["openrouter"]), OR_MODEL))
        if keys.get("groq") and not await _is_in_cooldown(redis_client, "groq"):
            chain.append(
                ("groq", GroqStructuredDecisionProvider(keys["groq"]), "openai/gpt-oss-20b")
            )
        chain.append(("deterministic", DeterministicDecisionProvider(), "rules"))

        last_error: str | None = None
        for provider_id, adapter, mid in chain:
            try:
                result = await adapter.decide(
                    state=request.state,
                    questions=request.questions,
                    model_id=mid,
                    timeout_sec=settings.timeout_sec,
                )
                if provider_id != "deterministic" and last_error:
                    result = DecisionResult(
                        provider=result.provider,
                        model=result.model,
                        answers=result.answers,
                        latency_ms=result.latency_ms,
                        input_tokens=result.input_tokens,
                        output_tokens=result.output_tokens,
                        fallback_reason=last_error,
                    )
                await _record_health(
                    redis_client, provider_id, ok=True, latency_ms=result.latency_ms
                )
                if provider_id != "deterministic":
                    await self._cache_result(redis_client, cache_key, result)
                return result
            except httpx.HTTPStatusError as exc:
                status = exc.response.status_code
                await _record_health(redis_client, provider_id, ok=False, latency_ms=0)
                if status == 429:
                    await _mark_cooldown(redis_client, provider_id, seconds=60)
                elif status in (401, 403):
                    await _mark_cooldown(redis_client, provider_id, seconds=300)
                last_error = f"{provider_id}_http_{status}"
                logger.info("Decision provider %s failed: %s", provider_id, last_error)
            except (httpx.HTTPError, OSError, ValueError, RuntimeError) as exc:
                await _record_health(redis_client, provider_id, ok=False, latency_ms=0)
                last_error = f"{provider_id}_{type(exc).__name__}"
                logger.info("Decision provider %s error: %s", provider_id, exc)

        # Should never happen because deterministic is last
        return await DeterministicDecisionProvider().decide(
            state=request.state,
            questions=request.questions,
            model_id="rules",
            timeout_sec=settings.timeout_sec,
        )

    async def _cache_result(
        self, redis_client: Redis | None, cache_key: str, result: DecisionResult
    ) -> None:
        serializable_answers = {
            k: {
                "type": v.qtype,
                "noul": v.noul,
                "choice": v.choice,
                "score": v.score,
                "confidence": v.confidence,
                "probabilities": v.probabilities,
                "value": v.value,
            }
            for k, v in result.answers.items()
        }
        payload = json.dumps(
            {
                "provider": result.provider,
                "model": result.model,
                "answers": serializable_answers,
                "latency_ms": result.latency_ms,
                "input_tokens": result.input_tokens,
                "output_tokens": result.output_tokens,
            }
        )
        await redis_set_str(redis_client, cache_key, payload, ex=CACHE_TTL_SEC)

    async def evaluate_turn_routing(
        self,
        db: AsyncSession | None,
        redis_client: Redis | None,
        *,
        scope: AccountScope,
        prompt: str,
        agent_hint: str,
        settings: DecisionSettings,
        deterministic_agents: tuple[str, ...],
        tool_candidates: tuple[str, ...] = (),
    ) -> tuple[DecisionResult, TurnRoutingRecommendation]:
        state = build_decision_state(
            user_prompt=prompt,
            agent_hint=agent_hint,
            tool_names=tool_candidates,
        )
        questions = build_turn_routing_questions()
        req = DecisionRequest(purpose="turn_routing", state=state, questions=questions)
        result = await self.decide(db, redis_client, scope=scope, request=req, settings=settings)
        rec = recommendation_from_result(
            result, settings=settings, deterministic_agents=deterministic_agents
        )
        return result, rec

    async def evaluate_swarm_gate(
        self,
        db: AsyncSession | None,
        redis_client: Redis | None,
        *,
        scope: AccountScope,
        prompt: str,
        settings: DecisionSettings,
    ) -> tuple[DecisionResult, str, float]:
        """Choose direct, single, or swarm for this request."""
        state = build_decision_state(user_prompt=prompt, agent_hint="auto")
        questions = build_swarm_gate_questions()
        req = DecisionRequest(purpose="swarm_gate", state=state, questions=questions)
        result = await self.decide(db, redis_client, scope=scope, request=req, settings=settings)
        choice_ans = result.answers.get("execution_mode")
        choice = choice_ans.choice if choice_ans and choice_ans.choice else "single"
        if choice not in {"direct", "single", "swarm"}:
            choice = "single"
        return result, choice, answer_confidence(result, "execution_mode")

    async def evaluate_model_assignment(
        self,
        db: AsyncSession | None,
        redis_client: Redis | None,
        *,
        scope: AccountScope,
        state: str,
        step_briefs: tuple[tuple[str, str], ...],
        eligible_models: tuple[tuple[str, str], ...],
        settings: DecisionSettings,
    ) -> DecisionResult:
        questions = build_model_assign_questions(step_briefs, eligible_models)
        req = DecisionRequest(purpose="swarm_assign", state=state, questions=questions)
        return await self.decide(db, redis_client, scope=scope, request=req, settings=settings)

    async def evaluate_output_check(
        self,
        db: AsyncSession | None,
        redis_client: Redis | None,
        *,
        scope: AccountScope,
        state: str,
        settings: DecisionSettings,
    ) -> DecisionResult:
        questions = build_output_check_questions()
        req = DecisionRequest(purpose="swarm_check", state=state, questions=questions)
        return await self.decide(db, redis_client, scope=scope, request=req, settings=settings)


decision_engine = DecisionEngine()
