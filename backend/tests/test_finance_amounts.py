"""Money validation: exact paise conversion and rejected malformed amounts."""

from __future__ import annotations

import pytest

from app.services.finance_amounts import (
    MAX_PAISE,
    canonicalize_rupee_input,
    parse_finance_amount,
    rupees_to_paise,
)


def test_rupees_to_paise_accepts_canonical_decimals() -> None:
    assert rupees_to_paise("8000", max_paise=MAX_PAISE) == 800_000
    assert rupees_to_paise("0.01", max_paise=MAX_PAISE) == 1
    assert rupees_to_paise("23.30", max_paise=MAX_PAISE) == 2330


@pytest.mark.parametrize(
    "raw",
    ["", "0", "-1", "1.234", "1e2", "NaN", "true", " 8", "08.0.1"],
)
def test_rupees_to_paise_rejects_invalid(raw: str) -> None:
    with pytest.raises(ValueError):
        rupees_to_paise(raw, max_paise=MAX_PAISE)


def test_canonicalize_indian_grouping() -> None:
    assert canonicalize_rupee_input("₹23,300") == "23300"
    assert canonicalize_rupee_input("1,25,000.50") == "125000.50"


def test_canonicalize_rejects_bad_grouping() -> None:
    with pytest.raises(ValueError):
        canonicalize_rupee_input("23,30")


def test_parse_finance_amount_rejects_bool_and_conflict() -> None:
    with pytest.raises(ValueError):
        parse_finance_amount({"amount": True})
    with pytest.raises(ValueError):
        parse_finance_amount({"amount": 10, "amountPaise": 1})
    with pytest.raises(ValueError):
        parse_finance_amount({"amount": 0})
    missing = parse_finance_amount({}, allow_missing=True)
    assert missing is None
    parsed = parse_finance_amount({"amount": "0.01"})
    assert parsed is not None
    assert parsed.paise == 1
    assert parsed.rupees == 0.01
