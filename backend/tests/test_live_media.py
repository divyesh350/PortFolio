"""Exercise the real encoder without a network, sound device or running database."""

import asyncio
import base64
import itertools
import json
import shutil
from unittest.mock import AsyncMock

import pytest

from app.browser.live_media import FPS, LEASE_SECONDS, LiveMedia, lease_key, receive_video


async def test_exclusive_viewer():
    redis = AsyncMock()
    redis.pubsub = lambda: AsyncMock()
    redis.set.return_value = False
    assert [part async for part in receive_video(redis, "a")] == []
    assert redis.set.await_args.kwargs["nx"]
    assert lease_key("a") != lease_key("b")


async def test_video_bytes():
    redis = AsyncMock()
    sub = AsyncMock()
    redis.pubsub = lambda: sub
    sub.__aenter__.return_value = sub
    sub.get_message.side_effect = [
        {"type": "subscribe"},
        {"type": "message", "data": "YWJj"},
        {"type": "message", "data": ""},
    ]
    assert [part async for part in receive_video(redis, "abc")] == [b"abc"]
    redis.eval.assert_awaited_once()


async def test_lease_keeps_waiting_for_slow_encoder_start(monkeypatch):
    redis = AsyncMock()
    sub = AsyncMock()
    redis.pubsub = lambda: sub
    sub.__aenter__.return_value = sub
    messages = iter([None] * 4 + [{"type": "message", "data": "YWJj"}])
    now = 0.0

    async def get_message(**_kwargs):
        nonlocal now
        now += 2
        return next(messages)

    sub.get_message.side_effect = get_message
    loop = asyncio.get_running_loop()
    with monkeypatch.context() as patch:
        patch.setattr(loop, "time", lambda: now)
        stream = receive_video(redis, "slow")
        assert await anext(stream) == b"abc"
        assert redis.eval.await_count == 5
        assert redis.eval.await_args.args[-1] == LEASE_SECONDS
        await stream.aclose()


async def test_stream_continues_past_twelve_seconds(monkeypatch):
    redis = AsyncMock()
    sub = AsyncMock()
    redis.pubsub = lambda: sub
    sub.__aenter__.return_value = sub
    redis.eval.return_value = True
    chunks = (
        [None] * 6
        + [{"type": "message", "data": "YWJj"}]
        + [None] * 3
        + [{"type": "message", "data": "ZA=="}]
        + [{"type": "message", "data": ""}]
    )
    messages = iter(chunks)
    now = 0.0

    async def get_message(**_kwargs):
        nonlocal now
        now += 2
        return next(messages)

    sub.get_message.side_effect = get_message
    loop = asyncio.get_running_loop()
    with monkeypatch.context() as patch:
        patch.setattr(loop, "time", lambda: now)
        parts = [part async for part in receive_video(redis, "long")]
    assert parts == [b"abc", b"d"]
    assert now > 12


@pytest.mark.skipif(
    not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="requires FFmpeg"
)
async def test_muxed_media(monkeypatch, tmp_path):
    launch = asyncio.create_subprocess_exec

    async def source(*args, **kwargs):
        args = list(args)
        i = args.index("pulse")
        args[i - 1 : args.index("browser.monitor") + 1] = [
            "-re",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000",
        ]
        return await launch(*args, **kwargs)

    monkeypatch.setattr(asyncio, "create_subprocess_exec", source)
    media = LiveMedia()
    frames = []
    for color in ("blue", "red"):
        p = await launch(
            "ffmpeg",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            f"color={color}:s=320x180",
            "-frames:v",
            "1",
            "-threads",
            "1",
            "-f",
            "mjpeg",
            "-",
            stdout=asyncio.subprocess.PIPE,
        )
        frame, _ = await p.communicate()
        assert frame
        frames.append(frame)
    media.frame = frames[0]
    data = bytearray()
    redis = AsyncMock()
    redis.get.side_effect = ["id", "id", None]

    async def publish(channel, chunk):
        assert channel == "test:id"
        data.extend(base64.b64decode(chunk))
        media.frame = frames[1]
        return 1

    redis.publish.side_effect = publish
    await asyncio.wait_for(media.encode(redis, "test", "id"), 8)
    assert data.count(b"moof") >= 2
    path = tmp_path / "live.mp4"
    path.write_bytes(data)
    probe = await launch(
        "ffprobe",
        "-v",
        "error",
        "-show_streams",
        "-of",
        "json",
        str(path),
        stdout=asyncio.subprocess.PIPE,
    )
    video, audio = json.loads((await probe.communicate())[0])["streams"]
    assert (video["codec_name"], audio["codec_name"]) == ("h264", "aac")
    assert (video["width"], video["height"], video["r_frame_rate"]) == (1280, 720, f"{FPS}/1")
    assert abs(float(video["duration"]) - float(audio["duration"])) < 0.25
    decode = await launch(
        "ffmpeg",
        "-loglevel",
        "error",
        "-i",
        str(path),
        "-vn",
        "-f",
        "s16le",
        "-ac",
        "1",
        "-ar",
        "8000",
        "-",
        stdout=asyncio.subprocess.PIPE,
    )
    samples = memoryview((await decode.communicate())[0]).cast("h")
    assert len(samples) > 4000
    crossings = sum(a < 0 <= b for a, b in itertools.pairwise(samples))
    assert 400 < crossings * 8000 / len(samples) < 480


async def test_cancel_releases_only_own_lease():
    redis = AsyncMock()
    sub = AsyncMock()
    redis.pubsub = lambda: sub
    sub.__aenter__.return_value = sub
    sub.get_message.return_value = {"type": "message", "data": "YWJj"}
    stream = receive_video(redis, "first")
    assert await anext(stream) == b"abc"
    await stream.aclose()
    key, token = redis.set.await_args.args
    assert redis.eval.await_args.args[2:] == (key, token)
    sub.__aexit__.assert_awaited_once()


async def test_feature_switch(monkeypatch):
    monkeypatch.setenv("JARVIS_LIVE_VIDEO", "0")
    media = LiveMedia()
    await media.prepare()
    media.start(AsyncMock(), "test")
    assert media.task is None and not media.env
    await media.close()
