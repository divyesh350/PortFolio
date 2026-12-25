"""Telemetry events carry trace fields and redact secrets by default."""

from __future__ import annotations

from app.services.telemetry_bus import redact_payload, serialize_event, start_run
from tests.fakes import FakeRedis
from tests.test_neural_core_and_brain import _FakeAsyncSession


async def test_emit_includes_trace_span_receipt_and_redacts_secrets() -> None:
    db = _FakeAsyncSession()
    redis = FakeRedis(alive=True)
    handle = await start_run(db, redis, trigger_type="chat", title="Trace run")  # type: ignore[arg-type]
    event = await handle.emit(
        "tool_done",
        "ops",
        "Gmail receipt recorded",
        tool_id="google",
        tool_name="gmail_check_attention",
        status="ok",
        payload={
            "apiKey": "AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456",
            "phase": "dispatch",
            "provider": "google",
            "model": "none",
            "retryReason": None,
            "receiptId": "rcpt-1",
            "tokens": 12,
        },
        latency_ms=18,
        receipt_id="rcpt-1",
        phase="dispatch",
        provider="google",
        model="none",
        retry_reason=None,
        tokens=12,
    )
    frame = serialize_event(event)
    assert frame["traceId"] == handle.run.id
    assert frame["spanId"]
    assert frame["receiptId"] == "rcpt-1"
    assert frame["phase"] == "dispatch"
    assert frame["provider"] == "google"
    assert frame["latencyMs"] == 18
    assert frame["tokens"] == 12
    dumped = str(frame["payload"])
    assert "AIzaSy" not in dumped
    redacted = redact_payload({"cookie": "sid=secret-cookie-value", "authorization": "Bearer abc"})
    assert "secret-cookie-value" not in str(redacted)
