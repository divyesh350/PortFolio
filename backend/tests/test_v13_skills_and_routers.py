"""JARVIS v13 skills, artifacts, and router index tests."""

from __future__ import annotations

import pytest

from app.services.artifact_service import INLINE_MAX_UTF8_BYTES, preview_security_headers
from app.skills.path_jail import VaultPathJailError, assert_skill_reference
from app.skills.registry import SLUG_RE, parse_skill_frontmatter


def test_skill_slug_regex() -> None:
    assert SLUG_RE.match("inbox-triage")
    assert not SLUG_RE.match("Bad Slug")


def test_skill_frontmatter_parse() -> None:
    raw = "---\nname: Demo\ncategory: ops\n---\n\nBody"
    meta, body = parse_skill_frontmatter(raw)
    assert meta["name"] == "Demo"
    assert body.startswith("Body")


def test_inline_artifact_threshold_is_128kb() -> None:
    assert INLINE_MAX_UTF8_BYTES == 131_072


def test_preview_csp_blocks_forms_and_network() -> None:
    headers = preview_security_headers()
    csp = headers["Content-Security-Policy"]
    assert "form-action 'none'" in csp
    assert "connect-src 'none'" in csp
    assert headers["X-Content-Type-Options"] == "nosniff"


def test_assert_skill_reference_rejects_escape(tmp_path, monkeypatch) -> None:
    from app.obsidian import vault_service

    root = tmp_path / "vault"
    skill_dir = root / "tenants" / "t1" / "90-Skills" / "demo"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text("# x", encoding="utf-8")
    tenant_root = root / "tenants" / "t1"

    def _resolve(_base: object, tid: str = "default") -> object:
        return tenant_root if tid != "default" else root

    monkeypatch.setattr(vault_service, "resolve_tenant_vault_root", _resolve)
    monkeypatch.setattr("app.skills.path_jail.resolve_tenant_vault_root", _resolve)

    refs = skill_dir / "references"
    refs.mkdir(parents=True, exist_ok=True)
    (refs / "ok.md").write_text("ok", encoding="utf-8")

    with pytest.raises(VaultPathJailError):
        assert_skill_reference("demo", "../inbox-triage/SKILL.md", tenant_id="t1")

    resolved = assert_skill_reference("demo", "references/ok.md", tenant_id="t1")
    assert resolved.name == "ok.md"
