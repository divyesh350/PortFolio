# JARVIS Decision Intelligence (Perplexity Decider V1.3)

## Purpose

The Decision Intelligence layer classifies and routes turns using specialized **decision models** instead of conversational LLM text parsing. It stays separate from [`llm_router.py`](../backend/app/services/llm_router.py) (`call_llm`).

## Provider chain

| Order | Provider      | Model                               | Endpoint                                             |
| ----- | ------------- | ----------------------------------- | ---------------------------------------------------- |
| 1     | NVIDIA        | `perplexity-ai/pplx-decider-v1.3`   | `POST https://integrate.api.nvidia.com/v1/decisions` |
| 2     | OpenRouter    | `perplexity/pplx-decider-v1.3:free` | `POST https://openrouter.ai/api/v1/decisions`        |
| 3     | Groq          | `openai/gpt-oss-20b`                | Strict JSON-schema chat completions                  |
| 4     | Deterministic | `rules`                             | Keyword / `turn_decision` heuristics                 |

Credentials: existing `ProviderSecret` keys (`nvidia`, `openrouter`, `groq`) via [`secrets.py`](../backend/app/services/secrets.py).

## Code layout

- [`backend/app/services/decision/`](../backend/app/services/decision/) — providers, engine, redaction, telemetry
- [`run_neural_turn`](../backend/app/services/orchestrator.py) — integration after deterministic gates, before `pre_route`
- Settings: `JarvisSettings.modelPreferences.decision`, exposed as `decisionIntelligence` in UI/API
- Telemetry: `JarvisDecisionEvent` (prompt-free), SSE `eventType: decision`

## Modes

- **shadow** (default): log recommendation + disagreement; keep deterministic routing
- **auto**: apply routing when confidence ≥ configured threshold
- **off**: skip external decision APIs

Simple conversation, ack-only, tutoring, and hard deterministic branches skip the decision API.

## Benchmark

Offline dataset: [`backend/tests/evals/decision_benchmark.json`](../backend/tests/evals/decision_benchmark.json). Compare providers with shadow telemetry before enabling **auto**.

## Schema

Alembic head: **`0022_jarvis_decision`** (`JarvisDecisionEvent`).
