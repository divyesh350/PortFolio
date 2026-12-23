# Adaptive free-first routing (December 2026)

## Deployment behavior

- Existing `free_first_best` now excludes paid LLM models, including paid model overrides. `performance` is also free-only. `hybrid` and `best_quality` are explicit opt-ins to paid routing. Existing encrypted credentials are retained.
- Free-tier labels mean a documented free plan/development endpoint exists; they do not prove that the supplied credential belongs to that plan. Use separate free-plan Gemini/Groq/NVIDIA accounts/projects and disable billing/overages at the provider. OpenRouter free requests are restricted to free model IDs and zero input/output price.
- Mistral's current Free mode does not include API inference. Its adapters and paid models remain available in paid modes.
- Default TTS is eligible Fish Audio `s2.1-pro-free` and existing Edge TTS. Saved `s3-pro-free` is treated as an alias of `s2.1-pro-free`. On Fish Audio HTTP 402, the same key is retried once with the free model named in the error body. To use the metered free allowances on Cartesia, Murf or ElevenLabs, set `JARVIS_CONFIRMED_FREE_TTS=cartesia,murf,elevenlabs` **only after** confirming those accounts have no paid overages and sufficient free credits. Murf's introductory credits are finite; remove it when consumed. This setting applies to TTS, not the existing STT or hosted voice-agent APIs. It is not a provider-account quota API.
- Live-call TTS that fails after a reply is ready falls through to `/api/voice/stream` and then browser speech. The Fish Audio error is shown only if every fallback fails.
- Settings TEST probes: Fish Audio synthesizes a short clip with `s2.1-pro-free`; ElevenLabs lists account voices and avoids library voices on free keys; Murf lists voices with `model=GEN2`.
- Private LLM rows stay Blocked until the operator sets `JARVIS_TRUSTED_PRIVATE_PROVIDERS` (and `GEMINI_BILLING_CONFIRMED=true` for Gemini) and restarts the API. Saved keys alone do not unlock private calls.
- Save Cartesia key through encrypted provider secrets (key name `cartesia`) or `CARTESIA_API_KEY`. Its HTTP bytes adapter uses Sonic 3.6 MP3 to fit existing playback. Configure a selected Cartesia voice in voice preferences if desired.
- The router checks capability and persistent Redis cooldowns before selection, respects Retry-After, skips cooled candidates, uses at most four attempts and a 24-second call deadline. No cross-model retry after visible text has streamed.
- Voice WebSocket begins synthesis when the orchestrator has a grounded final reply, overlapping telemetry/persistence with audio generation. It does not synthesize speculative tool output. STT code remains unchanged. The server logs elapsed transcription and first audio milliseconds without logging transcripts or credentials.
- General web search prioritizes Tavily Basic, specific URL/document extraction remains Firecrawl, browser recommendations favor Docker. Explicit cloud browser choices are unchanged; browser sessions are not silently replayed after failure.

## Verified documentation

- https://ai.google.dev/gemini-api/docs/pricing
- https://ai.google.dev/gemini-api/docs/rate-limits
- https://console.groq.com/docs/models
- https://console.groq.com/docs/rate-limits
- https://openrouter.ai/docs/api-reference/limits
- https://openrouter.ai/docs/guides/routing/routers/free-models-router
- https://openrouter.ai/models?fmt=table&max_price=0
- https://build.nvidia.com/models
- https://docs.mistral.ai/deployment/ai-studio/tier/
- https://docs.cartesia.ai/api-reference/tts/bytes
- https://docs.cartesia.ai/build-with-cartesia/tts-models/latest
- https://docs.fish.audio/developer-guide/models-pricing/pricing-and-rate-limits
- https://murf.ai/api/docs/text-to-speech/streaming
- https://elevenlabs.io/docs/overview/models
- https://docs.tavily.com/documentation/api-credits
- https://www.firecrawl.dev/pricing

## Follow-up release gates

Live authenticated model capability and entitlement probes, provider-wide quota dashboards, paid spend budget enforcement, full incremental token-to-phrase TTS, Gemini native Live and Developer API TTS adapters, embedding migration, remote browser handoff, and end-to-end latency measurements on the deployed server are separate release gates. Do not claim zero cost for paid-enabled accounts or current latency measurements from mock tests. Test with actual provider dashboards before enabling metered services.

No changes to credentials, STT, approval rules, schema, or deployed production infrastructure are required by this patch.
