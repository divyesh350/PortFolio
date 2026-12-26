"""Canonical rupee/paise conversion for Life OS and JARVIS finance writes."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any

# PostgreSQL INTEGER upper bound used by amountPaise columns.
MAX_PAISE = 2_147_483_647

_CANONICAL_RE = re.compile(r"[0-9]+(?:\.[0-9]{1,2})?")
_INDIAN_GROUP_RE = re.compile(r"^[0-9]{1,2}(?:,[0-9]{2})*,[0-9]{3}(?:\.[0-9]{1,2})?$")
_WESTERN_GROUP_RE = re.compile(r"^[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]{1,2})?$")
_PLAIN_RE = re.compile(r"^[0-9]+(?:\.[0-9]{1,2})?$")
_CURRENCY_PREFIX_RE = re.compile(r"^(?:₹|rs\.?|inr)\s*", re.IGNORECASE)


@dataclass(frozen=True, slots=True)
class ParsedAmount:
    rupees: float
    paise: int
    canonical: str


def rupees_to_paise(raw: str, *, max_paise: int) -> int:
    if not isinstance(raw, str) or len(raw) > 20:
        raise ValueError("Enter an amount in rupees")
    if not re.fullmatch(r"[0-9]+(?:\.[0-9]{1,2})?", raw):
        raise ValueError("Use up to two decimal places")
    value = int(Decimal(raw) * 100)
    if not 0 < value <= max_paise:
        raise ValueError("Amount outside supported range")
    return value


def canonicalize_rupee_input(raw: str) -> str:
    if not isinstance(raw, str):
        raise ValueError("Enter an amount in rupees")
    text = raw.strip()
    if not text or len(text) > 32:
        raise ValueError("Enter an amount in rupees")
    text = _CURRENCY_PREFIX_RE.sub("", text).strip()
    if "," in text:
        if not (_INDIAN_GROUP_RE.fullmatch(text) or _WESTERN_GROUP_RE.fullmatch(text)):
            raise ValueError("Use standard rupee grouping")
        text = text.replace(",", "")
    if not _PLAIN_RE.fullmatch(text):
        raise ValueError("Use up to two decimal places")
    return text


def _canonical_from_number(value: int | float | Decimal) -> str:
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        raise ValueError("Enter an amount in rupees")
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        raise ValueError("Enter a finite amount")
    try:
        quantized = Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError("Enter an amount in rupees") from exc
    if quantized != quantized.quantize(Decimal("0.01")):
        raise ValueError("Use up to two decimal places")
    text = format(quantized, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
        if "." in format(quantized, "f") and quantized == quantized.to_integral():
            text = str(int(quantized))
        elif "." in format(quantized, "f"):
            whole, frac = format(quantized.quantize(Decimal("0.01")), "f").split(".")
            text = f"{whole}.{frac}"
    if not _CANONICAL_RE.fullmatch(text):
        # Integer values may arrive as "8000"
        if re.fullmatch(r"[0-9]+", text):
            return text
        raise ValueError("Use up to two decimal places")
    return text


def parse_amount_value(raw: Any, *, allow_missing: bool = False) -> ParsedAmount | None:
    if raw is None or raw == "":
        if allow_missing:
            return None
        raise ValueError("Enter an amount in rupees")
    if isinstance(raw, bool):
        raise ValueError("Enter an amount in rupees")
    if isinstance(raw, str):
        canonical = canonicalize_rupee_input(raw)
    else:
        canonical = _canonical_from_number(raw)
    paise = rupees_to_paise(canonical, max_paise=MAX_PAISE)
    return ParsedAmount(rupees=paise / 100.0, paise=paise, canonical=canonical)


def parse_finance_amount(
    data: dict[str, Any],
    *,
    rupee_keys: tuple[str, ...] = ("amount", "amountRupees", "monthlyLimitRupees"),
    paise_keys: tuple[str, ...] = ("amountPaise", "monthlyLimitPaise"),
    allow_missing: bool = False,
) -> ParsedAmount | None:
    rupee_raw = next(
        (data[key] for key in rupee_keys if key in data and data[key] not in (None, "")), None
    )
    paise_raw = next(
        (data[key] for key in paise_keys if key in data and data[key] not in (None, "")), None
    )
    if rupee_raw is None and paise_raw is None:
        if allow_missing:
            return None
        raise ValueError("Enter an amount in rupees")
    rupee_parsed = (
        parse_amount_value(rupee_raw, allow_missing=True) if rupee_raw is not None else None
    )
    paise_parsed: ParsedAmount | None = None
    if paise_raw is not None:
        if isinstance(paise_raw, bool) or not isinstance(paise_raw, int):
            if isinstance(paise_raw, str) and paise_raw.isdigit():
                paise_int = int(paise_raw)
            else:
                raise ValueError("Enter amount in whole paise")
        else:
            paise_int = paise_raw
        if not 0 < paise_int <= MAX_PAISE:
            raise ValueError("Amount outside supported range")
        paise_parsed = ParsedAmount(
            rupees=paise_int / 100.0,
            paise=paise_int,
            canonical=f"{paise_int / 100:.2f}".rstrip("0").rstrip("."),
        )
    if rupee_parsed and paise_parsed and rupee_parsed.paise != paise_parsed.paise:
        raise ValueError("Amount and paise values conflict")
    return rupee_parsed or paise_parsed


def apply_parsed_amount(
    data: dict[str, Any], parsed: ParsedAmount, *, budget: bool = False
) -> dict[str, Any]:
    next_data = dict(data)
    if budget:
        next_data["monthlyLimitPaise"] = parsed.paise
        next_data["monthlyLimitRupees"] = parsed.rupees
        next_data["amount"] = parsed.rupees
    else:
        next_data["amount"] = parsed.rupees
        next_data["amountRupees"] = parsed.rupees
        next_data["amountPaise"] = parsed.paise
    return next_data
