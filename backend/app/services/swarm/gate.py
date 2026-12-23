"""Decide whether a turn should start a swarm, then persist and enqueue it."""

from __future__ import annotations

import logging
from typing import Any

from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.utils import AccountScope, enqueue_arq_job
from app.db.models.jarvis import JarvisMessage, JarvisSettings
from app.services.decision.engine import decision_engine, should_skip_decision_api
from app.services.decision.types import DecisionSettings
from app.services.swarm.planner import plan_swarm, strip_swarm_prefix
from app.services.swarm.store import create_swarm_run, serialize_swarm
from app.services.swarm.types import SwarmSettings
from app.services.telemetry_bus import TelemetryRunHandle

logger = logging.getLogger(__name__)


def format_plan_reply(plan_steps: list[dict[str, Any]]) -> str:
    lines = ["Working through this as a swarm:"]
    for step in plan_steps:
        lines.append(f"- {step.get('key')}: {step.get('objective') or step.get('brief')}")
    lines.append("The combined answer will replace this plan when the workers finish.")
    return "\n".join(lines)


async def maybe_start_swarm(
    db: AsyncSession,
    redis_client: Redis | None,
    *,
    prompt: str,
    scope: AccountScope,
    session_id: str | None,
    handle: TelemetryRunHandle,
    user_message_id: str | None,
    settings_row: JarvisSettings | None,
    voice_mode: bool,
    ack_active: bool,
    agent_id: str,
    save_messages: bool,
) -> dict[str, Any] | None:
    """Return a turn payload when a swarm is queued; otherwise None to continue."""
    if voice_mode or ack_active:
        return None
    prefs = (
        settings_row.modelPreferences
        if settings_row and isinstance(settings_row.modelPreferences, dict)
        else None
    )
    swarm_settings = SwarmSettings.from_preferences(prefs)
    clean, forced = strip_swarm_prefix(prompt)
    if not clean:
        return None
    if not forced and swarm_settings.mode != "auto":
        return None
    if not forced and should_skip_decision_api(
        clean, ack_active=ack_active, requested_agent=agent_id
    ):
        return None

    decision_settings = DecisionSettings.from_preferences(prefs)
    if not forced:
        try:
            _result, choice, confidence = await decision_engine.evaluate_swarm_gate(
                db,
                redis_client,
                scope=scope,
                prompt=clean,
                settings=decision_settings,
            )
        except Exception:
            logger.exception("Swarm gate failed; using single-agent flow")
            return None
        if choice != "swarm" or confidence < decision_settings.choice_confidence_threshold:
            return None

    plan = await plan_swarm(db, redis_client, prompt=clean)
    if plan is None:
        return None

    run = await create_swarm_run(
        db,
        scope=scope,
        session_id=session_id,
        prompt=clean,
        plan=plan,
        chat_run_id=handle.run.id,
        user_message_id=user_message_id,
    )
    snapshot = serialize_swarm(run)
    reply = format_plan_reply(snapshot["steps"])
    queued = await enqueue_arq_job("run_swarm", run.id)
    if not queued:
        run.status = "failed"
        run.errorMessage = "queue_unavailable"
        await db.commit()
        return None
    assistant_id = None
    if save_messages and session_id:
        msg = JarvisMessage(
            sessionId=session_id,
            role="assistant",
            content=reply,
            metadataJson={
                "inReplyTo": user_message_id,
                "runId": handle.run.id,
                "swarmRunId": run.id,
                "swarmPending": True,
                "model": "swarm",
                "agents": ["auto"],
            },
        )
        db.add(msg)
        await db.flush()
        assistant_id = msg.id
        filters = dict(run.filtersJson or {})
        filters["assistantMessageId"] = assistant_id
        run.filtersJson = filters
    run.enqueueConfirmedAt = run.updatedAt
    await db.commit()
    await handle.emit(
        "swarm",
        "planner",
        f"Swarm queued with {len(plan.steps)} steps",
        status="ok",
        payload={"swarmRunId": run.id, "steps": [step.key for step in plan.steps]},
    )
    finished = await handle.finish("completed", "Swarm queued")
    return {
        "runId": finished.id,
        "sessionId": session_id,
        "messageId": assistant_id,
        "userMessageId": user_message_id,
        "reply": reply,
        "agents": ["auto"],
        "regions": ["planner"],
        "model": "swarm",
        "streamed": False,
        "providerUnavailable": False,
        "backgroundQueued": 0,
        "proposals": [],
        "swarmRunId": run.id,
        "swarmPending": True,
        "swarm": snapshot,
    }
