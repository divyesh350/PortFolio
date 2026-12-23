"""Assign currently eligible free models to swarm steps."""

from __future__ import annotations

from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope
from app.services.decision.engine import answer_confidence, decision_engine
from app.services.decision.types import DecisionSettings
from app.services.llm_router import ModelSpec, list_eligible_models
from app.services.swarm.types import AssignedModel, SwarmStepPlan


def _spread_pick(eligible: list[ModelSpec], used_providers: list[str]) -> ModelSpec:
    unused = [spec for spec in eligible if spec.provider not in used_providers]
    pool = unused or eligible
    groq_used = used_providers.count("groq")
    if groq_used >= 1:
        non_groq = [spec for spec in pool if spec.provider != "groq"]
        if non_groq:
            return non_groq[0]
    return pool[0]


async def assign_step_models(
    db: AsyncSession | None,
    redis_client: Redis | None,
    *,
    scope: AccountScope,
    steps: tuple[SwarmStepPlan, ...],
    settings: DecisionSettings,
    exclude: dict[str, str] | None = None,
) -> dict[str, AssignedModel]:
    eligible = await list_eligible_models(
        db, redis_client, require_tools=False, free_only=True, task_type="swarm_worker"
    )
    if not eligible:
        return {}
    blocked = exclude or {}
    briefs = tuple((step.key, step.brief) for step in steps)
    model_opts = tuple((spec.model_id, f"{spec.provider}:{spec.label}") for spec in eligible)
    state = "Assign one eligible free model to each worker step.\n" + "\n".join(
        f"{step.key}: {step.objective}" for step in steps
    )
    chosen: dict[str, AssignedModel] = {}
    used: list[str] = []
    answers = {}
    result = None
    try:
        result = await decision_engine.evaluate_model_assignment(
            db,
            redis_client,
            scope=scope,
            state=state,
            step_briefs=briefs,
            eligible_models=model_opts,
            settings=settings,
        )
        answers = result.answers
    except Exception:
        answers = {}

    by_id = {spec.model_id: spec for spec in eligible}
    for step in steps:
        qid = f"model_{step.key}"[:64]
        ans = answers.get(qid)
        spec = by_id.get(ans.choice) if ans and ans.choice else None
        low_conf = result is not None and ans is not None and answer_confidence(result, qid) < 0.35
        if spec is None or low_conf:
            spec = _spread_pick(eligible, used)
        previous = blocked.get(step.key)
        if previous and spec.model_id == previous:
            alternatives = [item for item in eligible if item.model_id != previous]
            spec = _spread_pick(alternatives or eligible, used)
        chosen[step.key] = AssignedModel(
            provider=spec.provider, model_id=spec.model_id, label=spec.label
        )
        used.append(spec.provider)
    return chosen
