"""Plan retrieval by intent: scoped SQL facts, hybrid RAG notes, or live tools."""

from __future__ import annotations

import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from app.core.utils import AccountScope

FetchFn = Callable[..., Awaitable[dict[str, Any]]]

_COUNT_RE = re.compile(r"\b(?:how many|count|total|kitne|kitni)\b", re.IGNORECASE)
_LIVE_RE = re.compile(
    r"\b(?:gmail|inbox|unread|e-?mails?|mailbox|calendar|meetings?|schedule)\b",
    re.IGNORECASE,
)
_NOTES_RE = re.compile(r"\b(?:obsidian|note|notes|vault|wiki)\b", re.IGNORECASE)


@dataclass(frozen=True, slots=True)
class RetrievalPlan:
    query: str
    scope: AccountScope
    sources: tuple[str, ...]
    intent: str


@dataclass(slots=True)
class RetrievalResult:
    plan: RetrievalPlan
    evidence: dict[str, Any]
    corrective_passes: int = 0
    uncertain: bool = False
    provenance: list[str] = field(default_factory=list)


def plan_retrieval(query: str, scope: AccountScope) -> RetrievalPlan:
    text = (query or "").strip()
    if _COUNT_RE.search(text):
        return RetrievalPlan(query=text, scope=scope, sources=("sql_facts",), intent="count")
    if _LIVE_RE.search(text):
        return RetrievalPlan(query=text, scope=scope, sources=("live_tools",), intent="live")
    if _NOTES_RE.search(text):
        return RetrievalPlan(query=text, scope=scope, sources=("hybrid_rag",), intent="notes")
    return RetrievalPlan(
        query=text,
        scope=scope,
        sources=("sql_facts", "hybrid_rag"),
        intent="recall",
    )


def validate_scope(rows: list[dict[str, Any]], scope: AccountScope) -> list[dict[str, Any]]:
    kept: list[dict[str, Any]] = []
    for row in rows:
        tenant_id = row.get("tenantId")
        owner_id = row.get("ownerId")
        if tenant_id is not None and str(tenant_id) != scope.tenant_id:
            continue
        if owner_id is not None and str(owner_id) != scope.owner_id:
            continue
        kept.append(row)
    return kept


def _adequate(evidence: dict[str, Any]) -> bool:
    facts = evidence.get("facts") or []
    chunks = evidence.get("chunks") or []
    return bool(facts or chunks)


def _scoped_evidence(evidence: dict[str, Any], scope: AccountScope) -> dict[str, Any]:
    return {
        "facts": validate_scope(list(evidence.get("facts") or []), scope),
        "chunks": validate_scope(list(evidence.get("chunks") or []), scope),
    }


async def retrieve_for_intent(
    *,
    query: str,
    scope: AccountScope,
    fetch: FetchFn,
) -> RetrievalResult:
    plan = plan_retrieval(query, scope)
    evidence = _scoped_evidence(await fetch(plan, corrective=False), scope)
    corrective_passes = 0
    if not _adequate(evidence):
        evidence = _scoped_evidence(await fetch(plan, corrective=True), scope)
        corrective_passes = 1
    uncertain = not _adequate(evidence)
    provenance = [f"{plan.intent}:{source}" for source in plan.sources]
    if corrective_passes:
        provenance.append("corrective_pass")
    return RetrievalResult(
        plan=plan,
        evidence=evidence,
        corrective_passes=corrective_passes,
        uncertain=uncertain,
        provenance=provenance,
    )
