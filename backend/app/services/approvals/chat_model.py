"""LangChain chat model that delegates selection and invocation to llm_router."""

from __future__ import annotations

from typing import Any

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.llm_router import call_llm


class RouterChatModel(BaseChatModel):
    """Thin adapter so structured output still uses the existing router."""

    db: Any = None
    redis_client: Any = None
    agent_id: str = "life_os"

    @property
    def _llm_type(self) -> str:
        return "jarvis-llm-router"

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: Any = None,
        **kwargs: Any,
    ) -> ChatResult:
        del stop, run_manager, kwargs
        raise RuntimeError("RouterChatModel is async-only; use ainvoke.")

    async def _agenerate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: Any = None,
        **kwargs: Any,
    ) -> ChatResult:
        del stop, run_manager, kwargs
        system = ""
        user_parts: list[str] = []
        history: list[dict[str, str]] = []
        for message in messages:
            role = "user"
            if message.type == "system":
                system = str(message.content)
                continue
            if message.type == "ai":
                role = "assistant"
            history.append({"role": role, "content": str(message.content)})
            user_parts.append(str(message.content))
        db = self.db if isinstance(self.db, AsyncSession) or self.db is None else None
        result = await call_llm(
            db,
            self.redis_client,
            system_prompt=system or "Return only the requested structured fields.",
            user_prompt="\n".join(user_parts),
            history=history[:-1] or None,
            agent_id=self.agent_id,
            task_type="classify",
            free_only=True,
        )
        text = str(result.get("text") or "")
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content=text))])
