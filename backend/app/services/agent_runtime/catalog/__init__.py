"""Canonical capability catalog, scoped discovery, and provider selection (AF-16, AF-17)."""

from app.services.agent_runtime.catalog.discovery import (
    DiscoveryResult,
    compare_shadow_shortlist,
    discover_tools,
)
from app.services.agent_runtime.catalog.provider_selector import (
    ProviderCandidate,
    ProviderCircuitBreaker,
    ProviderSelection,
    select_providers,
)
from app.services.agent_runtime.catalog.registry import (
    BUILTIN_CAPABILITY_SPECS,
    CapabilitySpec,
    build_canonical_registry,
    project_connector_catalog,
)

__all__ = [
    "BUILTIN_CAPABILITY_SPECS",
    "CapabilitySpec",
    "DiscoveryResult",
    "ProviderCandidate",
    "ProviderCircuitBreaker",
    "ProviderSelection",
    "build_canonical_registry",
    "compare_shadow_shortlist",
    "discover_tools",
    "project_connector_catalog",
    "select_providers",
]
