from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api.personal_chrome import DesktopRequest, desktop_request, pairing_code, personal_turn
from tests.fakes import FakeRedis


class QueueDouble(FakeRedis):
    async def getdel(self, key):
        value = await self.get(key)
        await self.delete(key)
        return value


async def test_personal_handoff_is_private_one_shot_and_revocable():
    redis = QueueDouble()
    user = SimpleNamespace(sub="one", tenant_id="a")
    other = SimpleNamespace(sub="one", tenant_id="b")
    command = "Search Naukri for Node.js jobs in Bangalore on my Mac"
    assert await personal_turn(redis, user, "Open Naukri") is None
    assert "offline" in (await personal_turn(redis, user, command))["reply"]
    pair = await desktop_request(
        redis, user, DesktopRequest(action="pair", code=(await pairing_code(redis, user))["code"])
    )
    poll = DesktopRequest(action="poll", **pair)
    assert "Queued" in (await personal_turn(redis, user, command))["reply"]
    assert "pending" in (await personal_turn(redis, user, command))["reply"]
    with pytest.raises(HTTPException):
        await desktop_request(redis, other, poll)
    assert (await desktop_request(redis, user, poll))["task"] == {
        "kind": "search",
        "role": "node.js",
        "city": "bangalore",
    }
    assert (await desktop_request(redis, user, poll))["task"] is None
    await personal_turn(redis, user, "Disconnect Personal Chrome")
    with pytest.raises(HTTPException):
        await desktop_request(redis, user, poll)


async def test_repair_drops_old_tasks_and_rejects_arbitrary_commands():
    redis = QueueDouble()
    user = SimpleNamespace(sub="two", tenant_id="a")
    first = await desktop_request(
        redis, user, DesktopRequest(action="pair", code=(await pairing_code(redis, user))["code"])
    )
    await personal_turn(redis, user, "Open Naukri on my Mac")
    pair = await desktop_request(
        redis, user, DesktopRequest(action="pair", code=(await pairing_code(redis, user))["code"])
    )
    with pytest.raises(HTTPException):
        await desktop_request(redis, user, DesktopRequest(action="poll", **first))
    for command in ("Open https://example.org on my Mac", "Submit applications on my Mac"):
        assert "Try" in (await personal_turn(redis, user, command))["reply"]
    assert (await desktop_request(redis, user, DesktopRequest(action="poll", **pair)))[
        "task"
    ] is None


async def test_pairing_is_single_use_and_device_token_is_not_stored():
    redis = QueueDouble()
    user = SimpleNamespace(sub="me", tenant_id="a")
    code = (await pairing_code(redis, user))["code"]
    assert 120 in redis.ttls.values()
    request = DesktopRequest(action="pair", code=code)
    token = (await desktop_request(redis, user, request))["device"]
    assert token not in str(redis.kv)
    with pytest.raises(HTTPException):
        await desktop_request(redis, user, request)
