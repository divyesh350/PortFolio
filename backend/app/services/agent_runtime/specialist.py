"""Read-only public research executed through the scoped agent graph."""

import re
from datetime import UTC, datetime
from uuid import uuid4

from pydantic import BaseModel, Field

from app.services.agent_runtime.broker import InMemoryReceiptStore, ToolDef, ToolRegistry
from app.services.agent_runtime.context import load_prompt, wrap_untrusted_data
from app.services.agent_runtime.contracts import (
    EvidenceRef,
    TaskSpec,
    ToolResult,
    TurnRequest,
    WritePolicy,
)
from app.services.agent_runtime.evidence import compute_evidence_hash, verify_claim_citations
from app.services.agent_runtime.policy import side_effect_allowed
from app.services.agent_runtime.run_service import run_agent_turn


class Search(BaseModel):
    query: str = Field(min_length=1, max_length=240)


async def research(task, db, redis, search, generate, *, check_cancel=None):
    spec = TaskSpec.model_validate(task.objectiveJson)
    policy = WritePolicy.model_validate(task.policyJson)
    if (
        spec.agent_role != "research"
        or spec.dependency_ids
        or not side_effect_allowed(policy, "background")
    ):
        raise ValueError("Unsupported or prohibited task")
    registry = ToolRegistry()

    async def lookup(ctx, args):
        response = await search(db, args.query, free_only=True)
        observed_at = datetime.now(UTC).isoformat()
        refs = {}
        for row in response.get("results", []):
            url = str(row.get("url") or "")
            if url.startswith("//"):
                url = "https:" + url
            if not url.startswith(("https://", "http://")) or not row.get("snippet"):
                continue
            excerpt = row["snippet"][:500]
            refs[url] = EvidenceRef(
                evidence_id=compute_evidence_hash(url, excerpt, observed_at),
                source_kind="web",
                source_title=str(row.get("title") or url),
                source_url=url,
                observed_at=str(row.get("observed_at") or observed_at),
                excerpt=excerpt,
                provider=response.get("provider"),
            )
        return ToolResult(
            call_id=f"public-search-{len(args.query)}",
            tool="web_search",
            status="ok" if refs else "empty",
            evidence=list(refs.values()),
            provider=response.get("provider"),
        )

    registry.register(
        ToolDef(
            name="web_search",
            description="Read public search results",
            args_model=Search,
            risk="read",
            capability="research.read",
            handler=lookup,
        )
    )

    async def decide(state):
        results = state["results"]
        if not results:
            return {
                "outcome": "tool",
                "pending_calls": [
                    {
                        "call_id": "public-search",
                        "name": "web_search",
                        "arguments": {"query": spec.objective[:240]},
                    }
                ],
            }
        refs = list(state["evidence_by_id"].values())
        if not refs and len(results) == 1:
            # Bounded single query refinement when initial search returns no usable excerpts.
            refined = f"{spec.title[:160]} official overview".strip()[:240]
            if refined.lower() != spec.objective[:240].lower():
                return {
                    "outcome": "tool",
                    "pending_calls": [
                        {
                            "call_id": "public-search-refined",
                            "name": "web_search",
                            "arguments": {"query": refined},
                        }
                    ],
                }
        if not refs:
            return {
                "outcome": "failed",
                "error_code": "NO_EVIDENCE",
                "final_text": "No usable search evidence was returned.",
            }
        snippets = "\n".join(
            f"[{i}] {item['source_title']} — {item['excerpt']}" for i, item in enumerate(refs, 1)
        )
        answer = await generate(
            db,
            redis,
            system_prompt=load_prompt("specialist_v2")
            + "\nSummarize only supplied excerpts. Cite by number using [1], [2] and so on. Do not include URLs. No external actions or invented contact details.",
            user_prompt=spec.model_dump_json() + "\n" + wrap_untrusted_data("search", snippets),
            free_only=True,
            task_type="chat",
        )
        reply = (answer.get("text") or "").strip()
        if not reply:
            return {
                "outcome": "failed",
                "error_code": "MODEL_UNAVAILABLE",
                "final_text": "No model response.",
            }
        cited = re.findall(r"\[(\d+)\]", reply)
        if (
            not cited
            or any(len(n) > 3 or not 1 <= int(n) <= len(refs) for n in cited)
            or re.search(r"https?://", reply, re.I)
        ):
            return {
                "outcome": "failed",
                "error_code": "INVALID_CITATIONS",
                "final_text": "The generated citations could not be checked.",
            }
        indexed = {i: item for i, item in enumerate(refs, 1)}
        claim_issues = verify_claim_citations(reply, indexed)
        if claim_issues:
            return {
                "outcome": "failed",
                "error_code": "UNSUPPORTED_CLAIM",
                "final_text": "A contact claim in the summary was not supported by the retrieved excerpts.",
            }
        sources = "\n".join(f"[{i}] {item['source_url']}" for i, item in enumerate(refs, 1))
        return {"outcome": "final", "final_text": reply + "\n\nSources\n" + sources}

    return await run_agent_turn(
        run_id=task.id,
        tenant_id=task.tenantId,
        owner_id=task.ownerId,
        request=TurnRequest(
            conversation_id=task.conversationId or task.id,
            client_turn_id=uuid4(),
            text=spec.objective,
        ),
        registry=registry,
        receipts=InMemoryReceiptStore(),
        model_fn=decide,
        server_default_policy=policy,
        check_cancel=check_cancel,
        db=db,
        redis=redis,
        max_steps=5,
        max_tool_calls=2,
    )


async def run_dynamic_specialist(
    task,
    db,
    redis,
    search,
    generate,
    *,
    check_cancel=None,
    on_checkpoint=None,
    registry=None,
    receipts=None,
):
    """Execute ANY specialist role via the reusable ReAct subgraph with checkpoint resume (8D)."""
    from app.services.agent_runtime.catalog.live_handlers import build_live_registry
    from app.services.agent_runtime.context_manager import default_grant_for_role
    from app.services.agent_runtime.policy import PolicyContext
    from app.services.agent_runtime.react_subgraph import run_react_subgraph
    from app.services.agent_runtime.run_service import RuntimeResult
    from app.services.agent_runtime.verifier import SpecialistResult, verify_specialist_result

    spec = TaskSpec.model_validate(task.objectiveJson)
    policy = WritePolicy.model_validate(task.policyJson or {})
    if not side_effect_allowed(policy, "background"):
        raise ValueError("Background execution disabled by task policy")

    prior_ckpt = (
        dict(task.lastCheckpointJson)
        if isinstance(getattr(task, "lastCheckpointJson", None), dict)
        else {}
    )
    prior_ev = dict(prior_ckpt.get("evidenceById") or {})
    prior_results = list(prior_ckpt.get("results") or [])
    prior_steps = list(prior_ckpt.get("completedStepIds") or [])
    prior_usage = dict(getattr(task, "cumulativeUsageJson", None) or {})
    prior_remaining = dict(getattr(task, "remainingBudgetJson", None) or {})
    steps_used_so_far = int(prior_usage.get("stepsUsed", 0) or 0)
    tool_calls_used_so_far = int(prior_usage.get("toolCallsUsed", 0) or 0)
    # Retries only spend remaining budget; never reset to a fresh full budget.
    max_steps = max(1, 6 - steps_used_so_far)
    max_tool_calls = max(0, 6 - tool_calls_used_so_far)

    role_map = {
        "research": "research",
        "career": "career",
        "business": "business",
        "developer": "developer",
        "life": "life_os",
        "learning": "knowledge",
        "general": "general",
    }
    ctx_role = role_map.get(spec.agent_role, "general")
    grant = default_grant_for_role(ctx_role, purpose=spec.title[:80])  # type: ignore[arg-type]
    policy_ctx = PolicyContext(
        tenant_id=task.tenantId,
        owner_id=task.ownerId,
        effective_policy=policy,
    )
    active_registry = registry or build_live_registry(
        search_fn=lambda _db, q, free_only=True: search(db, q, free_only=free_only)
    )
    active_receipts = receipts or InMemoryReceiptStore()

    async def _decide(state):
        if check_cancel is not None:
            await check_cancel()
        ev_refs = list((state.get("evidence_by_id") or {}).values())
        tool_schemas = state.get("tool_schemas") or []
        authorized_names = {
            str(s.get("name")) for s in tool_schemas if isinstance(s, dict) and s.get("name")
        }
        # Bounded model-decide: only invoke an authorized schema; never a hard-coded
        # tool absent from the live catalog. Research uses web_search when authorized.
        if (
            not state.get("results")
            and spec.agent_role == "research"
            and not ev_refs
            and "web_search" in authorized_names
        ):
            return {
                "outcome": "tool",
                "pending_calls": [
                    {
                        "call_id": f"{task.id}:init",
                        "name": "web_search",
                        "arguments": {"query": spec.objective[:240]},
                    }
                ],
            }
        if not state.get("results") and spec.agent_role == "research" and not ev_refs:
            # Research requested but no read tool is authorized in this catalog.
            return {
                "outcome": "failed",
                "error_code": "NO_AUTHORIZED_READ_TOOL",
                "final_text": "No authorized read tool is available for this research task.",
            }
        snippets = "\n".join(
            f"[{i}] {e.get('source_title')} — {e.get('excerpt')}" for i, e in enumerate(ev_refs, 1)
        )
        answer = await generate(
            db,
            redis,
            system_prompt=load_prompt("specialist_v2"),
            user_prompt=(
                f"Role: {spec.agent_role}\nObjective: {spec.objective}\n"
                f"Deliverable: {spec.deliverable}\n"
                + wrap_untrusted_data("evidence", snippets or "No evidence yet.")
            ),
            free_only=True,
            task_type="chat",
        )
        text = str((answer or {}).get("text") or "").strip()
        if not text:
            return {"outcome": "failed", "error_code": "MODEL_UNAVAILABLE", "final_text": ""}
        return {"outcome": "final", "final_text": text}

    async def _ckpt_hook(state):
        if on_checkpoint is None:
            return
        await on_checkpoint(
            {
                "completedStepIds": [*prior_steps, f"step-{state.get('step_count', 0)}"],
                "evidenceRefs": sorted((state.get("evidence_by_id") or {}).keys()),
                "evidenceById": dict(state.get("evidence_by_id") or {}),
                "results": list(state.get("results") or []),
                "stepsUsed": steps_used_so_far + int(state.get("step_count", 0) or 0),
                "toolCallsUsed": tool_calls_used_so_far + int(state.get("tool_call_count", 0) or 0),
                "remainingBudgetJson": dict(prior_remaining),
                "cumulativeUsageJson": {
                    "stepsUsed": steps_used_so_far + int(state.get("step_count", 0) or 0),
                    "toolCallsUsed": tool_calls_used_so_far
                    + int(state.get("tool_call_count", 0) or 0),
                },
                "lastVerifiedProgress": f"{len(state.get('evidence_by_id') or {})} evidence ref(s) collected",
            }
        )

    sub = await run_react_subgraph(
        run_id=task.parentRunId or task.id,
        task_id=task.id,
        conversation_id=task.conversationId or task.id,
        tenant_id=task.tenantId,
        owner_id=task.ownerId,
        objective=spec.objective,
        instructions=load_prompt("specialist_v2"),
        constraints=spec.constraints,
        success_criteria=[spec.deliverable],
        registry=active_registry,
        receipts=active_receipts,
        policy_ctx=policy_ctx,
        grant=grant,
        decide_fn=_decide,
        initial_evidence=prior_ev,
        initial_results=prior_results,
        check_cancel=check_cancel,
        db=db,
        redis=redis,
        on_checkpoint=_ckpt_hook,
        max_steps=max_steps,
        max_tool_calls=max_tool_calls,
    )
    ev_models = {k: EvidenceRef.model_validate(v) for k, v in (sub.evidence_by_id or {}).items()}
    verdict = await verify_specialist_result(
        SpecialistResult(
            task_id=task.id,
            status=(
                "complete"
                if sub.status == "complete"
                else "partial"
                if sub.status == "partial"
                else "failed"
            ),
            summary=sub.reply,
            evidence_ids=sorted(ev_models.keys()),
        ),
        evidence_by_id=ev_models,
        executed_providers=set(sub.executed_providers),
        policy=policy,
        require_evidence=(spec.agent_role == "research"),
    )
    from app.services.agent_runtime.contracts import RunState

    final_state = (
        RunState.SUCCEEDED
        if verdict.verified
        else RunState.PARTIAL
        if sub.evidence_by_id
        else RunState.FAILED
    )
    return RuntimeResult(
        run_id=task.id,
        state=final_state,
        reply=sub.reply,
        warnings=[*sub.warnings, *verdict.issues],
        evidence_ids=verdict.valid_evidence_ids,
        error_code=sub.error_code or (None if verdict.verified else "UNVERIFIED_RESULT"),
    )
