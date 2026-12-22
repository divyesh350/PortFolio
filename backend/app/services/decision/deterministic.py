"""Final fallback: deterministic keyword / turn_decision routing."""

from __future__ import annotations

import time

from app.services.agent_registry import get_tool_names_for_agents, route_prompt_to_agents
from app.services.decision.types import DecisionAnswer, DecisionQuestion, DecisionResult
from app.services.neural.intent import classify_turn_intent
from app.services.neural.routing import _should_skip_rag


class DeterministicDecisionProvider:
    provider_id = "deterministic"

    async def decide(
        self,
        *,
        state: str,
        questions: tuple[DecisionQuestion, ...],
        model_id: str,
        timeout_sec: float,
    ) -> DecisionResult:
        del model_id, timeout_sec
        started = time.perf_counter()
        prompt = _extract_user_line(state)
        agents = tuple(route_prompt_to_agents(prompt, "auto"))
        tools = tuple(get_tool_names_for_agents(list(agents), max_tools=6))
        intent = classify_turn_intent(prompt)
        needs_rag = not _should_skip_rag(prompt, list(agents))
        answers: dict[str, DecisionAnswer] = {}
        for q in questions:
            if q.question_id == "primary_agent" and q.qtype == "choice":
                choice = agents[0] if agents else "conversation"
                answers[q.question_id] = DecisionAnswer(
                    question_id=q.question_id,
                    qtype="choice",
                    choice=choice,
                    confidence=0.55 if agents else 0.4,
                    raw={"deterministic": True},
                )
            elif q.question_id == "needs_rag" and q.qtype == "noul":
                answers[q.question_id] = DecisionAnswer(
                    question_id=q.question_id,
                    qtype="noul",
                    noul=1.0 if needs_rag else 0.0,
                    confidence=0.6,
                    raw={"deterministic": True},
                )
            elif q.question_id == "needs_background" and q.qtype == "noul":
                compound = " and " in prompt.lower() and len(prompt) > 80
                answers[q.question_id] = DecisionAnswer(
                    question_id=q.question_id,
                    qtype="noul",
                    noul=1.0 if compound else 0.0,
                    confidence=0.5,
                    raw={"deterministic": True},
                )
            elif q.question_id == "intent" and q.qtype == "choice":
                answers[q.question_id] = DecisionAnswer(
                    question_id=q.question_id,
                    qtype="choice",
                    choice=intent,
                    confidence=0.5,
                    raw={"deterministic": True},
                )
            elif q.question_id == "task_priority" and q.qtype == "score":
                urgent = any(w in prompt.lower() for w in ("urgent", "asap", "today", "now"))
                answers[q.question_id] = DecisionAnswer(
                    question_id=q.question_id,
                    qtype="score",
                    score=2.0 if urgent else 0.5,
                    confidence=0.45,
                    raw={"deterministic": True},
                )
        latency_ms = int((time.perf_counter() - started) * 1000)
        # Stash routing hints on a synthetic meta answer for engine parsing
        answers["_routing_meta"] = DecisionAnswer(
            question_id="_routing_meta",
            qtype="choice",
            choice=",".join(agents),
            raw={"tools": list(tools), "intent": intent},
        )
        return DecisionResult(
            provider=self.provider_id,
            model="rules",
            answers=answers,
            latency_ms=latency_ms,
            fallback_reason="deterministic_rules",
        )

    async def health_check(self) -> bool:
        return True


def _extract_user_line(state: str) -> str:
    marker = "User message:"
    if marker in state:
        return state.split(marker, 1)[-1].strip()
    return state.strip()
