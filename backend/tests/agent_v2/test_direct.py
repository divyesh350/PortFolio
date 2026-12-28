from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services.agent_runtime.conversation import direct_turn


@pytest.mark.asyncio
@pytest.mark.parametrize("voice", [True, False])
async def test_conversation_retains_context_and_rejects_unexpected_action(voice):
    model = AsyncMock(
        return_value={"model": "fixture", "tool_calls": [{"name": "gmail_send"}], "text": "Sent."}
    )
    cancel = AsyncMock()
    result = await direct_turn(
        None,
        None,
        scope=SimpleNamespace(tenant_id="t", owner_id="o"),
        run_id="run",
        session_id="thread",
        temporary=True,
        voice=voice,
        text="Explain closures",
        generate=model,
        check_cancel=cancel,
        system_prompt="context",
        history=[],
        context_builder=lambda spec: ("system", "user", []),
    )
    assert result["tool_calls"] == [] and result["runtimeState"] == "failed"
    assert result["text"] != "Sent."
    assert model.await_args.kwargs["free_only"]
    assert model.await_args.kwargs["context_builder"](None)[0].startswith("system")
    assert cancel.await_count == 2


@pytest.mark.asyncio
async def test_direct_answer_preserves_provider_and_history():
    model = AsyncMock(
        return_value={"model": "fixture", "text": "A closure remembers its outer scope."}
    )
    result = await direct_turn(
        None,
        None,
        scope=SimpleNamespace(tenant_id="t", owner_id="o"),
        run_id="run",
        session_id="thread",
        temporary=False,
        voice=False,
        text="Explain closures",
        generate=model,
        check_cancel=AsyncMock(),
        system_prompt="context",
        history=[{"role": "user", "content": "Teach JavaScript"}],
    )
    assert result["runtimeState"] == "succeeded"
    assert result["model"] == "fixture" and "outer scope" in result["text"]
    assert model.await_args.kwargs["history"][0]["content"] == "Teach JavaScript"
