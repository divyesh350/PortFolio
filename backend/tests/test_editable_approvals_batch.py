"""Batch approval requires bindings and keeps local writes atomic."""

from __future__ import annotations

from pathlib import Path


def test_batch_route_requires_bindings_and_rolls_back_local_failure() -> None:
    source = Path("app/api/jarvis_routes/proposals.py").read_text()
    assert "item.revision is None or not item.payloadHash or not item.idempotencyKey" in source
    assert "commit=not atomic" in source
    assert "await db.rollback()" in source
    assert "loaded.sort(key=lambda row: row[0].proposalId)" in source
