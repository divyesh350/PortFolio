"""Shared test doubles (`FakeRedis`, `FakeResult`, `PubSubDouble`, secret builders) for JARVIS backend tests."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any

from redis.exceptions import RedisError

TEST_SECRET = "0123456789abcdef0123456789abcdef"


class PubSubDouble:
    """In-memory Redis pub/sub test double backed by an asyncio Queue."""

    def __init__(
        self,
        queue: asyncio.Queue[dict[str, Any]],
        channels: dict[str, list[asyncio.Queue[dict[str, Any]]]] | None = None,
    ) -> None:
        self._queue = queue
        self._channels = channels if channels is not None else {}
        self._subscribed: set[str] = set()

    async def subscribe(self, *channels: str) -> None:
        for channel in channels:
            subs = self._channels.setdefault(channel, [])
            if self._queue not in subs:
                subs.append(self._queue)
            self._subscribed.add(channel)

    async def unsubscribe(self, *channels: str) -> None:
        targets = channels or tuple(self._subscribed)
        for channel in targets:
            subs = self._channels.get(channel, [])
            if self._queue in subs:
                subs.remove(self._queue)
            self._subscribed.discard(channel)

    async def aclose(self) -> None:
        await self.unsubscribe()

    async def close(self) -> None:
        await self.unsubscribe()

    async def get_message(
        self,
        *,
        ignore_subscribe_messages: bool = True,
        timeout: float | None = None,  # noqa: ASYNC109
    ) -> dict[str, Any] | None:
        if timeout is None:
            return await self._queue.get()
        try:
            return await asyncio.wait_for(self._queue.get(), timeout=timeout)
        except TimeoutError:
            return None

    async def listen(self) -> AsyncIterator[dict[str, Any]]:
        while True:
            yield await self._queue.get()


class FakeRedis:
    """Unified async Redis double supporting KV, TTLs, counters, sets, ping, and pub/sub."""

    def __init__(self, *, alive: bool = True) -> None:
        self._alive = alive
        self.kv: dict[str, str] = {}
        self.ttls: dict[str, int | None] = {}
        self.sets: dict[str, set[str]] = {}
        self.channels: dict[str, list[asyncio.Queue[dict[str, Any]]]] = {}
        self.published: list[tuple[str, str]] = []
        self.publish_event = asyncio.Event()

    async def ping(self) -> bool:
        if not self._alive:
            raise RedisError("redis down")
        return True

    async def get(self, key: str) -> str | None:
        return self.kv.get(key)

    async def set(self, key: str, value: str, ex: int | None = None, nx: bool = False) -> bool:
        if nx and key in self.kv:
            return False
        self.kv[key] = str(value)
        self.ttls[key] = ex
        return True

    async def delete(self, *keys: str) -> int:
        removed = 0
        for key in keys:
            if key in self.kv:
                del self.kv[key]
                removed += 1
        return removed

    async def incr(self, key: str) -> int:
        return await self.incrby(key, 1)

    async def incrby(self, key: str, amount: int) -> int:
        nxt = int(self.kv.get(key, "0")) + amount
        self.kv[key] = str(nxt)
        return nxt

    async def exists(self, key: str) -> int:
        return 1 if key in self.kv else 0

    async def expire(self, key: str, seconds: int) -> bool:
        self.ttls[key] = seconds
        return True

    async def pexpire(self, key: str, milliseconds: int) -> bool:
        self.ttls[key] = max(1, (milliseconds + 999) // 1000)
        return True

    async def lpush(self, key: str, *values: str) -> int:
        raw = self.kv.get(key, "")
        existing = raw.split("\n") if raw else []
        updated = [*reversed(values), *existing]
        self.kv[key] = "\n".join(updated)
        return len(updated)

    async def ltrim(self, key: str, start: int, end: int) -> bool:
        raw = self.kv.get(key, "")
        if not raw:
            return True
        items = raw.split("\n")
        sliced = items[start : end + 1] if end >= 0 else items[start:]
        self.kv[key] = "\n".join(sliced)
        return True

    async def sadd(self, key: str, *members: str) -> int:
        bucket = self.sets.setdefault(key, set())
        before = len(bucket)
        bucket.update(members)
        return len(bucket) - before

    async def sismember(self, key: str, member: str) -> bool:
        return member in self.sets.get(key, set())

    async def publish(self, channel: str, message: str) -> int:
        self.published.append((channel, message))
        self.publish_event.set()
        subs = self.channels.get(channel, [])
        for q in subs:
            await q.put({"type": "message", "channel": channel, "data": message})
        return len(subs)

    def pubsub(self) -> PubSubDouble:
        return PubSubDouble(asyncio.Queue(), self.channels)


class FakeResult:
    """Minimal SQLAlchemy AsyncResult test double."""

    def __init__(
        self,
        *,
        scalar: object = None,
        scalars_list: list[Any] | None = None,
        rows: list[Any] | None = None,
        rowcount: int = 0,
    ) -> None:
        self._scalar = scalar
        self._scalars = scalars_list if scalars_list is not None else []
        self._rows = rows if rows is not None else []
        self.rowcount = rowcount

    def scalar(self) -> Any:
        return self._scalar

    def scalar_one_or_none(self) -> Any:
        return self._scalar

    def scalar_one(self) -> Any:
        return self._scalar if self._scalar is not None else 0

    def scalars(self) -> FakeResult:
        return self

    def all(self) -> list[Any]:
        return self._rows if self._rows else self._scalars

    def fetchall(self) -> list[Any]:
        return self._rows if self._rows else self._scalars
