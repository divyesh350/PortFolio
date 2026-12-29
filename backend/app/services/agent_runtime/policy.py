"""
File: policy.py
Description: Deterministic authorization and WritePolicy evaluation for JARVIS 2.0.

Responsibilities:
    - Enforce policy precedence: immutable security/account boundaries > explicit turn
      deny > parent task policy > approved personal rules > default approval rules.
    - Extract narrow deterministic safety prohibitions from turn text (defense-in-depth;
      never replaces LLM intent understanding).
    - Compute backend-owned tool verdicts ("allow", "approval_required", "deny").

Dependencies:
    - app.services.agent_runtime.contracts

Used by:
    - agent_runtime/{broker,graph,run_service,task_service}.py
    - orchestrator.py

Author: Divyesh
Created: 2026-12-28
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from app.services.agent_runtime.contracts import (
    TEMPORARY_TURN_POLICY,
    WritePolicy,
)

PolicyVerdict = Literal["allow", "approval_required", "deny"]
ToolRisk = Literal["read", "local_write", "external_write", "high_impact"]

_NO_MEMORY_RE = re.compile(
    r"\b(?:do\s+not|don'?t|never|skip|without)\s+(?:save|store|remember|log|record|update)\b"
    r"[^.!?\n]{0,40}\b(?:memory|memories|fact|facts|this|anything|data|it)\b",
    re.I,
)
_NO_SKILL_RE = re.compile(
    r"\b(?:do\s+not|don'?t|never|no|skip|without)\b[^.!?\n]{0,60}"
    r"\b(?:create|suggest|offer|propose|make)\s+(?:any\s+)?skills?\b",
    re.I,
)
_NO_OTHER_WRITES_RE = re.compile(
    r"\b(?:do\s+not|don'?t|never)\b[^.!?\n]{0,60}"
    r"\b(?:modify|change|edit|touch|alter)\s+"
    r"(?:any\s+)?(?:other\s+)?(?:my\s+|our\s+|the\s+)?"
    r"(?:data|records?|files?|settings?|notes?)\b",
    re.I,
)
_NO_SEND_RE = re.compile(
    r"(?:\b(?:do\s+not|don'?t|never)\s+(?:[a-z]+\s+(?:or|and|,)\s+){0,3}"
    r"(?:send|email|reply|post|message|submit|apply|contact|outreach|reach\s+out)\b|"
    r"\bno\s+(?:apply|applying|send|sending|email|emails|outreach|contact|contacting|submit)\b|"
    r"\bapply\s+mat\s+karna\b)",
    re.I,
)
_NO_DELETE_RE = re.compile(
    r"\b(?:do\s+not|don'?t|never)\s+(?:[a-z]+\s+(?:or|and|,)\s+){0,3}"
    r"(?:delete|remove|erase|drop|wipe|clear)\b",
    re.I,
)
_NO_ARTIFACT_RE = re.compile(
    r"\b(?:do\s+not|don'?t|never)\s+(?:archive|save|create|write)\s+"
    r"(?:any\s+)?(?:artifact|note|file|report)\b",
    re.I,
)
_TEMPORARY_RE = re.compile(r"\btemporary\s+chat\b|\boff\s+the\s+record\b", re.I)

# Capabilities that are permanently denied to autonomous model execution.
HARD_DENIED_CAPABILITIES: frozenset[str] = frozenset(
    {
        "shell.exec",
        "captcha.bypass",
        "cookies.export",
        "secrets.reveal",
        "payments.execute",
        "security.modify",
        "job.auto_submit",
        "tenant.cross_access",
    }
)


@dataclass(frozen=True, slots=True)
class PolicyContext:
    """Server-normalized policy context attached to every turn and task."""

    tenant_id: str
    owner_id: str
    effective_policy: WritePolicy
    require_approval_for_crud: bool = True
    temporary: bool = False
    approved_rule_capabilities: frozenset[str] = frozenset()


def extract_turn_prohibitions(text: str) -> WritePolicy:
    """Extract narrow explicit safety denials from user turn text.

    This is strictly a deterministic safety floor (defense-in-depth). It can only
    remove capabilities; it never grants write access or replaces model reasoning.
    """
    if not text or not text.strip():
        return WritePolicy()

    if _TEMPORARY_RE.search(text):
        return TEMPORARY_TURN_POLICY

    allow_memory = not bool(_NO_MEMORY_RE.search(text))
    allow_skill = not bool(_NO_SKILL_RE.search(text))
    allow_artifact = not bool(_NO_ARTIFACT_RE.search(text))
    no_other_writes = bool(_NO_OTHER_WRITES_RE.search(text))
    denied: set[str] = set()

    if no_other_writes:
        allow_memory = False
        allow_skill = False
        allow_artifact = False
        denied.update({"local_crud", "external_write", "memory.write", "skill.suggest"})
    if not allow_memory:
        denied.add("memory.write")
    if not allow_skill:
        denied.add("skill.suggest")
    if not allow_artifact:
        denied.add("artifact.write")
    if _NO_SEND_RE.search(text):
        denied.update({"gmail.send", "browser.submit", "job.apply", "external_write"})
    if _NO_DELETE_RE.search(text):
        denied.update({"data.delete", "local_crud.delete"})

    return WritePolicy(
        allow_memory_write=allow_memory,
        allow_skill_suggestion=allow_skill,
        allow_artifact_write=allow_artifact,
        allow_background_task=True,
        allow_external_write=False,
        allow_local_crud=not no_other_writes,
        denied_capabilities=tuple(sorted(denied)),
    )


def resolve_effective_policy(
    *,
    server_default: WritePolicy,
    user_text: str,
    temporary: bool = False,
    parent_policy: WritePolicy | None = None,
    client_preferences: WritePolicy | None = None,
) -> WritePolicy:
    """Compute final immutable policy by intersecting restrictions only.

    Precedence:
    immutable security bounds > temporary chat > explicit turn deny > parent task > server default.
    """
    effective = server_default
    if parent_policy is not None:
        effective = effective.intersect(parent_policy)
    if client_preferences is not None:
        effective = effective.intersect(client_preferences)
    if temporary:
        effective = effective.intersect(TEMPORARY_TURN_POLICY)
    turn_limits = extract_turn_prohibitions(user_text)
    effective = effective.intersect(turn_limits)
    # Never let any layer grant hard-denied capabilities.
    merged_denied = tuple(sorted(set(effective.denied_capabilities) | HARD_DENIED_CAPABILITIES))
    return effective.model_copy(update={"denied_capabilities": merged_denied})


def evaluate_tool_permission(
    ctx: PolicyContext,
    *,
    capability: str,
    risk: ToolRisk,
    is_approved_proposal: bool = False,
) -> PolicyVerdict:
    """Evaluate whether a tool invocation is allowed, denied, or needs approval.

    Server computes `risk` and `capability`; the model can never override either.
    """
    cap = capability.strip().lower()
    if cap in HARD_DENIED_CAPABILITIES:
        return "deny"

    denied = {c.strip().lower() for c in ctx.effective_policy.denied_capabilities}
    if cap in denied:
        return "deny"
    cap_prefix = cap.split(".", 1)[0]
    if cap_prefix in denied:
        return "deny"

    if risk == "read":
        return "allow"

    # Check domain-specific write flags.
    if cap.startswith("memory.") and not ctx.effective_policy.allow_memory_write:
        return "deny"
    if cap.startswith("skill.suggest") and not ctx.effective_policy.allow_skill_suggestion:
        return "deny"
    if cap.startswith("artifact.") and not ctx.effective_policy.allow_artifact_write:
        return "deny"
    if cap.startswith("task.delegate") and not ctx.effective_policy.allow_background_task:
        return "deny"
    if cap.startswith("data.delete") and "data.delete" in denied:
        return "deny"

    if ctx.temporary:
        return "deny"

    # Non-read operations explicitly denied by policy never reach proposal creation.
    if risk == "external_write" and (
        "external_write" in denied or not ctx.effective_policy.allow_external_write
    ):
        # Allow drafting a proposal unless the user explicitly denied the capability.
        if cap in denied or "external_write" in denied:
            return "deny"
        return "allow" if is_approved_proposal else "approval_required"

    if risk == "high_impact":
        return "allow" if is_approved_proposal else "approval_required"

    if risk == "local_write":
        if "local_crud" in denied and not cap.startswith("task.delegate"):
            return "deny"
        if cap.startswith("task.delegate") and ctx.effective_policy.allow_background_task:
            return "allow"
        if is_approved_proposal:
            return "allow"
        if ctx.require_approval_for_crud:
            return "approval_required"
        if not ctx.effective_policy.allow_local_crud:
            return "approval_required"
        if cap in ctx.approved_rule_capabilities:
            return "allow"
        return "approval_required"

    return "deny"


def side_effect_allowed(policy: WritePolicy, sink: str) -> bool:
    """Quick guard for post-turn sinks (memory, skill_suggestion, artifact, background)."""
    denied = {c.strip().lower() for c in policy.denied_capabilities}
    if sink == "memory":
        return policy.allow_memory_write and "memory.write" not in denied
    if sink == "skill_suggestion":
        return policy.allow_skill_suggestion and "skill.suggest" not in denied
    if sink == "artifact":
        return policy.allow_artifact_write and "artifact.write" not in denied
    if sink == "background":
        return policy.allow_background_task and "task.delegate" not in denied
    return False
