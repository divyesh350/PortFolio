"""Verify CPU-only AVX llama.cpp Dockerfile and internal-only Docker Compose config."""

from __future__ import annotations

from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_dockerfile_is_avx_only_no_avx2_or_avx512() -> None:
    content = (REPO_ROOT / "ml" / "inference" / "Dockerfile.llama-avx").read_text(encoding="utf-8")
    assert "-DGGML_NATIVE=OFF" in content
    assert "-DGGML_AVX=ON" in content
    assert "-DGGML_AVX2=OFF" in content
    assert "-DGGML_AVX512=OFF" in content
    assert "--reasoning-budget" in content


def test_compose_respects_server_limits_and_no_public_ports() -> None:
    cfg = yaml.safe_load(
        (REPO_ROOT / "ml" / "inference" / "docker-compose.jarvis-core.yml").read_text(encoding="utf-8")
    )
    svc = cfg["services"]["jarvis-core"]
    assert "ports" not in svc
    assert svc["mem_limit"] == "3g"
    assert str(svc["cpus"]) == "4.0"
    assert "local-llm" in svc["profiles"]
    assert "jarvis-network" in svc["networks"]
    cmd = svc["command"]
    assert cmd[cmd.index("--ctx-size") + 1] == "2048"
    assert cmd[cmd.index("--parallel") + 1] == "1"
    assert cmd[cmd.index("--reasoning-budget") + 1] == "0"
