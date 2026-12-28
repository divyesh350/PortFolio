from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services.agent_runtime.contracts import RunState, WritePolicy
from app.services.agent_runtime.specialist import research


def make_task():
    return SimpleNamespace(
        id="task",
        tenantId="t",
        ownerId="o",
        conversationId="chat",
        objectiveJson={
            "title": "Study",
            "agent_role": "research",
            "objective": "Study",
            "deliverable": "Summarize",
        },
        policyJson=WritePolicy().model_dump(),
    )


@pytest.mark.asyncio
async def test_no_evidence_stops_generation():
    generate = AsyncMock()
    result = await research(
        make_task(), None, None, AsyncMock(return_value={"results": []}), generate
    )
    assert result.state == RunState.FAILED
    assert result.error_code == "NO_EVIDENCE"
    generate.assert_not_called()


@pytest.mark.asyncio
async def test_research_graph_uses_free_read_and_retains_sources():
    search = AsyncMock(
        return_value={
            "provider": "fixture",
            "results": [{"url": "https://fastapi.tiangolo.com/info", "snippet": "A study"}],
        }
    )
    generate = AsyncMock(return_value={"text": "A study [1]"})
    result = await research(make_task(), None, None, search, generate)
    assert result.state == RunState.SUCCEEDED
    assert result.evidence_ids and "https://fastapi.tiangolo.com/info" in result.reply
    search.assert_awaited_once_with(None, "Study", free_only=True)
    assert generate.await_args.kwargs["free_only"]


@pytest.mark.asyncio
async def test_disallowed_task_never_calls_search():
    task = make_task()
    task.policyJson["allow_background_task"] = False
    search = AsyncMock()
    with pytest.raises(ValueError, match="prohibited"):
        await research(task, None, None, search, AsyncMock())
    search.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "answer", ["No source", "Fake reference [2]", "See https://invented.invalid [1]"]
)
async def test_unverified_references_do_not_complete(answer):
    search = AsyncMock(
        return_value={
            "provider": "fixture",
            "results": [{"url": "https://fastapi.tiangolo.com/info", "snippet": "Study"}],
        }
    )
    result = await research(
        make_task(), None, None, search, AsyncMock(return_value={"text": answer})
    )
    assert result.state == RunState.FAILED and result.error_code == "INVALID_CITATIONS"
