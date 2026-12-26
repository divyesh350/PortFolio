"""Obscura stays off by default and is omitted from the provider list."""

from __future__ import annotations

from app.services.feature_flags import obscura_enabled


def test_obscura_flag_defaults_off() -> None:
    assert obscura_enabled() is False


def test_obscura_compose_profile_is_private() -> None:
    from pathlib import Path

    compose = (Path(__file__).resolve().parents[2] / "docker-compose.yml").read_text(
        encoding="utf-8"
    )
    assert 'profiles: ["obscura"]' in compose
    assert (
        "h4ckf0r0day/obscura@sha256:75d13c945fd13596575cc26ac256944650834d7dea343a1a0b4f94d2098afe0d"
        in compose
    )
    obscura_block = compose.split("obscura:")[1].split("migrate:")[0]
    assert "ports:" not in obscura_block
    assert "9222:9222" not in compose
