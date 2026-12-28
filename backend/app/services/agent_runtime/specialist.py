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
