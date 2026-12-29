"""Run direct conversational turns through the graph without granting tool permissions."""

from uuid import NAMESPACE_URL, uuid5

from app.core.utils import account_context
from app.services.agent_runtime.broker import InMemoryReceiptStore, ToolRegistry
from app.services.agent_runtime.context import load_prompt
from app.services.agent_runtime.contracts import TurnRequest
from app.services.agent_runtime.run_service import run_agent_turn


async def direct_turn(
    db,
    redis,
    *,
    scope,
    run_id,
    session_id,
    temporary,
    voice,
    text,
    generate,
    check_cancel,
    client_turn_id=None,
    **options,
):
    from app.services.approvals.task_review_graph import get_checkpointer

    request = TurnRequest(
        conversation_id=session_id or run_id,
        client_turn_id=client_turn_id or uuid5(NAMESPACE_URL, run_id),
        channel="voice" if voice else "chat",
        text=text,
        temporary=temporary,
    )
    metadata = {}
    original_builder = options.pop("context_builder", None)

    def with_policy(system):
        return (
            system
            + "\n"
            + load_prompt("lead_v2")
            + "\nNo tools are enabled for this reply. Never claim task execution or return tool calls."
        )

    def build(spec):
        system, user, history = original_builder(spec)
        return with_policy(system), user, history

    options["system_prompt"] = with_policy(options["system_prompt"])
    if original_builder:
        options["context_builder"] = build

    async def decide(state):
        await check_cancel()
        # A certified, no-context, no-tool V2 profile may answer a narrow
        # allowlist. Generic model routing never gets this certificate.
        from app.services.local_v2_serving import try_local_direct

        try:
            answer = await try_local_direct(
                redis,
                text=text,
                bucket=f"{scope.tenant_id}:{session_id or run_id}",
                options=options,
            )
        except Exception:
            # Local availability, validation or transport failures never stop
            # the existing cloud conversation. Cancellation is not swallowed.
            answer = None
        if answer is None:
            answer = await generate(db, redis, **options, free_only=True)
        await check_cancel()
        metadata.update(answer)
        if answer.get("tool_calls"):
            return {
                "outcome": "failed",
                "error_code": "UNEXPECTED_ACTION",
                "final_text": "This reply cannot execute actions. No action was taken.",
            }
        reply = str(answer.get("text") or "").strip()
        if not reply:
            is_det = answer.get("model") in (None, "deterministic", "")
            return {
                "outcome": "failed",
                "error_code": "NO_RESPONSE",
                "final_text": "" if is_det else "No free model returned an answer. Please retry.",
            }
        return {"outcome": "final", "final_text": reply}

    with account_context(scope.tenant_id, scope.owner_id):
        result = await run_agent_turn(
            run_id=run_id,
            tenant_id=scope.tenant_id,
            owner_id=scope.owner_id,
            request=request,
            registry=ToolRegistry(),
            receipts=InMemoryReceiptStore(),
            model_fn=decide,
            thread=options.get("history"),
            checkpointer=None if temporary else get_checkpointer(),
            check_cancel=check_cancel,
            db=db,
            redis=redis,
            max_steps=2,
            max_tool_calls=0,
        )
    return {
        **metadata,
        "text": result.reply,
        "tool_calls": [],
        "model": metadata.get("model") or "v2-unavailable",
        "runtime": "v2",
        "runtimeState": result.state.value,
        "errorCode": result.error_code,
        "warnings": result.warnings,
        "providerUnavailable": result.error_code == "NO_RESPONSE",
    }
