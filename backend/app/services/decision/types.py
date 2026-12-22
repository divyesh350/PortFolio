"""Typed decision request/response models for the Decision Intelligence layer."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

QuestionType = Literal[
    "noul",
    "choice",
    "score",
    "extract_text",
    "multi_extract_text",
]

DecisionMode = Literal["shadow", "auto", "off"]


@dataclass(frozen=True, slots=True)
class DecisionQuestion:
    """One named question in a batched decision request."""

    question_id: str
    qtype: QuestionType
    instructions: str = ""
    criteria: Any = None  # dict for choice/noul, list for score


@dataclass(frozen=True, slots=True)
class DecisionRequest:
    """External decision call payload (after redaction)."""

    purpose: str
    state: str
    questions: tuple[DecisionQuestion, ...]
    model_override: str | None = None


@dataclass(frozen=True, slots=True)
class DecisionAnswer:
    """Normalized answer for one question."""

    question_id: str
    qtype: str
    noul: float | None = None
    choice: str | None = None
    score: float | None = None
    confidence: float | None = None
    probabilities: dict[str, float] | None = None
    value: Any = None
    spans: list[dict[str, Any]] | None = None
    raw: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class DecisionResult:
    """Outcome of one provider hop."""

    provider: str
    model: str
    answers: dict[str, DecisionAnswer]
    latency_ms: int
    input_tokens: int = 0
    output_tokens: int = 0
    fallback_reason: str | None = None
    cache_hit: bool = False


@dataclass(frozen=True, slots=True)
class DecisionSettings:
    """Per-account decision intelligence knobs (stored in modelPreferences.decision)."""

    mode: DecisionMode = "shadow"
    choice_confidence_threshold: float = 0.72
    noul_threshold: float = 0.78
    score_min_threshold: float = 1.5
    timeout_sec: float = 2.5
    enable_flash_benchmark: bool = False
    low_confidence_escalate: bool = True

    @staticmethod
    def from_preferences(raw: dict[str, Any] | None) -> DecisionSettings:
        if not isinstance(raw, dict):
            return DecisionSettings()
        decision = raw.get("decision") if isinstance(raw.get("decision"), dict) else raw
        if not isinstance(decision, dict):
            return DecisionSettings()
        mode = decision.get("mode", "shadow")
        if mode not in ("shadow", "auto", "off"):
            mode = "shadow"
        return DecisionSettings(
            mode=mode,  # type: ignore[arg-type]
            choice_confidence_threshold=float(decision.get("choiceConfidenceThreshold", 0.72)),
            noul_threshold=float(decision.get("noulThreshold", 0.78)),
            score_min_threshold=float(decision.get("scoreMinThreshold", 1.5)),
            timeout_sec=float(decision.get("timeoutSec", 2.5)),
            enable_flash_benchmark=bool(decision.get("enableFlashBenchmark", False)),
            low_confidence_escalate=bool(decision.get("lowConfidenceEscalate", True)),
        )

    def to_preferences_fragment(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "choiceConfidenceThreshold": self.choice_confidence_threshold,
            "noulThreshold": self.noul_threshold,
            "scoreMinThreshold": self.score_min_threshold,
            "timeoutSec": self.timeout_sec,
            "enableFlashBenchmark": self.enable_flash_benchmark,
            "lowConfidenceEscalate": self.low_confidence_escalate,
        }


@dataclass(frozen=True, slots=True)
class TurnRoutingRecommendation:
    """High-level routing output derived from batched decision answers."""

    primary_intent: str | None
    selected_agents: tuple[str, ...]
    selected_tools: tuple[str, ...]
    needs_rag: bool
    needs_background: bool
    priority_score: float
    confidence: float
    provider: str
    model: str
    latency_ms: int
    fallback_reason: str | None
    shadow_disagreement: bool = False
