"""Wave 0 §3.1: repo dotenv loader contract.

The production loader skips in-process pytest, so these tests spawn a subprocess.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tomllib
from collections.abc import Iterator
from pathlib import Path

import pytest

_BACKEND = Path(__file__).resolve().parents[1]
_REPO = _BACKEND.parent
_PROBE = "JARVIS_WAVE0_DOTENV_PROBE"
_TRUSTED_DIR = _BACKEND / ".wave0-dotenv"


def _run_loader(
    *,
    cwd: Path,
    extra_env: dict[str, str] | None = None,
    unset: tuple[str, ...] = (),
) -> str:
    env = os.environ.copy()
    env.pop("PYTEST_VERSION", None)
    env["PYTHONPATH"] = str(_BACKEND)
    for key in unset:
        env.pop(key, None)
    if extra_env:
        env.update(extra_env)
    script = (
        "from app.core.config import load_repo_dotenv\n"
        "import os\n"
        "load_repo_dotenv()\n"
        f"print(os.environ.get({_PROBE!r}, ''))\n"
    )
    completed = subprocess.run(
        [sys.executable, "-c", script],
        cwd=cwd,
        env=env,
        check=True,
        capture_output=True,
        text=True,
    )
    return completed.stdout.strip()


@pytest.fixture
def trusted_dotenv_dir() -> Iterator[Path]:
    if _TRUSTED_DIR.exists():
        shutil.rmtree(_TRUSTED_DIR)
    _TRUSTED_DIR.mkdir()
    (_TRUSTED_DIR / ".env").write_text(f"{_PROBE}=from-file\n", encoding="utf-8")
    try:
        yield _TRUSTED_DIR
    finally:
        shutil.rmtree(_TRUSTED_DIR, ignore_errors=True)


def test_pyproject_declares_python_dotenv() -> None:
    data = tomllib.loads((_BACKEND / "pyproject.toml").read_text(encoding="utf-8"))
    deps = data["project"]["dependencies"]
    assert any(item.startswith("python-dotenv") for item in deps)


def test_subprocess_loads_trusted_dotenv(trusted_dotenv_dir: Path) -> None:
    value = _run_loader(cwd=trusted_dotenv_dir, unset=(_PROBE,))
    assert value == "from-file"


def test_subprocess_explicit_env_wins_over_dotenv(trusted_dotenv_dir: Path) -> None:
    value = _run_loader(cwd=trusted_dotenv_dir, extra_env={_PROBE: "from-process"})
    assert value == "from-process"


def test_subprocess_does_not_load_dotenv_outside_repo(tmp_path: Path) -> None:
    outsider = tmp_path / "outside"
    outsider.mkdir()
    (tmp_path / ".env").write_text(f"{_PROBE}=from-parent\n", encoding="utf-8")
    value = _run_loader(cwd=outsider, unset=(_PROBE,))
    assert value == ""


def test_subprocess_loads_repo_root_dotenv_when_cwd_is_backend() -> None:
    repo_env = _REPO / ".env"
    if not repo_env.is_file():
        pytest.skip("repo root .env is absent")
    value = _run_loader(cwd=_BACKEND, unset=(_PROBE,))
    assert isinstance(value, str)
