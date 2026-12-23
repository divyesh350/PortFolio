"""
File: registry.py
Description: VoiceProviderRegistry with priority-ordered automatic fallback,
             circuit breaker cooldowns, capability filtering, and usage tracking.

Responsibilities:
    - Register voice provider factories and active provider instances.
    - Resolve ordered candidate providers for a given use case and override.
    - Execute TTS, streaming, and Voice Agent operations with automatic fallback
      across Fish Audio, Murf, ElevenLabs, OpenAI, Azure, Google, and Edge TTS.
    - Track circuit breakers and monthly usage counters in Redis (failing open).

Dependencies:
    - redis.asyncio
    - app.core.utils (redis_get_str, redis_set_str, redis_incr, tenant_redis_key)
    - app.services.voice.base
    - app.services.voice.types

Author: Divyesh
Created: 2026-12-15
"""

from __future__ import annotations

import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import UTC, datetime
from typing import Any, TypeVar

from redis.asyncio import Redis

from app.core.utils import redis_get_str, redis_incr, redis_set_str, tenant_redis_key
from app.services.voice.base import BaseVoiceProvider
from app.services.voice.types import (
    DEFAULT_FALLBACK_ORDER,
    USE_CASE_PREFERRED_ORDER,
    FallbackConfig,
    TTSRequest,
    VoiceProviderConfig,
    VoiceProviderError,
    VoiceProviderHealth,
    VoiceUseCase,
    normalize_provider_name,
)

logger = logging.getLogger(__name__)

T = TypeVar("T")
ProviderFactory = Callable[[VoiceProviderConfig], BaseVoiceProvider]

_CIRCUIT_BREAKER_TTL_SEC = 120
_CIRCUIT_THRESHOLD = 3


class VoiceProviderRegistry:
    """Registry managing voice provider instances, circuit breakers, and fallback chains."""

    def __init__(self, redis_client: Redis | None = None) -> None:
        self._redis = redis_client
        self._factories: dict[str, ProviderFactory] = {}
        self._providers: dict[str, BaseVoiceProvider] = {}
        self._mem_failures: dict[str, int] = {}
        self._mem_open_until: dict[str, float] = {}

    def register_factory(self, name: str, factory: ProviderFactory) -> None:
        """Register a factory callable for a provider name."""
        norm = normalize_provider_name(name) or name
        self._factories[norm] = factory

    def register_provider(self, provider: BaseVoiceProvider) -> None:
        """Register an initialized provider instance directly."""
        norm = normalize_provider_name(provider.name) or provider.name
        self._providers[norm] = provider

    def initialize_provider(self, config: VoiceProviderConfig) -> BaseVoiceProvider | None:
        """Instantiate and register a provider from config when enabled."""
        norm = normalize_provider_name(config.name) or config.name
        factory = self._factories.get(norm)
        if factory is None or not config.enabled:
            return None
        instance = factory(config)
        self._providers[norm] = instance
        return instance

    def get_provider(self, name: str) -> BaseVoiceProvider | None:
        """Look up a registered provider by normalized name."""
        norm = normalize_provider_name(name)
        if not norm:
            return None
        return self._providers.get(norm)

    def _supports_use_case(self, provider: BaseVoiceProvider, use_case: VoiceUseCase) -> bool:
        if use_case == "voice-agent":
            return provider.config.supports_voice_agents
        if use_case == "realtime":
            return provider.config.supports_realtime or provider.config.supports_streaming
        return True

    async def _is_circuit_open(self, provider_name: str) -> bool:
        until = self._mem_open_until.get(provider_name, 0.0)
        if until > time.monotonic():
            return True
        if self._redis is not None:
            key = tenant_redis_key(None, f"jarvis:voice:cb:{provider_name}")
            if await redis_get_str(self._redis, key) == "open":
                return True
        return False

    async def _record_success(self, provider_name: str) -> None:
        self._mem_failures.pop(provider_name, None)
        self._mem_open_until.pop(provider_name, None)

    async def _record_failure(self, provider_name: str, error: VoiceProviderError) -> None:
        month_key = datetime.now(UTC).strftime("%Y%m")
        if self._redis is not None:
            err_key = tenant_redis_key(None, f"jarvis:voice:usage:{provider_name}:{month_key}:err")
            await redis_incr(self._redis, err_key, ex=60 * 60 * 24 * 45)

        if error.rate_limited or error.quota_exceeded:
            # Open circuit immediately for rate-limited / out-of-quota providers
            self._mem_open_until[provider_name] = time.monotonic() + _CIRCUIT_BREAKER_TTL_SEC
            if self._redis is not None:
                cb_key = tenant_redis_key(None, f"jarvis:voice:cb:{provider_name}")
                await redis_set_str(self._redis, cb_key, "open", ex=_CIRCUIT_BREAKER_TTL_SEC)
            return

        count = self._mem_failures.get(provider_name, 0) + 1
        self._mem_failures[provider_name] = count
        if count >= _CIRCUIT_THRESHOLD:
            self._mem_open_until[provider_name] = time.monotonic() + _CIRCUIT_BREAKER_TTL_SEC
            if self._redis is not None:
                cb_key = tenant_redis_key(None, f"jarvis:voice:cb:{provider_name}")
                await redis_set_str(self._redis, cb_key, "open", ex=_CIRCUIT_BREAKER_TTL_SEC)

    def _should_fallback(self, error: VoiceProviderError, fallback: FallbackConfig) -> bool:
        if not fallback.enabled:
            return False
        if error.authentication_error:
            return fallback.authentication_error
        if error.rate_limited:
            return fallback.rate_limit
        if error.quota_exceeded:
            return fallback.quota_exceeded
        if error.timeout:
            return fallback.timeout
        if error.network_error:
            return fallback.network_error
        if error.status_code is not None and error.status_code >= 500:
            return fallback.server_error
        return error.retryable

    def resolve_candidate_order(
        self,
        *,
        primary_provider: str | None = None,
        fallback_config: FallbackConfig | None = None,
        use_case: VoiceUseCase = "tts",
    ) -> list[BaseVoiceProvider]:
        """Return ordered providers matching capability, primary preference, and exclusions."""
        fb = fallback_config or FallbackConfig()
        excluded = {
            norm for raw in fb.excluded_providers for norm in [normalize_provider_name(raw)] if norm
        }
        base_order = (
            fb.preferred_order
            or USE_CASE_PREFERRED_ORDER.get(use_case)
            or list(DEFAULT_FALLBACK_ORDER)
        )

        ordered_names: list[str] = []
        norm_primary = normalize_provider_name(primary_provider)
        if norm_primary and norm_primary not in ("auto",):
            ordered_names.append(norm_primary)

        for name in base_order:
            norm = normalize_provider_name(name)
            if norm and norm not in ordered_names:
                ordered_names.append(norm)

        # Append any registered providers not explicitly listed
        remaining = sorted(
            self._providers.values(),
            key=lambda p: p.config.priority,
        )
        for prov in remaining:
            if prov.name not in ordered_names:
                ordered_names.append(prov.name)

        candidates: list[BaseVoiceProvider] = []
        for name in ordered_names:
            if name in excluded:
                continue
            prov = self._providers.get(name)
            if prov is None or not prov.is_configured:
                continue
            if not self._supports_use_case(prov, use_case):
                continue
            candidates.append(prov)
        return candidates

    async def get_best_provider(
        self,
        use_case: VoiceUseCase = "tts",
        *,
        primary_provider: str | None = None,
        fallback_config: FallbackConfig | None = None,
    ) -> BaseVoiceProvider | None:
        """Return the highest-priority healthy provider for the requested use case."""
        candidates = self.resolve_candidate_order(
            primary_provider=primary_provider,
            fallback_config=fallback_config,
            use_case=use_case,
        )
        for cand in candidates:
            if not await self._is_circuit_open(cand.name):
                return cand
        return candidates[0] if candidates else None

    async def execute_with_fallback(
        self,
        operation: Callable[[BaseVoiceProvider], Awaitable[T]],
        *,
        primary_provider: str | None = None,
        fallback_config: FallbackConfig | None = None,
        use_case: VoiceUseCase = "tts",
    ) -> tuple[T, int]:
        """Run an async provider operation with automatic fallback. Returns (result, fallback_count)."""
        fb = fallback_config or FallbackConfig()
        candidates = self.resolve_candidate_order(
            primary_provider=primary_provider,
            fallback_config=fb,
            use_case=use_case,
        )
        if not candidates:
            raise VoiceProviderError(
                f"No configured voice provider available for use case '{use_case}'.",
                provider="none",
                retryable=False,
            )

        max_attempts = 1 if not fb.enabled else min(len(candidates), 1 + max(0, fb.max_fallbacks))

        # Prefer closed-circuit providers first, keep open-circuit providers as final safety net
        closed = [c for c in candidates if not await self._is_circuit_open(c.name)]
        ordered = closed[:max_attempts]
        if not ordered:
            raise VoiceProviderError(
                "All configured voice providers are cooling down.", provider="none", retryable=True
            )

        last_error: VoiceProviderError | None = None
        for idx, provider in enumerate(ordered):
            try:
                result = await operation(provider)
                await self._record_success(provider.name)
                return result, idx
            except Exception as exc:
                err = provider._classify_exception(exc)
                last_error = err
                await self._record_failure(provider.name, err)
                logger.warning(
                    "Voice provider '%s' failed (attempt %d/%d, trace=%s): %s",
                    provider.name,
                    idx + 1,
                    len(ordered),
                    err.trace_id or "-",
                    err,
                )
                if not self._should_fallback(err, fb):
                    raise err from exc

        assert last_error is not None
        raise last_error

    async def stream_with_fallback(
        self,
        request: TTSRequest,
        *,
        primary_provider: str | None = None,
        fallback_config: FallbackConfig | None = None,
        scope_request: Callable[[BaseVoiceProvider, TTSRequest], Awaitable[TTSRequest]]
        | None = None,
    ) -> AsyncIterator[tuple[bytes, str, int]]:
        """Yield `(chunk_bytes, provider_name, fallback_count)` with fallback on pre-stream failure."""
        fb = fallback_config or FallbackConfig()
        candidates = self.resolve_candidate_order(
            primary_provider=primary_provider or request.provider,
            fallback_config=fb,
            use_case="streaming",
        )
        if not candidates:
            raise VoiceProviderError(
                "No voice provider available for streaming.",
                provider="none",
                retryable=False,
            )

        max_attempts = 1 if not fb.enabled else min(len(candidates), 1 + max(0, fb.max_fallbacks))
        closed = [c for c in candidates if not await self._is_circuit_open(c.name)]
        ordered = closed[:max_attempts]
        if not ordered:
            raise VoiceProviderError(
                "All configured voice providers are cooling down.", provider="none", retryable=True
            )

        last_error: VoiceProviderError | None = None
        for idx, provider in enumerate(ordered):
            emitted_any = False
            try:
                scoped = await scope_request(provider, request) if scope_request else request
                async for chunk in provider.stream_synthesize(scoped):
                    if chunk:
                        emitted_any = True
                        yield chunk, provider.name, idx
                if not emitted_any:
                    raise VoiceProviderError(
                        "Empty audio stream", provider=provider.name, retryable=True
                    )
                await self._record_success(provider.name)
                return
            except Exception as exc:
                err = provider._classify_exception(exc)
                last_error = err
                await self._record_failure(provider.name, err)
                if emitted_any or not self._should_fallback(err, fb):
                    raise err from exc

        if last_error is not None:
            raise last_error

    async def health_check_all(self) -> dict[str, VoiceProviderHealth]:
        """Run health checks across all registered providers."""
        results: dict[str, VoiceProviderHealth] = {}
        for name, provider in self._providers.items():
            health = await provider.health_check()
            health.circuit_open = await self._is_circuit_open(name)
            results[name] = health
        return results

    def list_registered(self) -> list[dict[str, Any]]:
        """Return summary metadata for registered providers."""
        return [
            {
                "name": p.name,
                "priority": p.config.priority,
                "configured": p.is_configured,
                "defaultModel": p.config.default_model,
                "models": p.config.models,
                "supportsStreaming": p.config.supports_streaming,
                "supportsRealtime": p.config.supports_realtime,
                "supportsVoiceCloning": p.config.supports_voice_cloning,
                "supportsVoiceAgents": p.config.supports_voice_agents,
            }
            for p in sorted(self._providers.values(), key=lambda x: x.config.priority)
        ]
