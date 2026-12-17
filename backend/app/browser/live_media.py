"""One ephemeral H.264/AAC broadcast per local Chromium session."""

import asyncio
import base64
import contextlib
import os
import secrets
import shutil
import tempfile
from collections.abc import AsyncIterator
from pathlib import Path

from redis.asyncio import Redis
from redis.exceptions import RedisError

FPS = 20
LEASE_SECONDS = 8


def lease_key(session_id: str) -> str:
    return f"jarvis:browser:watch:{session_id}"


async def receive_video(redis: Redis, session_id: str) -> AsyncIterator[bytes]:
    """Subscribe before requesting a fresh muxer so the MP4 header cannot be lost."""
    token = secrets.token_hex(16)
    key = lease_key(session_id)
    channel = f"{key}:{token}"
    async with redis.pubsub() as sub:
        await sub.subscribe(channel)
        if not await redis.set(key, token, nx=True, ex=LEASE_SECONDS):
            return
        loop = asyncio.get_running_loop()
        refresh = loop.time() + 2
        received_any = False
        startup_waits = 0
        try:
            while True:
                msg = await sub.get_message(timeout=6.0)
                if not msg:
                    # Allow one extra 6s startup grace window while Chromium/FFmpeg initializes
                    if not received_any and startup_waits < 1:
                        startup_waits += 1
                        continue
                    break
                if msg["type"] != "message":
                    continue
                if not msg["data"]:
                    break
                received_any = True
                if loop.time() >= refresh:
                    if not await redis.eval(
                        "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('expire',KEYS[1],8) end",
                        1,
                        key,
                        token,
                    ):
                        break
                    refresh = loop.time() + 2
                yield base64.b64decode(msg["data"], validate=True)
        finally:
            with contextlib.suppress(RedisError):
                await redis.eval(
                    "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end",
                    1,
                    key,
                    token,
                )


async def terminate(proc: asyncio.subprocess.Process | None) -> None:
    if proc and proc.returncode is None:
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
        # Drain any buffered fragments so asyncio can finish closing its pipe.
        if proc.stdout:
            await proc.stdout.read()
        await proc.wait()


class LiveMedia:
    def __init__(self) -> None:
        self.frame: bytes | None = None
        self.broadcasting = False
        self.pulse: asyncio.subprocess.Process | None = None
        self.directory: tempfile.TemporaryDirectory | None = None
        self.env: dict[str, str] = {}
        self.task: asyncio.Task | None = None

    async def prepare(self) -> None:
        if (
            not shutil.which("ffmpeg")
            or not shutil.which("pulseaudio")
            or os.getenv("JARVIS_LIVE_VIDEO", "1") == "0"
        ):
            return
        try:
            self.directory = tempfile.TemporaryDirectory(prefix="jarvis-media-", dir="/tmp")
            root = self.directory.name
            socket = f"{root}/native"
            self.env = {
                "PULSE_COOKIE": f"{root}/cookie",
                "PULSE_SERVER": f"unix:{socket}",
                "PULSE_SINK": "browser",
                "PULSE_RUNTIME_PATH": root,
                "PULSE_STATE_PATH": root,
                "XDG_RUNTIME_DIR": root,
            }
            self.pulse = await asyncio.create_subprocess_exec(
                "pulseaudio",
                "-n",
                "--daemonize=no",
                "--exit-idle-time=-1",
                "--use-pid-file=no",
                "--disable-shm=yes",
                "-L",
                "module-null-sink sink_name=browser rate=48000 channels=2",
                "-L",
                "module-always-sink",
                "-L",
                f"module-native-protocol-unix socket={socket} auth-cookie={root}/cookie",
                env={**os.environ, **self.env},
                stderr=asyncio.subprocess.DEVNULL,
            )
            for _ in range(40):
                if self.pulse.returncode is not None:
                    break
                if await asyncio.to_thread(Path(socket).exists):
                    return
                await asyncio.sleep(0.05)
        except OSError:
            pass
        await self.close()

    def start(self, redis: Redis | None, session_id: str) -> None:
        if redis and self.env:
            self.task = asyncio.create_task(self.watch(redis, lease_key(session_id)))

    async def close(self) -> None:
        if self.task:
            self.task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self.task
        await terminate(self.pulse)
        self.env = {}
        if self.directory:
            self.directory.cleanup()

    async def watch(self, redis: Redis, key: str) -> None:
        previous = None
        while True:
            try:
                token = await redis.get(key)
                if token and token != previous and self.frame:
                    previous = token
                    self.broadcasting = True
                    try:
                        await self.encode(redis, key, token)
                    finally:
                        self.broadcasting = False
                        await redis.publish(f"{key}:{token}", "")
            except (OSError, RedisError):
                pass
            await asyncio.sleep(0.25)

    async def encode(self, redis: Redis, key: str, token: str) -> None:
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg",
            "-loglevel",
            "error",
            "-nostdin",
            "-analyzeduration",
            "0",
            "-probesize",
            "32",
            "-thread_queue_size",
            "1024",
            "-f",
            "mjpeg",
            "-framerate",
            str(FPS),
            "-i",
            "pipe:0",
            "-thread_queue_size",
            "1024",
            "-f",
            "pulse",
            "-channels",
            "2",
            "-sample_rate",
            "48000",
            "-fragment_size",
            "3840",
            "-i",
            "browser.monitor",
            "-vf",
            "scale=1280:720,format=yuv420p",
            "-pix_fmt",
            "yuv420p",
            "-c:v",
            "libx264",
            "-threads",
            "2",
            "-profile:v",
            "baseline",
            "-level",
            "3.1",
            "-preset",
            "ultrafast",
            "-tune",
            "zerolatency",
            "-g",
            str(FPS),
            "-crf",
            "24",
            "-maxrate",
            "2500k",
            "-bufsize",
            "1250k",
            "-c:a",
            "aac",
            "-b:a",
            "96k",
            "-af",
            "aresample=async=1:min_hard_comp=0.100:first_pts=0",
            "-movflags",
            "+empty_moov+default_base_moof+frag_keyframe",
            "-frag_duration",
            "120000",
            "-flush_packets",
            "1",
            "-f",
            "mp4",
            "pipe:1",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            env={**os.environ, **self.env},
        )

        async def pump() -> None:
            loop = asyncio.get_running_loop()
            start = loop.time()
            n = 0
            while True:
                if n % FPS == 0 and await redis.get(key) != token:
                    return
                proc.stdin.write(self.frame)
                await proc.stdin.drain()
                n += 1
                delay = start + n / FPS - loop.time()
                if delay < -1:
                    return
                await asyncio.sleep(max(0, delay))

        async def send() -> None:
            first_chunk = True
            while data := await asyncio.wait_for(proc.stdout.read(65536), 10 if first_chunk else 5):
                first_chunk = False
                if not await redis.publish(f"{key}:{token}", base64.b64encode(data)):
                    return

        tasks = [asyncio.create_task(pump()), asyncio.create_task(send())]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await terminate(proc)
