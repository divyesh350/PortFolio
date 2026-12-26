"""
File: cashflow.py
Description: Deterministic personal cash-flow planning helper for informational budgeting prompts
             and income updates. Never creates ledger transactions or proposals.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

_AMOUNT_PART = r"(?:₹|rs\.?|inr)\s*([\d,]+(?:\.\d{1,2})?)(k)?"
_RANGE_PART = (
    r"(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d{1,2})?)(k)?"
    r"\s*(?:\u2013|\u2014|-|\bto\b)\s*"
    r"(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d{1,2})?)(k)?"
)

_INCOME_RE = re.compile(
    rf"\b(?:earn|income(?:\s+is|\s+of)?|salary(?:\s+is|\s+of)?|make|bring\s+home)\s+(?:about\s+|around\s+)?{_AMOUNT_PART}",
    re.IGNORECASE,
)
_INCOME_UPDATE_RE = re.compile(
    rf"\b(?:income|salary|earn(?:ings)?)\b[^.\n]{{0,40}}?(?:to|is\s+now|now)\s+(?:about\s+)?{_AMOUNT_PART}",
    re.IGNORECASE,
)
_REPAY_RE = re.compile(
    rf"\b(?:repay|pay\s+back|emi|debt(?:\s+repayment)?)\s+(?:about\s+|around\s+)?{_AMOUNT_PART}",
    re.IGNORECASE,
)
_SEND_HOME_RE = re.compile(
    rf"\b(?:send|support\s+family|transfer)\s+(?:about\s+|around\s+)?{_AMOUNT_PART}(?:\s+(?:home|to\s+family|to\s+parents))?",
    re.IGNORECASE,
)
_RENT_RANGE_RE = re.compile(
    rf"(?:\brent\b[^.\n]{{0,24}}?{_RANGE_PART}|{_RANGE_PART}\s+(?:on|for)\s+rent\b)",
    re.IGNORECASE,
)
_RENT_SINGLE_RE = re.compile(
    rf"(?:\brent\b[^.\n]{{0,24}}?{_AMOUNT_PART}|{_AMOUNT_PART}\s+(?:on|for)\s+rent\b)",
    re.IGNORECASE,
)
_PLAN_NOT_PAID_RE = re.compile(
    r"\b(?:plan(?:ning)?\s+to|expect(?:ing|ed)?|will\s+pay|going\s+to\s+pay|"
    r"nothing\s+has\s+been\s+paid|not\s+paid\s+yet|haven'?t\s+paid|unpaid|estimate[sd]?)\b",
    re.IGNORECASE,
)


def _to_rupees(num_str: str, suffix_k: str | None = None) -> int:
    val = float(num_str.replace(",", ""))
    if suffix_k:
        val *= 1000.0
    return round(val)


def format_inr(amount: int) -> str:
    """Format integer INR amount using standard Indian digit grouping (e.g. 12,000 / 1,25,000)."""
    sign = "-" if amount < 0 else ""
    digits = str(abs(int(amount)))
    if len(digits) <= 3:
        return f"{sign}₹{digits}"
    last3 = digits[-3:]
    rest = digits[:-3]
    groups: list[str] = []
    while len(rest) > 2:
        groups.append(rest[-2:])
        rest = rest[:-2]
    if rest:
        groups.append(rest)
    return f"{sign}₹{','.join(reversed(groups))},{last3}"


@dataclass(frozen=True, slots=True)
class CashflowPlan:
    """Structured planning snapshot derived without writing financial records."""

    income: int | None
    repay: int
    send_home: int
    rent_low: int
    rent_high: int
    remaining_low: int | None
    remaining_high: int | None
    is_unpaid_plan: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "income": self.income,
            "repay": self.repay,
            "sendHome": self.send_home,
            "rentLow": self.rent_low,
            "rentHigh": self.rent_high,
            "remainingLow": self.remaining_low,
            "remainingHigh": self.remaining_high,
            "isUnpaidPlan": self.is_unpaid_plan,
        }


def parse_cashflow_plan(
    text: str,
    *,
    fallback_facts: dict[str, Any] | None = None,
) -> CashflowPlan | None:
    """Extract a personal cash-flow plan from text and optional active private memory facts."""
    base = fallback_facts or {}
    income = base.get("income")
    repay = int(base.get("repay") or 0)
    send_home = int(base.get("sendHome") or 0)
    rent_low = int(base.get("rentLow") or 0)
    rent_high = int(base.get("rentHigh") or 0)

    found_any = False
    inc_m = _INCOME_RE.search(text) or _INCOME_UPDATE_RE.search(text)
    if inc_m:
        income = _to_rupees(inc_m.group(1), inc_m.group(2))
        found_any = True

    rep_m = _REPAY_RE.search(text)
    if rep_m:
        repay = _to_rupees(rep_m.group(1), rep_m.group(2))
        found_any = True

    send_m = _SEND_HOME_RE.search(text)
    if send_m:
        send_home = _to_rupees(send_m.group(1), send_m.group(2))
        found_any = True

    rr_m = _RENT_RANGE_RE.search(text)
    if rr_m and any(ch in rr_m.group(0) for ch in ("-", "\u2013", "\u2014", "to")):
        groups = rr_m.groups()
        g = groups[0:4] if groups[0] is not None else groups[4:8]
        a = _to_rupees(g[0], g[1])
        b = _to_rupees(g[2], g[3])
        rent_low, rent_high = min(a, b), max(a, b)
        found_any = True
    else:
        rs_m = _RENT_SINGLE_RE.search(text)
        if rs_m:
            groups = rs_m.groups()
            g = groups[0:2] if groups[0] is not None else groups[2:4]
            r = _to_rupees(g[0], g[1])
            rent_low = rent_high = r
            found_any = True

    if not found_any:
        return None

    # Require at least income + one planned outflow (or updating income when outflows exist).
    has_outflows = (repay + send_home + rent_high) > 0
    if income is None or not has_outflows:
        return None

    rem_high = int(income) - (repay + send_home + rent_low)
    rem_low = int(income) - (repay + send_home + rent_high)
    return CashflowPlan(
        income=int(income),
        repay=repay,
        send_home=send_home,
        rent_low=rent_low,
        rent_high=rent_high,
        remaining_low=rem_low,
        remaining_high=rem_high,
        is_unpaid_plan=bool(_PLAN_NOT_PAID_RE.search(text)),
    )


def format_cashflow_reply(plan: CashflowPlan, *, is_update: bool = False) -> str:
    """Format a concise, accurate planning summary explicitly confirming zero transactions."""
    if plan.income is None or plan.remaining_low is None or plan.remaining_high is None:
        return "I saved the budget details, but need your income figure to estimate what remains."
    rent_str = (
        f"{format_inr(plan.rent_low)}\u2013{format_inr(plan.rent_high)}"
        if plan.rent_low != plan.rent_high
        else format_inr(plan.rent_low)
    )
    rem_str = (
        f"{format_inr(plan.remaining_low)}\u2013{format_inr(plan.remaining_high)}"
        if plan.remaining_low != plan.remaining_high
        else format_inr(plan.remaining_low)
    )
    lead = (
        f"Recalculated with income of **{format_inr(plan.income)}**."
        if is_update
        else f"Got it — here is your planned cash flow at **{format_inr(plan.income)}** income."
    )
    items = [f"- Income: **{format_inr(plan.income)}**"]
    if plan.repay:
        items.append(f"- Planned repayment: **{format_inr(plan.repay)}**")
    if plan.send_home:
        items.append(f"- Planned transfer home: **{format_inr(plan.send_home)}**")
    if plan.rent_high:
        items.append(f"- Expected rent: **{rent_str}**")
    return (
        f"{lead}\n\n"
        + "\n".join(items)
        + f"\n\nEstimated remaining before other costs: **{rem_str}**.\n"
        + "No transactions or ledger entries were created."
    )


_TAKEHOME_RE = re.compile(
    rf"\b(?:take[- ]?home|income|salary)\s*(?:is|of|:)?\s*{_AMOUNT_PART}",
    re.IGNORECASE,
)
_FOOD_RE = re.compile(
    rf"(?:\bfood\b[^.\n]{{0,24}}?{_AMOUNT_PART}|{_AMOUNT_PART}\s+(?:on|for)\s+food\b)",
    re.IGNORECASE,
)
_RENT_WORD_RE = re.compile(
    rf"(?:\brent\b[^.\n]{{0,24}}?{_AMOUNT_PART}|{_AMOUNT_PART}\s+(?:on|for)\s+rent\b)",
    re.IGNORECASE,
)


def parse_budget_worksheet(text: str) -> dict[str, Any] | None:
    """Parse a planning worksheet from take-home plus named planned costs."""
    income = None
    inc_m = _TAKEHOME_RE.search(text) or _INCOME_RE.search(text)
    if inc_m:
        income = _to_rupees(
            inc_m.group(1), inc_m.group(2) if inc_m.lastindex and inc_m.lastindex >= 2 else None
        )
    costs: dict[str, int] = {}
    rent_m = _RENT_WORD_RE.search(text) or _RENT_SINGLE_RE.search(text)
    if rent_m:
        groups = [g for g in rent_m.groups() if g is not None]
        if groups:
            costs["rent"] = _to_rupees(groups[0], groups[1] if len(groups) > 1 else None)
    food_m = _FOOD_RE.search(text)
    if food_m:
        groups = [g for g in food_m.groups() if g is not None]
        if groups:
            costs["food"] = _to_rupees(groups[0], groups[1] if len(groups) > 1 else None)
    if income is None and not costs:
        return None
    allocated = sum(costs.values())
    unallocated = (int(income) - allocated) if income is not None else None
    return {
        "income": income,
        "incomeKind": "expected",
        "costs": costs,
        "costKind": "planned",
        "allocated": allocated,
        "unallocated": unallocated,
        "planningOnly": True,
    }


def format_budget_worksheet_reply(sheet: dict[str, Any]) -> str:
    income = sheet.get("income")
    costs = sheet.get("costs") or {}
    lines = ["**Planning only · No ledger transactions**", ""]
    if income is not None:
        lines.append(f"- Expected take-home: **{format_inr(int(income))}**")
    for name, amount in costs.items():
        lines.append(f"- Planned {name}: **{format_inr(int(amount))}**")
    lines.append(f"- Allocated: **{format_inr(int(sheet.get('allocated') or 0))}**")
    if sheet.get("unallocated") is not None:
        lines.append(f"- Unallocated: **{format_inr(int(sheet['unallocated']))}**")
    lines.append("")
    lines.append("Income, expense, and net in the actual ledger stay unchanged.")
    return "\n".join(lines)


def load_cashflow_defaults_from_facts(facts: list[dict[str, Any]]) -> dict[str, Any]:
    """Reconstruct numeric cash-flow baselines strictly from active private memory facts."""
    out: dict[str, Any] = {}
    for fact in facts:
        if not isinstance(fact, dict):
            continue
        sk = str(fact.get("subjectKey") or "")
        content = str(fact.get("content") or "")
        if sk == "finance.monthly_income":
            m = re.search(_AMOUNT_PART, content, re.IGNORECASE)
            if m:
                out["income"] = _to_rupees(m.group(1), m.group(2))
        elif sk == "finance.planned_repayment":
            m = re.search(_AMOUNT_PART, content, re.IGNORECASE)
            if m:
                out["repay"] = _to_rupees(m.group(1), m.group(2))
        elif sk == "finance.family_transfer":
            m = re.search(_AMOUNT_PART, content, re.IGNORECASE)
            if m:
                out["sendHome"] = _to_rupees(m.group(1), m.group(2))
        elif sk == "finance.expected_rent":
            rm = re.search(_RANGE_PART, content, re.IGNORECASE)
            if rm and any(ch in rm.group(0) for ch in ("-", "\u2013", "\u2014", "to")):
                a = _to_rupees(rm.group(1), rm.group(2))
                b = _to_rupees(rm.group(3), rm.group(4))
                out["rentLow"], out["rentHigh"] = min(a, b), max(a, b)
            else:
                sm = re.search(_AMOUNT_PART, content, re.IGNORECASE)
                if sm:
                    val = _to_rupees(sm.group(1), sm.group(2))
                    out["rentLow"] = out["rentHigh"] = val
    return out
