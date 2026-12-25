# JARVIS Decision Intelligence

## Purpose

The Decision Intelligence layer classifies and routes turns using specialized **decision models** instead of conversational LLM text parsing. It stays separate from [`llm_router.py`](../backend/app/services/llm_router.py) (`call_llm`). Confidence is taken from the question being acted on, never the highest score across unrelated questions.

## Provider chain

| Order | Provider      | Model                               | Endpoint                                                          |
| ----- | ------------- | ----------------------------------- | ----------------------------------------------------------------- |
| 1     | Gemini        | `gemini-decision-2`, then `-1`      | `POST https://generativelanguage.googleapis.com/v1beta/decisions` |
| 2     | NVIDIA        | `perplexity-ai/pplx-decider-v1.3`   | `POST https://integrate.api.nvidia.com/v1/decisions`              |
| 3     | OpenRouter    | `perplexity/pplx-decider-v1.3:free` | `POST https://openrouter.ai/api/v1/decisions`                     |
| 4     | Groq          | `openai/gpt-oss-20b`                | Strict JSON-schema chat completions                               |
| 5     | Deterministic | `rules`                             | Keyword / `turn_decision` heuristics                              |

Gemini joins only when `allows_private("gemini")` is true, which requires `GEMINI_BILLING_CONFIRMED=true`. Noul questions use `true_description` / `false_description`. Credentials: existing `ProviderSecret` keys (`gemini`, `nvidia`, `openrouter`, `groq`) via [`secrets.py`](../backend/app/services/secrets.py).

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

## Swarm decisions

The same engine answers three closed questions for swarms:

- **Gate** (`execution_mode`): `direct`, `single`, or `swarm`. `/swarm` forces a swarm. Voice, greetings, and Swarm **off** skip the gate.
- **Assign** (`model_<step>`): one eligible free model per step. Options are only models that are healthy, permitted, and under the per-minute token cap.
- **Check** (`meets_done_when`, `grounded`): retry a weak step once on another model.

Lead planning and the final answer still go through `call_llm` (`task_type` `plan` / `synth`). Swarm auto stays **off** until [`backend/tests/evals/test_swarm_vs_single.py`](../backend/tests/evals/test_swarm_vs_single.py) and a live comparison show a win.

## Benchmark

Offline dataset: [`backend/tests/evals/decision_benchmark.json`](../backend/tests/evals/decision_benchmark.json). Compare providers with shadow telemetry before enabling **auto**.

## Schema

`JarvisDecisionEvent` landed in Alembic **`0022_jarvis_decision`**. The current head is **`0025_drop_persona_single_active`**.
