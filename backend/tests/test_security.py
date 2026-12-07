"""Tests for v10-compatible cryptography, JWT sessions, scrypt passwords, and redaction."""

from __future__ import annotations

import pytest
from cryptography.exceptions import InvalidTag

from app.core.redaction import redact_secrets
from app.core.security import (
    AdminSessionPayload,
    create_session_token,
    decrypt_secret,
    encrypt_secret,
    hash_password,
    verify_bearer_secret,
    verify_password,
    verify_password_constant_time,
    verify_session_token,
)

TEST_AUTH_SECRET = "0123456789abcdef0123456789abcdef"


def test_aes_gcm_roundtrip_and_tamper_detection() -> None:
    payload = encrypt_secret("gsk_test_secret_value_1234", secret_override=TEST_AUTH_SECRET)
    assert payload.last_four == "1234"
    assert (
        decrypt_secret(
            payload.ciphertext,
            payload.iv,
            payload.auth_tag,
            secret_override=TEST_AUTH_SECRET,
        )
        == "gsk_test_secret_value_1234"
    )

    with pytest.raises(InvalidTag):
        decrypt_secret(
            payload.ciphertext,
            payload.iv,
            "AAAAAAAAAAAAAAAAAAAAAA==",
            secret_override=TEST_AUTH_SECRET,
        )


def test_encrypt_rejects_short_auth_secret_and_empty_plaintext() -> None:
    with pytest.raises(ValueError):
        encrypt_secret("hello", secret_override="too-short")
    with pytest.raises(ValueError):
        encrypt_secret("   ", secret_override=TEST_AUTH_SECRET)


def test_scrypt_password_hashing_and_constant_time_verify() -> None:
    hashed = hash_password("SovereignJarvis!11")
    assert ":" in hashed
    assert verify_password("SovereignJarvis!11", hashed) is True
    assert verify_password("WrongPassword", hashed) is False
    assert verify_password_constant_time("any", None) is False


def test_jwt_session_roundtrip_and_rejection() -> None:
    claims = AdminSessionPayload(sub="adm_1", email="divyesh@example.com", name="Divyesh")
    token = create_session_token(claims, secret_override=TEST_AUTH_SECRET)
    decoded = verify_session_token(token, secret_override=TEST_AUTH_SECRET)
    assert decoded == claims
    assert verify_session_token(token, secret_override="z" * 32) is None
    assert verify_session_token("not-a-jwt", secret_override=TEST_AUTH_SECRET) is None


def test_bearer_secret_verification() -> None:
    assert verify_bearer_secret("Bearer jvr_token_12345", "jvr_token_12345") is True
    assert verify_bearer_secret("Bearer wrong_token", "jvr_token_12345") is False
    assert verify_bearer_secret("Basic abc", "abc") is False
    assert verify_bearer_secret(None, "abc") is False


def test_redaction_strips_secrets_uris_and_live_urls() -> None:
    raw = (
        "Using Bearer abcdefghijklmnopqrstuv with postgresql://user:pass@localhost:5432/db "
        "and AIzaSyDummyKey12345678901234567890 at https://production-lon.browserless.io/live/123 "
        "OTP is 482910"
    )
    cleaned = redact_secrets(raw)
    assert "abcdefghijklmnopqrstuv" not in cleaned
    assert "user:pass@localhost" not in cleaned
    assert "AIzaSyDummyKey" not in cleaned
    assert "browserless.io" not in cleaned
    assert "482910" not in cleaned
